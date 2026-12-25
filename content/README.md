# Content bank (`content/`)

Authoritative, data-only problem and campaign material. Files here are JSON manifests and Markdown
prose; no executable code is allowed (enforced by `tests/infra/folder-layout.test.mjs`, and runtime
source may not import from `content/` per the ADR 0009 `content-no-runtime-import` rule).

| Path | Shape |
| --- | --- |
| `content/problems/algorithms/<NN-slug>/` | `problem.json` + `README.md` per algorithm exercise |
| `content/problems/sql/<NN-slug>/` | `manifest.json`, `README.md`, `editorial.md` per SQL exercise |
| `content/problems/system-design/<NN-slug>/` | `problem.json` + `README.md` per graded system-design level |
| `content/problems/design-patterns/<NN-slug>/` | `problem.json` per design-pattern exercise |
| `content/problems/*/catalog.json` | stamped `problemId` index per track |
| `content/game/campaign.json` | generated campaign roll-up (worlds, chapters, levels, budgets) |
| `content/game/topics.json` | capability verdicts for system-design topics |

Authoring and certification tooling lives under `infra/scripts/content/`:

- `infra/scripts/content/algorithms/build_catalog.py`
- `infra/scripts/content/sql/generate_catalog.py`
- `infra/scripts/content/design-patterns/build_catalog.mjs` and `infra/scripts/content/design-patterns/packs/`
- `infra/scripts/content/content-campaign.mjs`
- `infra/scripts/content/content-certify.mjs`

See [`docs/content-authoring.md`](../docs/content-authoring.md) for the full authoring loop and
[`infra/README.md`](../infra/README.md) for the npm wrappers.
