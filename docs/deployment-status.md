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
| Frontend | `833ada628cbf983d510652d4110b6ed77cf35c18` | JPEG covers and the existing marketplace, plus Circle credential preflight and recovery when a reserved intent has no initial Circle challenge |
| Backend | `a61afd8aa10fec7ac45c95c2b023fb22c2038317` | Public demo cover URLs now reference JPEGs; the existing category, seller alias and demo review behavior is retained |

The frontend passed [full CI, run 46100006593](https://github.com/tanka420/group-deal/actions/runs/46100006593), and the retained backend passed [full CI, run 46095295844](https://github.com/tanka420/group-deal/actions/runs/46095295844). Each record contains 79 executed steps, all PASS with zero exit codes and complete scope. The configured frontend artifact was built from its clean source after CI completed and installed on `vps-oracle`. Installation checked 206 frontend file hashes and 402 retained backend/shared file hashes. The backend PID remained unchanged. The frontend package SHA-256 is `655292e8519368c73b74d10c452d006dd6869660cdb56178d78c932b73e37302`. The fixture CI build and configured public build are not claimed to have identical bytes.

An earlier deployment attempt made before full CI acceptance was rolled back. The JPEG backend release used the runtime source-upgrade preparation flow, preserving application data and existing held work without assigning Arc signing authority. That upgrade required fresh sign-in. The subsequent Circle fix replaced only the frontend static root and did not restart the backend or change its authentication context. Circle signing credentials remain in memory; a full page reload requires email authentication again before signing.

Public HTTP checks after the frontend update matched the live index to its configured artifact, all twelve JPEG cover hashes and MIME types, retained PNG URLs, canonical deal pages and legacy ID pages, seller username resolution, category filtering through both a legacy Vietnamese label and its stable code, unauthenticated rights-review rejection, Testnet chain and Hub configuration, and the apex HTTP 503 notice. The JPEGs total 1,168,400 bytes, approximately 96% smaller than the previous PNGs. Live desktop browser checks at the JPEG release verified Explore images and Vietnamese/English category labels. Process health is a liveness observation, not financial accounting acceptance. Local Circle regression checks passed 29 browser cases and 22 status-reader cases. Authenticated demo preparation subsequently delivered Handbook order 8 and confirmed receipt with its buyer, delivered Workbook order 13 and opened its buyer dispute, and delivered Workbook order 12 without buyer confirmation. Independent Arc reads verified successful receipts, the expected Hub, principals, campaign/order IDs and calldata hashes, and the resulting CONFIRMED, DISPUTED and DELIVERED states. Claims and dispute resolution remain for the user's demonstration; this is bounded demo evidence, not full financial accounting acceptance. Live reviewer email sign-in remains unverified. Private receipts, artifact inventories and backup paths are intentionally not published.

Documentation may be newer than either running component. Use component release records rather than treating the repository's latest commit as the deployed backend version.
