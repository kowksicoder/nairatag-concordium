# Concordium app rules

This is a dedicated Concordium Testnet deployment of the shared NairaTag user interface.

- Keep registry and wallet interactions on Concordium Testnet: CIS-8004 `12802.0`, CIS-8 `12801.0`.
- Route general NairaTag APIs to `https://nairatag.ng`; do not add Celo-specific API functions to this Vercel project.
- Keep the native-agent path independent of EVM wallets and CIS-8 unless a user explicitly asks to link an external key.
- Never use browser storage as the canonical store for accounts, rewards, claims, or agent records.
- Keep secrets and wallet exports out of this repository.
- Do not auto-submit transactions; require the account owner to review and sign.
