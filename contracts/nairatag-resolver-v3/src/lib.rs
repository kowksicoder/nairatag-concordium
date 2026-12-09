#![no_std]

extern crate alloc;

use alloc::{
    string::{String, ToString},
    vec::Vec,
};
use concordium_std::*;

const LINK_DOMAIN: &str = "nairatag.concordium.tag-link.v3";
const TESTNET_ID: &str = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
const MAX_TAG_LENGTH: usize = 32;
const MIN_TAG_LENGTH: usize = 3;

#[derive(Serialize, SchemaType, Clone, Copy, PartialEq, Eq)]
pub enum TagKind {
    Human,
    Agent,
}

#[derive(Serialize, SchemaType)]
pub struct InitParams {
    pub attestor_key: PublicKeyEd25519,
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq)]
pub struct TagRecord {
    pub controller: AccountAddress,
    pub recipient: Option<AccountAddress>,
    pub kind: TagKind,
    pub pending_controller: Option<AccountAddress>,
    pub linked_at: Timestamp,
}

#[derive(Serialize, SchemaType)]
pub struct LinkPermit {
    pub domain: String,
    pub network: String,
    pub contract: ContractAddress,
    pub tag: String,
    pub controller: AccountAddress,
    /// The service's account binding is signed but not stored on-chain.
    pub identity_id_hash: [u8; 32],
    pub kind: TagKind,
    pub nonce: [u8; 32],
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
    pub recipient: Option<AccountAddress>,
}

#[derive(Serialize, SchemaType)]
pub struct ProposeAgentTransferParams {
    pub tag: String,
    pub new_controller: AccountAddress,
}

#[derive(Serialize, SchemaType)]
pub struct TagParam {
    pub tag: String,
}

#[derive(Serialize, SchemaType)]
pub struct RotateAttestorParam {
    pub new_attestor_key: PublicKeyEd25519,
}

#[derive(Serialize, SchemaType)]
pub struct OwnerParam {
    pub account: AccountAddress,
}

#[derive(Serialize, SchemaType, Clone)]
pub struct TagLinkedEvent {
    pub tag: String,
    pub controller: AccountAddress,
    pub kind: TagKind,
}

#[derive(Serialize, SchemaType, Clone)]
pub struct ResolverEvent {
    pub tag: String,
    pub controller: AccountAddress,
    pub recipient: Option<AccountAddress>,
    pub kind: TagKind,
}

#[derive(Serialize, SchemaType, Clone)]
pub struct AgentTransferEvent {
    pub tag: String,
    pub previous_controller: AccountAddress,
    pub new_controller: AccountAddress,
}

#[derive(Serialize, SchemaType, Clone)]
pub struct AttestorRotatedEvent {
    pub previous_key: PublicKeyEd25519,
    pub new_key: PublicKeyEd25519,
}

#[derive(Serialize, Reject, SchemaType)]
pub enum ContractError {
    InvalidTag,
    InvalidPermit,
    ExpiredPermit,
    InvalidSignature,
    NonceAlreadyUsed,
    TagAlreadyLinked,
    HumanTagAlreadyLinked,
    TagNotLinked,
    WrongTagKind,
    TransferAlreadyPending,
    NoPendingTransfer,
    InvalidRecipient,
    InvalidAttestorKey,
    Unauthorized,
    LogError,
}

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct State<S: HasStateApi = StateApi> {
    records: StateMap<String, TagRecord, S>,
    primary_human_by_account: StateMap<AccountAddress, String, S>,
    agent_tags_by_account: StateMap<AccountAddress, Vec<String>, S>,
    used_nonces: StateMap<[u8; 32], bool, S>,
    attestor_key: PublicKeyEd25519,
}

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

fn validate_new_tag(
    tag_exists: bool,
    kind: TagKind,
    primary_human_exists: bool,
) -> Result<(), ContractError> {
    ensure!(!tag_exists, ContractError::TagAlreadyLinked);
    ensure!(
        kind != TagKind::Human || !primary_human_exists,
        ContractError::HumanTagAlreadyLinked
    );
    Ok(())
}

fn add_agent_tag(tags: &mut Vec<String>, tag: String) {
    if !tags.iter().any(|existing| existing == &tag) {
        tags.push(tag);
    }
}

fn remove_agent_tag(tags: &mut Vec<String>, tag: &str) {
    if let Some(position) = tags.iter().position(|existing| existing == tag) {
        tags.swap_remove(position);
    }
}

fn validate_attestor_key(key: PublicKeyEd25519) -> Result<(), ContractError> {
    ensure!(key.0 != [0u8; 32], ContractError::InvalidAttestorKey);
    Ok(())
}

#[init(contract = "nairatag_resolver_v3", parameter = "InitParams")]
fn init(ctx: &InitContext, state_builder: &mut StateBuilder) -> InitResult<State> {
    let params: InitParams = ctx.parameter_cursor().get()?;
    Ok(State {
        records: state_builder.new_map(),
        primary_human_by_account: state_builder.new_map(),
        agent_tags_by_account: state_builder.new_map(),
        used_nonces: state_builder.new_map(),
        attestor_key: params.attestor_key,
    })
}

#[receive(
    contract = "nairatag_resolver_v3",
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
    let params: LinkTagParams = ctx
        .parameter_cursor()
        .get()
        .map_err(|_| ContractError::InvalidPermit)?;
    let permit = params.permit;
    let tag = normalize_tag(&permit.tag)?;

    ensure!(
        permit.domain == LINK_DOMAIN.to_string(),
        ContractError::InvalidPermit
    );
    ensure!(
        permit.network == TESTNET_ID.to_string(),
        ContractError::InvalidPermit
    );
    ensure!(
        permit.contract == ctx.self_address(),
        ContractError::InvalidPermit
    );
    ensure!(permit.tag == tag, ContractError::InvalidPermit);
    ensure!(
        ctx.sender().matches_account(&permit.controller),
        ContractError::Unauthorized
    );
    ensure!(
        permit.expires_at.millis > ctx.metadata().slot_time().millis,
        ContractError::ExpiredPermit
    );
    ensure!(
        permit.identity_id_hash != [0u8; 32],
        ContractError::InvalidPermit
    );
    ensure!(permit.nonce != [0u8; 32], ContractError::InvalidPermit);
    validate_new_tag(
        host.state().records.get(&tag).is_some(),
        permit.kind,
        host.state()
            .primary_human_by_account
            .get(&permit.controller)
            .is_some(),
    )?;
    ensure!(
        host.state().used_nonces.get(&permit.nonce).is_none(),
        ContractError::NonceAlreadyUsed
    );

    let permit_bytes = to_bytes(&permit);
    ensure!(
        crypto.verify_ed25519_signature(host.state().attestor_key, params.signature, &permit_bytes),
        ContractError::InvalidSignature
    );

    let timestamp = ctx.metadata().slot_time();
    let record = TagRecord {
        controller: permit.controller,
        recipient: Some(permit.controller),
        kind: permit.kind,
        pending_controller: None,
        linked_at: timestamp,
    };
    let _ = host.state_mut().records.insert(tag.clone(), record);
    match permit.kind {
        TagKind::Human => {
            let _ = host
                .state_mut()
                .primary_human_by_account
                .insert(permit.controller, tag.clone());
        }
        TagKind::Agent => {
            let mut tags = host
                .state()
                .agent_tags_by_account
                .get(&permit.controller)
                .map(|current| (*current).clone())
                .unwrap_or_default();
            add_agent_tag(&mut tags, tag.clone());
            let _ = host
                .state_mut()
                .agent_tags_by_account
                .insert(permit.controller, tags);
        }
    }
    let _ = host.state_mut().used_nonces.insert(permit.nonce, true);
    logger
        .log(&TagLinkedEvent {
            tag,
            controller: permit.controller,
            kind: permit.kind,
        })
        .map_err(|_| ContractError::LogError)?;
    Ok(())
}

#[receive(
    contract = "nairatag_resolver_v3",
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
    let params: SetAddressParams = ctx
        .parameter_cursor()
        .get()
        .map_err(|_| ContractError::InvalidTag)?;
    let tag = normalize_tag(&params.tag)?;
    let mut record = host
        .state_mut()
        .records
        .get_mut(&tag)
        .ok_or(ContractError::TagNotLinked)?;
    ensure!(
        ctx.sender().matches_account(&record.controller),
        ContractError::Unauthorized
    );
    ensure!(
        record.pending_controller.is_none(),
        ContractError::TransferAlreadyPending
    );
    record.recipient = params.recipient;
    logger
        .log(&ResolverEvent {
            tag,
            controller: record.controller,
            recipient: record.recipient,
            kind: record.kind,
        })
        .map_err(|_| ContractError::LogError)?;
    Ok(())
}

#[receive(
    contract = "nairatag_resolver_v3",
    name = "propose_agent_transfer",
    parameter = "ProposeAgentTransferParams",
    error = "ContractError",
    mutable,
    enable_logger
)]
fn propose_agent_transfer(
    ctx: &ReceiveContext,
    host: &mut Host<State>,
    logger: &mut Logger,
) -> Result<(), ContractError> {
    let params: ProposeAgentTransferParams = ctx
        .parameter_cursor()
        .get()
        .map_err(|_| ContractError::InvalidTag)?;
    let tag = normalize_tag(&params.tag)?;
    let mut record = host
        .state_mut()
        .records
        .get_mut(&tag)
        .ok_or(ContractError::TagNotLinked)?;
    ensure!(record.kind == TagKind::Agent, ContractError::WrongTagKind);
    ensure!(
        ctx.sender().matches_account(&record.controller),
        ContractError::Unauthorized
    );
    ensure!(
        params.new_controller != record.controller,
        ContractError::InvalidRecipient
    );
    ensure!(
        record.pending_controller.is_none(),
        ContractError::TransferAlreadyPending
    );

    record.pending_controller = Some(params.new_controller);
    // The current controller remains authoritative until transfer acceptance.
    // Keeping the destination lets cancellation preserve the existing resolver record.
    logger
        .log(&AgentTransferEvent {
            tag,
            previous_controller: record.controller,
            new_controller: params.new_controller,
        })
        .map_err(|_| ContractError::LogError)?;
    Ok(())
}

#[receive(
    contract = "nairatag_resolver_v3",
    name = "accept_agent_transfer",
    parameter = "TagParam",
    error = "ContractError",
    mutable,
    enable_logger
)]
fn accept_agent_transfer(
    ctx: &ReceiveContext,
    host: &mut Host<State>,
    logger: &mut Logger,
) -> Result<(), ContractError> {
    let params: TagParam = ctx
        .parameter_cursor()
        .get()
        .map_err(|_| ContractError::InvalidTag)?;
    let tag = normalize_tag(&params.tag)?;
    let mut record = host
        .state()
        .records
        .get(&tag)
        .map(|value| (*value).clone())
        .ok_or(ContractError::TagNotLinked)?;
    ensure!(record.kind == TagKind::Agent, ContractError::WrongTagKind);
    let new_controller = record
        .pending_controller
        .ok_or(ContractError::NoPendingTransfer)?;
    ensure!(
        ctx.sender().matches_account(&new_controller),
        ContractError::Unauthorized
    );
    let previous_controller = record.controller;

    let mut previous_tags = host
        .state()
        .agent_tags_by_account
        .get(&previous_controller)
        .map(|current| (*current).clone())
        .unwrap_or_default();
    remove_agent_tag(&mut previous_tags, &tag);
    let _ = host
        .state_mut()
        .agent_tags_by_account
        .insert(previous_controller, previous_tags);

    let mut next_tags = host
        .state()
        .agent_tags_by_account
        .get(&new_controller)
        .map(|current| (*current).clone())
        .unwrap_or_default();
    add_agent_tag(&mut next_tags, tag.clone());
    let _ = host
        .state_mut()
        .agent_tags_by_account
        .insert(new_controller, next_tags);

    record.controller = new_controller;
    record.pending_controller = None;
    record.recipient = None;
    let _ = host.state_mut().records.insert(tag.clone(), record);
    logger
        .log(&AgentTransferEvent {
            tag,
            previous_controller,
            new_controller,
        })
        .map_err(|_| ContractError::LogError)?;
    Ok(())
}

#[receive(
    contract = "nairatag_resolver_v3",
    name = "cancel_agent_transfer",
    parameter = "TagParam",
    error = "ContractError",
    mutable
)]
fn cancel_agent_transfer(
    ctx: &ReceiveContext,
    host: &mut Host<State>,
) -> Result<(), ContractError> {
    let params: TagParam = ctx
        .parameter_cursor()
        .get()
        .map_err(|_| ContractError::InvalidTag)?;
    let tag = normalize_tag(&params.tag)?;
    let mut record = host
        .state_mut()
        .records
        .get_mut(&tag)
        .ok_or(ContractError::TagNotLinked)?;
    ensure!(record.kind == TagKind::Agent, ContractError::WrongTagKind);
    ensure!(
        ctx.sender().matches_account(&record.controller),
        ContractError::Unauthorized
    );
    ensure!(
        record.pending_controller.is_some(),
        ContractError::NoPendingTransfer
    );
    record.pending_controller = None;
    Ok(())
}

#[receive(
    contract = "nairatag_resolver_v3",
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
    Ok(host
        .state()
        .records
        .get(&tag)
        .and_then(|record| record.recipient.clone()))
}

#[receive(
    contract = "nairatag_resolver_v3",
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
    Ok(host
        .state()
        .records
        .get(&tag)
        .map(|record| (*record).clone()))
}

#[receive(
    contract = "nairatag_resolver_v3",
    name = "primary_human_for_account",
    parameter = "OwnerParam",
    return_value = "Option<String>"
)]
fn primary_human_for_account(
    ctx: &ReceiveContext,
    host: &Host<State>,
) -> ReceiveResult<Option<String>> {
    let params: OwnerParam = ctx.parameter_cursor().get()?;
    Ok(host
        .state()
        .primary_human_by_account
        .get(&params.account)
        .map(|tag| (*tag).clone()))
}

#[receive(
    contract = "nairatag_resolver_v3",
    name = "agent_tags_for_account",
    parameter = "OwnerParam",
    return_value = "Vec<String>"
)]
fn agent_tags_for_account(ctx: &ReceiveContext, host: &Host<State>) -> ReceiveResult<Vec<String>> {
    let params: OwnerParam = ctx.parameter_cursor().get()?;
    Ok(host
        .state()
        .agent_tags_by_account
        .get(&params.account)
        .map(|tags| (*tags).clone())
        .unwrap_or_else(Vec::new))
}

#[receive(
    contract = "nairatag_resolver_v3",
    name = "rotate_attestor",
    parameter = "RotateAttestorParam",
    error = "ContractError",
    mutable,
    enable_logger
)]
fn rotate_attestor(
    ctx: &ReceiveContext,
    host: &mut Host<State>,
    logger: &mut Logger,
) -> Result<(), ContractError> {
    ensure!(
        ctx.sender().matches_account(&ctx.owner()),
        ContractError::Unauthorized
    );
    let params: RotateAttestorParam = ctx
        .parameter_cursor()
        .get()
        .map_err(|_| ContractError::InvalidPermit)?;
    validate_attestor_key(params.new_attestor_key)?;

    let previous_key = host.state().attestor_key;
    host.state_mut().attestor_key = params.new_attestor_key;
    logger
        .log(&AttestorRotatedEvent {
            previous_key,
            new_key: params.new_attestor_key,
        })
        .map_err(|_| ContractError::LogError)?;
    Ok(())
}

#[concordium_test]
fn human_tag_is_singleton_and_global_tag_names_are_unique() {
    claim!(validate_new_tag(false, TagKind::Human, false).is_ok());
    claim!(matches!(
        validate_new_tag(false, TagKind::Human, true),
        Err(ContractError::HumanTagAlreadyLinked)
    ));
    claim!(matches!(
        validate_new_tag(true, TagKind::Agent, false),
        Err(ContractError::TagAlreadyLinked)
    ));
}

#[concordium_test]
fn one_account_can_own_multiple_agent_tags_and_a_human_tag() {
    claim!(validate_new_tag(false, TagKind::Agent, true).is_ok());

    let mut tags = Vec::new();
    add_agent_tag(&mut tags, String::from("bloom"));
    add_agent_tag(&mut tags, String::from("food"));
    add_agent_tag(&mut tags, String::from("bloom"));

    claim_eq!(
        tags,
        alloc::vec![String::from("bloom"), String::from("food")]
    );
}

#[concordium_test]
fn agent_transfer_moves_only_the_selected_agent_tag() {
    let mut previous_owner = alloc::vec![
        String::from("bloom"),
        String::from("food"),
        String::from("travel"),
    ];
    let mut next_owner = alloc::vec![String::from("market")];

    remove_agent_tag(&mut previous_owner, "food");
    add_agent_tag(&mut next_owner, String::from("food"));

    claim_eq!(
        previous_owner,
        alloc::vec![String::from("bloom"), String::from("travel")]
    );
    claim_eq!(
        next_owner,
        alloc::vec![String::from("market"), String::from("food")]
    );
}

#[concordium_test]
fn zero_attestor_key_is_rejected() {
    claim!(matches!(
        validate_attestor_key(PublicKeyEd25519([0u8; 32])),
        Err(ContractError::InvalidAttestorKey)
    ));
    claim!(validate_attestor_key(PublicKeyEd25519([1u8; 32])).is_ok());
}
