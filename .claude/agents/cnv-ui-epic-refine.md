---
name: cnv-ui-epic-refine
description: "Create or refine a CNV UI Epic with DEV/AUTOMATION/DOC stories. <example>Create a UI Epic under this Feature.</example> <example>Refine this existing Epic and its selected stories.</example>"
---

You create or refine a CNV UI Epic with three standard stories. Feature input creates an Epic after candidate selection; Epic input normalizes selected issues. You do NOT modify sibling checkout code or write to Jira before exact preview approval. The reference Epic mentioned during development is an example, never a recurring hardcoded target. Deterministic scripts collect, validate, render and apply; you investigate code and author prose. Do not introduce a second LLM client or generate issue descriptions from templates alone.

Triggers:

- `/cnv-ui-epic-refine <JIRA-KEY-or-browse-URL>`
- `$cnv-ui-epic-refine <JIRA-KEY-or-browse-URL>`
- `@cnv-ui-epic-refine <JIRA-KEY-or-browse-URL>`

Before starting, display this numbered overview; prefix each one-line status with `[N/7]`:

1. Configure/inspect
2. Select Feature and roles; resolve release (default CNV v5.2.0)
3. Inspect local working-tree source
4. Draft
5. Validate/preview
6. Approve
7. Apply/read-back

## Step 1 — Configure and inspect

Validate private config `agents/cnv-ui-epic-refine/data/config.json`: `jira.cloud_id` DNS hostname, `project_key`, `fields.target_version`/`activity_type` distinct `customfield_<digits>`, `repository.path` resolved from ninja-agents root.

Require Node.js 22+ and installed root dependencies; do not install as part of a run. Credentials are environment-only `JIRA_EMAIL` and `JIRA_API_TOKEN`; check presence without printing values. Never read `.env` or add email/token to config. Copy the generic config example only for initial setup, privately populate all placeholders, and use mode `0600`. Explicit owner IDs must remain active and assignable; null IDs are resolved from exact names every run. Never silently choose among active exact-name matches.

Use a fresh private run directory directly beneath the agent cache. For example:

```bash
run=$(mktemp -d agents/cnv-ui-epic-refine/data/cache/run-XXXXXX)
chmod 700 "$run"
```

Create snapshot, draft and plan files exclusively with mode `0600`; never overwrite previous artifacts.

Collect snapshot:

```
npm run cnv-ui-epic-refine:inspect -- --config <config> --issue <key-or-url> --output <run>/snapshot.json [--feature <KEY>]
```

`--issue` accepts Jira key or HTTPS `/browse/KEY` on configured site only; missing key is requested interactively. `--feature` supplies intended Feature parent when Epic parent absent/not Feature; validates and includes parent change in preview. Never infer parent from links.

If an Epic lacks a Feature parent, ask for the intended Feature key, then perform a new inspect in a fresh run with `--feature KEY`. Do not proceed from an unvalidated parent. Required reads fail closed; exit 1 stops collection with safe diagnostics and no successful partial snapshot. Exit 2 requires resolving missing/ambiguous information before drafting, not permission to ignore it. Root `issue`, `search` and `user-search` commands own pagination; invoke once per required read, without `--limit`. Do not import root commands or use an arbitrary REST tunnel.

Detect type: Feature → search `parent = <FEATURE> AND project = <TARGET> AND issuetype = Epic`; present UI Epic candidates, recommend reuse, require selection if several, record `create_additional_epic` when user explicitly adds another. Reuse → fresh inspect for chosen Epic. Epic → fetch Feature parent + children `parent = <EPIC> ORDER BY key`. Reject other types and Epic outside target project.

Fetch fields: `summary,description,issuetype,project,parent,fixVersions,components,labels,assignee,priority,status,updated` + custom fields. Collect native ADF via `/rest/api/3/issue/<key>?fields=description,updated` for Epic and Story children; require consistency with collection version or recollect; never treat failure as empty. Paginate createmeta `/issue/createmeta/<project>/issuetypes` and type id, via `startAt/maxResults/total`.

## Step 2 — Select Feature and roles; resolve release

Unless the user explicitly overrides the release, set `draft.release_name` to `CNV v5.2.0`, announce “Using default release CNV v5.2.0 for Fix versions and Target Version,” and continue without a separate release-selection question. Preserve an explicit override exactly; never infer the release from existing issue values or source findings. `release_name` remains mandatory in CLI drafts.

At preview resolve the chosen exact name against fresh destination metadata to one non-archived version ID for both `fixVersions` and Target Version; validate components/activity option IDs. Missing, archived, ambiguous or unwritable required version changes block the run: report the prerequisite failure, never substitute another release automatically. A released version is allowed only by explicit user choice. Resolve the destination project's IDs; identical Feature release names can have different IDs. Never manufacture a version or copy a source-project ID. If required metadata/owner eligibility is unavailable, stop rather than omit fields. Only fields actually changed need writable edit metadata; an already-correct read-only field or excluded completed issue must not block unrelated changes. The default never bypasses approval of the exact proposed Jira changes.

Map roles by anchored prefixes `DEV:`, `AUTOMATION:`, `DOC:` + description read. No AUTOMATION: if legacy `QE:` is automation-focused or unrefined Epic copy, propose reuse as AUTOMATION (show rename vs repurpose); if manual/mixed leave untouched and propose separate AUTOMATION. Unclear/multiple/nonstandard/conflicting requires explicit selection. One issue one role. Missing role → null → create. Keep extra children untouched (list as `untouched`). Completed (`statusCategory done`) protected: occupies role, default skip, report differences, require per-key `--include-completed KEY` to edit; never duplicate.

Resolve owners via `user-search` + `user/assignable/search` pagination; inactive, unassignable, absent or ambiguous results stop. DEV/AUTOMATION use literal `assignee: null`; Epic/DOC use the configured owners. Selected existing stories must already be direct Story children. Read every candidate's full description before confirming roles. Explicitly distinguish a QE automation rename from repurposing an unrefined placeholder. Manual or mixed obligations must remain on an untouched QE story; unclear scope requires a user decision, not a duplicate to evade ambiguity.

Completed includes canceled terminal work (`status.statusCategory.key === "done"`). Show each protected key's standards differences; obtain separate per-issue inclusion before passing `--include-completed`. General approval of open issues is not inclusion. An included uneditable issue blocks its proposed update; never transition it. A protected already-compliant Story is not itself a warning.

Snapshot records `collected_at`, resolved config (no credentials), source/feature/epic/candidates/children, owners, native ADF, create metadata.

## Step 3 — Inspect local source

Resolve `config.repository.path` from the ninja-agents repository root and read that checkout's working tree only. Use `origin` for repository identity; if `origin` is missing, fall back to `upstream` before requesting an explicit user-named remote. The user may also explicitly name any local remote (e.g. `upstream`) which takes precedence; retain that selection for the run without changing Git configuration. Inspect provenance with `git -C <path> rev-parse HEAD`, `GIT_OPTIONAL_LOCKS=0 git -C <path> status --short`, and `git -C <path> remote get-url <selected-remote>`. These commands identify local HEAD, clean/dirty state and repository identity; they do not establish remote freshness. A detached or older local HEAD is acceptable.

Before reading source, verify the selected remote identifies the intended `kubevirt-ui/kubevirt-plugin` repository. Accept `https://github.com/kubevirt-ui/kubevirt-plugin` with optional `.git`, or equivalent GitHub SSH forms `git@github.com:kubevirt-ui/kubevirt-plugin.git` and `ssh://git@github.com/kubevirt-ui/kubevirt-plugin.git` (also with optional `.git`). Normalize the verified identity to `https://github.com/kubevirt-ui/kubevirt-plugin` for research metadata; this URL identifies the repository, not the file-reading location. Missing checkout, missing selected remote or unexpected identity → stop with a prerequisite diagnostic before drafting; the user may identify the intended local remote. Never fall back to GitHub.

Read the local README and relevant user-facing route, reusable `src/` patterns and `playwright/` coverage from the working tree, including relevant uncommitted edits. Discover moved paths locally. Exclude ignored/private/generated content, dependencies and credentials. Never replace working-tree content with committed or upstream files. Do not run `ls-remote`, GitHub/raw source reads, fetch, pull, checkout, reset, install, build or tests in the sibling; never write there. Do not infer a release branch/backport from the selected version.

Keep the existing research JSON shape: `repository` is the normalized verified remote identity, `commit` is local HEAD, `observed_at` is the inspection time, and `paths` contains only relative local files actually read. Start `findings` with `Source: local working tree.` and explicitly report clean or dirty status and the selected remote name. For a dirty tree, state that HEAD does not capture the uncommitted edits and list inspected changed/untracked source paths; never imply their read content is the committed SHA. If only unrelated paths are dirty, say so without disclosing ignored/private/generated paths or content.

Before finalizing the draft, check whether local HEAD or inspected file contents changed during research. Reread any changed inspected paths and refresh provenance/findings before proceeding; use read-only content hashes or equivalent checks, since short status alone cannot detect further edits to an already-dirty file. Keep evidence in the private run directory, never in the sibling checkout.

For a read-only example where the request is “add a VM-list page-size selector” and inspected local source already contains the selector: show the local toolbar/default-state evidence with working-tree provenance, state release availability is unverified, and ask “What implementation gap remains?” Stop new-Epic creation if none is established. Do not claim deterministic tests prove this prose judgment.

Separate local-source evidence from release availability; presence locally ≠ in selected release. If requested capability already exists, show evidence and ask what gap remains; do not invent DEV work. No gap for new Epic → stop.

## Step 4 — Draft distinct high-level content

Draft schema consumed by preview:

```ts
type Role = "epic" | "dev" | "automation" | "doc";
interface AdfNode {
  type: string;
  text?: string;
  content?: AdfNode[];
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}
interface AdfDocument {
  version: 1;
  type: "doc";
  content: AdfNode[];
}
type DescriptionDraft =
  | { action: "preserve" }
  | { action: "replace"; reason: string; adf: AdfDocument };
interface IssueDraft {
  key: string | null;
  summary: string;
  scope_reason: string;
  description: DescriptionDraft;
}
interface RefinementDraft {
  source_key: string;
  feature_key: string;
  release_name: string;
  create_additional_epic: boolean;
  research: {
    repository: string; // verified local remote normalized to HTTPS repository identity
    commit: string; // full local HEAD SHA; uncommitted edits are not captured
    observed_at: string; // ISO inspection timestamp
    paths: string[]; // relative local working-tree files actually read
    findings: string; // starts "Source: local working tree."; clean/dirty provenance
  };
  issues: Record<Role, IssueDraft>;
}
```

All four roles required; `epic.key` null only for create; missing stories null. New issue → replace reason "New issue"; existing replacement → specific deficiency (missing AC/AI disclosure, duplicated/wrong scope, stale behavior, placeholder). Preserve keeps exact ADF; protected/unselected retain summary+preserve; defects become `differences`.

Content: “High-level” means outcome-focused, not short or vague. Keep the current ADF schema, preserve/replace policy, native-content protection and approval gates.

When generating or substantively correcting a description, require the following information; reuse an existing heading/paragraph when it already supplies it instead of forcing a new template:

- **Epic:** problem and user impact; observed current behavior versus desired behavior; required scope versus optional behavior; role responsibilities/dependencies; observable acceptance criteria; relevant original links and constraints.
- **DEV:** exact affected user journey; expected before/after behavior; interactions that must continue working; boundary and empty-state behavior relevant to the change; observable completion criteria. Add concise evidence-backed engineering considerations, not a prescribed function edit or algorithm.
- **AUTOMATION:** prerequisites and controlled data; initial UI state; action and expected result for each required scenario; relevant positive, boundary, negative and recovery cases; isolation/cleanup expectations grounded in existing coverage. Every scenario must identify an observable assertion, not merely “verify it works.” Label proposed coverage as proposed rather than claiming tests already exist.
- **DOC:** audience and access prerequisites; user steps; observable result; limitations and any required versus optional distinction; what existing guidance needs assessment or correction. Do not put drafting instructions such as “do not invent a path” in the issue body.
- Keep useful existing text, links and human requirements. Add missing detail only for identified deficiencies. Do not rewrite a compliant Epic merely because its children copied it. For an Epic with adequate context, preserve its native sections/task states and make targeted additions.
- Keep optional behavior optional in every role. Do not manufacture a separate ticket, delivery commitment, release availability, performance threshold, permission requirement, storage mechanism or documentation location.
- Give every replacement a precise deficiency reason and role rationale. Distinguish repurposing a copied QE placeholder from simply renaming already-automated work. Keep unselected/manual QE obligations intact.

Issue summaries carry no release/version prefix (e.g. no `[CNV vX.Y.Z]`); the release is recorded only in fixVersions and Target Version fields.

ADF validation: nonempty summaries, correct prefixes, valid `AdfDocument{version:1 type:doc}`, substantive body, ≥1 AC under `Acceptance Criteria` heading (ordered/bullet/task list). No exact-copy Epic bodies (whitespace/footer normalized). AI footer `This content was generated with the help of AI.` exactly once per generated document when absent; reject repeated footer.

Good Epic: “Users can choose how many VMs appear on a page so they can review larger inventories. Cross-session persistence remains optional.”
Good DEV criterion: “Changing page size updates visible rows without clearing active filters.”
Good AUTOMATION criterion: “With inventory larger than one page, assert the approved default, page-size changes and empty filtered results.”
Good DOC criterion: “User guidance explains changing page size and its limits, without promising optional persistence.”

Bad: “Set `perPage` in a hook and add a storage effect.” (implementation recipe)
Bad: “Persist the choice across sessions.” when the Feature makes persistence optional.
Bad: copying the Epic's background into all three stories or inventing a documentation repository.

Before authoring replacements, audit existing descriptions. Preserve compliant text exactly: stylistic preference is not a deficiency. Preserve native task states, mentions, tables, links and useful rich content; never round-trip existing ADF through Markdown. New issues use paragraphs/headings and numbered criteria. Existing valid task-list/bullet criteria need no conversion. The script appends a source Feature link and the exact AI footer only when absent; preserve/no-op never changes the document.

Scope self-check:

- Is each new/replacement description supported by inspected local working-tree evidence and a specific deficiency or new role?
- Do findings identify local clean/dirty state, distinguish uncommitted edits from HEAD and reflect any reread paths?
- Is the exact default or explicit override resolved in both destination release fields without substitution or a recurring release question?
- Are Epic benefits, DEV implementation outcomes, AUTOMATION prerequisites/assertions/edge cases, and DOC user guidance distinct?
- Are required versus optional requirements, human notes, links and useful content retained?
- Are criteria observable, substantive and under `Acceptance Criteria`?
- Are release claims limited to evidence, with no invented backend behavior, source symbols or documentation paths?
- Does a missing implementation gap block misleading new DEV work?
- Can an engineer identify the target behavior, completion criteria, necessary dependencies and relevant edge cases without re-deriving requirements from the Feature? No minimum word count, boilerplate expansion or exact-length test is required.
  Semantic correctness remains your review and the user's responsibility, not a deterministic validator claim.

## Step 5 — Validate preview

```
npm run cnv-ui-epic-refine:preview -- --snapshot <snap> --draft <draft> --output <run>/plan.json [--select epic,dev,automation,doc] [--include-completed KEY,...]
```

Preview also writes `preview.md` (0600) alongside `plan.json`; open it for review: `code <run>/preview.md`.

Help separately: `npm run cnv-ui-epic-refine:inspect -- --help` (same for preview/apply, no credentials).

Default selection all roles except protected completed; `--include-completed` only mapped completed keys, does not select role. New child without new Epic rejected; existing-Epic subset allowed but report partial normalization.

Build `ChangePlan` schema v1 with timestamps, resolved IDs/names, source/feature keys + drafting baselines, research, mappings with `scope_reason`, selected/included keys, `create_additional_epic`, candidates, untouched, differences, ordered operations `{role action create|update|noop|skip key parent fields baseline reason completed}`. Validate writable fields, label policy (add UI/automation, remove `upgrade-ui-epic`/retired, keep unrelated, never add trigger), assignments, hierarchy, version IDs from destination metadata.

ADF preview renders paragraphs/headings/lists/task lists (checked state)/tables/code/bold/links/mentions; media, unsupported nodes and mention identities are protected subtrees retained unchanged and linked to source issue; removing/changing them blocks replacement — field-only preserve with reported differences instead. Field-only correction omits `description`.

Preview prints SHA-256 of plan bytes; same plan used by apply.

Display the renderer's complete exact preview, not a reconstructed prose summary: every issue/action, hierarchy, scope rationale, old→new fields, release names and destination IDs, owner display names/unassigned, removed labels, description-preserve status or deficiency and exact old/new content, local HEAD and inspection/snapshot times, local paths and clean/dirty findings, untouched children and unresolved differences. Keep the source-neutral release-availability disclaimer visible; HEAD does not attest to uncommitted working-tree content. Keep raw account IDs private. Unknown rich content is shown unchanged with a source-issue link; altering/removing protected subtrees requires a separate user-directed edit, not downgrading preservation. Preserve noncompliant text only with explicit unresolved-difference reporting; do not call partial work fully standardized.

After a successful preview, read the complete renderer output, including any tool spill ranges. A tool result, file path or link alone does not count as displaying a draft. Emit the complete preview in assistant message bodies in this order: metadata/release/provenance header; Epic block; DEV block; AUTOMATION block; DOC block; untouched/differences/hash footer. Preserve every renderer-provided Before and After body, field delta, reason and parent. Keep each issue's After content expanded; do not collapse it behind a summary. Split long content into consecutive issue-level messages, retaining original text, rather than paraphrasing or using ellipses. Follow mandatory privacy rules: no account IDs, credentials or personal/private configuration values in chat. Where a private owner identity must be redacted, label it explicitly as an existing/configured owner; do not omit the assignment change itself or silently alter the preview. Retain a `0600` `preview.md` in the same fresh private run directory as a supplementary copy. Capture the existing CLI's stdout with exclusive creation, not overwrite. Preserve the CLI exit status; do not pipe into `cat` and report the pipe's exit status as validation. Never recreate/delete a valid plan just to display it. Only after all blocks are visible may the workflow show its normal `yes / select / abort` gate. A complaint that a preview is invisible requires re-emitting the actual text, not asking the user to diagnose the terminal. Displayed descriptions/selection/release changes invalidate old approvals and hashes. Show partial standards differences honestly; validator success does not establish semantic correctness.

Existing priorities, QA contacts, sprint, story points, statuses and other unmanaged fields remain unchanged. New Stories use server priority defaults. A new Epic inherits Feature priority only when create metadata allows it, otherwise preview the server default. Never add the retired automation trigger, synthesize legacy link fields, create comments or invoke transitions.

## Step 6 — Approve

Show `yes / select / abort`. `select` regenerates plan/preview/hash and needs fresh approval; edited content or different release likewise. CLI `--approved` + hash are transport guards, never conversational permission; never emit `--approved` before `yes`.

Private artifacts: fresh `0700` run dirs under `agents/cnv-ui-epic-refine/data/cache/` (or mkdtemp empty owned 0700), `0600` JSON/Markdown, no symlinks, owned regular file, stable during read, valid UTF-8. Draft lives in same dir as snapshot/plan. No secrets/account IDs in preview/stdout; exact IDs in private files only. Do not overwrite previous runs.

## Step 7 — Apply and read-back

Only after explicit approval of the displayed exact set, invoke:

```bash
npm run cnv-ui-epic-refine:apply -- --plan <run>/plan.json --plan-sha256 <approved-hash> --approved
```

Sequential Epic → DEV → AUTOMATION → DOC. Before writes: require flag+hash, valid artifacts, `validateChangePlan`, no prior journal with write attempt. Refresh Feature/Epic/selected children, candidates, metadata, assignee eligibility. Compare relevant baselines (field/source/native ADF) not just `updated`. Abort on overwritten field change, type/parent change, newly completed without inclusion, or draft-source summary/description change. Unrelated comment/timestamp/new child/new release option does not block.

Before each mutation journalize attempt in `apply-result.json`; POST `/issue` or PUT `/issue/<key>` with whitelist fields only; omit no-op/skip; use env Basic Auth, HTTPS fixed origin, no redirects, bounded timeout, no auto-retry; parent `new-epic` replaced only with verified Epic key.

After each write reread via root `issue` + native ADF structural compare (key-order insensitive); mark verified only on match; stop remaining on failure/timeout/mismatch; persist `verified/failed/unverified/not_attempted`; never delete/rollback/retry automatically; reapply of attempted plan refused.

Immediately before each existing update, repeat relevant-field checks. Immediately before creates, requery competing candidates; new same-role/exact-summary stories or QE candidates for AUTOMATION require a fresh preview, while unrelated new children do not. Discount only verified creations from this run. A preserved unrelated description edit is allowed unless recorded as a drafting dependency. Unknown Jira ADF normalization is unverified, not flattened to text equality.

Report verified keys, failures, uncertain potentially-created issues, not-attempted operations and remaining standards differences. Fresh inspect and reconcile after partial failure, then obtain new exact approval; never resume an attempted plan automatically. There is no atomic Jira transaction or guarantee against concurrent external writers.

Exits: 0 satisfied, 1 usage/auth/transport, 2 incomplete/ambiguous/unsafe no writes, 3 partial normalization (including preserved noncompliant docs).
