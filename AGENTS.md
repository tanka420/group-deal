# Working source and release baseline

- This checkout (`E:/apps/group-deal-anti`) is the isolated Testnet completion clone created on 12 December 2026 on branch `anti/testnet-completion`, forked from `codex/arc-candidate` commit `f7bd3724ca1b4bc8c2f5a58fbb408600b6b76b41`. Work exclusively from this repository root (`E:/apps/group-deal-anti`). Do not edit `E:/apps/group-deal` (the untouched original Testnet checkout), `E:/apps/group-deal-mainnet` (Mainnet), or `.cache/ci/*` (historical CI clones).
- Scope for this branch is **Testnet completion only** (`Arc Testnet`, chain ID `5042002`, `testnet.groupdeal.tech`). Read `docs/anti-testnet-log.md` and `docs/anti-testnet-review-2026-12-12.md` before starting work, and update `docs/anti-testnet-log.md` with exact files changed, tests run, results, and commit hashes after each completed batch.
- Before editing, inspect the current branch, worktree changes, and `docs/vps-baseline-2026-10-22.json`. The historical 22 October 2026 baseline combined frontend `5e7a012` with backend `4b5af76`; repository tooling and tests retain the later source history.
- The preserved UI work in `local-preservation/2026-10-22-before-vps-sync/` and Git stash `61708ada734f2050673e2736a59e792cc186ab1e` (on the original checkout) has NOT been integrated. Reapply only requested changes after comparing them against current source; do not restore old checkouts wholesale.
- Do not copy `.env`, runtime databases, private evidence, or production signing material from `E:/apps/group-deal` into `E:/apps/group-deal-anti`. Install dependencies cleanly inside this checkout (`npm ci --prefix <workspace>`) and use isolated fixtures for automated checks.
- For a baseline check, run `node scripts/verify_vps_baseline.cjs`; add `--artifacts` only when the recorded release artifacts are available. This verifies the historical baseline, not arbitrary future changes. A matching baseline is not full product acceptance or a new full-CI result.
- For subsequent work: edit locally, review the diff, run checks appropriate to the change, commit and push to GitHub, then build/deploy the approved exact commit or its recorded artifact. Record frontend and backend versions separately if only one is released. Do not deploy an uncommitted checkout or treat a local sample preview as production evidence.
- Keep credentials, runtime databases, local archives, and generated private evidence out of Git. Baseline synchronization does not authorize moving production data, restarting services, or deploying changes. Follow the user's current scope for those actions.

# Domain and environment boundaries

- `testnet.groupdeal.tech` is the Testnet application domain; `groupdeal.tech` is the Mainnet domain. The apex construction page must remain until the user explicitly requests reopening.
- Do not infer the environment from a domain or service label alone. Check the target virtual host, static root, backend upstream, chain and configured origins before a release.
- Mainnet development is on `codex/mainnet` in the existing worktree `E:/apps/group-deal-mainnet`. Read its own `AGENTS.md` and `docs/mainnet-checklist.md` before work there; the default/Testnet source and Mainnet source have different manifests and runtime requirements.
- At the 4 November 2026 public-routing inspection the two domains still shared the Testnet application root/upstream. Public cutover is an open task; the apex website gate does not block its API. The Mainnet branch separately records contract V2 deployment and an isolated internal runtime. Preserve that work and distinguish its recorded evidence from public-domain routing checks.

# Testnet interface design

- Use the pinned project-local Taste and Impeccable skills recorded in `docs/ui-skills.json`. Taste leads visual direction; Impeccable supplies review and verification. Read `PRODUCT.md` for the current task and product constraints.
- The user set aside `codex/ui-v2`; do not carry its frontend, preview, background, or visual contract into this redesign. The two design directions are preserved in `design/testnet-concepts/`. On 3 November 2026 the user selected A (product-led gallery). Implement that direction in the actual buyer interface; the comparison prototypes are references, not application logic.
- Preserve existing business behavior and bilingual support. Keep generated design evidence under ignored `.cache/` paths. Static backgrounds only.
