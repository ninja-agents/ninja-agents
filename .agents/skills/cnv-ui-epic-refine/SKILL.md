---
name: cnv-ui-epic-refine
description: Create or refine CNV UI Epic with DEV/AUTOMATION/DOC stories
argument-hint: [JIRA-key-or-browse-URL]
arguments: [issue]
user-invocable: true
disable-model-invocation: true
---

# cnv-ui-epic-refine

Read and follow [the canonical workflow](references/agent-workflow.md).

Select `$cnv-ui-epic-refine` and provide a Feature or Epic key/URL; ask if absent. Feature input creates an Epic after candidate selection; Epic input refines selected standard stories. Default to `CNV v5.2.0` without a release question unless explicitly overridden. Resolve the exact name against fresh destination metadata for both release fields; unavailable/ambiguous or unwritable required changes block without substitution. Epic/DOC use configured owners; DEV/AUTOMATION are explicitly unassigned. Completed stories remain protected unless individually included.

Research only the working tree at `config.repository.path`, resolved from the repository root. Verify local HEAD and repository identity via `origin` or a user-named local remote, report clean/dirty provenance and distinguish uncommitted edits from HEAD. Detached/older HEAD is allowed; missing checkout/selected remote or unexpected identity blocks. No remote fallback, sibling writes or builds. Local evidence does not prove release availability.

Follow inspect → selection/release resolution → local-source research → draft → exact preview → yes/select/abort → guarded apply/read-back. Never write before exact runtime approval.
