---
name: team-update
description: Generate a weekly team status report for leadership (7-day window)
user-invocable: true
---

Generate a concise weekly team report for leadership by collecting the last 7 days of activity across all engineers through the repository scripts.

## Usage

```bash
/team-update
```

No arguments needed - automatically queries all data sources and generates the report.

## What This Does

Launches the `weekly-team-update` agent which:

1. **Fetches activity** from GitHub, GitLab, and Jira, including the active Jira sprint backlog, parent hierarchy for weekly work, and merged outside contributions for the repos listed in `external_contributions.repos`.
2. **Saves data to CSV** in `agents/weekly-team-update/data/cache/` (including `jira-hierarchy.csv`).
3. **Runs `agents/weekly-team-update/scripts/generate-weekly-report.ts`** which deterministically:
   - Filters by date window and resolution
   - Nests PRs under their parent Jira tickets
   - Organizes by product and engineer
   - Generates formatted markdown with a placeholder for the product summary
4. **Runs `agents/weekly-team-update/scripts/finalize-report.ts`** which verifies every backport claim against Jira fix versions, done clones, and merged release-branch PRs, then appends the deterministic `## Recommendations` section.
5. **Writes Summary** — one subsection per configured product in configured order, with compact product bullets and linked Feature and Epic groups.
6. **Validates all links** via `agents/weekly-team-update/scripts/validate-report-links.ts`
7. **Saves to file**: `agents/weekly-team-update/data/output/weekly-update-{YYYY-MM-DD}.md`
8. **Displays** the report

**Time:** Varies with Jira parent lookups.

## Expected Output

A weekly report with:

### Summary

- One subsection per configured product
- Linked Feature and Epic groups for interesting weekly work

### Completed This Week

- Organized by product, then by engineer
- PRs/MRs with merge dates, Jira tickets resolved as Done
- Strict 7-day window: only items merged/resolved in the last 7 days
- **Additional Contributions** — merged PRs from outside contributors in tracked repos, grouped by product and labeled by GitHub login, never attributed to an engineer

### In Progress

- Organized by product, then by engineer
- Open PRs with age, Jira tickets with status

### Blockers & Critical Issues (optional)

- Real external blockers only
- Omitted entirely if no blockers exist

### Recommendations

- Deterministic follow-up table: remaining backports, open backport PRs, PRs awaiting review, stale PRs, stalled tickets

## Critical Rules

1. **Link formatting**: All GitHub PRs, commits, and Jira tickets use markdown hyperlinks with descriptions
   - `[MTV-4458 - UI Show MTV metrics](https://redhat.atlassian.net/browse/MTV-4458)`

2. **Jira resolution field**: Only count `resolution = "Done"` as completed deliverables
   - Report separately: tickets closed as "Cannot Reproduce", "Won't Do", etc.

3. **Privacy**: Anonymize personal issues, name individuals only for positive highlights

## Optional: Publish full report to Google Docs (OMP only)

After report display, OMP may offer Google Docs publishing when all prerequisites pass: connected/authorized `googleWorkspace`, required tool schemas, valid private `publishing.google_docs` config, and successful destination-tab read. Other clients (Claude Code/Cursor/Codex) do not offer this step; explicit request there returns: `Google Docs publishing is OMP-only in this project. Open this repository in OMP with googleWorkspace connected and authorized; this client's project MCP configuration contains GitHub only.` If OMP missing prerequisite: `Google Docs publishing unavailable: OMP requires a connected and authorized googleWorkspace server and access to the configured document tab.`

When eligible, workflow uses exact displayed report, prepares offline payload (`prepare-google-doc.ts prepare`), inspects tab (`inspect_doc_structure` detailed:true + `get_doc_as_markdown` with comments disabled — save JSON envelope's inner object verbatim, check `inspected_tab_id`/`named_ranges`), runs `preflight` (no-op on `already_published`), previews exact report + destination (`/edit?tab=...` without heading fragment) for separate approval, rereads hash/destination, writes one atomic `batch_update_doc` batch with `mcpArguments`, then reads back and runs `verify`. Never auto-OAuth during generation; never use heading fragment as insertion point; no blind retry; never put document/account constants in tracked text; require both a disposable table-layout probe and complete semantic prepend proof (including nested lists) before production; a matching marker or successful batch response alone is insufficient.
