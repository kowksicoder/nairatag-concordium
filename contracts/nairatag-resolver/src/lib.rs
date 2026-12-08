#![no_std]

extern crate alloc;

use alloc::string::{String, ToString};
use concordium_std::*;

const LINK_DOMAIN: &str = "nairatag.concordium.tag-link.v1";
const TESTNET_ID: &str = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
const MAX_TAG_LENGTH: usize = 32;
const MIN_TAG_LENGTH: usize = 3;

#[derive(Serialize, SchemaType)]
pub struct InitParams {
    /// Public key of the service that attests canonical NairaTag ownership.
    /// The corresponding private key must remain server-side.
    pub attestor_key: PublicKeyEd25519,
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq)]
pub struct TagRecord {
    /// Concordium account allowed to update the payment destination.
    pub controller: AccountAddress,
    /// Concordium account returned by `resolve`; initially the controller.
    pub recipient: Option<AccountAddress>,
    /// Random stable identifier assigned by the canonical service; never derive it from PII.
    pub identity_id_hash: [u8; 32],
    pub linked_at: Timestamp,
}

#[derive(Serialize, SchemaType)]
pub struct LinkPermit {
    /// Domain and chain IDs prevent signature reuse across protocols and networks.
    pub domain: String,
    pub network: String,
    /// The permit is bound to this exact deployed contract instance.
    pub contract: ContractAddress,
    pub tag: String,
    pub controller: AccountAddress,
    pub identity_id_hash: [u8; 32],
    /// One-time server nonce; consumed on successful linking.
    pub nonce: [u8; 32],
    /// Unix time in milliseconds.
    pub expires_at: Timestamp,
}

#[derive(Serialize, SchemaType)]
pub struct LinkTagParams {
    pub permit: LinkPermit,
    pub signature: SignatureEd25519,
}

#[derive(Serialize, SchemaType)]
pub struct SetAddressParams {
    pub tag: String,
    /// None disables payment resolution while preserving the tag binding.
    pub recipient: Option<AccountAddress>,
}

#[derive(Serialize, SchemaType, Clone)]
pub struct ResolverEvent {
    pub tag: String,
    pub controller: AccountAddress,
    pub recipient: Option<AccountAddress>,
    pub identity_id_hash: [u8; 32],
}

#[derive(Serialize, Reject, SchemaType)]
pub enum ContractError {
    InvalidTag,
    InvalidPermit,
    ExpiredPermit,
    InvalidSignature,
    NonceAlreadyUsed,
    TagAlreadyLinked,
    IdentityAlreadyLinked,
    TagNotLinked,
    Unauthorized,
    LogError,
}

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct State<S: HasStateApi = StateApi> {
    records: StateMap<String, TagRecord, S>,
    identity_to_tag: StateMap<[u8; 32], String, S>,
    used_nonces: StateMap<[u8; 32], bool, S>,
    attestor_key: PublicKeyEd25519,
}

/// Canonicalize the same tag alphabet used by the NairaTag registry.
/// Store the canonical text as the map key rather than relying on an EVM hash
/// primitive that Concordium's current host API does not expose as keccak256.
fn normalize_tag(raw: &str) -> Result<String, ContractError> {
    let without_prefix = raw.strip_prefix("₦").unwrap_or(raw);
    let canonical = without_prefix.to_ascii_lowercase();
    let bytes = canonical.as_bytes();
    if bytes.len() < MIN_TAG_LENGTH || bytes.len() > MAX_TAG_LENGTH {
        return Err(ContractError::InvalidTag);
    }

    let mut previous_underscore = false;
    for (index, byte) in bytes.iter().enumerate() {
        match *byte {
            b'a'..=b'z' | b'0'..=b'9' => previous_underscore = false,
            b'_' if index > 0 && index + 1 < bytes.len() && !previous_underscore => {
                previous_underscore = true;
            }
            _ => return Err(ContractError::InvalidTag),
        }
    }
    Ok(canonical)
}

#[init(contract = "nairatag_resolver", parameter = "InitParams")]
fn init(
    _ctx: &InitContext,
    state_builder: &mut StateBuilder,
) -> InitResult<State> {
    let params: InitParams = _ctx.parameter_cursor().get()?;
    Ok(State {
        records: state_builder.new_map(),
        identity_to_tag: state_builder.new_map(),
        used_nonces: state_builder.new_map(),
        attestor_key: params.attestor_key,
    })
}

/// Link a previously claimed NairaTag to the Concordium account signing this
/// transaction. The server permit is issued only after canonical account/tag
/// ownership has been checked by the NairaTag identity service.
#[receive(
    contract = "nairatag_resolver",
    name = "link_tag",
    parameter = "LinkTagParams",
    error = "ContractError",
    mutable,
    crypto_primitives,
    enable_logger
)]
fn link_tag(
    ctx: &ReceiveContext,
    host: &mut Host<State>,
    logger: &mut Logger,
    crypto: &CryptoPrimitives,
) -> Result<(), ContractError> {
    let params: LinkTagParams = ctx.parameter_cursor().get().map_err(|_| ContractError::InvalidPermit)?;
    let permit = params.permit;
    let tag = normalize_tag(&permit.tag)?;

    ensure!(permit.domain == LINK_DOMAIN.to_string(), ContractError::InvalidPermit);
    ensure!(permit.network == TESTNET_ID.to_string(), ContractError::InvalidPermit);
    ensure!(permit.contract == ctx.self_address(), ContractError::InvalidPermit);
    ensure!(permit.tag == tag, ContractError::InvalidPermit);
    ensure!(ctx.sender().matches_account(&permit.controller), ContractError::Unauthorized);
    ensure!(permit.expires_at.millis > ctx.metadata().slot_time().millis, ContractError::ExpiredPermit);
    ensure!(permit.identity_id_hash != [0u8; 32], ContractError::InvalidPermit);
    ensure!(permit.nonce != [0u8; 32], ContractError::InvalidPermit);
    ensure!(host.state().records.get(&tag).is_none(), ContractError::TagAlreadyLinked);
    ensure!(host.state().identity_to_tag.get(&permit.identity_id_hash).is_none(), ContractError::IdentityAlreadyLinked);
    ensure!(host.state().used_nonces.get(&permit.nonce).is_none(), ContractError::NonceAlreadyUsed);

    // The service signs Concordium's canonical serialization of LinkPermit.
    let permit_bytes = to_bytes(&permit);
    ensure!(
        crypto.verify_ed25519_signature(host.state().attestor_key, params.signature, &permit_bytes),
        ContractError::InvalidSignature
    );

    let timestamp = ctx.metadata().slot_time();
    let record = TagRecord {
        controller: permit.controller,
        recipient: Some(permit.controller),
        identity_id_hash: permit.identity_id_hash,
        linked_at: timestamp,
    };
    let _ = host.state_mut().records.insert(tag.clone(), record.clone());
    let _ = host.state_mut().identity_to_tag.insert(permit.identity_id_hash, tag.clone());
    let _ = host.state_mut().used_nonces.insert(permit.nonce, true);

    logger.log(&ResolverEvent {
        tag,
        controller: record.controller,
        recipient: record.recipient,
        identity_id_hash: record.identity_id_hash,
    }).map_err(|_| ContractError::LogError)?;
    Ok(())
}

/// Change the Concordium payment account for a linked tag. Only the linked
/// Concordium controller can make this change; the owner can also disable it.
#[receive(
    contract = "nairatag_resolver",
    name = "set_address",
    parameter = "SetAddressParams",
    error = "ContractError",
    mutable,
    enable_logger
)]
fn set_address(
    ctx: &ReceiveContext,
    host: &mut Host<State>,
    logger: &mut Logger,
) -> Result<(), ContractError> {
    let params: SetAddressParams = ctx.parameter_cursor().get().map_err(|_| ContractError::InvalidTag)?;
    let tag = normalize_tag(&params.tag)?;
    let mut record = host.state_mut().records.get_mut(&tag).ok_or(ContractError::TagNotLinked)?;
    ensure!(ctx.sender().matches_account(&record.controller), ContractError::Unauthorized);
    record.recipient = params.recipient;

    logger.log(&ResolverEvent {
        tag,
        controller: record.controller,
        recipient: record.recipient,
        identity_id_hash: record.identity_id_hash,
    }).map_err(|_| ContractError::LogError)?;
    Ok(())
}

/// On-chain forward resolution. Unknown and disabled tags both return None.
#[receive(
    contract = "nairatag_resolver",
    name = "resolve",
    parameter = "String",
    return_value = "Option<AccountAddress>"
)]
fn resolve(ctx: &ReceiveContext, host: &Host<State>) -> ReceiveResult<Option<AccountAddress>> {
    let raw_tag: String = ctx.parameter_cursor().get()?;
    let tag = match normalize_tag(&raw_tag) {
        Ok(tag) => tag,
        Err(_) => return Ok(None),
    };
    Ok(host.state().records.get(&tag).and_then(|record| record.recipient.clone()))
}

/// Read the full link record for a tag, including its controller and account hash.
#[receive(
    contract = "nairatag_resolver",
    name = "get_record",
    parameter = "String",
    return_value = "Option<TagRecord>"
)]
fn get_record(ctx: &ReceiveContext, host: &Host<State>) -> ReceiveResult<Option<TagRecord>> {
    let raw_tag: String = ctx.parameter_cursor().get()?;
    let tag = match normalize_tag(&raw_tag) {
        Ok(tag) => tag,
        Err(_) => return Ok(None),
    };
    Ok(host.state().records.get(&tag).map(|record| (*record).clone()))
}

#[derive(Serialize, SchemaType)]
pub struct IdentityTagParam {
    pub identity_id_hash: [u8; 32],
}

/// Reverse lookup for account-management and identity-linking screens.
#[receive(
    contract = "nairatag_resolver",
    name = "tag_for_identity",
    parameter = "IdentityTagParam",
    return_value = "Option<String>"
)]
fn tag_for_identity(ctx: &ReceiveContext, host: &Host<State>) -> ReceiveResult<Option<String>> {
    let param: IdentityTagParam = ctx.parameter_cursor().get()?;
    Ok(host.state().identity_to_tag.get(&param.identity_id_hash).map(|tag| (*tag).clone()))
}

#[derive(Serialize, SchemaType)]
pub struct RotateAttestorParam {
    pub new_attestor_key: PublicKeyEd25519,
}

/// Rotate the identity-service attestor key. Restricted to the contract owner.
#[receive(
    contract = "nairatag_resolver",
    name = "rotate_attestor",
    parameter = "RotateAttestorParam",
    error = "ContractError",
    mutable
)]
fn rotate_attestor(ctx: &ReceiveContext, host: &mut Host<State>) -> Result<(), ContractError> {
    ensure!(ctx.sender().matches_account(&ctx.owner()), ContractError::Unauthorized);
    let param: RotateAttestorParam = ctx.parameter_cursor().get().map_err(|_| ContractError::InvalidPermit)?;
    host.state_mut().attestor_key = param.new_attestor_key;
    Ok(())
}
