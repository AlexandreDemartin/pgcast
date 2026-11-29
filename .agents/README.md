# AI tooling

Each element exists once, where the tools read it natively.

| Element | Location | Read by |
|---|---|---|
| Project instructions | `AGENTS.md` | Cursor, Codex, Copilot; Claude Code via `CLAUDE.md` (link) |
| Skills | `.agents/skills/` | Cursor, Codex, Copilot; Claude Code via `.claude/skills` (link) |
| Agents (subagents) | `.claude/agents/*.md` | Claude Code, Cursor, Copilot |
| Guard | `.claude/hooks/guard.mjs` | Claude Code (`.claude/settings.json`) |

## Skill map

### Method

| Skill | Subject |
|---|---|
| `run-step` | Orchestrate a step, sub-issue of a GitHub Epic (`gh issue view`): issue body, **Risk**, sequence, briefs, end of chapter |
| `plan-and-proofs` | Two layers, the owner's read and the detail folded; the plan comment on the issue; the PR body, its **Proof**, **Evidence** and **Decided alone** |
| `review-comments` | Conventional Comments, one comment per round, its table and fold, the verify that edits it |
| `merge-gate` | Ship / Show / Ask by risk, `needs-owner`, squash, stacks, clean-up |
| `ci-gate` | Draft PR while iterating, `gh pr ready`, docs only, **CI passed** check, exceptional `[skip ci]`, rerun |
| `pr-shape` | Size, splitting, stacking, title, branch and commits of a PR, after Zapatos's commits |
| `decision-philosophy` | Decide alone what nothing writes down, or wait for the user |
| `simple-big-wins` | Measured gain weighed against added complexity; nothing shaky |
| `concise-docs` | Complete but concise docs, one piece of information in one place |

### Library

| Skill | Subject |
|---|---|
| `zero-abstraction` | Design a helper or an option: visible and unique SQL, derived from Postgres, minimal surface |
| `backward-compat` | Backward compatibility as decision 019 scopes it: public API, module names, what a minor keeps and a major may break |
| `sql-safety` | `core.ts` sensitive zone: escaping, parameters, identifiers, injection tests |
| `type-tests` | Positive and negative type tests, compile cost (`bench:types`) |
| `codegen-output` | Codegen output: snapshots, opt-in, canary, justified diff |
| `consumer-usage` | Validate a need and an API against the corpus of real usage, without letting anything out |
| `code-style` | Code, JSDoc, errors and docs in Zapatos's patterns; docs examples in the film world |

## Writing a skill

```text
.agents/skills/<name-in-kebab-case>/SKILL.md
```

```markdown
---
name: name-in-kebab-case
description: 'What the skill does. USE FOR: … DO NOT USE FOR: …'
---
```

- **One subject per skill**, read in full when it triggers: ~100 lines and ~1,200 words, 150 lines and 1,800 words at most (`check:agents`); an agent too.
- **A core and a reference**: rare cases go in a `reference.md` beside `SKILL.md`; the core names each section with when to read it (`code-style`), each `§` after its own `[reference.md](reference.md)` link, the citations joined by commas. Same limits and citation check (`check:agents`), which reads each `§` after `reference.md` or `./reference.md` (a link, a code span or plain text) as the longest heading the text starts with, ending at a punctuation mark, a backtick, "and", "or" or "then", and checks each section of a list; any other path to a `reference.md`, such as another skill's, is left unchecked.
- **Each rule once**: no `## Checklist`, and no sentence of eight words or more twice in a skill's core and reference, one file or both, where the core gives a summary and a link (`check:agents`; a move left a lead-in twice, #853).
- **Only what the agent does not know**: pgcast's own choices, never a course on Postgres or TypeScript.
- **One rule, one skill**: elsewhere, refer to it by name ("skill `sql-safety`").
- **One default path**, the exception named; the why in one line.
- **Real examples** from the repository, file named in a comment.
- `description` ≤ 350 characters (`npm run check:agents`): it alone triggers the skill.

## Agents

| Agent | Mission |
|---|---|
| `builder` | Builds a step (an issue): plan comment, code, draft PR that closes it; or fixes the blocking items of a review, started afresh; its model and effort in skill `run-step` reference § Models |
| `branch-reviewer` | Senior read-only review with the pgcast lenses, in Conventional Comments; `verify` mode |
| `chores` | Mechanical work: merge from below, CI rerun, regeneration; stops at the first choice |

Ritual of a step: skill `run-step`; on one page for a human: [docs/WORKFLOW.md](../docs/WORKFLOW.md).

## Method checks

- `guard.mjs` refuses before execution what has no exception: `push --force`, `rebase`, `--amend`, `commit` or `merge` with `--no-edit`, npm publication or release, a pushed tag (a `v*` tag starts `release.yml`), writes to generated files (`db.mjs`, `generate.mjs`, `dist/`) or to a `.env`.
- `npm run check:agents` (`scripts/check-agents.mjs`, in CI): skills and agents (frontmatter, description length, size: over 150 lines or 1,800 words fails, cited skills), `AGENTS.md` § Architecture, `CHANGELOG.md` deprecations and duplicate entries, the report's summary, and the tests of the hook and of these checks; each check is a script beside it in `scripts/`.

## Self-improvement

- **Invariants**, never questioned alone: the 6 principles of `AGENTS.md` § Philosophy, 6.6.1 backward compatibility as decision 019 § 2 scopes it, the accepted decisions of `docs/decisions/`.
- **Criterion**: a review remark enters a skill if it prevents a real bug that recurs or has cost dearly, and is general and verifiable. A preference of form does not.
- **Preference**: an automatic check (ESLint, test, `check:agents`); otherwise an existing rule amended; last, a skill line.
- **As soon as ready**: a method change goes out at once, whether the owner asks for it, the watch of Epic #836 shows it or a tool brings a new feature, so that pgcast uses it now.
- **A method PR that moves or cuts a rule** names each new home, found there by a grep of the rule's key phrase; `git log -S` each removed heading for why it was added, since a heading a harness reads (`### Compact instructions`) works only where it is; and diffs Epic #836 against the skills it changes, at each place that states the rule (#841, #842, #844).
- **Batched**: only the agents' "learnings"; they return them apart, the orchestrator writes them in [docs/LEARNINGS.md](../docs/LEARNINGS.md), judged at the end-of-chapter method PR (skill `run-step`).
