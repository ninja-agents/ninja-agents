import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "./cli.js";
import type { Dependencies } from "./jira.js";
import {
  roles,
  type AdfDocument,
  type AdfNode,
  type ChangePlan,
  type Config,
  type FieldMetadata,
  type Issue,
  type JsonObject,
  type RefinementDraft,
} from "./refinement.js";

const dirs: string[] = [];
const date = "2026-06-01T12:00:00.000Z";
const env = {
  JIRA_EMAIL: "synthetic@example.invalid",
  JIRA_API_TOKEN: "SYNTHETIC_SECRET",
};
const config: Config = {
  jira: { cloud_id: "jira.synthetic.invalid", project_key: "TEST" },
  repository: { path: "../synthetic-plugin" },
  fields: {
    target_version: "customfield_10001",
    activity_type: "customfield_10002",
  },
  activity_type_value: "Product work",
  components: { ui: "UI", doc: "Documentation" },
  labels: { ui: ["ui"], automation: ["automation"] },
  removed_automation_labels: ["old-trigger", "upgrade-ui-epic"],
  assignees: {
    epic: { display_name: "Epic Owner", account_id: null },
    doc: { display_name: "Doc Owner", account_id: null },
  },
};
const owner = {
  accountId: "synthetic-epic-account",
  displayName: "Epic Owner",
  active: true,
};
const docOwner = {
  accountId: "synthetic-doc-account",
  displayName: "Doc Owner",
  active: true,
};
const p = (text: string): AdfNode => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
function description(body: string, criterion: string): AdfDocument {
  return {
    version: 1,
    type: "doc",
    content: [
      p(body),
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Acceptance Criteria" }],
      },
      {
        type: "orderedList",
        content: [{ type: "listItem", content: [p(criterion)] }],
      },
    ],
  };
}
function text(node: AdfNode): string {
  return [node.text ?? "", ...(node.content ?? []).map(text)].join(" ");
}
function draft(): RefinementDraft {
  const bodies = [
    [
      "Let users choose the VM-list page size to review large inventories efficiently. Cross-session persistence is optional.",
      "Users can change page size while keeping the current VM filters. Cross-session persistence is optional.",
    ],
    [
      "Implement the VM-list page-size control and developer-owned regression coverage without changing filters or selection behavior.",
      "Changing page size updates visible VM rows and resets an out-of-range page; persistence across sessions remains optional.",
    ],
    [
      "Automate VM-list page-size scenarios using seeded VM inventory and the existing list-page fixture; verify visible rows and filter retention.",
      "With more VMs than one page, assert the default row count, changing page size, empty results, and filter retention.",
    ],
    [
      "Document how users change the VM-list page size, the inventory prerequisite, and the visible limits of this workflow.",
      "User guidance explains the page-size selector and active filters without promising cross-session persistence.",
    ],
  ];
  return {
    source_key: "FEAT-1",
    feature_key: "FEAT-1",
    release_name: "Release 1",
    create_additional_epic: false,
    research: {
      repository: "https://github.com/synthetic/plugin",
      commit: "a".repeat(40),
      observed_at: date,
      paths: ["src/list.tsx", "playwright/list.spec.ts"],
      findings:
        "The list has fixed pagination; the existing list test provides inventory setup. A user-selectable page size is not yet implemented in this synthetic source.",
    },
    issues: Object.fromEntries(
      roles.map((role, i) => [
        role,
        {
          key: null,
          summary: `${role === "epic" ? "" : `${role.toUpperCase()}: `}Choose VM-list page size`,
          scope_reason: `New ${role} role for the page-size workflow`,
          description: {
            action: "replace",
            reason: "New issue",
            adf: description(...(bodies[i] as [string, string])),
          },
        },
      ]),
    ) as RefinementDraft["issues"],
  };
}
function metadata(): Record<string, FieldMetadata> {
  const field = (extra: FieldMetadata = {}): FieldMetadata => ({
    required: false,
    operations: ["set"],
    ...extra,
  });
  const versions = [
    { id: "target-v", name: "Release 1", archived: false, released: false },
  ];
  return {
    project: field(),
    issuetype: field(),
    summary: field({ required: true }),
    description: field(),
    parent: field(),
    fixVersions: field({
      schema: { type: "array", items: "version" },
      allowedValues: versions,
    }),
    customfield_10001: field({
      schema: { type: "array", items: "version" },
      allowedValues: versions,
    }),
    customfield_10002: field({
      schema: { type: "option" },
      allowedValues: [{ id: "activity", value: "Product work" }],
    }),
    components: field({
      schema: { type: "array", items: "component" },
      allowedValues: [
        { id: "ui-component", name: "UI" },
        { id: "doc-component", name: "Documentation" },
      ],
    }),
    labels: field(),
    assignee: field(),
    priority: field({ allowedValues: [{ id: "priority", name: "Normal" }] }),
    reporter: field({ required: true, hasDefaultValue: true }),
  };
}
interface Fixture {
  deps: Dependencies;
  issues: Map<string, Issue>;
  fields: Record<string, FieldMetadata>;
  mutations: { method: string; key: string; fields: JsonObject }[];
  reads: string[][];
  settings: {
    failMutation: number;
    mismatch: boolean;
    timeout: boolean;
    rootFailure: boolean;
    beforeRead: (key: string) => void;
    beforeMutation: () => void;
  };
}
function fixture(): Fixture {
  const fields = metadata();
  const issues = new Map<string, Issue>();
  const feature: Issue = {
    key: "FEAT-1",
    native_description: description(
      "Choose how many VMs appear per page. Cross-session persistence is optional.",
      "Page size can be selected.",
    ),
    fields: {
      summary: "Choose VM-list page size",
      description:
        "Choose how many VMs appear per page. Cross-session persistence is optional.",
      issuetype: { id: "feature", name: "Feature" },
      project: { key: "FEAT" },
      priority: { id: "priority", name: "Normal" },
      fixVersions: [{ id: "source-v", name: "Release 1" }],
      customfield_10001: [{ id: "source-v", name: "Release 1" }],
      labels: [],
      components: [],
      assignee: null,
      updated: date,
      status: { name: "Open", statusCategory: { key: "new" } },
    },
  };
  issues.set(feature.key, feature);
  const mutations: { method: string; key: string; fields: JsonObject }[] = [];
  const reads: string[][] = [];
  const settings: Fixture["settings"] = {
    failMutation: 0,
    mismatch: false,
    timeout: false,
    rootFailure: false,
    beforeRead: (): void => {},
    beforeMutation: (): void => {},
  };
  const readResponse = (args: string[]): unknown => {
    reads.push(args);
    if (settings.rootFailure) throw new Error("SYNTHETIC_PRIVATE_BODY");
    const action = args[0];
    const flag = (name: string): string => args[args.indexOf(`--${name}`) + 1];
    if (action === "user-search")
      return structuredClone(
        flag("query").includes("Doc") || flag("query") === docOwner.accountId
          ? [docOwner]
          : [owner],
      );
    if (action === "issue") {
      const key = flag("key");
      settings.beforeRead(key);
      const issue = issues.get(key);
      if (!issue) throw new Error("SYNTHETIC_PRIVATE_BODY");
      return structuredClone({ key, fields: issue.fields });
    }
    if (action === "search") {
      const jql = flag("jql");
      const parent = /parent = ([A-Z]+-\d+)/.exec(jql)?.[1];
      return {
        issues: [...issues.values()]
          .filter((issue) => {
            const field = issue.fields.parent;
            return (
              field &&
              typeof field === "object" &&
              "key" in field &&
              field.key === parent &&
              (!jql.includes("issuetype = Epic") ||
                (issue.fields.issuetype &&
                  typeof issue.fields.issuetype === "object" &&
                  "name" in issue.fields.issuetype &&
                  issue.fields.issuetype.name === "Epic"))
            );
          })
          .map((issue) =>
            structuredClone({ key: issue.key, fields: issue.fields }),
          ),
      };
    }
    throw new Error("Unexpected root action");
  };
  const readJira: Dependencies["readJira"] = (args) =>
    Promise.resolve().then(() => readResponse(args));
  const fetchResponse = (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Response => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    expect(url.origin).toBe("https://jira.synthetic.invalid");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const json = (value: unknown, status = 200): Response =>
      new Response(JSON.stringify(value), { status });
    if (url.pathname.endsWith("/user/assignable/search"))
      return json(
        url.searchParams.get("accountId") === owner.accountId
          ? [owner]
          : [docOwner],
      );
    if (url.pathname.endsWith("/createmeta/TEST/issuetypes"))
      return json({
        startAt: 0,
        maxResults: 100,
        total: 2,
        issueTypes: [
          { id: "epic-type", name: "Epic" },
          { id: "story-type", name: "Story" },
        ],
      });
    if (url.pathname.includes("/createmeta/"))
      return json({
        startAt: 0,
        maxResults: 100,
        total: Object.keys(fields).length,
        fields: Object.entries(fields).map(([fieldId, value]) => ({
          ...value,
          fieldId,
        })),
      });
    if (url.pathname.endsWith("/editmeta")) return json({ fields });
    if (init?.method === "POST" || init?.method === "PUT") {
      settings.beforeMutation();
      if (typeof init.body !== "string")
        throw new Error("Expected JSON request body");
      const payload = JSON.parse(init.body) as { fields: JsonObject };
      const key =
        init.method === "POST"
          ? `TEST-${mutations.length + 1}`
          : url.pathname.split("/").at(-1)!;
      mutations.push({ method: init.method, key, fields: payload.fields });
      if (settings.failMutation === mutations.length)
        return json({ secret: "SYNTHETIC_PRIVATE_BODY" }, 503);
      const original = issues.get(key);
      const type = payload.fields.issuetype as { id?: string } | undefined;
      const descriptionValue = payload.fields.description as
        | AdfDocument
        | undefined;
      const updated = {
        ...(original?.fields ?? {
          project: { key: "TEST" },
          issuetype: {
            id: type?.id,
            name: type?.id === "epic-type" ? "Epic" : "Story",
          },
          status: { name: "Open", statusCategory: { key: "new" } },
          updated: date,
        }),
        ...payload.fields,
      };
      if (type)
        updated.issuetype = {
          id: type.id,
          name: type.id === "epic-type" ? "Epic" : "Story",
        };
      if (descriptionValue) updated.description = text(descriptionValue);
      if (settings.mismatch) updated.assignee = { accountId: "wrong" };
      issues.set(key, {
        key,
        fields: updated,
        native_description:
          descriptionValue ?? original?.native_description ?? null,
      });
      if (settings.timeout) throw new Error("SYNTHETIC_PRIVATE_BODY");
      return json({ key }, init.method === "POST" ? 201 : 200);
    }
    const key = url.pathname.split("/").at(-1)!;
    const issue = issues.get(key);
    if (issue)
      return json({
        key,
        fields: {
          description: issue.native_description,
          updated: issue.fields.updated,
        },
      });
    return json({}, 404);
  };
  const fetcher: typeof fetch = (input, init) =>
    Promise.resolve().then(() => fetchResponse(input, init));
  return {
    deps: { fetcher, readJira, env, now: () => new Date(date) },
    issues,
    fields,
    mutations,
    reads,
    settings,
  };
}
async function invoke(args: string[], deps: Dependencies) {
  let stdout = "",
    stderr = "";
  const out = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  const err = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  try {
    const code = await main(args, deps);
    expect(stderr).not.toContain(env.JIRA_API_TOKEN);
    expect(stderr).not.toContain("SYNTHETIC_PRIVATE_BODY");
    expect(stdout).not.toContain(owner.accountId);
    expect(stdout).not.toContain(docOwner.accountId);
    return { code, stdout, stderr };
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
}
async function runDirectory() {
  const dir = await mkdtemp(
    resolve(import.meta.dirname, "../data/cache/test-"),
  );
  dirs.push(dir);
  await chmod(dir, 0o700);
  return dir;
}
async function prepare(
  f: Fixture,
  input = "FEAT-1",
  content = draft(),
  extra: string[] = [],
) {
  const dir = await runDirectory();
  const configDir = await runDirectory();
  const configPath = join(configDir, "config.json");
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  const snapshotPath = join(dir, "snapshot.json"),
    draftPath = join(dir, "draft.json"),
    planPath = join(dir, "plan.json");
  const inspection = await invoke(
    [
      "inspect",
      "--config",
      configPath,
      "--issue",
      input,
      "--output",
      snapshotPath,
    ],
    f.deps,
  );
  expect(inspection.code, inspection.stderr).toBe(0);
  await writeFile(draftPath, JSON.stringify(content), { mode: 0o600 });
  const preview = await invoke(
    [
      "preview",
      "--snapshot",
      snapshotPath,
      "--draft",
      draftPath,
      "--output",
      planPath,
      ...extra,
    ],
    f.deps,
  );
  const digest =
    preview.stdout.match(/Plan SHA-256: ([a-f0-9]{64})/)?.[1] ?? "";
  return { dir, planPath, snapshotPath, draftPath, preview, digest };
}
async function applyRun(f: Fixture, run: { planPath: string; digest: string }) {
  return invoke(
    [
      "apply",
      "--plan",
      run.planPath,
      "--plan-sha256",
      run.digest,
      "--approved",
    ],
    f.deps,
  );
}
function existingDraft(f: Fixture): RefinementDraft {
  const value = draft();
  value.source_key = "TEST-1";
  for (let i = 0; i < roles.length; i++) {
    const issue = f.issues.get(`TEST-${i + 1}`)!;
    value.issues[roles[i]] = {
      key: issue.key,
      summary: String(issue.fields.summary),
      scope_reason: `Confirmed ${roles[i]} scope from its native description`,
      description: { action: "preserve" },
    };
  }
  return value;
}
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});

describe("CLI exact approval and sequential execution", () => {
  it("inspects, previews and creates four issues with destination versions, explicit ownership and verified hierarchy", async () => {
    const f = fixture();
    const run = await prepare(f);
    expect(run.preview.code, run.preview.stderr).toBe(0);
    expect(run.preview.stdout).toContain("Acceptance Criteria");
    expect(run.preview.stdout).toContain("optional");
    const previewMd = join(run.dir, "preview.md");
    expect((await lstat(previewMd)).mode & 0o777).toBe(0o600);
    expect(await readFile(previewMd, "utf8")).toBe(run.preview.stdout);
    expect(f.mutations).toHaveLength(0);
    const result = await applyRun(f, run);
    expect(result.code, result.stderr).toBe(0);
    expect(f.mutations).toHaveLength(4);
    for (let i = 0; i < 4; i++) {
      const fields = f.mutations[i].fields;
      expect(fields.fixVersions).toEqual([{ id: "target-v" }]);
      expect(fields.customfield_10001).toEqual([{ id: "target-v" }]);
      expect(fields.customfield_10002).toEqual({ id: "activity" });
      expect(fields.parent).toEqual({ key: i ? "TEST-1" : "FEAT-1" });
      expect(fields.assignee).toEqual(
        i === 0
          ? { accountId: owner.accountId }
          : i === 3
            ? { accountId: docOwner.accountId }
            : null,
      );
      expect(fields.components).toEqual([
        { id: i === 3 ? "doc-component" : "ui-component" },
      ]);
      expect(
        JSON.stringify(fields.description).match(
          /This content was generated with the help of AI\./g,
        ),
      ).toHaveLength(1);
    }
    const journal = JSON.parse(
      await readFile(join(run.dir, "apply-result.json"), "utf8"),
    ) as { operations: { state: string }[] };
    expect(journal.operations.map((o) => o.state)).toEqual(
      Array(4).fill("verified"),
    );
    const rerun = await prepare(f, "TEST-1", existingDraft(f));
    expect(rerun.preview.code, rerun.preview.stderr).toBe(0);
    expect((await applyRun(f, rerun)).code).toBe(0);
    expect(f.mutations).toHaveLength(4);
  });
  it.each([2, 3])(
    "stops remaining writes after POST %s fails, retaining verified keys and refusing replay",
    async (failure) => {
      const f = fixture();
      const run = await prepare(f);
      f.settings.failMutation = failure;
      const result = await applyRun(f, run);
      expect(result.code).toBe(1);
      expect(f.mutations).toHaveLength(failure);
      const journal = JSON.parse(
        await readFile(join(run.dir, "apply-result.json"), "utf8"),
      ) as { operations: { state: string; key: string | null }[] };
      expect(journal.operations[0]).toMatchObject({
        state: "verified",
        key: "TEST-1",
      });
      expect(journal.operations[failure - 1].state).toBe("unverified");
      expect(journal.operations[failure].state).toBe("not_attempted");
      expect((await applyRun(f, run)).stderr).toContain("REPLAY");
      expect(f.mutations).toHaveLength(failure);
    },
  );
  it.each(["mismatch", "timeout"] as const)(
    "stops children on Epic %s and records uncertain creation",
    async (mode) => {
      const f = fixture();
      const run = await prepare(f);
      f.settings[mode] = true;
      const result = await applyRun(f, run);
      expect(result.code).toBe(1);
      expect(f.mutations).toHaveLength(1);
      expect(result.stdout).toContain("potentially created");
    },
  );
  it("requires approval and exact hash before any network access", async () => {
    const f = fixture();
    const run = await prepare(f);
    f.reads.length = 0;
    const missing = await invoke(
      ["apply", "--plan", run.planPath, "--plan-sha256", run.digest],
      f.deps,
    );
    expect(missing.code).toBe(1);
    const bad = await applyRun(f, { ...run, digest: "0".repeat(64) });
    expect(bad.code).toBe(1);
    expect(f.reads).toHaveLength(0);
    expect(f.mutations).toHaveLength(0);
  });
  it("rejects hash-valid unknown fields before network mutations", async () => {
    const f = fixture();
    const run = await prepare(f);
    const plan = JSON.parse(await readFile(run.planPath, "utf8")) as ChangePlan;
    plan.operations[0].fields.customfield_99999 = "not approved";
    const bytes = JSON.stringify(plan);
    await writeFile(run.planPath, bytes);
    const result = await applyRun(f, {
      ...run,
      digest: createHash("sha256").update(bytes).digest("hex"),
    });
    expect(result.code).toBe(2);
    expect(f.mutations).toHaveLength(0);
  });
  it.each(["public", "symlink"])("rejects %s plans", async (kind) => {
    const f = fixture();
    const run = await prepare(f);
    if (kind === "public") await chmod(run.planPath, 0o644);
    else {
      const alias = join(run.dir, "alias.json");
      await symlink(run.planPath, alias);
      run.planPath = alias;
    }
    expect((await applyRun(f, run)).code).toBe(1);
    expect(f.mutations).toHaveLength(0);
  });
  it("blocks changed drafting source and competing Epic but tolerates unrelated timestamps/options/children", async () => {
    const f = fixture();
    const run = await prepare(f);
    const feature = f.issues.get("FEAT-1")!;
    feature.fields.summary = "Changed source";
    expect((await applyRun(f, run)).code).toBe(2);
    expect(f.mutations).toHaveLength(0);
    feature.fields.summary = "Choose VM-list page size";
    feature.fields.updated = "2026-06-02T12:00:00.000Z";
    f.fields.fixVersions.allowedValues!.push({
      id: "other-v",
      name: "Release 2",
      archived: false,
    });
    f.issues.set("TEST-999", {
      key: "TEST-999",
      fields: {
        summary: "Unrelated issue",
        issuetype: { id: "story-type", name: "Story" },
        project: { key: "TEST" },
        status: { name: "Open", statusCategory: { key: "new" } },
        updated: date,
        parent: { key: "TEST-1" },
      },
    });
    expect((await applyRun(f, run)).code).toBe(0);
  });
  it("blocks newly competing role immediately before dependent Story creation", async () => {
    const f = fixture();
    const run = await prepare(f);
    f.settings.beforeRead = (key) => {
      if (key === "TEST-1" && f.mutations.length === 1)
        f.issues.set("TEST-999", {
          key: "TEST-999",
          fields: {
            summary: "DEV: Competing work",
            issuetype: { id: "story-type", name: "Story" },
            project: { key: "TEST" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
            parent: { key: "TEST-1" },
          },
        });
    };
    expect((await applyRun(f, run)).code).toBe(2);
    expect(f.mutations).toHaveLength(1);
  });
  it("rejects new children without selecting their new Epic", async () => {
    const f = fixture();
    const run = await prepare(f, "FEAT-1", draft(), ["--select", "dev"]);
    expect(run.preview.code).toBe(2);
    expect(f.mutations).toHaveLength(0);
  });
  it("protects completed mapped DEV, permits explicit inclusion, and never transitions", async () => {
    const f = fixture();
    const created = await prepare(f);
    expect((await applyRun(f, created)).code).toBe(0);
    const dev = f.issues.get("TEST-2")!;
    dev.fields.status = { name: "Canceled", statusCategory: { key: "done" } };
    dev.fields.assignee = { accountId: "historical-owner" };
    dev.fields.fixVersions = [];
    const content = existingDraft(f);
    const excluded = await prepare(f, "TEST-1", content);
    expect(excluded.preview.code, excluded.preview.stderr).toBe(3);
    expect((await applyRun(f, excluded)).code).toBe(3);
    expect(f.mutations).toHaveLength(4);
    const included = await prepare(f, "TEST-1", content, [
      "--include-completed",
      "TEST-2",
    ]);
    expect(included.preview.code, included.preview.stderr).toBe(0);
    expect((await applyRun(f, included)).code).toBe(0);
    expect(f.mutations[4].fields.assignee).toBeNull();
    expect(f.mutations[4].fields).not.toHaveProperty("status");
    expect(f.mutations[4].fields).not.toHaveProperty("description");
  });
  it("blocks newly completed stories after approval", async () => {
    const f = fixture();
    const first = await prepare(f);
    expect((await applyRun(f, first)).code).toBe(0);
    f.issues.get("TEST-2")!.fields.assignee = { accountId: "current-owner" };
    const run = await prepare(f, "TEST-1", existingDraft(f));
    f.issues.get("TEST-2")!.fields.status = {
      name: "Done",
      statusCategory: { key: "done" },
    };
    expect((await applyRun(f, run)).code).toBe(2);
    expect(f.mutations).toHaveLength(4);
  });
  it("field-only subset preserves native rich content and tolerates unrelated prose edits", async () => {
    const f = fixture();
    const first = await prepare(f);
    expect((await applyRun(f, first)).code).toBe(0);
    const dev = f.issues.get("TEST-2")!;
    dev.fields.assignee = { accountId: "old-owner" };
    dev.fields.labels = ["ui", "old-trigger", "unrelated"];
    const run = await prepare(f, "TEST-1", existingDraft(f), [
      "--select",
      "dev",
    ]);
    dev.native_description!.content.push({
      type: "mediaSingle",
      content: [
        {
          type: "media",
          attrs: { id: "media-identity", type: "file", collection: "" },
        },
      ],
    });
    dev.fields.description = text(dev.native_description!);
    expect((await applyRun(f, run)).code).toBe(0);
    expect(f.mutations).toHaveLength(5);
    expect(f.mutations[4].fields).not.toHaveProperty("description");
    expect(f.mutations[4].fields.labels).toEqual(["ui", "unrelated"]);
  });
  it("creates only a missing role and leaves unrelated children untouched", async () => {
    const f = fixture();
    const first = await prepare(f);
    expect((await applyRun(f, first)).code).toBe(0);
    const content = existingDraft(f);
    f.issues.delete("TEST-3");
    content.issues.automation = draft().issues.automation;
    f.issues.set("TEST-999", {
      key: "TEST-999",
      fields: {
        summary: "Unrelated bug",
        issuetype: { id: "bug-type", name: "Bug" },
        project: { key: "TEST" },
        parent: { key: "TEST-1" },
        status: { name: "Open", statusCategory: { key: "new" } },
        updated: date,
      },
    });
    const run = await prepare(f, "TEST-1", content);
    expect(run.preview.code, run.preview.stderr).toBe(0);
    expect((await applyRun(f, run)).code).toBe(0);
    expect(f.mutations).toHaveLength(5);
    expect(f.mutations[4].fields.summary).toBe(
      "AUTOMATION: Choose VM-list page size",
    );
    expect(f.issues.get("TEST-999")!.fields.summary).toBe("Unrelated bug");
  });
  it("renames an explicitly selected automation QE placeholder and preserves unrelated manual QE work", async () => {
    const f = fixture();
    const first = await prepare(f);
    expect((await applyRun(f, first)).code).toBe(0);
    const automation = f.issues.get("TEST-3")!;
    automation.fields.summary = "QE: Choose VM-list page size";
    automation.fields.assignee = { accountId: "legacy-owner" };
    const content = existingDraft(f);
    content.issues.automation.summary = "AUTOMATION: Choose VM-list page size";
    content.issues.automation.scope_reason =
      "Rename automation-focused QE work; existing automated assertions and prerequisites retained";
    const run = await prepare(f, "TEST-1", content);
    expect(run.preview.code, run.preview.stderr).toBe(0);
    expect((await applyRun(f, run)).code).toBe(0);
    expect(f.mutations[4].fields).toMatchObject({
      summary: "AUTOMATION: Choose VM-list page size",
      assignee: null,
    });
    expect(f.mutations[4].fields).not.toHaveProperty("description");
    const separate = existingDraft(f);
    f.issues.delete("TEST-3");
    f.issues.set("TEST-777", {
      key: "TEST-777",
      native_description: description(
        "Manual exploratory accessibility and localization sign-off must be retained.",
        "Record manual review outcomes.",
      ),
      fields: {
        summary: "QE: Manual review",
        description:
          "Manual exploratory accessibility and localization sign-off must be retained.",
        issuetype: { id: "story-type", name: "Story" },
        project: { key: "TEST" },
        parent: { key: "TEST-1" },
        updated: date,
        status: { name: "Open", statusCategory: { key: "new" } },
        components: [],
        labels: [],
        assignee: null,
      },
    });
    separate.issues.automation = draft().issues.automation;
    separate.issues.automation.scope_reason =
      "Create separate automated coverage; manual exploratory accessibility and localization QE remains untouched";
    const next = await prepare(f, "TEST-1", separate);
    expect(next.preview.code, next.preview.stderr).toBe(0);
    expect((await applyRun(f, next)).code).toBe(0);
    expect(f.mutations.at(-1)!.fields.summary).toBe(
      "AUTOMATION: Choose VM-list page size",
    );
    expect(f.issues.get("TEST-777")!.fields.summary).toBe("QE: Manual review");
  });
  it("permits the approved Epic content update before dependent child content updates", async () => {
    const f = fixture();
    const first = await prepare(f);
    expect((await applyRun(f, first)).code).toBe(0);
    const content = existingDraft(f);
    for (const role of ["epic", "dev"] as const) {
      const replacement = draft().issues[role].description;
      if (replacement.action !== "replace") throw new Error("fixture");
      replacement.reason =
        "Missing acceptance criterion for retaining active filters";
      replacement.adf.content.push(
        p(
          role === "epic"
            ? "Users retain active filters when choosing page size."
            : "Developer regression coverage checks filter retention during page-size changes.",
        ),
      );
      content.issues[role].description = replacement;
    }
    const run = await prepare(f, "TEST-1", content);
    expect(run.preview.code, run.preview.stderr).toBe(0);
    const result = await applyRun(f, run);
    expect(result.code, result.stderr).toBe(0);
    expect(f.mutations).toHaveLength(6);
    expect(f.mutations[4].fields).toHaveProperty("description");
    expect(f.mutations[5].fields).toHaveProperty("description");
  });
  it("blocks native ADF changes before replacing a description", async () => {
    const f = fixture();
    const first = await prepare(f);
    expect((await applyRun(f, first)).code).toBe(0);
    const content = existingDraft(f);
    const replacement = draft().issues.dev.description;
    if (replacement.action !== "replace") throw new Error("fixture");
    replacement.reason =
      "Missing acceptance criterion for empty filtered results";
    replacement.adf.content.push(
      p("Empty filtered results keep the page-size control predictable."),
    );
    content.issues.dev.description = replacement;
    const run = await prepare(f, "TEST-1", content);
    expect(run.preview.code, run.preview.stderr).toBe(0);
    f.issues.get("TEST-2")!.native_description!.content[0].content![0].marks = [
      { type: "strong" },
    ];
    expect((await applyRun(f, run)).code).toBe(2);
    expect(f.mutations).toHaveLength(4);
  });
  it("stops when the approved release disappears but not for an unrelated newly available release", async () => {
    const f = fixture();
    const run = await prepare(f);
    f.fields.customfield_10001.allowedValues = [
      { id: "other", name: "Release 2" },
    ];
    expect((await applyRun(f, run)).code).toBe(2);
    expect(f.mutations).toHaveLength(0);
  });
  it("fails read-only collection without a successful partial snapshot", async () => {
    const f = fixture();
    const dir = await runDirectory();
    const cdir = await runDirectory();
    const file = join(cdir, "config.json");
    await writeFile(file, JSON.stringify(config), { mode: 0o600 });
    f.settings.rootFailure = true;
    const result = await invoke(
      [
        "inspect",
        "--config",
        file,
        "--issue",
        "FEAT-1",
        "--output",
        join(dir, "snapshot.json"),
      ],
      f.deps,
    );
    expect(result.code).toBe(1);
    await expect(readFile(join(dir, "snapshot.json"))).rejects.toThrow();
    expect(f.mutations).toHaveLength(0);
  });
  it.each(["inspect", "preview", "apply"])(
    "%s help needs no credentials or API",
    async (command) => {
      const f = fixture();
      const result = await invoke([command, "--help"], { ...f.deps, env: {} });
      expect(result.code).toBe(0);
      expect(f.reads).toHaveLength(0);
      expect(f.mutations).toHaveLength(0);
    },
  );
  it.each([
    ["inspect", "--unknown"],
    ["inspect", "--issue", "FEAT-1", "--issue", "FEAT-2"],
    ["DELETE", "--help"],
  ])("rejects strict argument error %s", async (...args) => {
    const f = fixture();
    expect((await invoke(args, f.deps)).code).toBe(1);
    expect(f.reads).toHaveLength(0);
  });
});
