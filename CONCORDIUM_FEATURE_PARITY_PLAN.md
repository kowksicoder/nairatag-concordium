# Concordium Feature Parity Plan

## Goal

Bring these four NairaTag product flows from the Celo app into the independent Concordium deployment: Claim Tag, Tasks, Booking Services, and Tag-to-Tag Swap. Preserve their existing product UI and behavior. Do not add sponsored-transaction functionality in this phase.

## Audit finding

The Concordium app already has the same React screens/components for these flows as the Celo app. The source files are present; this phase is to bring over and verify the feature modules as a coherent set, without overwriting Concordium-specific wallet, Agent Registry, or NTAG work.

The Concordium app currently has native wallet, Agent Registry, and NTAG PLT services, but `src/App.jsx` still imports Celo services for payments, tag claims, identity, rewards, tasks, chat, social broadcast, swaps, and agent discovery. Some shared screens also contain Celo registry names or CeloScan links.

## Feature import scope

1. **Claim Tag** — `App.jsx`, existing availability/claim form, and current `celoNairaTag.js` / `nairatagResolver.js` integration.
2. **Tasks** — task list and task detail flows in `App.jsx`, plus `celoTasks.js`, `taskChatService.js`, `inHouseTasks.js`, and durable task services.
3. **Booking Services** — `components/bookings/BookingMarketplace.jsx` and booking, availability, notification, payment, and registry services.
4. **Tag-to-Tag Swap** — `components/TagToTagSendCard.jsx`, recipient resolution, payment preview, and the current payment adapter.

This phase imports the Celo feature behavior only. Concordium chain actions will be adapted in a later phase. Do not add sponsored-transaction code or make a Celo transaction appear to be a Concordium transaction.

## Concordium-native identity resolution follow-up

The next chain-specific phase is a native Concordium name resolver, before tag-to-tag payments. A tag maps to a Concordium account only after an authorized link; the resolver must never fall back to an EVM address. It is separate from the CIS-8004 Agent Registry, since ordinary tag holders do not all need to be registered agents.

The first implementation is in `contracts/nairatag-resolver/`: a Rust/Wasm Testnet contract with a one-time attested link, account-controlled destination updates, reverse lookup by opaque canonical identity hash, and on-chain `resolve`. The identity service is a trusted attestor: it must verify canonical tag ownership before signing a short-lived permit; its private key remains server-side. The Rust/Wasm module and schema have been generated, and a read-only browser adapter invokes the resolver with the generated schema. The adapter requires the deployed contract index/subindex; no contract is deployed yet, so live lookup remains unavailable. The authenticated permit API and audit migration are implemented; the migration has been applied and its table/RPC grants verified in the shared `tagger` production Supabase project. The claim page now has a wallet link flow that requests a permit, simulates `link_tag`, requests explicit Concordium Wallet approval, waits for finalization, and verifies the resolver result. Server-only Privy/Supabase/attestor secrets and a deployed contract are still required before the flow can be exercised end to end. Tag-to-tag payment/sponsorship must follow deployed and verified resolution.

The import-only phase above did not include sponsorship. The later payment phase is now explicitly intended to add Concordium sponsored transactions after tag resolution is available; do not activate sponsorship until its funded sponsor account, signing endpoint, abuse controls, and production secrets are configured.

## Celo-specific dependencies to replace or isolate

The initial import audit in `app/src/App.jsx` found these chain-bound dependencies:

- `celoPayment.js`, `celoSession.js`, `celoNairaTag.js`, `erc8004Service.js`
- `celoRewards.js`, `celoTasks.js`, `celoRecentTagActivity.js`
- `celoAgentFollows.js`, `celoAgentMetrics.js`, `celoAgents.js`
- `celoAppKit.js`, `celoChat.js`, `celoGeminiChat.js`, `celoSocialBroadcast.js`
- `selfAgentIdService.js` where it refers to the Celo Self registry
- Celo/Arc aliases and Celo explorer links in shared payment/chat/profile components

Shared APIs and chain-neutral services should be reused only where their data contract is genuinely chain-neutral. Concordium-specific behavior belongs in Concordium service modules, not in the Celo implementation with renamed variables.

## Completion rule for each imported feature

For each of the four flows, record its imported screens and services and verify the feature behavior is present in the Concordium app. A screen alone does not count as an imported feature. Keep later Concordium chain adaptation separate from this import-only phase.
