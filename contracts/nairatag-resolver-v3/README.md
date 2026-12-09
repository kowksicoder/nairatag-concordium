# NairaTag Concordium Resolver V3

V3 is the Testnet resolver for human and agent tags. A successful claim initially resolves to its controller account. Agent transfers keep the current recipient active until acceptance; cancelling a pending transfer therefore preserves the existing resolution. After acceptance, the new controller chooses a recipient with `set_address`.

The contract owner can rotate the Ed25519 attestor with the `rotate_attestor` entrypoint. The owner signs that update with the Concordium wallet. This lets the operator replace a lost or changed server attestor key without redeploying the contract.

## Build

```powershell
cargo concordium build `
  --out concordium-out/module.wasm.v1 `
  --schema-out concordium-out/module-schema.bin `
  --schema-base64-out concordium-out/module-schema.b64 `
  --schema-template-out concordium-out/module-schema-template.txt
```

## Deploy

Use the local setup page at `/resolver-deploy.html`, select V3, and connect a Concordium Testnet wallet. It prepares two separate wallet approvals: module deployment and contract initialization. Initialization embeds only the attestor public key.

Configure the generated contract index consistently in the browser and sponsor service. The server also needs `CONCORDIUM_RESOLVER_V3_ATTESTOR_PRIVATE_KEY_PEM` and the matching `CONCORDIUM_RESOLVER_V3_ATTESTOR_PUBLIC_KEY`. Keep the private key server-side and out of the repository.

A new V3 instance starts with empty state. Existing tags from another resolver instance are not migrated automatically.
