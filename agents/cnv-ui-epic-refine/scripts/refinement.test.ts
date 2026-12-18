import { describe, expect, it } from "vitest";
import {
  buildPlan,
  equal,
  fieldEqual,
  renderPreview,
  roles,
  validateAdf,
  validateChangePlan,
  validateConfig,
  type AdfDocument,
  type AdfNode,
  type Config,
  type FieldMetadata,
  type Issue,
  type RefinementDraft,
  type Snapshot,
  type WritableMetadata,
} from "./refinement.js";

const footer = "This content was generated with the help of AI.";
const paragraph = (text: string): AdfNode => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
function doc(role: string): AdfDocument {
  return {
    version: 1,
    type: "doc",
    content: [
      paragraph(
        `${role} outcomes for choosing VM-list page size. Cross-session persistence is optional.`,
      ),
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Acceptance Criteria" }],
      },
      {
        type: "orderedList",
        content: [
          {
            type: "listItem",
            content: [
              paragraph(
                `${role} verifies visible rows and retains filters — Unicode ✓`,
              ),
            ],
          },
        ],
      },
      paragraph(footer),
    ],
  };
}
function fixture() {
  const config: Config = {
    jira: { cloud_id: "jira.test.invalid", project_key: "TEST" },
    repository: { path: "../fixture-plugin" },
    fields: { target_version: "customfield_1", activity_type: "customfield_2" },
    activity_type_value: "Product work",
    components: { ui: "UI", doc: "Docs" },
    labels: { ui: ["ui"], automation: ["automation"] },
    removed_automation_labels: ["retired"],
    assignees: {
      epic: { display_name: "Epic Owner", account_id: null },
      doc: { display_name: "Doc Owner", account_id: null },
    },
  };
  const fields: Record<string, FieldMetadata> = Object.fromEntries(
    [
      "project",
      "issuetype",
      "summary",
      "description",
      "parent",
      "labels",
      "assignee",
    ].map((field) => [
      field,
      { operations: ["set"], required: field === "summary" },
    ]),
  );
  fields.fixVersions = {
    operations: ["set"],
    schema: { type: "array", items: "version" },
    allowedValues: [{ id: "target-v", name: "Release 1", archived: false }],
  };
  fields.customfield_1 = structuredClone(fields.fixVersions);
  fields.components = {
    operations: ["set"],
    allowedValues: [
      { id: "ui", name: "UI" },
      { id: "docs", name: "Docs" },
    ],
  };
  fields.customfield_2 = {
    operations: ["set"],
    schema: { type: "option" },
    allowedValues: [{ id: "activity", value: "Product work" }],
  };
  fields.reporter = { required: true, hasDefaultValue: true };
  const feature: Issue = {
    key: "FEAT-1",
    fields: {
      summary: "Choose page size",
      description: "Feature scope",
      issuetype: { id: "feature", name: "Feature" },
      project: { key: "FEAT" },
    },
    native_description: doc("Feature benefit"),
  };
  const snapshot: Snapshot = {
    schema_version: 1,
    collected_at: "2026-06-01T00:00:00.000Z",
    config,
    source: feature,
    feature,
    epic: null,
    children: [],
    candidates: [],
    owners: {
      epic: {
        accountId: "owner-epic",
        displayName: "Epic Owner",
        active: true,
      },
      doc: { accountId: "owner-doc", displayName: "Doc Owner", active: true },
    },
    create_metadata: {
      epic: { id: "epic", name: "Epic", fields },
      story: { id: "story", name: "Story", fields: structuredClone(fields) },
    },
  };
  const draft: RefinementDraft = {
    source_key: "FEAT-1",
    feature_key: "FEAT-1",
    release_name: "Release 1",
    create_additional_epic: false,
    research: {
      repository: "https://github.com/fixture/plugin",
      commit: "a".repeat(40),
      observed_at: snapshot.collected_at,
      paths: ["src/list.tsx"],
      findings:
        "Current source uses a fixed page size; the requested user-selectable size remains an implementation gap in this synthetic fixture.",
    },
    issues: Object.fromEntries(
      roles.map((role) => [
        role,
        {
          key: null,
          summary: `${role === "epic" ? "" : `${role.toUpperCase()}: `}Choose page size`,
          scope_reason: `${role} scope reviewed against current source`,
          description: {
            action: "replace",
            reason: "New issue",
            adf: doc(role),
          },
        },
      ]),
    ) as RefinementDraft["issues"],
  };
  const metadata: WritableMetadata = {
    create: snapshot.create_metadata,
    edit: {},
  };
  return { snapshot, draft, metadata };
}
function existingFixture() {
  const f = fixture();
  const plan = buildPlan(f.snapshot, f.draft, f.metadata, roles, []);
  const issues = plan.operations.map(
    (op, i): Issue => ({
      key: `TEST-${i + 1}`,
      native_description: op.fields.description as AdfDocument,
      fields: {
        ...op.fields,
        description: "Native text",
        parent: { key: i ? "TEST-1" : "FEAT-1" },
        issuetype: { id: i ? "story" : "epic", name: i ? "Story" : "Epic" },
        status: { name: "Open", statusCategory: { key: "new" } },
        updated: f.snapshot.collected_at,
      },
    }),
  );
  f.snapshot.epic = issues[0];
  f.snapshot.source = issues[0];
  f.snapshot.children = issues.slice(1);
  f.draft.source_key = "TEST-1";
  for (let i = 0; i < roles.length; i++) {
    f.draft.issues[roles[i]].key = issues[i].key;
    f.draft.issues[roles[i]].description = { action: "preserve" };
    f.metadata.edit[issues[i].key] = structuredClone(
      f.metadata.create[i ? "story" : "epic"].fields,
    );
  }
  return f;
}
function richDocument(): AdfDocument {
  const value = doc("Developer implementation");
  value.content[2] = {
    type: "taskList",
    attrs: { localId: "tasks" },
    content: [
      {
        type: "taskItem",
        attrs: { localId: "task", state: "DONE" },
        content: [
          {
            type: "text",
            text: "Chosen rows are visible",
            marks: [{ type: "strong" }],
          },
        ],
      },
      {
        type: "taskItem",
        attrs: { localId: "next", state: "TODO" },
        content: [
          {
            type: "text",
            text: "Verify empty filtered result",
            marks: [
              {
                type: "link",
                attrs: { href: "https://example.invalid/scenario" },
              },
            ],
          },
        ],
      },
    ],
  };
  value.content.push({
    type: "table",
    content: [
      {
        type: "tableRow",
        content: [
          {
            type: "tableCell",
            attrs: { colspan: 1, rowspan: 1 },
            content: [paragraph("Unicode naïve — preserved")],
          },
        ],
      },
    ],
  });
  value.content.push({
    type: "paragraph",
    content: [
      {
        type: "mention",
        attrs: { id: "private-mention-identity", text: "@Reviewer" },
      },
    ],
  });
  value.content.push({
    type: "mediaSingle",
    content: [
      {
        type: "media",
        attrs: { id: "media-id", type: "file", collection: "" },
      },
    ],
  });
  value.content.push({
    type: "extension",
    attrs: { extensionType: "synthetic", extensionKey: "rich" },
  });
  return value;
}

describe("native descriptions and exact plans", () => {
  it("builds complete destination-bound fields and preserves native Unicode/link content", () => {
    const f = fixture();
    const plan = buildPlan(f.snapshot, f.draft, f.metadata, roles, []);
    expect(plan.operations.map((op) => op.action)).toEqual([
      "create",
      "create",
      "create",
      "create",
    ]);
    for (const op of plan.operations) {
      expect(op.fields.fixVersions).toEqual([{ id: "target-v" }]);
      expect(op.fields.customfield_1).toEqual([{ id: "target-v" }]);
      expect(JSON.stringify(op.fields.description)).toContain(
        "https://jira.test.invalid/browse/FEAT-1",
      );
      expect(JSON.stringify(op.fields.description).split(footer)).toHaveLength(
        2,
      );
    }
    const preview = renderPreview(plan);
    expect(preview).toContain("Unicode ✓");
    expect(preview).toContain("optional");
    expect(preview).not.toContain("owner-epic");
    expect(preview).toContain("Release 1 (destination ID target-v");
  });
  it.each([
    "Source: local working tree. Status: clean; inspected files match local HEAD.",
    "Source: local working tree. Status: dirty; HEAD does not capture these edits. Inspected changed path: src/list.tsx; inspected untracked path: playwright/list.spec.ts.",
  ])(
    "renders local provenance without claiming current-main evidence: %s",
    (findings) => {
      const f = fixture();
      f.draft.research.paths = ["src/list.tsx", "playwright/list.spec.ts"];
      f.draft.research.findings = findings;
      const preview = renderPreview(
        buildPlan(f.snapshot, f.draft, f.metadata, roles, []),
      );
      expect(preview).toContain(findings);
      expect(preview).toContain(
        "Source evidence only; availability in the selected release is unverified.",
      );
      expect(preview).not.toContain("Current-main");
    },
  );
  it("leaves a compliant rerun as no-ops with no drafting dependencies or footer rewrite", () => {
    const f = existingFixture();
    const original = structuredClone(f.snapshot.children[0].native_description);
    const plan = buildPlan(f.snapshot, f.draft, f.metadata, roles, []);
    expect(plan.operations.every((op) => op.action === "noop")).toBe(true);
    expect(plan.source_baselines).toEqual([]);
    expect(f.snapshot.children[0].native_description).toEqual(original);
  });
  it("preserves rich native ADF for field-only fixes and renders exact editable replacement with protected nodes", () => {
    const f = existingFixture();
    const dev = f.snapshot.children[0];
    dev.native_description = richDocument();
    dev.fields.assignee = { accountId: "old" };
    const fieldsOnly = buildPlan(f.snapshot, f.draft, f.metadata, roles, []);
    expect(fieldsOnly.operations[1].fields).toEqual({ assignee: null });
    expect(fieldsOnly.source_baselines).toEqual([]);
    const next = structuredClone(dev.native_description);
    next.content[0] = paragraph(
      "Implement developer regression checks for list updates while retaining optional persistence.",
    );
    f.draft.issues.dev.description = {
      action: "replace",
      reason: "Stale developer behavior omits filter retention",
      adf: next,
    };
    const plan = buildPlan(f.snapshot, f.draft, f.metadata, roles, []),
      preview = renderPreview(plan);
    expect(preview).toContain("[x] **Chosen rows are visible**");
    expect(preview).toContain(
      "[ ] [Verify empty filtered result](https://example.invalid/scenario)",
    );
    expect(preview).toContain("Unicode naïve");
    expect(preview).toContain("@Reviewer");
    expect(preview).not.toContain("private-mention-identity");
    expect(preview).toContain("unchanged extension rich content");
    expect(preview).toContain("Stale developer behavior");
  });
  it.each(["mediaSingle", "mention", "extension"])(
    "rejects removed protected %s before a plan can be approved",
    (kind) => {
      const f = existingFixture();
      const dev = f.snapshot.children[0];
      dev.native_description = richDocument();
      const next = structuredClone(dev.native_description);
      next.content = next.content.filter(
        (n) => n.type !== kind && !n.content?.some((c) => c.type === kind),
      );
      f.draft.issues.dev.description = {
        action: "replace",
        reason: "Missing updated behavior description",
        adf: next,
      };
      expect(() =>
        buildPlan(f.snapshot, f.draft, f.metadata, roles, []),
      ).toThrow("PROTECTED_CONTENT_CHANGED");
    },
  );
  it("preserves repeated protected nodes and ignores only JSON object key order", () => {
    const f = existingFixture();
    const dev = f.snapshot.children[0];
    dev.native_description = richDocument();
    const media = dev.native_description.content.find(
      (n) => n.type === "mediaSingle",
    )!;
    dev.native_description.content.push(structuredClone(media));
    const next = structuredClone(dev.native_description);
    next.content.pop();
    f.draft.issues.dev.description = {
      action: "replace",
      reason: "Missing additional implementation acceptance criterion",
      adf: next,
    };
    expect(() => buildPlan(f.snapshot, f.draft, f.metadata, roles, [])).toThrow(
      "PROTECTED_CONTENT_CHANGED",
    );
    expect(equal({ attrs: { a: 1, b: 2 } }, { attrs: { b: 2, a: 1 } })).toBe(
      true,
    );
    expect(
      equal({ attrs: { state: "DONE" } }, { attrs: { state: "TODO" } }),
    ).toBe(false);
  });
  it("reports preserved incomplete/copy descriptions instead of silently fixing them", () => {
    const f = existingFixture();
    const copy = {
      version: 1,
      type: "doc",
      content: [
        paragraph(
          "Copied generic scope without acceptance criteria or disclosure.",
        ),
      ],
    } as AdfDocument;
    f.snapshot.epic!.native_description = copy;
    f.snapshot.children[0].native_description = structuredClone(copy);
    const plan = buildPlan(f.snapshot, f.draft, f.metadata, roles, []);
    expect(plan.differences).toContain("dev: missing acceptance criteria");
    expect(plan.differences).toContain("dev: copied role description");
    expect(plan.operations[1].fields).not.toHaveProperty("description");
  });
  it("binds prefix-only title corrections to the Epic title, not unrelated descriptions", () => {
    const f = existingFixture();
    f.snapshot.children[0].fields.summary = "Legacy developer title";
    const plan = buildPlan(f.snapshot, f.draft, f.metadata, roles, []);
    expect(plan.operations[1].fields).toEqual({
      summary: "DEV: Choose page size",
    });
    expect(plan.source_baselines).toEqual([
      { key: "TEST-1", fields: { summary: "Choose page size" } },
    ]);
  });
  it("protects completed legacy summaries without prefix-validation failure and still reports differences", () => {
    const f = existingFixture();
    const child = f.snapshot.children[0];
    child.fields.status = { name: "Canceled", statusCategory: { key: "done" } };
    child.fields.summary = "Legacy developer work";
    child.fields.assignee = { accountId: "historical" };
    f.draft.issues.dev.summary = "Legacy developer work";
    const plan = buildPlan(f.snapshot, f.draft, f.metadata, roles, []);
    expect(plan.operations[1].action).toBe("skip");
    expect(plan.differences).toContain("dev: unresolved summary");
    expect(plan.differences).toContain("dev: unresolved assignee");
    expect(
      plan.operations.some((op) => op.role === "dev" && op.action === "create"),
    ).toBe(false);
  });
  it("does not warn solely because a compliant Story is completed", () => {
    const f = existingFixture();
    f.snapshot.children[0].fields.status = { statusCategory: { key: "done" } };
    const plan = buildPlan(f.snapshot, f.draft, f.metadata, roles, []);
    expect(plan.operations[1].action).toBe("skip");
    expect(plan.differences).toEqual([]);
  });
  it("allows an explicit candidate among multiple roles but rejects creating a duplicate instead of selecting", () => {
    const f = existingFixture();
    f.snapshot.children.push({
      ...structuredClone(f.snapshot.children[0]),
      key: "TEST-99",
    });
    expect(
      buildPlan(f.snapshot, f.draft, f.metadata, roles, []).untouched.map(
        (i) => i.key,
      ),
    ).toContain("TEST-99");
    f.draft.issues.dev = fixture().draft.issues.dev;
    expect(() => buildPlan(f.snapshot, f.draft, f.metadata, roles, [])).toThrow(
      "EXISTING_ROLE_REQUIRES_SELECTION",
    );
  });
  it("requires explicit additional-Epic choice and retains existing candidates for apply checks", () => {
    const f = fixture();
    f.snapshot.candidates.push({
      key: "TEST-90",
      fields: {
        summary: "Another UI Epic",
        components: [{ id: "ui" }],
        labels: [],
      },
    });
    expect(() => buildPlan(f.snapshot, f.draft, f.metadata, roles, [])).toThrow(
      "EXISTING_EPIC_REQUIRES_SELECTION",
    );
    f.draft.create_additional_epic = true;
    expect(
      buildPlan(f.snapshot, f.draft, f.metadata, roles, []).candidates,
    ).toEqual([{ key: "TEST-90", role: "epic", summary: "Another UI Epic" }]);
  });
  it("previews an explicit validated parent correction without touching unmanaged fields", () => {
    const f = existingFixture();
    f.snapshot.epic!.fields.parent = { key: "FEAT-2" };
    const plan = buildPlan(f.snapshot, f.draft, f.metadata, roles, []);
    expect(plan.operations[0].fields).toEqual({ parent: { key: "FEAT-1" } });
    expect(renderPreview(plan)).toContain(
      'parent: {"key":"FEAT-2"} → {"key":"FEAT-1"}',
    );
  });
  it("requires only changed update fields to be writable and ignores protected issue edit metadata", () => {
    const f = existingFixture();
    f.snapshot.children[0].fields.assignee = { accountId: "old" };
    f.metadata.edit["TEST-2"] = { assignee: { operations: ["set"] } };
    expect(
      buildPlan(f.snapshot, f.draft, f.metadata, roles, []).operations[1]
        .fields,
    ).toEqual({ assignee: null });
    f.snapshot.children[0].fields.status = { statusCategory: { key: "done" } };
    delete f.metadata.edit["TEST-2"];
    expect(
      buildPlan(f.snapshot, f.draft, f.metadata, roles, []).operations[1]
        .action,
    ).toBe("skip");
    expect(() =>
      buildPlan(f.snapshot, f.draft, f.metadata, roles, ["TEST-2"]),
    ).toThrow("EDIT_METADATA_REQUIRED");
  });
  it("reports deliberately skipped missing roles and rejects unknown included-completed keys", () => {
    const f = fixture();
    const plan = buildPlan(f.snapshot, f.draft, f.metadata, ["epic"], []);
    expect(plan.differences).toContain("dev: missing unselected role");
    expect(() =>
      buildPlan(f.snapshot, f.draft, f.metadata, roles, ["TEST-99"]),
    ).toThrow("COMPLETED_SELECTION_INVALID");
  });
  it.each(["absent", "duplicate", "archived", "source-id"])(
    "rejects %s destination release metadata",
    (mode) => {
      const f = fixture();
      const field = f.metadata.create.story.fields.customfield_1;
      if (mode === "absent") field.allowedValues = [];
      if (mode === "duplicate")
        field.allowedValues!.push({ id: "other-v", name: "Release 1" });
      if (mode === "archived") field.allowedValues![0].archived = true;
      if (mode === "source-id") field.allowedValues![0].id = "source-v";
      expect(() =>
        buildPlan(f.snapshot, f.draft, f.metadata, roles, []),
      ).toThrow();
    },
  );
  it("rejects missing required create fields but accepts server defaults", () => {
    const f = fixture();
    f.metadata.create.story.fields.reporter.hasDefaultValue = false;
    expect(() => buildPlan(f.snapshot, f.draft, f.metadata, roles, [])).toThrow(
      "REQUIRED_CREATE_FIELD_MISSING",
    );
  });
  it("permits empty-operations issuetype/project on creates while still rejecting other non-writable create fields", () => {
    const f = fixture();
    for (const type of ["epic", "story"] as const) {
      f.metadata.create[type].fields.issuetype.operations = [];
      f.metadata.create[type].fields.project.operations = [];
    }
    expect(() =>
      buildPlan(f.snapshot, f.draft, f.metadata, roles, []),
    ).not.toThrow();
    for (const type of ["epic", "story"] as const)
      f.metadata.create[type].fields.fixVersions.operations = [];
    expect(() => buildPlan(f.snapshot, f.draft, f.metadata, roles, [])).toThrow(
      "FIELD_NOT_WRITABLE",
    );
  });
  it.each(["commit", "paths", "observed_at"])(
    "rejects missing research %s",
    (field) => {
      const f = fixture();
      const data = f.draft.research as unknown as Record<string, unknown>;
      data[field] = field === "paths" ? [] : "";
      expect(() =>
        buildPlan(f.snapshot, f.draft, f.metadata, roles, []),
      ).toThrow();
    },
  );
  it("rejects copied Epic content, placeholders, missing AC heading, repeated footer and generic rewording reasons", () => {
    const copied = fixture();
    copied.draft.issues.dev.description = structuredClone(
      copied.draft.issues.epic.description,
    );
    expect(() =>
      buildPlan(copied.snapshot, copied.draft, copied.metadata, roles, []),
    ).toThrow("DUPLICATED_ROLE_DESCRIPTION");
    for (const mode of ["placeholder", "heading", "footer"]) {
      const f = fixture();
      const desc = f.draft.issues.dev.description;
      if (desc.action !== "replace") throw new Error("fixture");
      if (mode === "placeholder")
        desc.adf.content[0] = paragraph("TODO add implementation details");
      if (mode === "heading") desc.adf.content[1].type = "paragraph";
      if (mode === "footer") desc.adf.content.push(paragraph(footer));
      expect(() =>
        buildPlan(f.snapshot, f.draft, f.metadata, roles, []),
      ).toThrow();
    }
    const f = existingFixture();
    f.draft.issues.dev.description = {
      action: "replace",
      reason: "Better wording",
      adf: doc("dev"),
    };
    expect(() => buildPlan(f.snapshot, f.draft, f.metadata, roles, [])).toThrow(
      "DESCRIPTION_DEFICIENCY_REQUIRED",
    );
  });
  it.each(["extra", "method", "assignee", "version", "order", "parent"])(
    "rejects tampered approved plan %s",
    (mode) => {
      const f = fixture();
      const plan = buildPlan(f.snapshot, f.draft, f.metadata, roles, []);
      if (mode === "extra") Object.assign(plan, { extra: true });
      if (mode === "method") plan.operations[0].fields.transition = { id: "x" };
      if (mode === "assignee")
        plan.operations[1].fields.assignee = { accountId: "not-approved" };
      if (mode === "version")
        plan.operations[0].fields.fixVersions = [{ id: "source-v" }];
      if (mode === "order") plan.operations.reverse();
      if (mode === "parent")
        plan.operations[0].fields.parent = { key: "FEAT-2" };
      expect(() => validateChangePlan(plan)).toThrow();
    },
  );
  it("compares managed ID sets independent of order while preserving null and ADF structure", () => {
    const { snapshot } = fixture();
    const c = snapshot.config;
    expect(
      fieldEqual(
        "fixVersions",
        [{ id: "a" }, { id: "b" }],
        [{ id: "b", name: "B" }, { id: "a" }],
        c,
      ),
    ).toBe(true);
    expect(fieldEqual("assignee", null, undefined, c)).toBe(false);
    expect(
      fieldEqual(
        "issuetype",
        { id: "story" },
        { id: "story", name: "Story" },
        c,
      ),
    ).toBe(true);
    const first = doc("dev"),
      second = structuredClone(first);
    second.content[0].content![0].marks = [{ type: "strong" }];
    expect(fieldEqual("description", first, second, c)).toBe(false);
    expect(() => validateAdf({ ...first, extra: "unknown" })).toThrow();
  });
  it.each(["site", "project", "fields", "placeholder", "trigger"])(
    "rejects unsafe configuration %s",
    (mode) => {
      const { snapshot } = fixture();
      const c = snapshot.config;
      if (mode === "site") c.jira.cloud_id = "jira.invalid/path";
      if (mode === "project") c.jira.project_key = "TEST OR 1=1";
      if (mode === "fields") c.fields.activity_type = c.fields.target_version;
      if (mode === "placeholder")
        c.assignees.epic.display_name = "Your Epic owner";
      if (mode === "trigger") c.labels.ui.push("upgrade-ui-epic");
      expect(() => validateConfig(c)).toThrow();
    },
  );
});
