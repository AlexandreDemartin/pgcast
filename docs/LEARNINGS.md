# Learnings of the chapter

What the agents returned during the chapter and what waits for its end. Written by the orchestrator, judged and emptied by the method PR (skill `run-step` § End of chapter).

- One line per remark: `<step> — <remark> — <source>` (agent, `file:line`, standard).
- Past about 60 lines of § Learnings, the next step is a method PR on them (skill `run-step` § Finding the step).
- A learning applies only once judged, at the end of the chapter; a method change that is ready does not wait (`.agents/README.md` § Self-improvement).

## Learnings

Candidates for a check, a rule or a skill line.
- #1021 — replay a "7.x did" claim with each opt-in alone and together, so the change lands in the entry of the opt-in that made it (the wrapped form and qualified ORDER BY came from shortcutsUseJson, not topLevelSelectAsRows) — builder
- #1021 — the orchestrator's brief and builder-common disagreed on who marks a PR ready; the brief template should state it once (the orchestrator does) — builder
- #1021 — a check that a generated file is untouched compares it whitespace aside (a CRLF checkout, a formatter's spacing), and a test pins line endings as their own case from the first build — branch-reviewer
- #1025 — a measuring step needs a quiet machine, or quotes only interleaved ratios, memory and sizes: other agents' docs builds spread `bench:runtime` and `bench:types:large` times up to 2000 % — builder
- #1025 — compare two versions inside one process (`bench:types:large -- --aliases`, `bench:runtime -- --config`), not from two separate runs — builder
- #1025 — a brief with long benchmarks tells the builder to start them first and hand over only after the first green commit, not at 80 calls — builder

## Minors kept

Minor review defects, each tagged `form` or `defect` (skill `review-comments`), taken up by the end-of-chapter review.
- #1021 `defect` — a placeholder whose line endings an editor turned to CRLF counts as edited and gets no note (pinned by a test, flagged under Look at) — builder
- #1021 `form` — the brief missed custom-types.md's line describing the placeholder note; the wording sweep found it — builder
- #1021 `defect` — whitespace aside treats a line break as a space, so a break put inside a placeholder's trailing `//` comment (which then fails to compile) still counts as untouched; left as is, the compile error shows it — branch-reviewer
- #1025 `form` — the docs schema has no domain whose CHECK lists its values, so no page can show TS2769 for domain unions in a twoslash block; adding the generator page's `certificate` domain to `website/schema.sql` would allow it — builder
- #1025 `form` — in French docs "ligne" names a table row and a database row alike; refer to a docs table's rows by their name ("les trois premiers gains") — builder
- #1025 `defect` — `docs:translated` puts no U+00A0 between a number and its unit in a table cell, so a French cell can wrap its unit alone; fixed by hand here — orchestrator
