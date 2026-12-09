# NairaTag Concordium workspace

This repository holds Concordium-specific artifacts and tooling. It is intentionally separate from the Celo, Arc, and BNB codebases. It contains no EVM contracts or EVM transaction assumptions.

The dedicated Vercel project is `nairatag-concordium`, and its project root must remain `app/`. Deploy this Concordium app only from that project.

## Current Testnet agent

- Native CIS-8004 agent: `#1470`
- Badge: `JyP9XUNvw8NAUcf2Twrh5`
- Owner: `4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk`
- Registry: CIS-8004 `12802.0`
- Planned operation: set its Agent Card URL and integrity hash
- Network: Concordium Testnet

Agent `#1472` is a separate existing native registration. This workspace does not create another agent and does not add a CIS-8/EVM link.

## Prepare the card and CLI parameter

Requires Node.js 18 or newer. The script calls Concordium's public, keyless Agent Registry MCP builder, confirms the existing on-chain owner and active status, verifies the card SHA-256 bytes, then writes:

- `public/agents/1470.json`
- `artifacts/1470/setAgentURI.json`
- `artifacts/1470/setAgentURI-parameter.bin`

Run:

```powershell
node scripts/prepare-native-agent-1470.mjs
```

The card must first be published at `https://concordium.nairatag.ng/agents/1470.json` and checked for an exact SHA-256 match. The card is served by the dedicated Concordium Vercel deployment. Never deploy it through or link it to the Celo, Arc, or BNB Vercel projects.

## Submit manually after publishing and reviewing

The transaction is **not** submitted by the preparation script. Once the card is publicly hosted and verified, and the Concordium Testnet account keys have been imported into `concordium-client` locally, review the transaction details and run:

```powershell
concordium-client contract update 12802 `
  --entrypoint setAgentURI `
  --parameter-binary artifacts/1470/setAgentURI-parameter.bin `
  --sender 4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk `
  --energy 30000 `
  --grpc-ip grpc.testnet.concordium.com `
  --grpc-port 20000 `
  --secure
```

The Concordium client handles local signing and presents its transaction confirmation. Never put a seed phrase, account export, or signing key in this repository.
# Concordium Testnet tag claims, payments, and sponsorship

On Concordium, a new NairaTag claim connects an existing non-custodial Concordium Testnet account. The account owner reviews and signs a sponsored resolver transaction, then a sponsored CIS-8004 registration. The owner completes a Concordium ID proof that they are at least 18; the server stores the proof hash and result, not personal identity attributes. Until both registry registration and ID proof are complete, the tag cannot send or receive swaps. A tag claim does not create a Concordium account: the user needs an existing Concordium identity/account and its wallet keys. The claim flow does not use browser storage for account or claim records.

The active V3 claim path reserves tags against the shared NairaTag namespace, enforces one human tag per Concordium account while allowing multiple agent tags, and makes the Concordium claim visible to the canonical `https://nairatag.ng/api/claims` resolver and availability API. It also prevents the Celo resolver from treating a Concordium Base58 account as an EVM payment address.

Apply the Concordium claim migrations, `app/supabase/migrations/20261124_concordium_sponsor_limits.sql`, and `supabase/migrations/202612090001_concordium_identity_verification.sql` to the canonical Supabase project before enabling claims, identity checks, or sponsorship. The Concordium Vercel project needs server-only `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `CONCORDIUM_RESOLVER_V3_INDEX`, `CONCORDIUM_RESOLVER_V3_SUBINDEX`, `CONCORDIUM_RESOLVER_V3_ATTESTOR_PRIVATE_KEY_PEM`, and `CONCORDIUM_RESOLVER_V3_ATTESTOR_PUBLIC_KEY`. The attestor public key must match the deployed resolver contract. Do not expose the private key through a `VITE_` variable.

The local-only setup page `/resolver-deploy.html` deploys and initializes the V3 module on Testnet. The contract owner can rotate the V3 attestor with the `rotate_attestor` entrypoint. A new V3 instance starts empty; tags from another contract are not migrated automatically.

New Concordium tag claims and tag-to-tag sends use protocol-level sponsored transactions. For a claim, the server verifies the resolver attestor permit and its active Supabase reservation, simulates the exact resolver call, then signs only the sponsor portion. The connected Concordium wallet still shows the claim details and asks the account owner to approve and sign once; the sponsor pays the network fee.

Every claimed tag is registered in the Concordium Testnet CIS-8004 Agent Registry and receives a public Agent Card with a tag-payment skill. The tag owner proves an 18+ attribute with Concordium ID. Swaps, task participation, and A2A settlement require active registration and verified owner proofs; their server-side actions fail closed. App-mediated CCD and NTAG payments also check both tags before opening Concordium Wallet for review. Direct transactions created outside this app are not gated by it.

The Concordium `/swap` screen supports CCD and the verified NTAG Testnet PLT `hh-NTAG` (6 decimals). USDT is available only after its verified Concordium Testnet PLT ID is configured in both `VITE_CONCORDIUM_USDT_PLT_TOKEN_ID` and server-only `CONCORDIUM_USDT_PLT_TOKEN_ID`. Do not use an unverified token ID or label another asset as USDT.

The sponsor endpoint prepares and sponsor-signs supported transactions; the connected wallet still presents the transaction and asks its owner to sign. The app never submits a transaction without that wallet approval. Configure `CONCORDIUM_SPONSOR_WALLET_JSON` as a sensitive, server-only Vercel environment variable containing the funded Concordium Testnet sponsor wallet export. Never add that export to a `VITE_` variable or commit it.

Before enabling sponsorship, apply `app/supabase/migrations/20261124_concordium_sponsor_limits.sql` and `supabase/migrations/202611240002_concordium_native_tag_claims.sql` to the canonical Supabase database. The server uses the service-role key to reserve a durable rate-limit slot before signing each sponsorship and verifies claim authorization against the active claim reservation. Configure the existing server-side Supabase URL and service key in this Concordium Vercel project. The endpoint fails closed if sponsor credentials, the rate-limit function, or claim reservation storage are missing.

Sponsored CCD and NTAG tag-to-tag transfers are implemented. NTAG is live on Testnet, has a 2,000,000 token supply, and is mintable. Sponsored NTAG reward mint endpoints are paused because their previous server flow submitted transactions without owner review and signing. Resume rewards only after an owner-reviewed signing flow is implemented.

The Concordium Chat page uses the server-only OpenAI API via `OPENAI_API_KEY` (optional model override: `CONCORDIUM_OPENAI_MODEL`). It has a small allowlist of tools for live Testnet balance reads, Concordium ID/Registry status, session-only receipts, and claim/swap/task review widgets. Claim and swap widgets reuse the existing wallet flows; the model cannot sign or submit a transaction. Recent messages and the current NairaTag context are sent to OpenAI; the connected wallet address is used server-side for a balance lookup but is not included in the model prompt. Receipts stay in page memory and are shared with OpenAI only as a short result when the user asks to show them. Do not enter seed phrases, private keys, wallet exports, or identity documents. The endpoint applies a per-instance request limit; configure a persistent edge rate limit before relying on it for high-volume production traffic.

The A2A step validates the sender and recipient agents, but the sender must still review and sign the sponsored transfer in Concordium Wallet. Protocol-Level Locks are not live on Testnet yet, so this is not autonomous conditional escrow.

## Concordium ID-gated task participation

The Concordium Tasks screen reads the shared NairaTag task catalog. Starting a task or submitting a deliverable requires an active CIS-8004 registration and the account's Concordium ID proof (18+). The backend verifies each task action against a one-use challenge signed by the connected Concordium Wallet, and stores progress in Supabase; task progress is only returned after a signed wallet request. This is an off-chain participation record: it does not create an escrow, pay a reward, or submit a chain transaction.

The ID gate follows Concordium's [Web3 ID proof flow](https://docs.concordium.com/en/mainnet/how-to/web3-id/create-proofs.html): a backend-issued challenge and statement are presented to the wallet, and the backend verifies the resulting presentation with Concordium's Testnet verifier. The task-action signature follows Concordium's [sponsored transaction signing model](https://docs.concordium.com/en/mainnet/tutorials/sponsoredTransactions/index.html), but task actions themselves are not sponsored transactions. Apply `app/supabase/migrations/202612090003_concordium_task_participation.sql` before enabling participation. If the shared task catalog is unavailable, the UI fails closed and does not accept task actions.
