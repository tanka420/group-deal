# Testnet marketplace update

The release targets `testnet.groupdeal.tech` on `vps-oracle`. The inspected virtual host serves `/home/arc/projects/groupdeal-testnet/public-release` and proxies the API to `127.0.0.1:18420`. The observed backend reports Arc Testnet chain 5042002 and Hub `0x2A7aECd1CE90f1284EB060488c8dDEF4b1bE0574`.

The 12 demo covers are original ImageGen outputs in `frontend/public/demo-covers/`. Each uses a product-specific tabletop scene with soft daylight, tactile paper, centered subjects and safe crop margins. The subjects are sprint planning, design QA, cohort analytics, localization, podcast recording, workshop facilitation, video storyboards, photography shot lists, support workflows, game playtesting, event operations and brand campaign planning. These images illustrate demo resources. Product and license snapshots retain their recorded content hashes. `shared/demoCovers.json` binds each marketplace cover to its published demo campaign ID on Testnet.

Categories use stable codes with Vietnamese and English labels in `shared/marketplace.mjs`. The catalogue accepts both legacy category strings and codes. Seller forms select these categories. Unknown historical categories retain their supplied labels.

Public deal URLs use a normalized title followed by `--` and the persistent application ID. The full ID retains the entropy of unlisted links. Existing ID and fragment routes resolve through the existing router. Public seller paths use the reserved account username when present. The public alias endpoint resolves it to the account ID for existing follow and identity services. Orders, authenticated operational records and API identifiers retain their IDs.

`TESTNET_DEMO_REVIEWER_EMAILS` grants verified Circle email identities the distribution-rights review capability on the configured Testnet origin. The operations panel is available under `/account`. Its endpoints recheck committed sessions and email verification, allow review decisions with reasons and expiry, prevent self-review and append the existing rights audit. It creates no operator enrollment or onchain authority. Remove the address from the configuration to revoke access.

Validation includes backend/frontend type checks and builds, isolated HTTP tests for positive and negative email authorization, rights review transitions, audit attribution, catalogue facets and legacy filters, public API/widget URL validation, public seller projections and product inventories. Live identity login and browser checks are recorded separately from these fixtures.
