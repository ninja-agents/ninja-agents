import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  inspect,
  issueKey,
  makeJira,
  type Dependencies,
  type JiraClient,
} from "./jira.js";
import {
  WorkflowError,
  buildPlan,
  completed,
  fieldEqual,
  renderPreview,
  roleOf,
  roles,
  validateChangePlan,
  validateConfig,
  validatePayload,
  validateWritable,
  type ChangePlan,
  type Config,
  type Issue,
  type Operation,
  type RefinementDraft,
  type Role,
  type Snapshot,
  type WritableMetadata,
} from "./refinement.js";

const root = resolve(import.meta.dirname, "../../..");
const cache = join(root, "agents/cnv-ui-epic-refine/data/cache");
const runFile = promisify(execFile);
export const productionDependencies: Dependencies = {
  fetcher: fetch,
  env: process.env,
  now: () => new Date(),
  async readJira(args) {
    try {
      const { stdout } = await runFile(
        process.execPath,
        ["--import", "tsx", join(root, "scripts/jira-rest.ts"), ...args],
        {
          cwd: root,
          env: process.env,
          maxBuffer: 32 * 1024 * 1024,
          timeout: 120_000,
        },
      );
      return JSON.parse(stdout) as unknown;
    } catch {
      throw new WorkflowError("ROOT_READ_FAILED", 1);
    }
  },
};
function fail(code: string, exit: 1 | 2 = 2): never {
  throw new WorkflowError(code, exit);
}
const hash = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

function parse(argv: string[]): {
  command: string;
  flags: Record<string, string>;
} {
  const [command, ...args] = argv;
  const options: Record<string, string[]> = {
    inspect: ["config", "issue", "output", "feature"],
    preview: ["snapshot", "draft", "output", "select", "include-completed"],
    apply: ["plan", "plan-sha256", "approved"],
  };
  if (!Object.hasOwn(options, command ?? "")) fail("ARGUMENTS_INVALID", 1);
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i].slice(2);
    if (
      !args[i].startsWith("--") ||
      !options[command].includes(flag) ||
      Object.hasOwn(flags, flag)
    )
      fail("ARGUMENTS_INVALID", 1);
    if (flag === "approved") flags[flag] = "true";
    else {
      const value = args[++i];
      if (!value?.trim() || value.startsWith("--"))
        fail("ARGUMENTS_INVALID", 1);
      flags[flag] = value;
    }
  }
  const required =
    command === "inspect"
      ? ["config", "issue", "output"]
      : command === "preview"
        ? ["snapshot", "draft", "output"]
        : ["plan", "plan-sha256", "approved"];
  if (required.some((key) => !flags[key]))
    fail(
      command === "apply" ? "APPROVAL_AND_HASH_REQUIRED" : "ARGUMENTS_INVALID",
      1,
    );
  return { command, flags };
}

async function ancestors(path: string): Promise<void> {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      fail("ARTIFACT_UNSAFE", 1);
    if (dir === dirname(dir)) break;
  }
}
async function privateDirectory(dir: string): Promise<void> {
  if (dirname(dir) !== cache) fail("RUN_DIRECTORY_OUTSIDE_CACHE", 1);
  await ancestors(join(dir, "artifact"));
  const stat = await lstat(dir);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o7777) !== 0o700
  )
    fail("RUN_DIRECTORY_UNSAFE", 1);
}
async function privateBytes(path: string, artifact = true): Promise<Buffer> {
  const absolute = resolve(path);
  try {
    if (artifact) await privateDirectory(dirname(absolute));
    else await ancestors(absolute);
    const handle = await open(
      absolute,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const before = await handle.stat();
      const safe = (stat: typeof before): boolean =>
        stat.isFile() &&
        stat.uid === process.getuid?.() &&
        stat.nlink === 1 &&
        (stat.mode & 0o7777) === 0o600;
      if (!safe(before)) fail("ARTIFACT_UNSAFE", 1);
      const bytes = await handle.readFile();
      const after = await handle.stat();
      const named = await lstat(absolute);
      if (
        !safe(after) ||
        named.ino !== after.ino ||
        named.dev !== after.dev ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs ||
        !Buffer.from(bytes.toString("utf8")).equals(bytes)
      )
        fail("ARTIFACT_UNSAFE", 1);
      return bytes;
    } finally {
      await handle.close();
    }
  } catch {
    return fail("ARTIFACT_UNSAFE", 1);
  }
}
async function readJson<T>(path: string, artifact = true): Promise<T> {
  const bytes = await privateBytes(path, artifact);
  try {
    return JSON.parse(bytes.toString("utf8")) as T;
  } catch {
    return fail("ARTIFACT_JSON_INVALID", 1);
  }
}
async function syncDirectory(dir: string): Promise<void> {
  const file = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}
async function writeExclusive(path: string, value: unknown): Promise<Buffer> {
  await privateDirectory(dirname(resolve(path)));
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  let file: FileHandle;
  try {
    file = await open(
      path,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
  } catch {
    return fail("ARTIFACT_EXISTS_OR_UNSAFE", 1);
  }
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
  await syncDirectory(dirname(resolve(path)));
  return bytes;
}
async function writeRaw(path: string, text: string): Promise<Buffer> {
  await privateDirectory(dirname(resolve(path)));
  const bytes = Buffer.from(text);
  let file: FileHandle;
  try {
    file = await open(
      path,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
  } catch {
    return fail("ARTIFACT_EXISTS_OR_UNSAFE", 1);
  }
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
  await syncDirectory(dirname(resolve(path)));
  return bytes;
}
async function freshOutput(path: string): Promise<void> {
  const dir = dirname(resolve(path));
  if (dirname(dir) !== cache) fail("RUN_DIRECTORY_OUTSIDE_CACHE", 1);
  await ancestors(join(cache, "artifact"));
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST")
      fail("RUN_DIRECTORY_UNSAFE", 1);
  }
  await privateDirectory(dir);
  if ((await readdir(dir)).length) fail("FRESH_RUN_DIRECTORY_REQUIRED", 1);
}
function sameDirectory(...paths: string[]): void {
  if (new Set(paths.map((p) => dirname(resolve(p)))).size !== 1)
    fail("ARTIFACT_DIRECTORY_MISMATCH", 1);
}
function list(value: string | undefined): string[] {
  if (value === undefined) return [];
  const result = value.split(",");
  if (
    result.some((s) => !s || s !== s.trim()) ||
    new Set(result).size !== result.length
  )
    fail("ARGUMENTS_INVALID", 1);
  return result;
}
function valueOf(issue: Issue, field: string): unknown {
  return field === "description"
    ? issue.native_description
    : issue.fields[field];
}
function conflict(plan: ChangePlan, op: Operation, current: Issue): void {
  if (op.key !== current.key) fail("ISSUE_IDENTITY_CHANGED");
  if (
    op.role !== "epic" &&
    completed(current) &&
    !plan.included_completed_keys.includes(current.key) &&
    op.action === "update"
  )
    fail("STORY_NEWLY_COMPLETED");
  for (const [field, value] of Object.entries(op.baseline))
    if (!fieldEqual(field, value, valueOf(current, field), plan.config))
      fail("RELEVANT_FIELD_CHANGED");
}
async function sourcesUnchanged(
  plan: ChangePlan,
  jira: JiraClient,
  appliedSources = new Map<string, Record<string, unknown>>(),
): Promise<void> {
  for (const baseline of plan.source_baselines) {
    const issue = await jira.issue(
      baseline.key,
      Object.hasOwn(baseline.fields, "description"),
    );
    for (const [field, value] of Object.entries(
      appliedSources.get(baseline.key) ?? baseline.fields,
    ))
      if (!fieldEqual(field, value, valueOf(issue, field), plan.config))
        fail("DRAFTING_SOURCE_CHANGED");
  }
}
function resolvedStillAllowed(
  plan: ChangePlan,
  metadata: WritableMetadata,
): void {
  for (const role of ["epic", "story"] as const) {
    const type = metadata.create[role];
    if (type.id !== plan.resolved.types[role])
      fail("APPROVED_TYPE_UNAVAILABLE");
    for (const key of ["fixVersions", plan.config.fields.target_version]) {
      const matches =
        type.fields[key]?.allowedValues?.filter(
          (v) => v.name === plan.resolved.release.name && v.archived !== true,
        ) ?? [];
      if (matches.length !== 1 || matches[0].id !== plan.resolved.release.id)
        fail("APPROVED_RELEASE_UNAVAILABLE");
    }
  }
  for (const op of plan.operations) {
    if (op.action !== "create" && op.action !== "update") continue;
    const type = metadata.create[op.role === "epic" ? "epic" : "story"];
    const fields =
      op.action === "create" ? type.fields : metadata.edit[op.key!];
    if (!fields) fail("EDIT_METADATA_UNAVAILABLE");
    validateWritable(
      op.parent.kind === "new-epic"
        ? { ...op.fields, parent: { key: plan.feature_key } }
        : op.fields,
      fields,
      plan.config,
      op.action === "create",
    );
  }
}
function isUiCandidate(issue: Issue, plan: ChangePlan): boolean {
  const components = issue.fields.components as { id?: string }[] | undefined;
  const labels = issue.fields.labels as string[] | undefined;
  return (
    (components ?? []).some((c) => c.id === plan.resolved.components.ui.id) ||
    (labels ?? []).some((l) => plan.config.labels.ui.includes(l)) ||
    issue.fields.summary === plan.mappings.epic.summary
  );
}
async function duplicateCheck(
  plan: ChangePlan,
  op: Operation,
  jira: JiraClient,
  epicKey: string | null,
  verifiedKeys: Set<string>,
): Promise<void> {
  if (op.action !== "create") return;
  const issues = await jira.search(
    op.role === "epic"
      ? `parent = ${plan.feature_key} AND project = ${plan.config.jira.project_key} AND issuetype = Epic ORDER BY key`
      : `parent = ${epicKey ?? fail("EPIC_NOT_VERIFIED")} ORDER BY key`,
  );
  const known = new Map(plan.candidates.map((c) => [c.key, c]));
  for (const issue of issues) {
    if (verifiedKeys.has(issue.key)) continue;
    const previous = known.get(issue.key);
    if (
      previous &&
      previous.role === (op.role === "epic" ? "epic" : roleOf(issue)) &&
      previous.summary === issue.fields.summary
    )
      continue;
    const type = issue.fields.issuetype as { name?: string };
    const candidate =
      op.role === "epic"
        ? isUiCandidate(issue, plan)
        : type.name === "Story" &&
          (roleOf(issue) === op.role ||
            issue.fields.summary === plan.mappings[op.role].summary ||
            (op.role === "automation" && roleOf(issue) === "qe"));
    if (candidate) fail("NEW_COMPETING_CANDIDATE");
  }
}
async function writableMetadata(
  jira: JiraClient,
  keys: string[],
): Promise<WritableMetadata> {
  const create = await jira.createMetadata();
  const edit: WritableMetadata["edit"] = {};
  for (const key of new Set(keys)) edit[key] = await jira.editMetadata(key);
  return { create, edit };
}
function snapshotSummary(snapshot: Snapshot): string {
  const suggestions = new Set<string>();
  for (const issue of [snapshot.feature, snapshot.epic]) {
    if (!issue) continue;
    for (const field of ["fixVersions", snapshot.config.fields.target_version])
      for (const version of (issue.fields[field] ?? []) as { name?: string }[])
        if (version.name) suggestions.add(version.name);
  }
  const releases =
    snapshot.create_metadata.epic.fields.fixVersions?.allowedValues
      ?.filter((v) => v.archived !== true)
      .map((v) => v.name)
      .filter((v): v is string => typeof v === "string") ?? [];
  return [
    `Snapshot: ${snapshot.collected_at}`,
    `Scenario: ${snapshot.epic ? "existing Epic" : "Feature creation"}`,
    `Feature parent: ${snapshot.feature?.key ?? "explicit Feature selection required"}`,
    `Epic candidates: ${snapshot.candidates.length}`,
    `Direct children: ${snapshot.children.length}`,
    ...snapshot.children.map(
      (i) =>
        `${i.key}: ${String(i.fields.summary)} (${roleOf(i) ?? "untouched"}${completed(i) ? ", protected completed" : ""})`,
    ),
    `Owners: active and assignable (identities retained only in private snapshot)`,
    `Suggested releases: ${[...suggestions].join(", ") || "none"}`,
    `Available releases: ${releases.join(", ")}`,
    "Use the workflow's default release unless explicitly overridden; validate the exact name against destination metadata. Read candidate descriptions before mapping roles; QE scope requires human assessment.",
  ].join("\n");
}

type Outcome = {
  role: Role;
  key: string | null;
  state: "not_attempted" | "attempted" | "verified" | "failed" | "unverified";
  potentially_created?: boolean;
};
async function apply(
  plan: ChangePlan,
  path: string,
  digest: string,
  deps: Dependencies,
): Promise<number> {
  const journalPath = join(dirname(resolve(path)), "apply-result.json");
  try {
    await lstat(journalPath);
    fail("ATTEMPTED_PLAN_REPLAY_REFUSED", 1);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const config: Config = {
    ...plan.config,
    repository: { path: "../verified-source" },
  };
  const jira = makeJira(config, deps);
  const metadata = await writableMetadata(
    jira,
    plan.operations.filter((o) => o.action === "update").map((o) => o.key!),
  );
  resolvedStillAllowed(plan, metadata);
  const owners = await jira.owners();
  for (const role of ["epic", "doc"] as const)
    if (owners[role].accountId !== plan.resolved.owners[role].accountId)
      fail("APPROVED_OWNER_CHANGED");
  const feature = await jira.issue(plan.feature_key);
  const featureType = feature.fields.issuetype;
  if (
    !featureType ||
    typeof featureType !== "object" ||
    !("name" in featureType) ||
    featureType.name !== "Feature"
  )
    fail("FEATURE_TYPE_CHANGED");
  await sourcesUnchanged(plan, jira);
  if (plan.epic_key) {
    const epic = await jira.issue(plan.epic_key);
    if (
      !fieldEqual(
        "issuetype",
        { id: plan.resolved.types.epic },
        epic.fields.issuetype,
        plan.config,
      ) ||
      !fieldEqual(
        "project",
        { key: plan.config.jira.project_key },
        epic.fields.project,
        plan.config,
      )
    )
      fail("EPIC_IDENTITY_CHANGED");
  }
  for (const op of plan.operations) {
    if (op.key && op.action !== "skip")
      conflict(
        plan,
        op,
        await jira.issue(op.key, Object.hasOwn(op.baseline, "description")),
      );
    if (op.action === "create" && (op.role === "epic" || plan.epic_key))
      await duplicateCheck(plan, op, jira, plan.epic_key, new Set());
  }
  let epicKey = plan.epic_key;
  const verifiedKeys = new Set<string>();
  const appliedSources = new Map<string, Record<string, unknown>>();
  const outcomes: Outcome[] = plan.operations.map((op) => ({
    role: op.role,
    key: op.key,
    state: "not_attempted",
  }));
  let journal: FileHandle | undefined;
  const persist = async (): Promise<void> => {
    if (!journal) {
      journal = await open(
        journalPath,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
        0o600,
      );
      await syncDirectory(dirname(journalPath));
    }
    const stat = await journal.stat();
    if (
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o7777) !== 0o600
    )
      fail("JOURNAL_UNSAFE", 1);
    const bytes = Buffer.from(
      `${JSON.stringify({ schema_version: 1, plan_sha256: digest, updated_at: deps.now().toISOString(), operations: outcomes }, null, 2)}\n`,
    );
    await journal.write(bytes, 0, bytes.length, 0);
    await journal.truncate(bytes.length);
    await journal.sync();
  };
  try {
    for (let index = 0; index < plan.operations.length; index++) {
      const op = plan.operations[index];
      if (op.action === "skip" || op.action === "noop") continue;
      await sourcesUnchanged(plan, jira, appliedSources);
      if (op.key)
        conflict(
          plan,
          op,
          await jira.issue(op.key, Object.hasOwn(op.baseline, "description")),
        );
      await duplicateCheck(plan, op, jira, epicKey, verifiedKeys);
      const fields = { ...op.fields };
      if (op.parent.kind === "new-epic")
        fields.parent = { key: epicKey ?? fail("EPIC_NOT_VERIFIED") };
      validatePayload(plan, op, fields);
      // Refetch edit permissions immediately before the write, without changing approved values.
      if (op.key)
        validateWritable(
          fields,
          await jira.editMetadata(op.key),
          plan.config,
          false,
        );
      outcomes[index].state = "attempted";
      if (op.action === "create") outcomes[index].potentially_created = true;
      await persist();
      try {
        const response = await jira.mutate(op, fields);
        const key = op.key ?? response.key;
        if (
          !key ||
          !/^[A-Z][A-Z0-9_]*-\d+$/.test(key) ||
          !key.startsWith(`${plan.config.jira.project_key}-`)
        )
          fail("WRITE_RESPONSE_INVALID", 1);
        outcomes[index].key = key;
        await persist();
        const readback = await jira.issue(
          key,
          Object.hasOwn(fields, "description"),
        );
        for (const [field, expected] of Object.entries(fields))
          if (
            !fieldEqual(field, expected, valueOf(readback, field), plan.config)
          )
            fail("READBACK_MISMATCH", 1);
        outcomes[index].state = "verified";
        delete outcomes[index].potentially_created;
        verifiedKeys.add(key);
        const source = plan.source_baselines.find(
          (baseline) => baseline.key === key,
        );
        if (source) {
          const expected = { ...(appliedSources.get(key) ?? source.fields) };
          for (const field of Object.keys(expected))
            if (Object.hasOwn(fields, field))
              expected[field] = valueOf(readback, field);
          appliedSources.set(key, expected);
        }
        if (op.role === "epic") epicKey = key;
        await persist();
        process.stdout.write(`${op.role}: verified ${key}\n`);
      } catch (e) {
        outcomes[index].state =
          e instanceof WorkflowError &&
          e.status !== undefined &&
          e.status >= 400 &&
          e.status < 500
            ? "failed"
            : "unverified";
        if (outcomes[index].state === "failed")
          delete outcomes[index].potentially_created;
        await persist();
        process.stdout.write(
          `Stopped; outcomes: ${outcomes.map((o) => `${o.role}=${o.state}${o.key ? ` (${o.key})` : ""}${o.potentially_created ? " (potentially created)" : ""}`).join("; ")}\nFresh inspect, reconciliation and exact approval required; no retry or rollback.\n`,
        );
        throw e;
      }
    }
  } finally {
    await journal?.close();
  }
  if (plan.differences.length)
    process.stdout.write(
      `Remaining standards differences: ${plan.differences.length}\n`,
    );
  return plan.differences.length ? 3 : 0;
}

export async function main(
  argv = process.argv.slice(2),
  deps = productionDependencies,
): Promise<number> {
  try {
    if (
      argv.length === 2 &&
      ["inspect", "preview", "apply"].includes(argv[0]) &&
      argv[1] === "--help"
    ) {
      const usage: Record<string, string> = {
        inspect:
          "--config FILE --issue KEY_OR_HTTPS_BROWSE_URL --output CACHE_RUN/snapshot.json [--feature KEY]",
        preview:
          "--snapshot FILE --draft FILE --output PLAN [--select epic,dev,automation,doc] [--include-completed KEY,KEY]",
        apply:
          "--plan FILE --plan-sha256 SHA256 --approved (only after exact conversational approval)",
      };
      process.stdout.write(
        `cnv-ui-epic-refine ${argv[0]} ${usage[argv[0]]}\nPrivate artifacts: owned 0700 fresh run under agent data/cache; single-link 0600 files.\n`,
      );
      return 0;
    }
    const { command, flags } = parse(argv);
    if (command === "inspect") {
      const config = await readJson<Config>(flags.config, false);
      validateConfig(config);
      issueKey(flags.issue, config.jira.cloud_id);
      if (flags.feature) issueKey(flags.feature, config.jira.cloud_id);
      await freshOutput(flags.output);
      const snapshot = await inspect(config, flags.issue, deps, flags.feature);
      await writeExclusive(flags.output, snapshot);
      process.stdout.write(`${snapshotSummary(snapshot)}\n`);
      return snapshot.feature ? 0 : 2;
    }
    if (command === "preview") {
      sameDirectory(flags.snapshot, flags.draft, flags.output);
      const snapshot = await readJson<Snapshot>(flags.snapshot);
      validateConfig(snapshot.config);
      const draft = await readJson<RefinementDraft>(flags.draft);
      const selected =
        flags.select === undefined
          ? [...roles]
          : (list(flags.select) as Role[]);
      if (!selected.length || selected.some((r) => !roles.includes(r)))
        fail("SELECTION_INVALID", 1);
      const included = list(flags["include-completed"]);
      const fresh = await inspect(
        snapshot.config,
        snapshot.source.key,
        deps,
        draft.feature_key,
      );
      const jira = makeJira(snapshot.config, deps);
      const editKeys = selected.flatMap((role) => {
        const key = draft.issues?.[role]?.key;
        const issue = [snapshot.epic, ...snapshot.children].find(
          (i) => i?.key === key,
        );
        return key &&
          issue &&
          !(role !== "epic" && completed(issue) && !included.includes(key))
          ? [key]
          : [];
      });
      const metadata = await writableMetadata(jira, editKeys);
      const initial = buildPlan(
        {
          ...snapshot,
          feature:
            snapshot.feature?.key === draft.feature_key
              ? snapshot.feature
              : fresh.feature,
        },
        draft,
        metadata,
        selected,
        included,
      );
      for (const op of initial.operations) {
        if (op.key && op.action !== "skip") {
          const current = [fresh.epic, ...fresh.children].find(
            (i) => i?.key === op.key,
          );
          if (!current) fail("MAPPED_ISSUE_DISAPPEARED");
          conflict(initial, op, current);
        }
        if (op.action === "create" && (op.role === "epic" || fresh.epic))
          await duplicateCheck(
            initial,
            op,
            jira,
            fresh.epic?.key ?? null,
            new Set(),
          );
      }
      await sourcesUnchanged(initial, jira);
      const plan = buildPlan(fresh, draft, metadata, selected, included);
      plan.snapshot_at = snapshot.collected_at;
      plan.created_at = deps.now().toISOString();
      validateChangePlan(plan);
      const bytes = await writeExclusive(flags.output, plan);
      const previewMd = `${renderPreview(plan)}\nPlan SHA-256: ${hash(bytes)}\nApproval: yes / select / abort. Changed selection/content/release needs a new plan and approval.\n`;
      await writeRaw(join(dirname(flags.output), "preview.md"), previewMd);
      process.stdout.write(previewMd);
      return plan.differences.length ? 3 : 0;
    }
    const bytes = await privateBytes(flags.plan);
    if (
      !/^[a-f0-9]{64}$/.test(flags["plan-sha256"]) ||
      hash(bytes) !== flags["plan-sha256"]
    )
      fail("PLAN_HASH_MISMATCH", 1);
    let plan: ChangePlan;
    try {
      plan = JSON.parse(bytes.toString("utf8")) as ChangePlan;
    } catch {
      return fail("PLAN_JSON_INVALID", 1);
    }
    validateChangePlan(plan);
    return await apply(plan, flags.plan, flags["plan-sha256"], deps);
  } catch (e) {
    const error =
      e instanceof WorkflowError
        ? e
        : new WorkflowError("INPUT_OR_OPERATION_FAILED", 1);
    process.stderr.write(
      `cnv-ui-epic-refine: ${error.code}${error.status === undefined ? "" : ` (HTTP ${error.status})`}\n`,
    );
    return error.exitCode;
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  process.exitCode = await main();
