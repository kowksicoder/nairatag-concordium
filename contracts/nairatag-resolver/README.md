# Concordium NairaTag Resolver

Concordium Testnet infrastructure for resolving a canonical NairaTag to a Concordium account. This is a native Rust/Wasm contract, separate from the EVM registry and from the CIS-8004 Agent Registry.

## Authorization model

1. The NairaTag identity service authenticates the existing tag owner and verifies the requested Concordium account link.
2. The service returns a short-lived Ed25519 attestation over the exact serialized `LinkPermit`.
3. The Concordium account in that permit submits `link_tag` and signs the transaction in Concordium Wallet.
4. The contract verifies the attestation, the submitting account, contract instance, Testnet domain, expiry, and one-time nonce before writing the mapping.
5. Later destination changes require a transaction from the linked Concordium controller.

The attestor is an explicit trust boundary: it must validate canonical NairaTag ownership server-side before signing. Its private key belongs in a managed server secret, never in this repository or frontend. The deployed contract owner can rotate the public key. The signed permit binds the tag, canonical identity hash, Concordium controller, contract instance, network, expiry, and nonce.

The `identity_id_hash` is a stable opaque account identifier. Do not use an email address or other personal data in contract state. A linked tag is unique per canonical identity. A tag’s resolver record remains reserved if its recipient is disabled.

## Contract behavior

- `link_tag`: attested first link; initial destination is the signing Concordium account.
- `set_address`: linked account changes or disables its Concordium payment destination.
- `resolve`: normalized tag to optional Concordium account.
- `get_record`: inspect owner/controller and destination state.
- `tag_for_identity`: reverse lookup by opaque canonical identity hash.
- `rotate_attestor`: contract-owner-only key rotation.

Unknown and disabled tags resolve to `None`. There is intentionally no fallback to an EVM owner address. Resolution does not require the tag to own a Concordium Agent ID; Agent Registry verification remains a separate property.

## Authenticated link-permit endpoint

The dedicated Vercel function at `app/api/concordium/link-permit.js` verifies a Privy access token, fetches the Privy user's linked wallets, and confirms that one of those wallets owns the requested canonical row in Supabase `user_claims`. It signs only the contract's `LinkPermit` schema bytes with an Ed25519 key, then records the issuance through the service-only audit RPC.

`supabase/migrations/202611240001_concordium_tag_link_permits.sql` has been applied to the shared `tagger` production Supabase project. The table and RPC were verified: RLS is enabled, anon/authenticated read and execute are denied, and `service_role` can insert and call the rate-limit RPC. Configure the server-only values from `app/.env.example`; keep the attestor private key out of every `VITE_*` variable.

The frontend now includes a tag-link card and wallet flow. It requests a permit, simulates `link_tag`, asks Concordium Wallet to review/sign, waits for finalization, and checks the resulting resolver value. This flow is not live or end-to-end verified until a resolver contract is deployed and the server-only configuration is set. The API intentionally does not broadcast or sign Concordium account transactions.

## Build artifacts and deployment

The contract has been compiled with `cargo-concordium` 5.0.0 for the Concordium `wasm32v1-none` target. The deployable module and module schema are in the workspace `artifacts/` directory; the app serves the same module schema from `app/public/concordium/nairatag_resolver.schema.bin` for read-only lookups.

The browser read adapter is `app/src/services/concordiumTagResolver.js`. It invokes `resolve` on Concordium Testnet using the public gRPC-Web node and refuses to fall back to an EVM resolver. Set `VITE_CONCORDIUM_RESOLVER_INDEX` and `VITE_CONCORDIUM_RESOLVER_SUBINDEX` only after the resolver is deployed. Until then, the adapter intentionally reports that the contract is not configured.

Build used `--skip-wasm-opt` to fit the available disk and has not been independently reproduced as a verifiable build. No contract has been deployed. Before deployment, verify the ownership attestor's canonical-account checks, key rotation/recovery procedure, and exact serialization/signing path for `LinkPermit`; then configure server-only secrets and deploy through a Concordium Testnet wallet/CLI with the account owner explicitly approving transactions.

Target network: Concordium Testnet (`ccd:4221332d34e1694168c2a0c0b3fd0f27`). This contract does not submit transactions automatically.
