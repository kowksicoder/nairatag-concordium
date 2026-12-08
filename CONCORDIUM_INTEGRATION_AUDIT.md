# NairaTag Concordium Integration Audit

**Purpose:** Phase 0 read-only audit for the Concordium Trusted Agents Hackathon  
**Existing product UI:** Reuse the current NairaTag frontend; do not build a second frontend.  
**Chain boundary:** Concordium is a separate chain and integration. Existing Arc/Celo/BNB deployments and chain assumptions are not Concordium deployments.

## Executive summary

The current `MrBloomguy/nairatag-celo` checkout contains useful NairaTag product and agent infrastructure, but the inspected code has no Concordium SDK, CIS-8004/CIS-8 integration, Concordium identity flow, Concordium Agent Registry client, or Concordium testnet configuration. Existing chain transactions and registries are Celo/EVM-specific.

Reuse should happen at the product/service boundary: NairaTag tags, agent profiles, capability discovery, Agent Card data, and existing UI. Concordium chain access, human verification, agent registration, external-key binding, badge verification, and CCD payments require Concordium-specific adapters and authoritative configuration. Solidity contracts from EVM networks cannot be deployed unchanged as native Concordium contracts; Concordium contracts run as WebAssembly modules, generally authored in Rust.

This report is based on source inspection only. No code was changed in either existing repository, no tests were run, no contracts were deployed, and no live chain operation was independently verified during this audit.

## Repository state and scope

- Inspected local checkout: `C:\Users\olusegun\.gemini\antigravity-ide\scratch\nairatag-celo`.
- Its Git remote is `MrBloomguy/nairatag-celo`.
- That checkout has unrelated existing uncommitted changes. It was left untouched.
- Also searched `nairatag-network`; no Concordium integration implementation was found there either. That checkout also has unrelated uncommitted changes and was left untouched.
- The separate integration workspace is `concordium.nairatag.ng`; this report is its first artifact. It is not a frontend.

## Findings by component

| Area | Observed in existing project | Concordium status |
| --- | --- | --- |
| User interface | React 19/Vite application in the existing project | Reuse the existing UI. Add a chain-specific Concordium experience within it; do not create a new frontend. |
| NairaTag identity | Tag and agent profile lifecycle is implemented in `src/services/agentLifecycleService.js`; records use `src/services/agentIdentityStore.js`. | Reusable product identity/profile concepts. A NairaTag record is not itself a Concordium account or registry registration. |
| Agent discovery | `src/services/agentDiscovery.js` resolves names, aliases, capabilities, and verification filters. | Reuse the discovery logic and add a Concordium verification provider/status field. |
| Agent Card / ERC-8004 | `src/services/erc8004Service.js` builds EVM/ERC-8004 registration metadata and performs Celo-specific registry calls. | Reuse the Agent Card content model where compatible. Adapt registration and proof flows to the Concordium Agent Registry/CIS-8004. Existing Celo registration is not evidence of Concordium registration. |
| Human verification | `src/services/selfAgentIdService.js` calls Self Agent ID and uses Celo chain configuration. | Not Concordium ID or Verify and Access. Build a distinct Concordium flow; do not relabel Self verification as Concordium verification. |
| Wallet and authority | `src/services/altanaWalletService.js` provisions EVM smart wallets/session policies for Celo. Lifecycle authorization gates live in `agentLifecycleService.js`. | Reuse policy concepts only. Concordium account/key handling, transaction signing, and sponsored transactions need a Concordium-specific adapter. Identity or a badge must not grant unrestricted authority. |
| x402 / payments | `src/services/selfX402Service.js`, `bookingPaymentService.js`, and `unifiedPaymentEngine.js` use Celo/EVM network identifiers and assets. The readiness document describes some payment settlement paths as simulated/test-only. | No Concordium x402 settlement was found. Treat current Celo simulations as non-Concordium and do not present them as live Concordium payments. Implement and verify a real Concordium testnet payment before claiming it. |
| Activity/accountability | Agent lifecycle, payment receipt, and activity concepts exist across the service layer. | Reuse event/receipt concepts; define a durable Concordium activity record bound to the Concordium agent identity and transaction evidence. |
| Database | Existing stores contain Supabase REST adapters, including `nairatag_agent_identities`, but also browser `localStorage`, local JSON files, and memory fallback. | Supabase may be shared for NairaTag profile linkage after verifying schema, RLS, and tenant boundaries. Concordium-specific identity/proof records should not copy sensitive identity data. Do not use browser/local-file persistence as the canonical Concordium store. |
| Concordium SDK/config | No `@concordium` dependency, Concordium config, testnet transaction service, or Concordium implementation markers were found in the source search. | Must be added as a separate integration layer. |

## Reuse boundary

### Reuse directly or with small provider-neutral changes

- Existing NairaTag frontend and profile presentation.
- NairaTag tag/profile data model (without conflating it with a chain account).
- Agent discovery by tag, alias, and capability.
- Agent Card fields that are chain-neutral, such as name, description, service endpoints, and capabilities.
- Existing approval/permission concepts as product requirements, not as Concordium signing implementations.
- Shared Supabase project only for compatible application metadata after reviewing its current schema and access policies.

### Implement specifically for Concordium

- Concordium Web SDK setup, network config, wallet/account connection, and transaction status.
- Concordium ID / Verify and Access proof flow if selected for the demo.
- Concordium Agent Registry registration and retrieval on testnet.
- CIS-8 link between the Concordium account and the existing external EVM agent identity, if needed by the chosen registration path.
- Verified by Concordium badge retrieval and independent verification, including Agent Card integrity checks.
- Concordium x402 payment flow and/or sponsored transaction flow if included in the demo.
- Durable activity records that reference Concordium testnet transaction and agent IDs.

## Recommended delivery order

1. **Confirm integration surface:** inspect current frontend routes/components, Supabase schema/RLS, and the exact public Agent Card URL; choose the existing UI surface to host Concordium status and actions.
2. **Establish Concordium testnet baseline:** wallet/account, SDK, testnet access, faucet, official Agent Registry configuration, and explorer links. Record sources for all contract addresses/configuration; do not guess.
3. **Register one NairaTag agent:** publish an Agent Card, register the Concordium identity, and link its external EVM identity using the supported CIS-8 flow where appropriate.
4. **Verify trust:** retrieve the registry entry, verify the badge and Agent Card integrity, and display the actual Concordium state in the existing UI.
5. **Add human accountability:** implement the selected Concordium ID / Verify and Access proof path without storing identity documents or unnecessary personal data.
6. **Add one real economic flow:** prioritize a testnet x402 payment or sponsored transaction only after registry and badge verification work end to end. Record the resulting chain evidence.
7. **Prepare submission:** regression/build verification, explorer links, credible mainnet path, and a public demo video capped at three minutes.

The hackathon brief requires a working Concordium testnet project with meaningful use of at least one Concordium component. Judging emphasizes depth, end-to-end functionality, usefulness, and a credible production path. The strongest focused submission should demonstrate a complete accountable-agent flow rather than claim every optional component.

## Acceptance criteria for the first technical milestone

- Existing UI remains the only frontend.
- A Concordium testnet account and official testnet registry configuration are confirmed from Concordium sources.
- One NairaTag agent is represented in Concordium's registry with a publicly retrievable Agent Card.
- The chain's returned registration can be independently checked through Concordium tooling/explorer.
- External EVM identity linkage is clearly represented as a cross-chain key binding, not as an EVM contract deployed on Concordium.
- Any badge is displayed only after server/client verification succeeds; failure states do not imply verification.
- No personal identity documents, private keys, seed phrases, or signing secrets are persisted in Supabase or browser storage.

## Official technical references

- [Concordium smart contracts and WebAssembly modules](https://docs.concordium.com/en/mainnet/learn/smart-contracts/contract-module.html)
- [Concordium Rust smart contract development](https://docs.concordium.com/en/mainnet/learn/smart-contracts/develop-contracts.html)
- [Concordium protocol overview, identity, CIS-8004, and CIS-8](https://docs.concordium.com/en/mainnet/learn/concordium-protocol.html)
- [Concordium smart contract tool setup](https://docs.concordium.com/en/mainnet/how-to/smart-contracts/build-contract.html)

## Concordium Agent Registry network baseline

Read-only `contract_info` query to Concordium's hosted Agent Registry MCP (`https://agent-registry-mcp.concordium.com/mcp`) returned the following for `network=testnet`:

| Registry | Contract index.subindex | Module reference |
| --- | --- | --- |
| CIS-8004 Agent Registry | `12802.0` | `0e57473715d1c2a364fa626b8783688db32b7fac9d0e2fc97043da91e1a7d3eb` |
| CIS-8 External Key Registry | `12801.0` | `3236c12fade1b559935906df2e0e43a372234eac5d40599d6e6cb12cdd6b9afd` |

The MCP reports Concordium TestNet and `https://testnet.ccdscan.io` as its explorer base. Concordium's official docs list different mainnet indices (`10082.0` and `10081.0`), so configuration must be explicitly testnet-scoped during this hackathon. This query only read public deployment metadata; it did not sign or submit a transaction.

## Remaining blockers / next implementation step

- Publish an Agent Card at a stable public URL and preserve the exact bytes whose SHA-256 will be anchored on-chain. The local Supabase schema and storage policies must be checked before choosing a storage path.
- Apply `nairatag-celo/supabase/migrations/20261123_concordium_agent_cards.sql` and configure the Vercel server-only Supabase URL/service key before using durable card publication. The migration has RLS enabled and grants no direct browser access.
- After first registration, use the minted token ID to build the final Agent Card, publish and verify its new exact bytes, then call `setAgentURI` to anchor the token address and final card hash.
- Confirm whether the current production database schema can hold chain-specific linkage and public verification metadata safely. Existing store fallbacks to localStorage and JSON files are unsuitable as the canonical source for this integration.
- Keep the first end-to-end demo focused: existing NairaTag profile → Concordium Agent Registry → verified badge check → independent discovery. Add Concordium ID proof and payments after this path works.

## Step 2 implementation update: Testnet badge lookup in the existing UI

Added a read-only Concordium Agent Registry adapter at `nairatag-celo/src/services/concordiumAgentRegistry.js` and mounted its profile panel at `nairatag-celo/src/components/ConcordiumAgentIdentityPanel.jsx` in the existing Agents profile modal (`src/App.jsx`). This reuses the current frontend and does not create a second app.

The lookup calls Concordium's public `/v1/check-badge/{badge}` endpoint with `network=testnet`. It labels a badge verified only when the response identifies Concordium Testnet, finds an on-chain agent, reports active status, and confirms the Agent Card hash matches the on-chain anchor. A read-only live check of Concordium's documented example badge confirmed the service reports the actual network and marks a mainnet badge as mainnet even when `network=testnet` is requested; this implementation therefore rejects that case instead of treating it as a Testnet badge. The panel also states that registry badge verification is distinct from Concordium ID human-proof verification.

The entered badge and lookup result are held only in React component state for the open profile; they are not persisted to localStorage, a local file, or Supabase. No testnet registration or wallet transaction has been added yet. The next implementation slice is a Concordium wallet connector plus a user-approved CIS-8004 registration flow, then CIS-8 external EVM key binding and durable profile linkage through the shared database after its schema and access rules are confirmed.

No build or test command was run for this UI slice. Existing uncommitted changes in `nairatag-celo` were preserved.

## Step 3 implementation update: Concordium Browser Wallet connection

Added `@concordium/wallet-connectors` and its required `@concordium/web-sdk` peer dependency, plus `nairatag-celo/src/services/concordiumWallet.js`. The existing Agent profile panel now offers an explicit Browser Wallet connection and checks the full selected genesis hash against Concordium Testnet (`4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796`). Mainnet or unrecognized networks are rejected before an account is returned for follow-on operations. Account and connector state remain in React memory for the open profile; the integration does not write to browser storage or Supabase.

This slice only connects and identifies a Testnet account. It does not create or submit a transaction. The next step is Agent Card publication and a CIS-8004 registration preview that opens the wallet only after the user chooses to register. The schema/RLS check is still required before durable profile linkage is added.

## Step 4 implementation update: canonical Agent Card draft and byte check

Added a read-only call to Concordium's `build_agent_card` MCP tool from the existing profile panel. Once a Testnet wallet is connected and the user supplies a stable public HTTPS card URL, the tool prepares the Testnet Agent Card, returns its SHA-256 metadata hash, and displays the exact JSON for copying. The panel can fetch the hosted file and compare its raw-byte SHA-256 with the proposed on-chain hash. Card preview and hash-check state stay in memory; there is no browser/local file/database persistence and no transaction is submitted.

The card URL still needs a durable public hosting path. Repository inspection found no migration for the existing `nairatag_agent_identities` table and no confirmed Concordium card bucket, so the code does not assume its schema or write to it. A non-mutating live MCP call confirmed the exact `build_agent_card` response format. A registration builder response was inspected read-only, but the UI does not submit or offer a registration transaction: CIS-8 ownership binding and a durable card host must be in place first. No transaction was signed or sent.

## Step 5 implementation update: Celo-to-Concordium CIS-8 ownership binding

The existing profile panel now receives the signed-in EVM account, the selected profile's owner address, and its existing wallet provider from `src/App.jsx`. It enables CIS-8 linking only when those owner addresses match. The flow checks that provider is on Celo Mainnet (`eip155:42220`), requests a one-time EIP-191 message signature to recover the public key, obtains the official Concordium Testnet canonical bytes, and asks for a second EIP-191 signature over those bytes. Both signatures are verified locally against the profile owner's EVM address before a CIS-8 payload is accepted.

The panel then shows the Testnet CIS-8 contract/entrypoint, CCD energy estimate, Celo key, and Concordium account. A separate click opens Concordium Wallet for transaction approval; the code does not auto-submit. Afterward, the user can query `owner_of_key` and the UI requires the active Testnet binding to belong to the connected Concordium account before it enables Agent Card preparation. No EVM private key, signature state, or wallet address is persisted to local/browser storage or Supabase. No transaction has been signed or sent, and no build/tests were run.

## Step 6 implementation update: CIS-8004 registration preview and wallet approval

Corrected the registration's CIS-8 external reference to the documented on-chain shape: the Testnet CIS-8 contract address plus namespace, key type, and proved public key. The Agent Card's human-readable external identifier is the NairaTag handle. Before building a registration payload, the client rechecks the CIS-8 owner and queries the registry for an existing agent for that key to avoid minting a duplicate.

After the user publishes a card and confirms its raw-byte hash, the existing profile panel can prepare a CIS-8004 `register` preview for Testnet contract `12802.0`, showing the owner, entrypoint, energy estimate, card URL, and SHA-256. A separate explicit action opens Concordium Wallet for approval. After submission, the panel can query the agent by its CIS-8 reference and checks the returned owner, card URL, and hash when present. No transaction was signed or sent and no production data was written.

The app does not persist the card or draft in browser storage. At this point card hosting is still manual; the following step below adds the database-backed publisher and server-side authorization. A registered token needs a second card pass with the minted token ID, followed by publishing that final card and updating the on-chain URI/hash. No build or tests were run.

## Step 7 implementation update: durable, owner-authorized Agent Card publishing

Added `nairatag-celo/api/concordium-agent-card/[tag].js` and migration `nairatag-celo/supabase/migrations/20261123_concordium_agent_cards.sql`. Public GET serves the exact stored card string. Writes go through the Vercel API and require a Celo personal-signature bound to the tag, current card hash, URL, Concordium account, external public key, expected row version, and one-time nonce. Before storing, the API checks Celo Mainnet `ownerOf(tag)`, confirms the supplied secp256k1 key derives to that Celo owner, and checks Concordium Testnet `owner_of_key` resolves to the specified Concordium account. Database writes use a version precondition so stale/replayed publications cannot overwrite a newer card. The Supabase table is not directly readable or writable from browser roles.

The existing profile panel now builds a stable first-party card URL and publishes the canonical bytes to Supabase after a separate Celo metadata-signature prompt. It fetches the served bytes again and checks the exact SHA-256 before enabling CIS-8004 registration. No private keys or card drafts are stored in browser storage. Migration application, Vercel server-only environment setup, and deployment remain outstanding. No database write, wallet signature, on-chain transaction, build, or test was performed.

## Step 8 implementation update: live Testnet registration and on-chain URI anchoring

Live testnet registration for Agent #1470 confirmed on Concordium Testnet:
- **Token ID**: `1470`
- **Badge / Token Address**: `JyP9XUNvw8NAUcf2Twrh5`
- **Canonical Agent ID**: `ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:JyP9XUNvw8NAUcf2Twrh5`
- **Owner Account**: `4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk`
- **Status**: `Active` (Registered on 11/23/2026, 9:35:41 PM UTC)
- **Contract**: CIS-8004 Testnet `12802.0`

Live validation via `GET /v1/check-badge/JyP9XUNvw8NAUcf2Twrh5?network=testnet` confirmed the agent is active on-chain. Added `buildConcordiumSetAgentUri` and `submitConcordiumSetAgentUri` in `src/services/concordiumAgentRegistry.js` and wired an in-panel action in `src/components/ConcordiumAgentIdentityPanel.jsx` allowing the owner to anchor the Agent Card URL (`https://concordium.nairatag.ng/nairatag-agent-card.json`) and SHA-256 hash on-chain (`CIS-8004.setAgentURI`), completing the end-to-end verification cycle.

## Step 9 implementation update: CIS-8004 module schema embedding and canonical Agent Card deployment for #1472

Deployed canonical Agent Card to production:
- **Card URL**: \https://concordium.nairatag.ng/nairatag-agent-card.json\ (returns HTTP 200 OK)
- **Computed SHA-256**: \262a1b0b1eb7808a3b287f9ccc4f4d26d9e8738d68c127efa211267d76d4d1e2\
- **Target Agent ID**: \1472\ (\	oken_address\: \JyP9XWZtoBN28s8bCdkiy\)
- **Owner Account**: \4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk\

Embedded official Concordium CIS-8004 Module Schema (\CIS8004_MODULE_SCHEMA_BASE64\) inside \src/services/concordiumAgentRegistry.js\. This resolves the browser wallet parameter serialization requirement for \AccountTransactionType.Update\:
- \signAndSendTransaction\ now provides \	ypedParams\ containing both \parameterJson\ and \ModuleSchema\.
- Prevents parameter stripping and contract rejection (-2147483648) in Concordium Browser Wallet.

Live MCP check (\GET /v1/check-badge/JyP9XWZtoBN28s8bCdkiy?network=testnet\) confirmed:
- \adge_present\: true
- \	oken_address_matches\: true (\JyP9XWZtoBN28s8bCdkiy\)
- \owner_matches\: true
- \contracts_match\: true
- \erify_present\: true
- \extension_conformant\: true
- \erification_present\: true
- \erify_url_matches\: true
- \card_fetched\: true (status 200)

Final step: submit \setAgentURI\ from the connected owner account \4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk\ to anchor hash \262a1b0b1eb7808a3b287f9ccc4f4d26d9e8738d68c127efa211267d76d4d1e2\.

## Step 10 implementation update: Official Concordium Testnet Badge Verification Confirmed (adge_valid: true)

Live verification via Concordium MCP (\GET /v1/check-badge/JyP9XWZtoBN28s8bCdkiy?network=testnet\) reports:
- **Badge / Token Address**: \JyP9XWZtoBN28s8bCdkiy\
- **Agent ID**: \1472\
- **Owner Account**: \4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk\
- **On-chain Metadata Hash**: \262a1b0b1eb7808a3b287f9ccc4f4d26d9e8738d68c127efa211267d76d4d1e2\
- **Served Card SHA-256**: \262a1b0b1eb7808a3b287f9ccc4f4d26d9e8738d68c127efa211267d76d4d1e2\
- **HTTP Status**: \200\
- **\adge_valid\**: \	rue\
- **Issues**: \[]\ (zero issues)
- **All 13 conformance checks**: \	rue\

Agent #1472 is now officially verified on Concordium Testnet with canonical NairaTag Agent Card metadata and CIS-8004 conformance.
