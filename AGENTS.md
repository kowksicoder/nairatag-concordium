# NairaTag Concordium project

This is the independent Concordium Testnet workspace and deployment for the Concordium Trusted Agents hackathon.

- Network: Concordium Testnet only for registry writes; CIS-8004 `12802.0`, CIS-8 `12801.0`.
- Preserve the shared NairaTag product UI while keeping Concordium wallet, registry, and agent-card behavior in this project.
- Do not deploy this project from, or link its Vercel deployment to, the Celo, Arc, or BNB projects.
- The UI's general NairaTag account APIs proxy to `https://nairatag.ng`; chain-specific registry reads use the official Concordium Registry MCP.
- Do not add Celo chain configuration, Celo/EVM signing to the native-agent flow, or browser storage as canonical account/agent storage.
- Never put account exports, seed phrases, private keys, or production secrets in this repository.
- Agent Card JSON under `app/public/agents/` is public; its exact SHA-256 must match the on-chain metadata hash.
- Do not submit Concordium transactions automatically. The account owner reviews/signs the prepared transaction with the Concordium wallet or CLI.

## App

The standalone NairaTag UI is in `app/`. Its Vercel project root must be `app/`.

## Native Testnet agent #1470

`scripts/prepare-native-agent-1470.mjs` checks the existing active registration, asks the official Registry MCP to build the Agent Card and `setAgentURI` payload, then verifies the exact card bytes and transaction target. It does not sign or submit transactions.
