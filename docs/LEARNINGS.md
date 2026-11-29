# Learnings of the chapter

What the agents returned during the chapter and what waits for its end. Written by the orchestrator, judged and emptied by the method PR (skill `run-step` § End of chapter).

- One line per remark: `<step> — <remark> — <source>` (agent, `file:line`, standard).
- Past about 60 lines of § Learnings, the next step is a method PR on them (skill `run-step` § Finding the step).
- A learning applies only once judged, at the end of the chapter; a method change that is ready does not wait (`.agents/README.md` § Self-improvement).

## Learnings

Candidates for a check, a rule or a skill line.
- #1024 — a replay harness that turns `import.meta.url` into a path uses `fileURLToPath`: `URL.pathname` keeps `%20`, writes outside the project on a path with a space, and fakes a result — builder, branch-reviewer
- #1024 — a CLI replay adds one rerun after the documented manual step (a move, an uninstall), or the "each run" notes and lost bin links never show — builder
- #1024 — a note that greps a file the user edits needs a negative case where the file also holds the right form (both declarations, the old one in a comment), or its advice can create a new error — branch-reviewer
- #1024 — a claim about `skipLibCheck` holds for `.d.ts` output only; replay it under `outExt: '.ts'` before writing it in a note or a doc — branch-reviewer
- #1024 — under a load average of 30, rerun the tests a full `npm test` timed out alone before reading them as failures — builder
- #1021 — replay a "7.x did" claim with each opt-in alone and together, so the change lands in the entry of the opt-in that made it (the wrapped form and qualified ORDER BY came from shortcutsUseJson, not topLevelSelectAsRows) — builder
- #1021 — the orchestrator's brief and builder-common disagreed on who marks a PR ready; the brief template should state it once (the orchestrator does) — builder
- #1021 — a check that a generated file is untouched compares it whitespace aside (a CRLF checkout, a formatter's spacing), and a test pins line endings as their own case from the first build — branch-reviewer
- #1025 — a measuring step needs a quiet machine, or quotes only interleaved ratios, memory and sizes: other agents' docs builds spread `bench:runtime` and `bench:types:large` times up to 2000 % — builder
- #1025 — compare two versions inside one process (`bench:types:large -- --aliases`, `bench:runtime -- --config`), not from two separate runs — builder
- #1025 — a brief with long benchmarks tells the builder to start them first and hand over only after the first green commit, not at 80 calls — builder
- #1023 — before a PR body defers an item to a sibling PR, check the sibling's diff holds it — branch-reviewer
- #1023 — a rename sweep that changes a code block's content also changes its title (`ts [path]`) and the messages quoted beside it — branch-reviewer
- #1023 — a stacked docs PR whose base links an anchor a later PR adds fails `docs:build`; the brief says which base failures to expect — builder
- #1023 — merging master into a branch that holds a squashed PR's commits unsquashed can bring back a line the branch deleted with no conflict; compare `git diff -U0 <merged parent> <old tip>` with `git diff -U0 origin/master <merge>` — builder
- #1022 — after a folder rename, grep the whole repo for the old path, tool configs and `.agents/` included (`context7.json`), not only the folder's tree — branch-reviewer
- #1022 — an extension's docs describing its next release's default merge with that release's code change, not the core's: the site deploys at merge, npm shows a README at release — branch-reviewer
- #1026 `defect` — a CI step that swaps one dependency with `npm install --no-save --package-lock=false` resolves the whole tree again, so a peer moves to its new `latest` the day it ships: typegen's pg 8.6.0 jobs went red on core 8.0.0 an hour after its release; keep the lockfile (`--no-save` alone) — orchestrator
- #1026 `defect` — after `finaliseConfig`, a `?? default` disagrees with the core when a JSON config sets the key to `null`: the spread keeps `null`; ask the installed `finaliseConfig({})` for the default instead of restating it — reviewer
- #1026 — the pre-release consumer probe and the range review both belong before the version PR: the review found two missing CHANGELOG lines for READMEs changed after a release, the CI found the stale-lockfile leg — orchestrator

## Minors kept

Minor review defects, each tagged `form` or `defect` (skill `review-comments`), taken up by the end-of-chapter review.
- #1024 `defect` — a scripted CHANGELOG edit doubled a bracket because its anchor string ended inside the link's syntax; an anchor ends before the next syntax token — builder
- #1024 `defect` — a commit went in with one test red because `; echo exit $?` sat between the test run and the `&&` chain; gate a commit on the test's own exit — builder
- #1024 `form` — a wording change greps each fragment of a message split across lines, not one line, or a quote is missed — builder
- #1024 `defect` — replaying a "silent any under skipLibCheck" claim needs the other mode's folder removed and the imports switched first, or the stale schema merges and hides it — branch-reviewer
- #1024 `form` — `require('<pkg>/package.json')` throws when `exports` doesn't list it; a probe reads the file by its path under `node_modules` — branch-reviewer
- #1021 `defect` — a placeholder whose line endings an editor turned to CRLF counts as edited and gets no note (pinned by a test, flagged under Look at) — builder
- #1021 `form` — the brief missed custom-types.md's line describing the placeholder note; the wording sweep found it — builder
- #1021 `defect` — whitespace aside treats a line break as a space, so a break put inside a placeholder's trailing `//` comment (which then fails to compile) still counts as untouched; left as is, the compile error shows it — branch-reviewer
- #1025 `form` — the docs schema has no domain whose CHECK lists its values, so no page can show TS2769 for domain unions in a twoslash block; adding the generator page's `certificate` domain to `website/schema.sql` would allow it — builder
- #1025 `form` — in French docs "ligne" names a table row and a database row alike; refer to a docs table's rows by their name ("les trois premiers gains") — builder
- #1025 `defect` — `docs:translated` puts no U+00A0 between a number and its unit in a table cell, so a French cell can wrap its unit alone; fixed by hand here — orchestrator
- #1023 `defect` — a twoslash sweep must check a block for `// ---cut---` before treating its lines as hidden — builder
- #1023 `form` — scripted French edits match best on short fragments that avoid the U+00A0 before `:` and `;` — builder
- #1023 `form` — when two stacked PRs edit the same pages, change only the lines still unchanged at the sibling's head and prove it with `git merge-tree` before the push — builder
- #1022 `defect` — in zsh, `"$B:path"` applies the `:w` history modifier; brace it, `"${B}:path"`, and run an overwriting redirect only after the command feeding it succeeds — builder
- #1022 `form` — `docs:schema` never rewrites a placeholder on disk, so a folder rename needs a hand edit of each `declare module` — builder
- #1022 `form` — the chrome-devtools MCP browser is shared between agents; headless Chrome over CDP from a scratch script works with no dependency — builder
- #1026 `form` — the disk filled during the range review (2.4 GB free): stale scratch probes of earlier rounds should be removed at each PR's merge, not left for the session's end — orchestrator
