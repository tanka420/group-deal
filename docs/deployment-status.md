# Deployment status and domain roles

Last checked: **28 November 2026 (Asia/Saigon)**. This is a public summary, not an instruction to deploy or open a website.

| Domain | Intended role | Observed website |
| --- | --- | --- |
| [testnet.groupdeal.tech](https://testnet.groupdeal.tech/) | GroupDeal Testnet application | Application page returned HTTP 200 |
| [groupdeal.tech](https://groupdeal.tech/) | GroupDeal Mainnet application | Construction notice returned HTTP 503 |

The public application routing reports Arc Testnet (5042002). This routing observation does not describe the separate Mainnet development/runtime: the [Mainnet branch checklist](https://github.com/tanka420/group-deal/blob/codex/mainnet/docs/mainnet-checklist.md) records V2 contract/Safe deployment and isolated internal VPS activation as of 3 November 2026. Public Mainnet cutover and application acceptance remain open. See [branch roles](branches.md).

## Environment separation remains open

At the last configuration inspection, both virtual hosts referenced the same static application root and backend upstream. Both `/api/health` responses reported the Testnet chain ID. The apex construction gate closes website routes; it does not block the API or create a separate Mainnet runtime.

The intended next step is to separate asset roots, API routing, origins and release configuration, then verify the existing internal Mainnet runtime and its data/credential boundaries before public cutover. The [roadmap](../ROADMAP.md) tracks this work. Do not describe the hostnames as fully isolated deployments.

`groupdeal.tech` must retain its construction page until the maintainer explicitly requests reopening. Installing a frontend artifact does not authorize removing the page.

## Recorded Testnet application release

| Component | Source | Scope |
| --- | --- | --- |
| Frontend | `a61afd8aa10fec7ac45c95c2b023fb22c2038317` | Twelve demo covers converted to 800 × 600 JPEGs, retaining the bilingual marketplace, public routes and scoped demo rights-review panel |
| Backend | `a61afd8aa10fec7ac45c95c2b023fb22c2038317` | Public demo cover URLs now reference JPEGs; the existing category, seller alias and demo review behavior is retained |

This exact source passed [full CI, run 46095295844](https://github.com/tanka420/group-deal/actions/runs/46095295844): 79 executed steps, all PASS with zero exit codes and complete scope. A configured artifact was built from the same clean source and installed on `vps-oracle` after CI completed. All 608 packaged file hashes were verified. The package SHA-256 is `a14821553230c69c7ed5ec849cbc9e30a83f6c4698fd8b4b5893c40bbf0be829`. The fixture CI build and configured public build are not claimed to have identical bytes.

An earlier deployment attempt made before full CI acceptance was rolled back. The successful release used the runtime source-upgrade preparation flow, preserving application data and existing held work. It did not assign Arc signing authority. Existing sessions require fresh sign-in after the upgrade.

Public HTTP checks verified all twelve JPEG cover hashes and MIME types, retained PNG URLs, canonical deal pages and legacy ID pages, seller username resolution, category filtering through both a legacy Vietnamese label and its stable code, unauthenticated rights-review rejection, Testnet chain and Hub configuration, and the apex HTTP 503 notice. The JPEGs total 1,168,400 bytes, approximately 96% smaller than the previous PNGs. Live desktop browser checks verified Explore images and Vietnamese/English category labels. Process health is a liveness observation, not financial accounting acceptance. Authenticated reviewer login and further demo delivery/dispute preparation remain pending fresh sign-in: the source upgrade invalidated earlier sessions, and the attempted seller wallet reconnection timed out. Local reviewer UI checks do not establish a live identity login. Private receipts, artifact inventories and backup paths are intentionally not published.

Documentation may be newer than either running component. Use component release records rather than treating the repository's latest commit as the deployed backend version.
