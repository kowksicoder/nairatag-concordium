# NTAG Rewards Layer — Architecture Plan

**Status:** Sponsored mint and server-verified ID proof paths are implemented locally. Database migrations, live PLT verification, signer configuration, and deployment are still required.  
**Target:** Concordium Testnet, isolated from Celo/Arc runtime behavior.

## Product scope from the approved prompt

- One real transferable Concordium PLT: token ID `hh-NTAG`, six decimals.
- One rewards ledger for people and agents; no second spendable points currency.
- Reward qualification comes from trusted server-side activity, never a browser claim or agent self-report.
- Chain balances and mint/transfer outcomes come from Concordium; the database is the auditable reward/event ledger.
- No historical points conversion without a separate policy.
- Automated issuance after eligibility validation; one project-controlled governance account signs mint operations server-side.
- Testnet integration only. The issued `hh-NTAG` PLT was verified on-chain as mintable, unpaused, and allow-list restricted; sponsored minting still requires the database migration and server-side signers.

## Current repository findings

### Concordium frontend (`app/`)

- The Concordium deployment is a Vite React application with a dedicated `IS_CONCORDIUM_SITE` path in `src/App.jsx`.
- The Rewards navigation currently shows an unavailable/disabled Concordium state; the general `src/RewardsPage.jsx` imports `src/services/celoRewards.js`, displays Protocol Points, and describes Celo-specific payment rewards.
- `src/services/agentPointsService.js` is not a valid NTAG source: it seeds synthetic agent point balances and persists to `localStorage`, files, and memory. It must not be reused as the Concordium ledger or balance authority.
- The frontend has Concordium wallet/registry services, but no PLT adapter or token configuration was found in the inspected file list.
- `app/vercel.json` proxies general `/api/*` calls to `https://nairatag.ng/api/*` and routes Concordium claim, reward mint, and ID proof endpoints to this deployment's local API functions.
- The app has two migrations, for bookings and Concordium Agent Cards. No NTAG reward schema exists here.

### Shared backend (`nairatag-network/`)

- The canonical backend contains existing Arc/Celo reward endpoints and Supabase migrations. Those implement an Arc points ledger and are chain-specific; they cannot serve as NTAG mint/balance truth.
- The checkout has numerous unrelated modified/deleted files. Keep those untouched. Any backend work must be narrowly isolated to new Concordium-specific files and migrations.
- The Concordium app's current `/api/*` proxy means a new production reward endpoint must either be added as a chain-isolated route in the canonical backend or be explicitly routed to a dedicated Concordium backend. Do not point NTAG operations at the existing Arc/Celo reward handler.

### Reward-event source map

| Category | Existing evidence found | Safe NTAG source status |
| --- | --- | --- |
| Daily streak | Existing streak UI submits a `daily_claim` to the Arc/Celo rewards service; its database ledger is Arc-specific. | No Concordium-qualified action source yet. Do not port the client claim as-is. |
| Meaningful agent usage | Chat and agent execution routes exist in the shared backend, but no Concordium-scoped event receipt was confirmed in this pass. | Needs an authenticated, completed-operation event with a stable operation ID and anti-loop policy. |
| Referral | Existing referral registration and idempotency procedures award Arc points against EVM wallets. | No Concordium account linkage / activated-user source confirmed. |
| Tasks and bookings | Task and booking records are chain-scoped to Arc/Celo assets and escrow/payment states. | Do not reward their Arc/Celo completion as a Concordium NTAG event. A Concordium source or explicit cross-chain eligibility policy is needed. |
| Agent service delivery | Existing payout attribution is based on Arc task review and verified USDC payout. | No Concordium testnet delivery receipt was confirmed. |
| Agent verification | Existing generic agent points use Self Protocol/Celo verification. Concordium agent #1472 has a registry/badge integration path. | Concordium badge verification can be an authoritative source once independently checked; define whether only NairaTag's official agent or every linked agent qualifies. |
| Community contribution | No authoritative contribution review/event source was found in the inspected files. | Needs an authenticated review record and duplicate key before it can mint. |

The prompt's table describes seven categories but separates task from booking and the seven-day bonus from the daily streak. Treat streak+milestone as one category and task+booking as one category in the API taxonomy. Define whether agent-delivery/meaningful-usage may stack with a task reward; default to one reward per source event until policy explicitly allows stacking.

## Proposed architecture

1. **Concordium-specific reward API and ledger:** Add an isolated backend route and Supabase tables for reward events, reward ledger entries, emission periods, and PLT transactions. Use atomic integer amounts and database uniqueness constraints for idempotency.
2. **Trusted event adapters:** Accept only authenticated server events from the existing NairaTag activity systems. First map each existing source and its authoritative completion state; do not award all seven categories until each has a verified source.
3. **Eligibility and emission engine:** Apply versioned rules, daily/account/agent caps, self-referral and self-dealing checks, source-event uniqueness, and the lifetime/monthly budgets. No frontend endpoint may create an eligible reward by supplying an activity name or amount.
4. **Mint outbox and signer boundary:** Persist an eligible reward and outbox row atomically; a serial worker submits a mint-and-transfer in one sponsored PLT transaction through separate server-side governance and fee-sponsor accounts. Persist the signed transaction and hash before broadcast so retries rebroadcast the same transaction instead of minting twice. Mark `minted` only after Concordium finality.
5. **Wallet queries and user transfers:** Read actual PLT balances from Concordium. Direct NTAG transfers are prepared by the app and signed by the user's Concordium wallet; do not custody user keys. Tag claims and CCD/USDT tag-to-tag transfers use the Concordium sponsor service, so the user authorizes the asset/claim action but pays no CCD transaction fee.
6. **Concordium UI:** Replace the Concordium rewards placeholder with NTAG states and history. Keep the existing Celo reward UI and APIs unchanged in their deployment.
7. **Issuance and evidence:** Request/confirm the real testnet PLT, configure its actual token ID, then demonstrate an eligible activity → real mint → chain balance → user-authorized transfer → finality.

## Decisions and blockers to resolve during implementation

- **PLT issued:** A live Concordium Testnet query now finds token ID `hh-NTAG`, with six decimals, mint enabled, transfers not paused, an allow list enabled, and governance account `4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk`. The app reads this real token ID. The migration records the emission start when the verified token configuration is activated.
- **Lifetime cap is application-enforced:** The PLT minting authority can issue tokens outside the reward app. The 100M ceiling therefore depends on exclusive, audited use of that governance account and server-side cap checks; it is not guaranteed by the PLT itself.
- **Monthly arithmetic:** `416,667 × 12 = 5,000,004`, exceeding the stated first-year 5M budget by four tokens. Use a cumulative allocation formula or distribute monthly ceilings so the annual total is exactly 5,000,000 NTAG.
- **Overlapping reward categories:** A completed paid task may also be agent service delivery and meaningful usage. Define whether that is one reward or intentional stacked rewards, and cap total issuance per source event.
- **Account linking:** Establish how a signed-in NairaTag human/agent maps to an eligible Concordium receiving account. Never accept a wallet address supplied by the browser without proof of control and account ownership checks.
- **Automated approval:** The new prompt removes manual per-reward review. Implement automatic rule approval with auditable pending/eligible/rejected states; retain manual review only for community contributions or configured fraud exceptions.
- **Backend release path:** Confirm the exact isolated backend deployment target and required server-side Supabase/Concordium secrets before enabling minting. Never place a governance secret in Vite variables or browser code.
- **Event-source coverage:** Most current reward sources are Arc/Celo-specific or only exist as UI flows. The first live NTAG demo should use a source event that is genuinely verified on the Concordium/NairaTag backend; do not relabel EVM payment or Self Protocol events as Concordium activity.

## Initial rollout sequence

1. Finish the read-only audit of activity sources, schema/RLS, and backend release routing.
2. Implement schema plus idempotent reward ledger and eligibility engine, with no fabricated token balances.
3. Add Concordium PLT query/mint/transfer adapter behind a disabled-until-configured token status.
4. Integrate verified activity categories incrementally, beginning with the simplest authoritative server event.
5. Enable minting only after real PLT issuance and secure signer configuration; verify on testnet.
6. Replace Concordium-only points UI and report real chain evidence and remaining gaps.

## Implementation progress

- Added `nairatag-network/supabase/migrations/202611240001_concordium_ntag_rewards.sql` with Concordium-only rules, allocations, ledger, account-link records, audit records, and a durable mint outbox. It uses atomic integer amounts, service-role-only access, event/beneficiary idempotency, daily limits, allocation checks, and exact first-year/monthly emission ceilings.
- Added `nairatag-network/supabase/migrations/202611240002_concordium_ntag_sponsored_mints_and_id_proofs.sql` with a serialized mint worker lease, persist-before-broadcast signed transaction storage, safe retry after transaction expiry, one-use ID proof challenges, and privacy-minimal verification records. It has not been applied.
- Added `nairatag-network/supabase/migrations/202611240003_concordium_sponsored_claims_and_fee_limits.sql` for durable one-tag-per-account/tag reservations, final claim records, permit abuse limits, and atomic sponsor rate limits (20 per account, 100 per requester, 500 total per rolling 24 hours). It has not been applied.
- Added `nairatag-network/lib/concordium/ntag-rewards.js` as a server-only internal event adapter. It rejects caller-provided amounts, restricts activity/source types, requires the backend feature flag and Supabase service secret, checks that a real Testnet token ID and issuance start are configured, then calls the atomic database function.
- Added a badge verification adapter for one-time agent verification rewards. It requires Concordium's official Testnet verifier to confirm the badge is active, uses CIS-8004 Testnet `12802.0`, fetches the card successfully, and verifies the exact on-chain hash before using the on-chain owner account as the reward destination.
- Added an isolated `POST /api/concordium/agent-verification-reward` endpoint in the canonical backend and wired the Concordium rewards page to it. The API accepts only the badge ID; it derives the destination from the verified chain record, and reward amounts remain DB-rule-controlled. The migration enables only agent-verification rewards; other activity categories stay inactive until trustworthy Concordium event sources are implemented.
- Added `app/public/ntag-metadata.json` and root `NTAG_TESTNET_ISSUANCE_REQUEST.md`. A later live read-only query now confirms Testnet token ID `hh-NTAG` and its governance/mint configuration; the ID and governance account are recorded in the new migration and app settings.
- Replaced the Concordium rewards placeholder with `src/components/ConcordiumNtagRewards.jsx`. It reports the not-issued state without inventing points, and once a token ID is configured it reads finalized token supply and the connected account's balance from the official Testnet gRPC-web node.
- Added `src/services/concordiumNtagPlt.js` for Testnet PLT queries and owner-reviewed transfers through Concordium Browser Wallet. Transfers validate the Testnet genesis, token precision, sender balance, and recipient account before asking the wallet to sign; no user key is held by the app.
- Added focused tests in `nairatag-network/test/concordium-ntag-rewards.test.cjs`; six tests pass for event validation, badge-verdict gating, and migration invariants.
- Added the local `POST /api/concordium/ntag-reward-claim` worker. It takes only an existing reward UUID, reads the beneficiary and amount from the database, confirms the configured token is mintable by the governance signer, mints to the governance account then transfers to the saved recipient in one atomic PLT transaction, signs as governance and sponsor, and persists the exact signed transaction before broadcasting. Users do not sign or pay CCD for reward claims. Direct user NTAG transfers still require wallet authorization and CCD.
- The existing Concordium sponsor service also prepares user-authorized tag claims and tag-to-tag CCD/USDT transfers. The sponsor cosigns and covers CCD; the sender still approves the transaction once in Concordium Wallet. The third migration supplies its required reservation and rate-limit database objects.
- Added a one-use Concordium ID proof flow. The server creates a challenge and age-18 statement; the connected account signs the same challenge; the Testnet hosted verifier checks the zero-knowledge presentation. Only the account, non-revealing statement, proof hash, verifier and verification timestamp are stored. The UI requires a verified CIS-8 owner-key binding before associating the proof with an agent.
- The database migrations are not applied and the local API changes are not deployed. The mint route remains fail-closed until the migration is applied and separate Testnet governance and sponsor wallet exports plus a funded sponsor account are configured as server-only secrets. The token enforces an allow list; the reward transaction checks membership and adds the governance/recipient accounts before minting and transferring when needed.

## Explicit non-goals

- No DAO, voting, governance dashboard, or manual approval of every reward.
- No changes to Celo/Arc contract, wallet, or reward behavior.
- No mock token or simulated on-chain balance presented as NTAG.
- No browser storage as the canonical account, reward, or token ledger.
- No automatic conversion or deletion of historical points.
