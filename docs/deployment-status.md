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
| Frontend | `9de63abe23d48b71b5bd9abd42462fc6638d1cc5` | Twelve original demo covers, bilingual categories, readable deal and seller routes with legacy route support, and a scoped demo rights-review panel |
| Backend | `9de63abe23d48b71b5bd9abd42462fc6638d1cc5` | Public cover and route projections, category aliases, seller username resolution, and verified Circle email authorization for Testnet rights review |

This exact source passed [full CI, run 46070138763](https://github.com/tanka420/group-deal/actions/runs/46070138763): 79 executed steps, all PASS with zero exit codes and complete scope. A configured artifact was built from the same clean source and installed on `vps-oracle` after CI completed. All 608 packaged file hashes were verified. The fixture CI build and configured public build are not claimed to have identical bytes.

An earlier deployment attempt made before full CI acceptance was rolled back. The successful release used the runtime source-upgrade preparation flow, preserving application data and existing held work. It did not assign Arc signing authority. Existing sessions require fresh sign-in after the upgrade.

Public HTTP checks verified all twelve cover hashes, canonical deal pages and legacy ID pages, seller username resolution, category filtering through both a legacy Vietnamese label and its stable code, unauthenticated rights-review rejection, Testnet chain and Hub configuration, and the apex HTTP 503 notice. Process health is a liveness observation, not financial accounting acceptance. Live browser and authenticated reviewer checks remain pending because the workstation was locked and earlier sessions had expired. Local reviewer UI checks covered Vietnamese and English; these fixtures do not establish a live identity login. Private receipts, artifact inventories and backup paths are intentionally not published.

Documentation may be newer than either running component. Use component release records rather than treating the repository's latest commit as the deployed backend version.
