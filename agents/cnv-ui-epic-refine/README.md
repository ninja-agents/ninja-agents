# cnv-ui-epic-refine

Create a CNV Epic under a Feature with DEV/AUTOMATION/DOC stories, or normalize an existing Epic and selected stories. Code-informed high-level prose with AI disclosure and exact preview before writes.

## Prerequisites

Node.js 22+, installed root dependencies, environment-only `JIRA_EMAIL`/`JIRA_API_TOKEN`, and a private `0600` `data/config.json` populated from `data/config.example.json`. Replace generic placeholders locally; never put credentials in config or print them. The Jira site is a DNS hostname; `repository.path` is resolved from the ninja-agents root. The configured local checkout must be readable and its selected local remote must identify the expected repository. Upstream access is not required; this workflow never modifies or builds the sibling checkout.

Invoke `/cnv-ui-epic-refine <key-or-url>` in Claude Code, select `$cnv-ui-epic-refine` in Codex, or use `@cnv-ui-epic-refine` in Cursor. All clients follow the same canonical workflow.

## Commands

Inspect:

```
npm run cnv-ui-epic-refine:inspect -- --config <config> --issue <key-or-url> --output <run>/snapshot.json [--feature <KEY>]
```

Preview (also writes `preview.md` (0600) alongside `plan.json` — open it for review):

```
npm run cnv-ui-epic-refine:preview -- --snapshot <snap> --draft <draft> --output <run>/plan.json [--select epic,dev,automation,doc] [--include-completed KEY,...]
code <run>/preview.md
```

Apply **only after explicit approval of the displayed exact content/field changes**:

```
npm run cnv-ui-epic-refine:apply -- --plan <plan> --plan-sha256 <hash> --approved
```

Help (each command separately):

```
npm run cnv-ui-epic-refine:inspect -- --help
npm run cnv-ui-epic-refine:preview -- --help
npm run cnv-ui-epic-refine:apply -- --help
```

Tests: `npm run cnv-ui-epic-refine:test`

Preview is the structured-output validator. Its approval flow is **yes / select / abort**. Selection/content/release changes require a new plan file, preview, hash and approval. `--approved` is only a transport guard, never permission to skip that conversation. Implementation/testing authorization does not authorize live issue changes.

## Private config and run directories

Config: `jira.cloud_id`, `project_key`, `repository.path`, `fields.target_version/activity_type` (`customfield_<digits>`), `activity_type_value`, `components.ui/doc`, `labels.ui/automation`, `removed_automation_labels`, `assignees.epic/doc` (`display_name` + `account_id|null` resolved via user-search + assignable check). Fresh `0700` run dirs under `data/cache/` (or mkdtemp empty owned 0700), `0600` JSON/Markdown, no symlinks, no overwrite; draft alongside snapshot/plan.

## Release, roles, scope

The workflow defaults to `CNV v5.2.0`, announces it and continues without a release question. An explicit user override is preserved exactly. The chosen name is resolved against fresh destination metadata for both Fix versions and Target Version; missing, archived, ambiguous or unwritable required version changes block without substituting another release. Feature IDs are never copied. CLI drafts still require `release_name`, and the default never bypasses exact-change approval. Roles are nominated by anchored `DEV:`/`AUTOMATION:`/`DOC:` prefixes and confirmed by reading descriptions. Legacy `QE:` is reused only if automation-focused or an unrefined placeholder; manual/mixed QE work stays untouched with a separate AUTOMATION Story. Ambiguous roles require explicit selection; missing roles are created.

Epic and DOC use configured active, assignable owners; selected DEV/AUTOMATION are explicitly unassigned. Completed/canceled terminal Stories still occupy their roles and default to no edits. Include each completed key separately before proposing changes; `--include-completed` does not select an unselected role. Extra children remain untouched. No transitions, comments, automation-trigger labels or legacy hierarchy fields are supported.

## Source insight

Read the local README and relevant `src/` and `playwright/` working-tree files at `repository.path`, resolved from the ninja-agents root. Use `origin` for repository identity; if `origin` is missing, fall back to `upstream` before requesting an explicit user-named remote. The user may also explicitly name any local remote, which takes precedence; keep that selection for the run without changing Git configuration. Inspect provenance with `git -C <path> rev-parse HEAD`, `GIT_OPTIONAL_LOCKS=0 git -C <path> status --short`, and `git -C <path> remote get-url <selected-remote>`. Verify the expected repository identity, accepting HTTPS or equivalent GitHub SSH URLs and normalizing the URL to HTTPS in research metadata. Missing checkout/selected remote or unexpected identity blocks; detached/older local HEAD does not.

Research records local HEAD, inspection time and only files actually read. Findings start with `Source: local working tree.` and report clean/dirty status and the selected remote name. With uncommitted changes, list inspected changed/untracked source paths and state that HEAD does not capture those edits. Exclude ignored/private/generated content. Reread inspected paths that change during research before finalizing the draft.

No `ls-remote`, GitHub/raw source reads, fetch, pull, checkout, install, builds, tests or writes in the sibling. Never fall back to upstream files or substitute committed content for working-tree edits. Source evidence is not proof of availability in the chosen release. If local source already implements the request, report evidence and ask what gap remains; do not invent DEV work.

Good: “Changing page size updates visible rows without clearing filters; cross-session persistence remains optional.”
Bad: “Add a storage effect in the pagination hook and guarantee persistence,” when persistence is optional.

Scope self-check: distinguish Epic benefit, DEV outcomes, AUTOMATION prerequisites/assertions, and DOC user guidance; keep acceptance criteria observable, preserve required versus optional scope, retain human notes/links, and avoid invented backend behavior or documentation paths. Preserve compliant native ADF exactly. Replacements need a concrete deficiency; protected rich subtrees cannot be removed or changed automatically.

## Gates and recovery

Issue summaries carry no release/version prefix; the release is recorded only in fixVersions and Target Version fields.

Gates: `./node_modules/.bin/tsc --noEmit -p agents/cnv-ui-epic-refine/tsconfig.json`, `npm run lint`, `npm run format:check`, and `npm run cnv-ui-epic-refine:test`.

Apply runs sequentially Epic → DEV → AUTOMATION → DOC with a durable `apply-result.json` journal and field/native-ADF read-back verification. A 2xx is not proof. On failure, stop, retain verified/known keys and report potentially-created issues; never retry, rollback or replay an attempted plan. Fresh inspect, reconciliation and approval are required for remaining work. No atomic Jira transaction or concurrency exclusion is promised.

Exit 0: validated/satisfied; 1: usage/auth/transport/write/read-back failure; 2: incomplete/ambiguous/unsafe/conflicting data, stop further writes; 3: valid output or verified apply with remaining standards differences. Excluded completed Stories that already comply are not warnings.

Privacy: no secrets or account IDs in stdout/logs.

Full workflow: `.claude/agents/cnv-ui-epic-refine.md`
