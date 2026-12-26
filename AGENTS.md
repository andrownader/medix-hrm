# Rules for the builder

Build plan: `docs/superpowers/plans/2026-12-26-cloudflare-port.md`
Design: `docs/superpowers/specs/2026-12-26-cloudflare-port-design.md`

1. Do the batch you were asked for, in the order the plan gives, without stopping between its
   tasks. The plan lists the only reasons to stop early. One commit per task at least.
2. Report the whole batch in one file, `docs/reports/batch-N.md`: one section per task, following
   `docs/reports/TEMPLATE.md`, added as each task is finished. In the chat, say only that the
   report is ready.
3. Write the report also when a task fails or is blocked. Say where it stopped and why.
4. If a task is redone after review, add a dated section at the end of the same file. Do not rewrite
   what is already there.
5. Copy test results from the real output. Never write a result you did not see.
6. Never put passwords, keys, tokens, or real employee details in a report, a commit or the code.
7. Steps marked **ASK FIRST** in the plan need the owner's yes in the chat before you do them.
8. Do not open anything outside this folder.
9. The GitHub repository is public by the owner's choice. Before every push, read the diff being
   pushed and check that rule 6 holds. If it does not, do not push: say so in the report.
