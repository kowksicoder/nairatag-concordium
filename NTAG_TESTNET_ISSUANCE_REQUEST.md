# NTAG Testnet PLT Issuance Request

Prepared from the NairaTag NTAG rewards design and Concordium CIS-7. Concordium must issue this token through its testnet governance process before NairaTag can mint or transfer real NTAG.

## Proposed token parameters

| Field | Value |
| --- | --- |
| Network | Concordium Testnet |
| Token name | NairaTag Rewards |
| Token symbol / ID | NTAG (provisional; absent from the Testnet token list checked on 2026-11-24) |
| Decimals | 6 |
| Initial supply | 0 |
| Mintable | Yes |
| Burnable | Yes |
| Allow list | Disabled |
| Deny list | Disabled |
| Metadata URL | `https://concordium.nairatag.ng/ntag-metadata.json` |
| Metadata SHA-256 (current local bytes) | `0xfd9e784ac970ff7a712073877f3cd3b1d53aedf0a3bca89e52d565b0dba84056` |
| Application supply policy | 100,000,000 NTAG maximum, enforced by the NairaTag reward backend; not a PLT protocol-level cap |

## Required before submitting

- **Nominated governance account:** not selected. Use a dedicated project-controlled Concordium Testnet account. It must be able to hold CCD for governance transaction fees. The account owner controls mint, burn, pause, and any enabled list operations.
- Deploy `app/public/ntag-metadata.json` to the public Concordium app domain and verify it returns HTTP 200 with the exact JSON bytes.
- Deploy `app/public/ntag-metadata.json`, fetch it from the public URL, and recompute the SHA-256 from the response bytes. The checksum above is only for the current local file; replace it if the deployed bytes differ.
- Confirm the symbol with Concordium at submission time; the Testnet list can change.

## Metadata integrity

The metadata document follows CIS-7's optional `name`, `description`, and `thumbnail` fields. Its thumbnail points to the existing public NairaTag logo. Concordium's CIS-7 supports a SHA-256 checksum in the metadata URL; pin the hash of the deployed bytes in the issuance request so the document cannot silently change after issuance.

## Important controls

- Initial supply remains zero; rewards are minted only after an authoritative event is validated.
- Keep the governance account separate from user and agent accounts. Never put its seed phrase or exported wallet file in this repository, frontend variables, or application logs.
- A mintable PLT does not enforce the proposed 100M cap. The application cap and governance account controls must remain explicit.
