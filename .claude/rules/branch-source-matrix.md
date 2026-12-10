# Branch Source Matrix (semantic-release, production + beta model)

**Two long-lived release branches**: `production` (stable, dist-tag `latest` / Marketplace stable) and `beta` (pre-release, channel `beta`, dist-tag `beta` / Marketplace Pre-Release Version).

`main` is a plain integration branch — it does **not** trigger any release workflow. Every push to `production` or `beta` triggers both semantic-release lines (vscode + npm). semantic-release picks the channel per `branches` config in `.releaserc.json` / `.releaserc-npm.json` and pushes a channel-appropriate tag. Downstream `release-vscode.yml` / `publish-npm.yml` inspect the tag pattern (`-beta.N` suffix) and publish with the correct flag (`--pre-release` / `--tag beta`).

## Source → tag → publish matrix

| Source branch | Workflow                   | Tag pattern              | Env (approval gate) | Publish target                                                                                                        | Config                                                                                     |
| -------------- | -------------------------- | ------------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **`production`** | `vsx-semantic-release.yml` | `vscode-v<X.Y.Z>`        | `production-vscode` | Open VSX `claude-sessions` + VS Code Marketplace `es6kr.claude-sessions` (stable) via `release-vscode.yml`            | `.releaserc.json` (`branches[0]: "production"`)                                            |
| **`production`** | `npm-semantic-release.yml` | `v<X.Y.Z>`               | `production-npm`    | npm `latest` dist-tag (`@claude-sessions/core`, `@claude-sessions/ui`, `@claude-sessions/web`, `claude-sessions-mcp`) | `.releaserc-npm.json` (`branches[0]: "production"`)                                        |
| **`beta`**       | `vsx-semantic-release.yml` | `vscode-v<X.Y.Z>-beta.N` | `beta-vscode`        | Open VSX + VS Code Marketplace **Pre-Release Version** channel (`--pre-release` flag) via `release-vscode.yml`        | `.releaserc.json` (`branches[1]: { name: "beta", channel: "beta", prerelease: "beta" }`)   |
| **`beta`**       | `npm-semantic-release.yml` | `v<X.Y.Z>-beta.N`        | `beta-npm`           | npm `beta` dist-tag                                                                                                    | `.releaserc-npm.json` (`branches[1]: { name: "beta", channel: "beta", prerelease: "beta" }`) |

### Environment separation

`vsx-semantic-release.yml` and `npm-semantic-release.yml` pick the GitHub Actions environment per pushed ref:

- `refs/heads/production` → `production-vscode` / `production-npm` (stable-tier reviewers)
- `refs/heads/beta` (or anything else) → `beta-vscode` / `beta-npm` (pre-release reviewers or auto-proceed depending on how the environment is configured in the repo)

Rationale: stable publishes and pre-release publishes belong to different approval domains. Reusing `production-*` for pre-release runs mis-signals "production release incoming" in the approval UI. Setting up the two `beta-*` environments in the repo (Settings → Environments) is a one-time GitHub operation; empty environments still act as an audit checkpoint.

## Downstream tag discrimination

`release-vscode.yml` and `publish-npm.yml` inspect the pushed tag pattern:

- `vscode-vX.Y.Z-beta.N` / `vX.Y.Z-beta.N` → pre-release publish (`vsce publish --pre-release`, `ovsx publish --pre-release`, `pnpm publish --tag beta`)
- Plain `vscode-vX.Y.Z` / `vX.Y.Z` → stable publish (no `--pre-release`, `pnpm publish --tag latest`)

Legacy `-next.N` tags remain supported by `publish-npm.yml` (maps to `--tag next`) for backward compatibility, but the old channel:next model (where `main` was the pre-release source) is retired — see "How releases happen" below.

## How releases happen

1. Commit lands on `main` (PR merge or direct push). `main` = active development; it triggers no release automation on its own.
2. Commits are promoted from `main` into `beta` (pre-release) and later into `production` (stable) — see "Production promotion" below.
3. Both `vsx-semantic-release.yml` and `npm-semantic-release.yml` trigger on `push: { branches: [beta, production] }`.
4. Each selects its environment per pushed ref: `push: beta` → `beta-vscode` / `beta-npm` (pre-release tier reviewers). `push: production` → `production-vscode` / `production-npm` (stable tier reviewers).
5. On approval, `semantic-release` analyzes commits since the channel's `tagFormat` baseline, picks a bump per `releaseRules`, pushes a release commit + tag (`-beta.N` for beta, plain for production) back to the source branch.
6. Downstream `release-vscode.yml` / `publish-npm.yml` triggers on the tag push, discriminates the `-beta.N` suffix, and publishes to the appropriate channel.
7. Manual `pnpm version` / `vsce package` / `npm publish` is **not** the standard path — see `publishing.md` "직접 배포 금지" + `~/.agents/rules/release-automation.md` "Manual publish gate".

## Production promotion

To ship a stable release, promote commits from `beta` to `production`:

- Preferred: create a promotion PR (`beta` → `production`) after `beta`'s pre-release is verified in Marketplace Pre-Release channel + npm `beta` dist-tag.
- Direct push is blocked by branch protection (require PR approval + status check).

Promotion cadence is a team decision — the pre-release track on `beta` is designed to accumulate multiple `-beta.N` before graduating.

## Scope filter — white-list approach

| Config                     | Scope rules                                                                                                                                               | Bump on                                                                |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `.releaserc.json` (vscode) | `scope=vscode` or `scope=core` only                                                                                                                       | `feat/fix/perf` matching scope, `BREAKING CHANGE` (any scope)          |
| `.releaserc-npm.json`      | negative scope filter — `(vscode)`-scoped commits are blocked; all other `feat/fix/perf/chore/refactor/docs/test/ci` match the catch-all `release: patch` | `feat/fix/perf/etc.` (non-vscode scope), `BREAKING CHANGE` (any scope) |

Catch-all `{ release: false }` ensures unrelated scopes (`fix(ci)`, `chore(deps)`, etc.) do not trigger a bump on the wrong line. Verifying the matrix before approving each `production-*` environment is mandatory — see `~/.agents/rules/release-automation.md` "Production environment 승인 직전 dry-run 의무".

## Don't / Do

| #   | Don't                                                                                                                                              | Do                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Manually create a `v0.4.x` or `vscode-v0.4.x` tag on any branch                                                                                    | Let `semantic-release` produce the tag from a `beta` or `production` push + environment approval. The tag commit will be the auto-generated `chore(release): ...` commit                                                                                                                                                                                                                       |
| 2   | Push a feature commit directly to `production` for a hotfix                                                                                        | Even hotfixes route through `beta` → verified as `-beta.N` in pre-release channel → promoted to `production`. Emergency exceptions require explicit user approval + note in commit body                                                                                                                                                                                                        |
| 3   | Push release-intent commits directly to `main` expecting an automatic pre-release                                                                   | `main` does not trigger any release workflow. Push (or promote) to `beta` to get a pre-release                                                                                                                                                                                                                                                                                                  |
| 4   | Approve a `production-vscode` / `production-npm` deployment without dry-run                                                                        | Run the dry-run procedure from `~/.agents/rules/release-automation.md` (releaseRules Read → commits enumerate → next-version compute) before approving. For `beta` (pre-release), verify next-version has `-beta.N` suffix; for `production`, plain `vX.Y.Z`                                                                                                                                   |
| 5   | Approve two consecutive `beta` releases without checking the Marketplace UI                                                                         | Marketplace pre-release channel updates propagate to users' "Update to Pre-Release Version" prompt — approve pacing must match user tolerance                                                                                                                                                                                                                                                  |
| 6   | Use `gh workflow run publish-npm.yml -f package=all` as an emergency publish path                                                                  | Manual workflow_dispatch is an escape hatch (with mandatory pending-run check per `release-automation.md` "Manual publish gate"). Default path is always commit → beta/production push → semantic-release                                                                                                                                                                                      |
| 7   | Assistant autonomously create / push / protect the `production` branch (or `master` / `release` / `prod` / `stable`) as a "config completion step" | `production` is a real-user release trigger. Assistant NEVER touches it without explicit user instruction. PreToolUse hook `~/.agents/skills/hook-kit/resources/block-prod-branch-autonomous-ops.sh` enforces this deterministically. To proceed after explicit approval, prefix `ALLOW_PROD_BRANCH_OPS=1 <cmd>` per-command. See `publishing.md` "Release-trigger 브랜치 자율 조작 절대 금지" |

## Pre-push self-check (every push to `beta` or `production`)

1. Did you intend to trigger a release? — If yes, the commit's `type(scope)` must match the corresponding config's white-list rules.
2. Will semantic-release pick a bump? — If unsure, run the dry-run procedure from `~/.agents/rules/release-automation.md` before pushing.
3. Which channel? — `beta` push → `-beta.N` pre-release. `production` push → plain stable.
4. Which environment approvals will be requested? — `beta` push routes to `beta-vscode` / `beta-npm` (pre-release tier); `production` push routes to `production-vscode` / `production-npm` (stable tier). Confirm both workflows trigger and decide approval per workflow.

## Related

- `~/.agents/rules/release-automation.md` — global rules for `release-please` / `semantic-release` / `changesets` (close-recommendation gate, manual publish gate, production environment dry-run).
- `publishing.md` (same dir) — "직접 배포 금지" rule + tag-push convention.
- `.ralph/docs/generated/plan-release-branch-strategy.md` — Option D design rationale + tradeoff analysis.
