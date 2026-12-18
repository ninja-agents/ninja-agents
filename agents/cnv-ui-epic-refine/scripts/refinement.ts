import { isIP } from "node:net";

export type JsonObject = Record<string, unknown>;
export type Role = "epic" | "dev" | "automation" | "doc";
export const roles: Role[] = ["epic", "dev", "automation", "doc"];
export interface Config {
  jira: { cloud_id: string; project_key: string };
  repository: { path: string };
  fields: { target_version: string; activity_type: string };
  activity_type_value: string;
  components: { ui: string; doc: string };
  labels: { ui: string[]; automation: string[] };
  removed_automation_labels: string[];
  assignees: {
    epic: { display_name: string; account_id: string | null };
    doc: { display_name: string; account_id: string | null };
  };
}
export interface AdfNode {
  type: string;
  text?: string;
  content?: AdfNode[];
  attrs?: JsonObject;
  marks?: { type: string; attrs?: JsonObject }[];
}
export interface AdfDocument {
  version: 1;
  type: "doc";
  content: AdfNode[];
}
export type DescriptionDraft =
  | { action: "preserve" }
  | { action: "replace"; reason: string; adf: AdfDocument };
export interface IssueDraft {
  key: string | null;
  summary: string;
  scope_reason: string;
  description: DescriptionDraft;
}
export interface RefinementDraft {
  source_key: string;
  feature_key: string;
  release_name: string;
  create_additional_epic: boolean;
  research: {
    repository: string;
    commit: string;
    observed_at: string;
    paths: string[];
    findings: string;
  };
  issues: Record<Role, IssueDraft>;
}
export interface Issue {
  key: string;
  fields: JsonObject;
  native_description?: AdfDocument | null;
}
export interface Owner {
  accountId: string;
  displayName: string;
  active: boolean;
}
export interface FieldMetadata {
  fieldId?: string;
  key?: string;
  name?: string;
  required?: boolean;
  hasDefaultValue?: boolean;
  schema?: { type?: string; items?: string; system?: string; custom?: string };
  operations?: string[];
  allowedValues?: JsonObject[];
}
export interface TypeMetadata {
  id: string;
  name: string;
  fields: Record<string, FieldMetadata>;
}
export interface CreateMetadata {
  epic: TypeMetadata;
  story: TypeMetadata;
}
export interface Snapshot {
  schema_version: 1;
  collected_at: string;
  config: Config;
  source: Issue;
  feature: Issue | null;
  epic: Issue | null;
  candidates: Issue[];
  children: Issue[];
  owners: { epic: Owner; doc: Owner };
  create_metadata: CreateMetadata;
}
export interface WritableMetadata {
  create: CreateMetadata;
  edit: Record<string, Record<string, FieldMetadata>>;
}
export interface Operation {
  role: Role;
  action: "create" | "update" | "noop" | "skip";
  key: string | null;
  parent: { kind: "issue"; key: string } | { kind: "new-epic" };
  fields: JsonObject;
  baseline: JsonObject;
  reason: string;
  completed: boolean;
}
export interface ChangePlan {
  schema_version: 1;
  created_at: string;
  snapshot_at: string;
  config: Omit<Config, "repository">;
  resolved: {
    types: { epic: string; story: string };
    release: { id: string; name: string };
    components: {
      ui: { id: string; name: string };
      doc: { id: string; name: string };
    };
    activity: { id: string; name: string };
    owners: { epic: Owner; doc: Owner };
  };
  source_key: string;
  feature_key: string;
  epic_key: string | null;
  source_baselines: { key: string; fields: JsonObject }[];
  research: RefinementDraft["research"];
  mappings: Record<
    Role,
    { key: string | null; summary: string; scope_reason: string }
  >;
  selected_roles: Role[];
  included_completed_keys: string[];
  create_additional_epic: boolean;
  candidates: { key: string; role: Role | "qe" | null; summary: string }[];
  untouched: { key: string; summary: string; status: string }[];
  differences: string[];
  operations: Operation[];
}
export class WorkflowError extends Error {
  constructor(
    readonly code: string,
    readonly exitCode: 1 | 2 = 2,
    readonly status?: number,
  ) {
    super(code);
  }
}
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const FOOTER = "This content was generated with the help of AI.";
const placeholder = /\b(?:TBD|TODO|FIXME|PLACEHOLDER|XXX)\b/i;
function requireValue(
  condition: unknown,
  code = "DATA_INVALID",
): asserts condition {
  if (!condition) throw new WorkflowError(code);
}
function object(value: unknown, code = "DATA_INVALID"): JsonObject {
  requireValue(
    value !== null && typeof value === "object" && !Array.isArray(value),
    code,
  );
  return value as JsonObject;
}
function exact(
  value: unknown,
  keys: string[],
  code = "SCHEMA_INVALID",
): JsonObject {
  const record = object(value, code);
  requireValue(
    Object.keys(record).length === keys.length &&
      keys.every((k) => Object.hasOwn(record, k)),
    code,
  );
  return record;
}
function string(value: unknown): asserts value is string {
  requireValue(
    typeof value === "string" && value.trim().length > 0,
    "STRING_REQUIRED",
  );
}
function strings(value: unknown): asserts value is string[] {
  requireValue(Array.isArray(value), "ARRAY_REQUIRED");
  value.forEach(string);
}
function timestamp(value: unknown): void {
  string(value);
  requireValue(
    /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)),
    "TIMESTAMP_INVALID",
  );
}
function key(value: unknown): asserts value is string {
  string(value);
  requireValue(KEY.test(value), "ISSUE_KEY_INVALID");
}
function namedId(value: unknown): void {
  const v = exact(value, ["id", "name"]);
  string(v.id);
  string(v.name);
}
function owner(value: unknown): void {
  const v = exact(value, ["accountId", "displayName", "active"]);
  string(v.accountId);
  string(v.displayName);
  requireValue(v.active === true, "OWNER_INACTIVE");
}

export function validateConfig(value: unknown): asserts value is Config {
  try {
    const c = exact(value, [
      "jira",
      "repository",
      "fields",
      "activity_type_value",
      "components",
      "labels",
      "removed_automation_labels",
      "assignees",
    ]);
    const jira = exact(c.jira, ["cloud_id", "project_key"]);
    string(jira.cloud_id);
    string(jira.project_key);
    const host = jira.cloud_id;
    requireValue(
      host.length <= 253 &&
        host.includes(".") &&
        !isIP(host) &&
        !/^[\d.]+$/.test(host) &&
        host
          .split(".")
          .every(
            (s) =>
              s.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(s),
          ) &&
        new URL(`https://${host}`).hostname === host.toLowerCase(),
      "CONFIG_SITE_INVALID",
    );
    requireValue(
      /^[A-Z][A-Z0-9_]*$/.test(jira.project_key),
      "CONFIG_PROJECT_INVALID",
    );
    const repo = exact(c.repository, ["path"]);
    string(repo.path);
    const fields = exact(c.fields, ["target_version", "activity_type"]);
    for (const v of Object.values(fields)) {
      string(v);
      requireValue(/^customfield_\d+$/.test(v), "CONFIG_FIELDS_INVALID");
    }
    requireValue(
      fields.target_version !== fields.activity_type,
      "CONFIG_FIELDS_INVALID",
    );
    string(c.activity_type_value);
    const components = exact(c.components, ["ui", "doc"]);
    Object.values(components).forEach(string);
    const labels = exact(c.labels, ["ui", "automation"]);
    Object.values(labels).forEach(strings);
    strings(c.removed_automation_labels);
    const removed = new Set([
      "upgrade-ui-epic",
      ...c.removed_automation_labels,
    ]);
    for (const label of [
      ...(labels.ui as string[]),
      ...(labels.automation as string[]),
    ])
      requireValue(
        !removed.has(label) && !/\s/.test(label),
        "CONFIG_TRIGGER_LABEL",
      );
    const assignees = exact(c.assignees, ["epic", "doc"]);
    for (const a of Object.values(assignees)) {
      const user = exact(a, ["display_name", "account_id"]);
      string(user.display_name);
      if (user.account_id !== null) string(user.account_id);
    }
    const configurableText = [
      host,
      jira.project_key,
      repo.path,
      c.activity_type_value,
      ...Object.values(components),
      ...Object.values(assignees).map((a) => object(a).display_name),
      ...(labels.ui as string[]),
      ...(labels.automation as string[]),
    ];
    requireValue(
      configurableText.every(
        (v) =>
          typeof v === "string" &&
          !placeholder.test(v) &&
          !/your[- ]|example\.com|^PROJECT$|^OWNER$/i.test(v),
      ),
      "CONFIG_PLACEHOLDER",
    );
  } catch (e) {
    throw new WorkflowError(
      e instanceof WorkflowError ? e.code : "CONFIG_INVALID",
      1,
    );
  }
}

export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  )
    return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => equal(v, b[i]))
    );
  const left = a as JsonObject,
    right = b as JsonObject;
  return (
    Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every(
      (k) => Object.hasOwn(right, k) && equal(left[k], right[k]),
    )
  );
}
function property(value: unknown, field: string): unknown {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)[field]
    : undefined;
}
export function fieldEqual(
  field: string,
  a: unknown,
  b: unknown,
  config: Pick<Config, "fields">,
): boolean {
  if (
    [
      "fixVersions",
      "components",
      config.fields.target_version,
      "labels",
    ].includes(field)
  ) {
    if (!Array.isArray(a) || !Array.isArray(b)) return a === b;
    const left = new Set(
      a.map((v: unknown) => (field === "labels" ? v : property(v, "id"))),
    );
    const right = new Set(
      b.map((v: unknown) => (field === "labels" ? v : property(v, "id"))),
    );
    return (
      !left.has(undefined) &&
      !right.has(undefined) &&
      left.size === right.size &&
      [...left].every((v) => right.has(v))
    );
  }
  if (field === "assignee")
    return a === null || b === null
      ? a === b
      : property(a, "accountId") !== undefined &&
          property(a, "accountId") === property(b, "accountId");
  const identity =
    field === "parent" || field === "project"
      ? "key"
      : field === "issuetype" ||
          field === "priority" ||
          field === config.fields.activity_type
        ? "id"
        : null;
  return identity
    ? a == null || b == null
      ? a == null && b == null
      : property(a, identity) !== undefined &&
        property(a, identity) === property(b, identity)
    : equal(a, b);
}
export function roleOf(issue: Issue): Role | "qe" | null {
  const summary = issue.fields.summary;
  if (typeof summary !== "string") return null;
  const prefix = /^(DEV|AUTOMATION|DOC|QE):/.exec(summary)?.[1];
  return prefix ? (prefix.toLowerCase() as Role | "qe") : null;
}
export function completed(issue: Issue): boolean {
  return (
    property(property(issue.fields.status, "statusCategory"), "key") === "done"
  );
}

export function validateAdf(value: unknown): asserts value is AdfDocument {
  const doc = exact(value, ["version", "type", "content"], "ADF_INVALID");
  requireValue(
    doc.version === 1 && doc.type === "doc" && Array.isArray(doc.content),
    "ADF_INVALID",
  );
  function visit(value: unknown, depth: number): void {
    const node = object(value, "ADF_INVALID");
    requireValue(
      depth < 100 &&
        Object.keys(node).every((k) =>
          ["type", "text", "content", "attrs", "marks"].includes(k),
        ),
      "ADF_INVALID",
    );
    string(node.type);
    if (node.text !== undefined || node.type === "text")
      requireValue(typeof node.text === "string", "ADF_INVALID");
    if (node.attrs !== undefined) object(node.attrs, "ADF_INVALID");
    if (node.content !== undefined) {
      requireValue(Array.isArray(node.content), "ADF_INVALID");
      node.content.forEach((n) => visit(n, depth + 1));
    }
    if (node.marks !== undefined) {
      requireValue(Array.isArray(node.marks), "ADF_INVALID");
      for (const raw of node.marks) {
        const mark = object(raw, "ADF_INVALID");
        string(mark.type);
        requireValue(
          Object.keys(mark).every((k) => ["type", "attrs"].includes(k)),
          "ADF_INVALID",
        );
        if (mark.attrs !== undefined) object(mark.attrs, "ADF_INVALID");
      }
    }
  }
  doc.content.forEach((n) => visit(n, 0));
}
function scalar(value: unknown, fallback = ""): string {
  return typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
    ? String(value)
    : fallback;
}
function text(node: AdfNode | AdfDocument): string {
  if ("text" in node && typeof node.text === "string") return node.text;
  if (node.type === "mention")
    return scalar(
      property("attrs" in node ? node.attrs : null, "text"),
      "mention",
    );
  return (node.content ?? [])
    .map(text)
    .join(node.type === "paragraph" || node.type === "heading" ? "" : " ");
}
function contentDifferences(doc: AdfDocument | null | undefined): string[] {
  if (!doc) return ["missing description"];
  validateAdf(doc);
  const differences: string[] = [];
  const heading = doc.content.findIndex(
    (n) =>
      n.type === "heading" &&
      text(n).trim().toLowerCase() === "acceptance criteria",
  );
  const rest = heading < 0 ? [] : doc.content.slice(heading + 1);
  const nextHeading = rest.findIndex((n) => n.type === "heading");
  const criteria = nextHeading < 0 ? rest : rest.slice(0, nextHeading);
  if (
    !criteria.some(
      (n) =>
        ["orderedList", "bulletList", "taskList"].includes(n.type) &&
        n.content?.some((item) => text(item).trim()),
    )
  )
    differences.push("missing acceptance criteria");
  const footerCount = text(doc).split(FOOTER).length - 1;
  if (footerCount !== 1)
    differences.push(
      footerCount ? "repeated AI disclosure" : "missing AI disclosure",
    );
  if (
    !doc.content.some(
      (n, index) =>
        index !== heading &&
        !["orderedList", "bulletList", "taskList"].includes(n.type) &&
        text(n).replace(FOOTER, "").trim().length >= 20 &&
        !text(n).startsWith("Source Feature:"),
    )
  )
    differences.push("missing substantive role body");
  if (placeholder.test(text(doc))) differences.push("placeholder content");
  return differences;
}
const renderedNodes: Record<string, true> = {
  text: true,
  paragraph: true,
  heading: true,
  hardBreak: true,
  bulletList: true,
  orderedList: true,
  listItem: true,
  taskList: true,
  taskItem: true,
  table: true,
  tableRow: true,
  tableHeader: true,
  tableCell: true,
  codeBlock: true,
  blockquote: true,
  rule: true,
};
const renderedMarks: Record<string, true> = {
  strong: true,
  em: true,
  code: true,
  link: true,
  strike: true,
  underline: true,
};
function protectedNodes(doc: AdfDocument | null): AdfNode[] {
  const result: AdfNode[] = [];
  function visit(node: AdfNode): void {
    if (
      !Object.hasOwn(renderedNodes, node.type) ||
      node.marks?.some((m) => !Object.hasOwn(renderedMarks, m.type))
    ) {
      result.push(node);
      return;
    }
    node.content?.forEach(visit);
  }
  doc?.content.forEach(visit);
  return result;
}
function preserveProtected(
  before: AdfDocument | null,
  after: AdfDocument,
): void {
  const remaining = protectedNodes(after);
  for (const node of protectedNodes(before)) {
    const index = remaining.findIndex((n) => equal(n, node));
    requireValue(index >= 0, "PROTECTED_CONTENT_CHANGED");
    remaining.splice(index, 1);
  }
  requireValue(remaining.length === 0, "NEW_UNSUPPORTED_CONTENT");
}
function finalized(
  adf: AdfDocument,
  feature: string,
  site: string,
): AdfDocument {
  validateAdf(adf);
  const footerCount = text(adf).split(FOOTER).length - 1;
  requireValue(footerCount <= 1, "ADF_FOOTER_DUPLICATE");
  const href = `https://${site}/browse/${feature}`;
  function hasLink(node: AdfNode): boolean {
    return (
      node.marks?.some((m) => m.type === "link" && m.attrs?.href === href) ===
        true || node.content?.some(hasLink) === true
    );
  }
  const content = [...adf.content];
  if (!content.some(hasLink))
    content.push({
      type: "paragraph",
      content: [
        { type: "text", text: "Source Feature: " },
        {
          type: "text",
          text: feature,
          marks: [{ type: "link", attrs: { href } }],
        },
      ],
    });
  if (!footerCount)
    content.push({
      type: "paragraph",
      content: [{ type: "text", text: FOOTER }],
    });
  return { ...adf, content };
}
function substantive(doc: AdfDocument): string {
  return doc.content
    .filter(
      (n) =>
        !text(n).startsWith("Source Feature:") && text(n).trim() !== FOOTER,
    )
    .map(text)
    .join(" ")
    .replaceAll(FOOTER, "")
    .replace(/\s+/g, " ")
    .trim();
}
function validateResearch(value: unknown): void {
  const r = exact(
    value,
    ["repository", "commit", "observed_at", "paths", "findings"],
    "RESEARCH_INVALID",
  );
  string(r.repository);
  string(r.commit);
  timestamp(r.observed_at);
  strings(r.paths);
  string(r.findings);
  requireValue(
    /^https:\/\/[^/@?#]+\/[^?#]+$/.test(r.repository) &&
      /^[a-f0-9]{40}$/i.test(r.commit) &&
      r.paths.length > 0 &&
      r.paths.every(
        (p) => !p.startsWith("/") && !p.split("/").includes(".."),
      ) &&
      !placeholder.test(r.findings),
    "RESEARCH_INVALID",
  );
}
function validateDraft(value: unknown): asserts value is RefinementDraft {
  const d = exact(
    value,
    [
      "source_key",
      "feature_key",
      "release_name",
      "create_additional_epic",
      "research",
      "issues",
    ],
    "DRAFT_INVALID",
  );
  key(d.source_key);
  key(d.feature_key);
  string(d.release_name);
  requireValue(typeof d.create_additional_epic === "boolean", "DRAFT_INVALID");
  validateResearch(d.research);
  const issues = exact(d.issues, roles, "DRAFT_ROLES_INVALID");
  for (const raw of Object.values(issues)) {
    const issue = exact(
      raw,
      ["key", "summary", "scope_reason", "description"],
      "DRAFT_ISSUE_INVALID",
    );
    if (issue.key !== null) key(issue.key);
    string(issue.summary);
    string(issue.scope_reason);
    const desc = object(issue.description, "DRAFT_DESCRIPTION_INVALID");
    if (desc.action === "preserve") exact(desc, ["action"]);
    else {
      exact(desc, ["action", "reason", "adf"]);
      requireValue(desc.action === "replace", "DRAFT_DESCRIPTION_INVALID");
      string(desc.reason);
      validateAdf(desc.adf);
      requireValue(
        issue.key === null
          ? desc.reason === "New issue"
          : desc.reason !== "New issue" &&
              desc.reason.length >= 12 &&
              /missing|duplicat|scope|stale|obsolete|placeholder|incorrect|wrong|outdated|disclosure|criteria/i.test(
                desc.reason,
              ),
        "DESCRIPTION_DEFICIENCY_REQUIRED",
      );
    }
    requireValue(
      issue.key !== null || desc.action === "replace",
      "NEW_DESCRIPTION_REQUIRED",
    );
  }
}
function resolveValue(
  meta: TypeMetadata,
  field: string,
  name: string,
  option = false,
): { id: string; name: string } {
  const matches = (meta.fields[field]?.allowedValues ?? []).filter(
    (v) => (option ? v.value : v.name) === name && v.archived !== true,
  );
  requireValue(
    matches.length === 1 &&
      typeof matches[0].id === "string" &&
      matches[0].id.length,
    "METADATA_VALUE_UNAVAILABLE_OR_AMBIGUOUS",
  );
  return { id: matches[0].id, name };
}
export function validateWritable(
  fields: JsonObject,
  metadata: Record<string, FieldMetadata>,
  config: Pick<Config, "fields">,
  creating: boolean,
): void {
  for (const [field, value] of Object.entries(fields)) {
    const meta = metadata[field];
    const isCreateIdentifier =
      creating && (field === "issuetype" || field === "project");
    requireValue(
      meta &&
        (isCreateIdentifier ||
          (creating
            ? !meta.operations || meta.operations.includes("set")
            : meta.operations?.includes("set"))),
      "FIELD_NOT_WRITABLE",
    );
    if (field === config.fields.target_version || field === "fixVersions")
      requireValue(
        meta.schema?.type === "array" && meta.schema.items === "version",
        "VERSION_SCHEMA_INVALID",
      );
    if (field === config.fields.activity_type)
      requireValue(meta.schema?.type === "option", "ACTIVITY_SCHEMA_INVALID");
    if (
      [
        "fixVersions",
        config.fields.target_version,
        "components",
        config.fields.activity_type,
        "priority",
      ].includes(field)
    ) {
      requireValue(
        Array.isArray(meta.allowedValues),
        "ALLOWED_VALUES_UNAVAILABLE",
      );
      const values: unknown[] = Array.isArray(value) ? value : [value];
      for (const entry of values)
        requireValue(
          meta.allowedValues.some(
            (allowed) =>
              allowed.id === property(entry, "id") && allowed.archived !== true,
          ),
          "VALUE_NOT_ALLOWED",
        );
    }
  }
  if (creating)
    for (const [field, meta] of Object.entries(metadata))
      requireValue(
        !meta.required ||
          meta.hasDefaultValue === true ||
          Object.hasOwn(fields, field),
        "REQUIRED_CREATE_FIELD_MISSING",
      );
}
function identity(issue: Issue): JsonObject {
  return {
    issuetype: issue.fields.issuetype,
    project: issue.fields.project,
    parent: issue.fields.parent ?? null,
  };
}
function observed(issue: Issue, field: string): unknown {
  return field === "description"
    ? issue.native_description
    : issue.fields[field];
}

export function buildPlan(
  snapshot: Snapshot,
  draft: RefinementDraft,
  metadata: WritableMetadata,
  selectedRoles: Role[],
  includedCompletedKeys: string[],
): ChangePlan {
  validateConfig(snapshot.config);
  validateDraft(draft);
  timestamp(snapshot.collected_at);
  requireValue(
    snapshot.schema_version === 1 && snapshot.source.key === draft.source_key,
    "DRAFT_SOURCE_MISMATCH",
  );
  requireValue(
    snapshot.feature?.key === draft.feature_key &&
      property(snapshot.feature.fields.issuetype, "name") === "Feature",
    "VALIDATED_FEATURE_REQUIRED",
  );
  requireValue(
    snapshot.epic
      ? snapshot.epic.key === draft.issues.epic.key
      : draft.issues.epic.key === null &&
          draft.feature_key === snapshot.source.key,
    "EPIC_MAPPING_INVALID",
  );
  requireValue(
    selectedRoles.length &&
      selectedRoles.every((r) => roles.includes(r)) &&
      new Set(selectedRoles).size === selectedRoles.length,
    "SELECTION_INVALID",
  );
  requireValue(
    new Set(includedCompletedKeys).size === includedCompletedKeys.length,
    "COMPLETED_SELECTION_INVALID",
  );
  const config = snapshot.config;
  const existing = Object.fromEntries(
    roles.map((role) => [
      role,
      role === "epic"
        ? snapshot.epic
        : (snapshot.children.find(
            (child) => child.key === draft.issues[role].key,
          ) ?? null),
    ]),
  ) as Record<Role, Issue | null>;
  const mapped = new Set<string>();
  for (const role of roles) {
    const d = draft.issues[role],
      issue = existing[role];
    if (d.key !== null) {
      requireValue(
        issue?.key === d.key && !mapped.has(d.key),
        "MAPPING_INVALID_OR_DUPLICATE",
      );
      mapped.add(d.key);
      requireValue(
        property(issue.fields.issuetype, "name") ===
          (role === "epic" ? "Epic" : "Story") &&
          property(issue.fields.project, "key") === config.jira.project_key,
        "MAPPING_TYPE_OR_PROJECT_INVALID",
      );
      if (role !== "epic")
        requireValue(
          property(issue.fields.parent, "key") === snapshot.epic?.key,
          "STORY_NOT_DIRECT_CHILD",
        );
      requireValue(
        Object.hasOwn(issue, "native_description"),
        "NATIVE_DESCRIPTION_REQUIRED",
      );
    } else if (role !== "epic") {
      requireValue(
        !snapshot.children.some(
          (child) =>
            property(child.fields.issuetype, "name") === "Story" &&
            roleOf(child) === role,
        ),
        "EXISTING_ROLE_REQUIRES_SELECTION",
      );
      if (
        role === "automation" &&
        snapshot.children.some((child) => roleOf(child) === "qe")
      )
        requireValue(
          /manual|mixed|separate|retain|untouched/i.test(d.scope_reason),
          "QE_SCOPE_SELECTION_REQUIRED",
        );
    }
  }
  for (const included of includedCompletedKeys)
    requireValue(
      roles.some(
        (r) =>
          r !== "epic" &&
          existing[r]?.key === included &&
          completed(existing[r]),
      ),
      "COMPLETED_SELECTION_INVALID",
    );
  const selected = (role: Role): boolean =>
    selectedRoles.includes(role) &&
    !(
      role !== "epic" &&
      existing[role] &&
      completed(existing[role]) &&
      !includedCompletedKeys.includes(existing[role].key)
    );
  requireValue(
    snapshot.epic ||
      !roles.some((r) => r !== "epic" && selected(r)) ||
      selected("epic"),
    "NEW_CHILD_REQUIRES_NEW_EPIC",
  );
  for (const role of roles) {
    const d = draft.issues[role],
      issue = existing[role];
    if (!selected(role) && issue)
      requireValue(
        d.summary === issue.fields.summary &&
          d.description.action === "preserve",
        "EXCLUDED_ISSUE_MUST_PRESERVE",
      );
    else if (role !== "epic")
      requireValue(
        d.summary === `${role.toUpperCase()}: ${draft.issues.epic.summary}`,
        "ROLE_SUMMARY_INVALID",
      );
    if (d.description.action === "replace") {
      requireValue(!placeholder.test(d.summary), "PLACEHOLDER_CONTENT");
      const doc = finalized(
        d.description.adf,
        draft.feature_key,
        config.jira.cloud_id,
      );
      requireValue(
        contentDifferences(doc).length === 0,
        "DESCRIPTION_STANDARDS_INVALID",
      );
      preserveProtected(issue?.native_description ?? null, doc);
    }
  }
  const finalDocs = roles.map((role) =>
    draft.issues[role].description.action === "replace"
      ? draft.issues[role].description.adf
      : existing[role]?.native_description,
  );
  const copiedRoles = new Set<Role>();
  for (let i = 0; i < roles.length; i++)
    for (let j = i + 1; j < roles.length; j++) {
      const a = finalDocs[i],
        b = finalDocs[j];
      if (a && b && substantive(a) && substantive(a) === substantive(b)) {
        requireValue(
          draft.issues[roles[i]].description.action === "preserve" &&
            draft.issues[roles[j]].description.action === "preserve",
          "DUPLICATED_ROLE_DESCRIPTION",
        );
        copiedRoles.add(roles[i]);
        copiedRoles.add(roles[j]);
      }
    }
  for (const type of [metadata.create.epic, metadata.create.story]) {
    requireValue(
      type?.id &&
        type.name === (type === metadata.create.epic ? "Epic" : "Story"),
      "TYPE_METADATA_INVALID",
    );
    for (const field of ["fixVersions", config.fields.target_version])
      requireValue(
        type.fields[field]?.schema?.type === "array" &&
          type.fields[field].schema?.items === "version",
        "VERSION_SCHEMA_INVALID",
      );
    requireValue(
      type.fields[config.fields.activity_type]?.schema?.type === "option",
      "ACTIVITY_SCHEMA_INVALID",
    );
  }
  const release = resolveValue(
    metadata.create.epic,
    "fixVersions",
    draft.release_name,
  );
  for (const type of [metadata.create.epic, metadata.create.story])
    for (const field of ["fixVersions", config.fields.target_version])
      requireValue(
        resolveValue(type, field, draft.release_name).id === release.id,
        "DESTINATION_VERSION_MISMATCH",
      );
  const ui = resolveValue(
      metadata.create.story,
      "components",
      config.components.ui,
    ),
    doc = resolveValue(
      metadata.create.story,
      "components",
      config.components.doc,
    );
  const activity = resolveValue(
    metadata.create.story,
    config.fields.activity_type,
    config.activity_type_value,
    true,
  );
  requireValue(
    resolveValue(metadata.create.epic, "components", config.components.ui)
      .id === ui.id &&
      resolveValue(
        metadata.create.epic,
        config.fields.activity_type,
        config.activity_type_value,
        true,
      ).id === activity.id,
    "DESTINATION_METADATA_MISMATCH",
  );
  owner(snapshot.owners.epic);
  owner(snapshot.owners.doc);
  const uiCandidates = snapshot.candidates.filter(
    (issue) =>
      ((issue.fields.components as { id: string }[]) ?? []).some(
        (c) => c.id === ui.id,
      ) ||
      ((issue.fields.labels as string[]) ?? []).some((l) =>
        config.labels.ui.includes(l),
      ) ||
      issue.fields.summary === draft.issues.epic.summary,
  );
  requireValue(
    snapshot.epic || !uiCandidates.length || draft.create_additional_epic,
    "EXISTING_EPIC_REQUIRES_SELECTION",
  );
  const planConfig: ChangePlan["config"] = {
    jira: config.jira,
    fields: config.fields,
    activity_type_value: config.activity_type_value,
    components: config.components,
    labels: config.labels,
    removed_automation_labels: config.removed_automation_labels,
    assignees: {
      epic: {
        display_name: snapshot.owners.epic.displayName,
        account_id: snapshot.owners.epic.accountId,
      },
      doc: {
        display_name: snapshot.owners.doc.displayName,
        account_id: snapshot.owners.doc.accountId,
      },
    },
  };
  const differences: string[] = [],
    operations: Operation[] = [];
  const retired = new Set([
    "upgrade-ui-epic",
    ...config.removed_automation_labels,
  ]);
  for (const role of roles) {
    const issue = existing[role],
      d = draft.issues[role];
    const parent: Operation["parent"] =
      role === "epic"
        ? { kind: "issue", key: draft.feature_key }
        : snapshot.epic
          ? { kind: "issue", key: snapshot.epic.key }
          : { kind: "new-epic" };
    const expected: JsonObject = {
      summary:
        role === "epic"
          ? d.summary
          : `${role.toUpperCase()}: ${draft.issues.epic.summary}`,
      fixVersions: [{ id: release.id }],
      [config.fields.target_version]: [{ id: release.id }],
      components: [{ id: role === "doc" ? doc.id : ui.id }],
      [config.fields.activity_type]: { id: activity.id },
      assignee:
        role === "epic" || role === "doc"
          ? { accountId: snapshot.owners[role].accountId }
          : null,
      labels: [
        ...new Set([
          ...((issue?.fields.labels as string[]) ?? []).filter(
            (l) => !retired.has(l),
          ),
          ...(role === "automation"
            ? config.labels.automation
            : config.labels.ui),
        ]),
      ],
      ...(parent.kind === "issue" ? { parent: { key: parent.key } } : {}),
    };
    const changed = Object.fromEntries(
      Object.entries(expected).filter(
        ([field, value]) =>
          !issue || !fieldEqual(field, value, observed(issue, field), config),
      ),
    );
    const isDone = role !== "epic" && issue !== null && completed(issue);
    if (!selected(role)) {
      if (!issue) differences.push(`${role}: missing unselected role`);
      else {
        for (const field of Object.keys(changed))
          differences.push(`${role}: unresolved ${field}`);
        for (const difference of contentDifferences(issue.native_description))
          differences.push(`${role}: ${difference}`);
        if (copiedRoles.has(role))
          differences.push(`${role}: copied role description`);
      }
      operations.push({
        role,
        action: "skip",
        key: d.key,
        parent,
        fields: {},
        baseline: issue ? identity(issue) : {},
        reason: isDone
          ? "Protected completed Story; not individually included"
          : "Not selected",
        completed: isDone,
      });
      continue;
    }
    if (d.description.action === "replace") {
      const description = finalized(
        d.description.adf,
        draft.feature_key,
        config.jira.cloud_id,
      );
      if (!equal(description, issue?.native_description))
        changed.description = description;
    } else {
      for (const difference of contentDifferences(issue?.native_description))
        differences.push(`${role}: ${difference}`);
      if (copiedRoles.has(role))
        differences.push(`${role}: copied role description`);
    }
    let reason =
      d.description.action === "replace"
        ? d.description.reason
        : "Preserve native description; managed-field corrections only";
    if (!issue) {
      changed.project = { key: config.jira.project_key };
      changed.issuetype = {
        id: metadata.create[role === "epic" ? "epic" : "story"].id,
      };
      if (role === "epic") {
        const priority = snapshot.feature.fields.priority,
          allowed = metadata.create.epic.fields.priority;
        if (
          priority &&
          allowed?.allowedValues?.some(
            (v) => v.id === property(priority, "id"),
          ) &&
          (!allowed.operations || allowed.operations.includes("set"))
        )
          changed.priority = { id: property(priority, "id") };
        else reason += "; priority uses server default";
      } else reason += "; priority uses server default";
    }
    const baseline = issue ? identity(issue) : {};
    for (const field of Object.keys(changed))
      if (issue) {
        const value = observed(issue, field);
        requireValue(value !== undefined, "BASELINE_FIELD_MISSING");
        baseline[field] = value;
      }
    const action = !issue
      ? "create"
      : Object.keys(changed).length
        ? "update"
        : "noop";
    if (action !== "noop") {
      const meta = issue
        ? metadata.edit[issue.key]
        : metadata.create[role === "epic" ? "epic" : "story"].fields;
      requireValue(meta, "EDIT_METADATA_REQUIRED");
      const toValidate =
        parent.kind === "new-epic"
          ? { ...changed, parent: { key: draft.feature_key } }
          : changed;
      validateWritable(toValidate, meta, config, !issue);
    }
    operations.push({
      role,
      action,
      key: d.key,
      parent,
      fields: changed,
      baseline,
      reason,
      completed: isDone,
    });
  }
  const draftsContent = operations.some((op) =>
    Object.hasOwn(op.fields, "description"),
  );
  const draftsTitle = operations.some((op) =>
    Object.hasOwn(op.fields, "summary"),
  );
  const sources = draftsContent
    ? [
        ...new Map(
          [snapshot.source, snapshot.feature, snapshot.epic]
            .filter((i): i is Issue => i !== null)
            .map((i) => [i.key, i]),
        ).values(),
      ]
    : draftsTitle
      ? [snapshot.epic ?? snapshot.feature]
      : [];
  const source_baselines = sources.map((issue) => {
    if (draftsContent)
      requireValue(
        Object.hasOwn(issue, "native_description"),
        "NATIVE_SOURCE_REQUIRED",
      );
    return {
      key: issue.key,
      fields: {
        summary: issue.fields.summary,
        ...(draftsContent ? { description: issue.native_description } : {}),
      },
    };
  });
  const plan: ChangePlan = {
    schema_version: 1,
    created_at: snapshot.collected_at,
    snapshot_at: snapshot.collected_at,
    config: planConfig,
    resolved: {
      types: { epic: metadata.create.epic.id, story: metadata.create.story.id },
      release,
      components: { ui, doc },
      activity,
      owners: snapshot.owners,
    },
    source_key: draft.source_key,
    feature_key: draft.feature_key,
    epic_key: snapshot.epic?.key ?? null,
    source_baselines,
    research: draft.research,
    mappings: Object.fromEntries(
      roles.map((role) => [
        role,
        {
          key: draft.issues[role].key,
          summary: draft.issues[role].summary,
          scope_reason: draft.issues[role].scope_reason,
        },
      ]),
    ) as ChangePlan["mappings"],
    selected_roles: [...selectedRoles],
    included_completed_keys: [...includedCompletedKeys],
    create_additional_epic: draft.create_additional_epic,
    candidates: snapshot.epic
      ? snapshot.children.map((i) => ({
          key: i.key,
          role: roleOf(i),
          summary: String(i.fields.summary),
        }))
      : uiCandidates.map((i) => ({
          key: i.key,
          role: "epic",
          summary: String(i.fields.summary),
        })),
    untouched: snapshot.children
      .filter((i) => !mapped.has(i.key))
      .map((i) => ({
        key: i.key,
        summary: String(i.fields.summary),
        status: scalar(property(i.fields.status, "name"), "Unknown"),
      })),
    differences: [...new Set(differences)],
    operations,
  };
  validateChangePlan(plan);
  return plan;
}

function managedFields(config: Pick<Config, "fields">): string[] {
  return [
    "summary",
    "description",
    "parent",
    "fixVersions",
    config.fields.target_version,
    "components",
    config.fields.activity_type,
    "assignee",
    "labels",
  ];
}
export function validatePayload(
  plan: ChangePlan,
  op: Operation,
  fields: JsonObject,
): void {
  requireValue(
    op.action === "create" || op.action === "update",
    "MUTATION_ACTION_INVALID",
  );
  const creating = op.action === "create";
  const allowed = [
    ...managedFields(plan.config),
    ...(creating
      ? ["project", "issuetype", ...(op.role === "epic" ? ["priority"] : [])]
      : []),
  ];
  requireValue(
    Object.keys(fields).every((k) => allowed.includes(k)),
    "PAYLOAD_FIELD_FORBIDDEN",
  );
  if (creating)
    for (const field of [
      ...managedFields(plan.config).filter((f) => f !== "parent"),
      "project",
      "issuetype",
    ])
      requireValue(Object.hasOwn(fields, field), "CREATE_FIELD_MISSING");
  for (const [field, value] of Object.entries(fields)) {
    if (field === "summary") {
      string(value);
      requireValue(
        value === plan.mappings[op.role].summary,
        "SUMMARY_NOT_APPROVED",
      );
    } else if (field === "description") {
      validateAdf(value);
      requireValue(
        contentDifferences(value).length === 0,
        "DESCRIPTION_STANDARDS_INVALID",
      );
      preserveProtected(
        op.baseline.description === undefined
          ? null
          : (op.baseline.description as AdfDocument | null),
        value,
      );
    } else if (field === "labels") {
      strings(value);
      requireValue(
        new Set(value).size === value.length &&
          value.every(
            (l) =>
              ![
                "upgrade-ui-epic",
                ...plan.config.removed_automation_labels,
              ].includes(l),
          ),
        "TRIGGER_LABEL_FORBIDDEN",
      );
      const old = op.baseline.labels ?? [];
      strings(old);
      const expected = [
        ...new Set([
          ...old.filter(
            (l) =>
              ![
                "upgrade-ui-epic",
                ...plan.config.removed_automation_labels,
              ].includes(l),
          ),
          ...(op.role === "automation"
            ? plan.config.labels.automation
            : plan.config.labels.ui),
        ]),
      ];
      requireValue(
        fieldEqual("labels", value, expected, plan.config),
        "LABEL_POLICY_INVALID",
      );
    } else if (field === "assignee") {
      const expected =
        op.role === "dev" || op.role === "automation"
          ? null
          : { accountId: plan.resolved.owners[op.role].accountId };
      requireValue(equal(value, expected), "ASSIGNEE_POLICY_INVALID");
    } else if (field === "parent") {
      const parent = exact(value, ["key"]);
      key(parent.key);
      requireValue(
        op.parent.kind === "new-epic"
          ? op.role !== "epic" &&
              parent.key.startsWith(`${plan.config.jira.project_key}-`)
          : parent.key === op.parent.key,
        "PARENT_POLICY_INVALID",
      );
    } else if (field === "project")
      requireValue(
        equal(value, { key: plan.config.jira.project_key }),
        "PROJECT_POLICY_INVALID",
      );
    else if (field === "issuetype")
      requireValue(
        equal(value, {
          id: plan.resolved.types[op.role === "epic" ? "epic" : "story"],
        }),
        "TYPE_POLICY_INVALID",
      );
    else if (field === "priority") {
      const priority = exact(value, ["id"]);
      string(priority.id);
    } else if (field === plan.config.fields.activity_type)
      requireValue(
        equal(value, { id: plan.resolved.activity.id }),
        "ACTIVITY_POLICY_INVALID",
      );
    else
      requireValue(
        equal(value, [
          {
            id:
              field === "components"
                ? plan.resolved.components[op.role === "doc" ? "doc" : "ui"].id
                : plan.resolved.release.id,
          },
        ]),
        "VERSION_OR_COMPONENT_POLICY_INVALID",
      );
  }
}

export function validateChangePlan(plan: ChangePlan): void {
  exact(
    plan,
    [
      "schema_version",
      "created_at",
      "snapshot_at",
      "config",
      "resolved",
      "source_key",
      "feature_key",
      "epic_key",
      "source_baselines",
      "research",
      "mappings",
      "selected_roles",
      "included_completed_keys",
      "create_additional_epic",
      "candidates",
      "untouched",
      "differences",
      "operations",
    ],
    "PLAN_SCHEMA_INVALID",
  );
  requireValue(plan.schema_version === 1, "PLAN_SCHEMA_INVALID");
  timestamp(plan.created_at);
  timestamp(plan.snapshot_at);
  validateConfig({
    ...object(plan.config),
    repository: { path: "../verified-source" },
  });
  exact(plan.config, [
    "jira",
    "fields",
    "activity_type_value",
    "components",
    "labels",
    "removed_automation_labels",
    "assignees",
  ]);
  const resolved = exact(plan.resolved, [
    "types",
    "release",
    "components",
    "activity",
    "owners",
  ]);
  const types = exact(resolved.types, ["epic", "story"]);
  string(types.epic);
  string(types.story);
  requireValue(types.epic !== types.story, "TYPE_IDS_CONFLICT");
  namedId(resolved.release);
  namedId(resolved.activity);
  const components = exact(resolved.components, ["ui", "doc"]);
  namedId(components.ui);
  namedId(components.doc);
  const owners = exact(resolved.owners, ["epic", "doc"]);
  owner(owners.epic);
  owner(owners.doc);
  for (const role of ["epic", "doc"] as const)
    requireValue(
      plan.config.assignees[role].account_id ===
        plan.resolved.owners[role].accountId &&
        plan.config.assignees[role].display_name ===
          plan.resolved.owners[role].displayName,
      "OWNER_POLICY_INVALID",
    );
  requireValue(
    plan.resolved.components.ui.name === plan.config.components.ui &&
      plan.resolved.components.doc.name === plan.config.components.doc &&
      plan.resolved.activity.name === plan.config.activity_type_value,
    "RESOLVED_POLICY_INVALID",
  );
  key(plan.source_key);
  key(plan.feature_key);
  if (plan.epic_key !== null) {
    key(plan.epic_key);
    requireValue(
      plan.epic_key.startsWith(`${plan.config.jira.project_key}-`),
      "PROJECT_POLICY_INVALID",
    );
  }
  validateResearch(plan.research);
  exact(plan.mappings, roles);
  strings(plan.selected_roles);
  requireValue(
    plan.selected_roles.length > 0 &&
      new Set(plan.selected_roles).size === plan.selected_roles.length &&
      plan.selected_roles.every((r) => roles.includes(r)),
    "SELECTION_INVALID",
  );
  strings(plan.included_completed_keys);
  requireValue(
    new Set(plan.included_completed_keys).size ===
      plan.included_completed_keys.length,
    "COMPLETED_SELECTION_INVALID",
  );
  strings(plan.differences);
  requireValue(
    typeof plan.create_additional_epic === "boolean",
    "PLAN_SCHEMA_INVALID",
  );
  requireValue(
    Array.isArray(plan.source_baselines) &&
      Array.isArray(plan.candidates) &&
      Array.isArray(plan.untouched) &&
      Array.isArray(plan.operations) &&
      plan.operations.length === 4,
    "PLAN_ARRAY_INVALID",
  );
  for (const source of plan.source_baselines) {
    exact(source, ["key", "fields"]);
    key(source.key);
    requireValue(
      [plan.source_key, plan.feature_key, plan.epic_key].includes(source.key),
      "SOURCE_BASELINE_INVALID",
    );
    exact(
      source.fields,
      Object.hasOwn(source.fields, "description")
        ? ["summary", "description"]
        : ["summary"],
    );
    string(source.fields.summary);
    if (
      Object.hasOwn(source.fields, "description") &&
      source.fields.description !== null
    )
      validateAdf(source.fields.description);
  }
  for (const candidate of plan.candidates) {
    exact(candidate, ["key", "role", "summary"]);
    key(candidate.key);
    string(candidate.summary);
    requireValue(
      candidate.role === null ||
        candidate.role === "qe" ||
        roles.includes(candidate.role),
      "CANDIDATE_INVALID",
    );
  }
  for (const untouched of plan.untouched) {
    exact(untouched, ["key", "summary", "status"]);
    key(untouched.key);
    string(untouched.summary);
    string(untouched.status);
  }
  const keys = new Set<string>();
  for (let index = 0; index < roles.length; index++) {
    const role = roles[index],
      op = plan.operations[index],
      mapping = plan.mappings[role];
    exact(mapping, ["key", "summary", "scope_reason"]);
    string(mapping.summary);
    string(mapping.scope_reason);
    exact(op, [
      "role",
      "action",
      "key",
      "parent",
      "fields",
      "baseline",
      "reason",
      "completed",
    ]);
    string(op.reason);
    requireValue(
      op.role === role &&
        ["create", "update", "noop", "skip"].includes(op.action) &&
        typeof op.completed === "boolean" &&
        op.key === mapping.key,
      "OPERATION_INVALID",
    );
    if (op.key !== null) {
      key(op.key);
      requireValue(
        op.key.startsWith(`${plan.config.jira.project_key}-`) &&
          !keys.has(op.key),
        "MAPPING_INVALID_OR_DUPLICATE",
      );
      keys.add(op.key);
    }
    requireValue(
      role !== "epic" || op.key === plan.epic_key,
      "EPIC_MAPPING_INVALID",
    );
    const parent = object(op.parent);
    if (parent.kind === "new-epic") {
      exact(parent, ["kind"]);
      requireValue(
        role !== "epic" && plan.epic_key === null,
        "PARENT_POLICY_INVALID",
      );
    } else {
      exact(parent, ["kind", "key"]);
      requireValue(
        parent.kind === "issue" &&
          parent.key === (role === "epic" ? plan.feature_key : plan.epic_key),
        "PARENT_POLICY_INVALID",
      );
    }
    object(op.fields);
    object(op.baseline);
    requireValue(
      Object.keys(op.baseline).every((k) =>
        [...managedFields(plan.config), "project", "issuetype"].includes(k),
      ),
      "BASELINE_FIELD_FORBIDDEN",
    );
    if (op.key !== null) {
      for (const field of ["parent", "project", "issuetype"])
        requireValue(
          Object.hasOwn(op.baseline, field),
          "IDENTITY_BASELINE_REQUIRED",
        );
      requireValue(
        fieldEqual(
          "project",
          op.baseline.project,
          { key: plan.config.jira.project_key },
          plan.config,
        ) &&
          fieldEqual(
            "issuetype",
            op.baseline.issuetype,
            { id: plan.resolved.types[role === "epic" ? "epic" : "story"] },
            plan.config,
          ),
        "IDENTITY_BASELINE_INVALID",
      );
      if (role !== "epic")
        requireValue(
          fieldEqual(
            "parent",
            op.baseline.parent,
            { key: plan.epic_key },
            plan.config,
          ),
          "STORY_NOT_DIRECT_CHILD",
        );
    } else
      requireValue(
        Object.keys(op.baseline).length === 0,
        "CREATE_BASELINE_INVALID",
      );
    if (op.action === "skip" || op.action === "noop")
      requireValue(
        Object.keys(op.fields).length === 0 &&
          (op.action === "skip" || op.key !== null),
        "EMPTY_OPERATION_INVALID",
      );
    else {
      requireValue(
        plan.selected_roles.includes(role) &&
          (op.action === "create"
            ? op.key === null
            : op.key !== null && Object.keys(op.fields).length > 0),
        "OPERATION_SELECTION_INVALID",
      );
      requireValue(
        !op.completed ||
          (role !== "epic" &&
            op.key &&
            plan.included_completed_keys.includes(op.key)),
        "COMPLETED_STORY_PROTECTED",
      );
      if (role !== "epic")
        requireValue(
          mapping.summary ===
            `${role.toUpperCase()}: ${plan.mappings.epic.summary}`,
          "ROLE_SUMMARY_INVALID",
        );
      for (const field of Object.keys(op.fields))
        if (op.action === "update")
          requireValue(
            Object.hasOwn(op.baseline, field),
            "OVERWRITE_BASELINE_REQUIRED",
          );
      if (op.action === "create" && role !== "epic" && plan.epic_key === null)
        requireValue(
          plan.operations[0].action === "create",
          "NEW_CHILD_REQUIRES_NEW_EPIC",
        );
      validatePayload(plan, op, op.fields);
      if (op.parent.kind === "issue" && op.action === "create")
        requireValue(
          equal(op.fields.parent, { key: op.parent.key }),
          "PARENT_FIELD_REQUIRED",
        );
    }
  }
  for (const included of plan.included_completed_keys)
    requireValue(
      plan.operations.some(
        (op) => op.role !== "epic" && op.key === included && op.completed,
      ),
      "COMPLETED_SELECTION_INVALID",
    );
  if (plan.operations.some((op) => Object.hasOwn(op.fields, "description")))
    requireValue(
      plan.source_baselines.some(
        (s) =>
          s.key === plan.feature_key && Object.hasOwn(s.fields, "description"),
      ) &&
        (!plan.epic_key ||
          plan.source_baselines.some(
            (s) =>
              s.key === plan.epic_key && Object.hasOwn(s.fields, "description"),
          )),
      "DRAFTING_BASELINES_REQUIRED",
    );
  else if (plan.operations.some((op) => Object.hasOwn(op.fields, "summary")))
    requireValue(
      plan.source_baselines.some(
        (s) => s.key === (plan.epic_key ?? plan.feature_key),
      ),
      "DRAFTING_BASELINES_REQUIRED",
    );
}

function renderAdf(doc: AdfDocument, issueUrl: string): string {
  function render(node: AdfNode, indent = ""): string {
    if (
      !Object.hasOwn(renderedNodes, node.type) ||
      node.marks?.some((m) => !Object.hasOwn(renderedMarks, m.type))
    ) {
      if (node.type === "mention") return scalar(node.attrs?.text, "mention");
      return `[unchanged ${node.type} rich content](${issueUrl})`;
    }
    if (node.type === "text") {
      let value = node.text ?? "";
      for (const mark of node.marks ?? []) {
        if (mark.type === "strong") value = `**${value}**`;
        else if (mark.type === "em") value = `*${value}*`;
        else if (mark.type === "code") value = `\`${value}\``;
        else if (mark.type === "link")
          value = `[${value}](${scalar(mark.attrs?.href)})`;
        else if (mark.type === "strike") value = `~~${value}~~`;
        else if (mark.type === "underline") value = `<u>${value}</u>`;
      }
      return value;
    }
    if (node.type === "hardBreak") return "\n";
    if (node.type === "rule") return "---";
    const content = node.content ?? [];
    if (
      node.type === "bulletList" ||
      node.type === "orderedList" ||
      node.type === "taskList"
    )
      return content
        .map((item, i) => {
          const prefix =
            node.type === "orderedList"
              ? `${Number(node.attrs?.order ?? 1) + i}.`
              : node.type === "taskList"
                ? item.attrs?.state === "DONE"
                  ? "[x]"
                  : "[ ]"
                : "-";
          return `${indent}${prefix} ${render(item, `${indent}  `)}`;
        })
        .join("\n");
    if (node.type === "codeBlock")
      return `\`\`\`${scalar(node.attrs?.language)}\n${content.map((n) => n.text ?? "").join("")}\n\`\`\``;
    if (node.type === "table")
      return content
        .map(
          (row) =>
            `| ${(row.content ?? []).map((cell) => `${render(cell)}${cell.attrs?.colspan && cell.attrs.colspan !== 1 ? ` [colspan=${scalar(cell.attrs.colspan)}]` : ""}${cell.attrs?.rowspan && cell.attrs.rowspan !== 1 ? ` [rowspan=${scalar(cell.attrs.rowspan)}]` : ""}`).join(" | ")} |`,
        )
        .join("\n");
    const rendered = content
      .map((child) => render(child, indent))
      .join(["paragraph", "heading"].includes(node.type) ? "" : "\n");
    if (node.type === "heading")
      return `${"#".repeat(Math.max(1, Math.min(6, Number(node.attrs?.level ?? 2))))} ${rendered}`;
    if (node.type === "blockquote")
      return rendered
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    return rendered;
  }
  return doc.content.map((node) => render(node)).join("\n\n");
}
export function renderPreview(plan: ChangePlan): string {
  validateChangePlan(plan);
  const lines = [
    `# CNV UI Epic refinement`,
    `Snapshot: ${plan.snapshot_at}`,
    `Plan: ${plan.created_at}`,
    `Source: ${plan.source_key}; Feature: ${plan.feature_key}`,
    `Release: ${plan.resolved.release.name} (destination ID ${plan.resolved.release.id}; both version fields)`,
    `Research: ${plan.research.repository} @ ${plan.research.commit}`,
    `Observed: ${plan.research.observed_at}; files: ${plan.research.paths.join(", ")}`,
    plan.research.findings,
    "Source evidence only; availability in the selected release is unverified.",
    `Selected roles: ${plan.selected_roles.join(", ")}`,
    `Individually included completed Stories: ${plan.included_completed_keys.join(", ") || "none"}`,
  ];
  function display(field: string, value: unknown): string {
    if (field === "assignee") {
      if (value === null) return "unassigned";
      const id = property(value, "accountId");
      const found = Object.values(plan.resolved.owners).find(
        (o) => o.accountId === id,
      );
      return (
        found?.displayName ??
        scalar(
          property(value, "displayName"),
          "existing assignee (identity private)",
        )
      );
    }
    if (
      field === "fixVersions" ||
      field === plan.config.fields.target_version ||
      field === "components"
    )
      return Array.isArray(value)
        ? value
            .map((v: unknown) => {
              const id = property(v, "id");
              const named = [
                plan.resolved.release,
                plan.resolved.components.ui,
                plan.resolved.components.doc,
              ].find((n) => n.id === id);
              return `${scalar(property(v, "name"), named?.name ?? "existing value")} [${String(id)}]`;
            })
            .join(", ") || "none"
        : "none";
    if (field === plan.config.fields.activity_type)
      return `${scalar(property(value, "value"), property(value, "id") === plan.resolved.activity.id ? plan.resolved.activity.name : "existing option")} [${scalar(property(value, "id"), "none")}]`;
    return value === undefined ? "not set" : JSON.stringify(value);
  }
  for (const op of plan.operations) {
    const mapping = plan.mappings[op.role],
      source = `https://${plan.config.jira.cloud_id}/browse/${op.key ?? plan.feature_key}`;
    lines.push(
      `\n## ${op.role.toUpperCase()} — ${op.action} — ${op.key ?? "new issue"}`,
      mapping.summary,
      `Parent: ${op.parent.kind === "new-epic" ? "new Epic (read-back-verified key required)" : op.parent.key}`,
      `Scope: ${mapping.scope_reason}`,
      `Reason: ${op.reason}`,
    );
    if (op.completed)
      lines.push(
        `Completed Story: ${op.action === "skip" ? "protected/excluded" : "explicitly included; status unchanged"}`,
      );
    for (const [field, value] of Object.entries(op.fields)) {
      if (field === "description") {
        lines.push(
          `### Description — ${op.reason}`,
          "#### Before",
          op.baseline.description
            ? renderAdf(op.baseline.description as AdfDocument, source)
            : "(new or empty)",
          "#### After",
          renderAdf(value as AdfDocument, source),
        );
      } else
        lines.push(
          `- ${field}: ${display(field, op.baseline[field])} → ${display(field, value)}`,
        );
    }
    if (!Object.hasOwn(op.fields, "description"))
      lines.push(
        `Description: preserved exactly; [native rich content](${source}).`,
      );
  }
  lines.push(
    "\n## Untouched children",
    ...plan.untouched.map((i) => `- ${i.key}: ${i.summary} (${i.status})`),
  );
  lines.push(
    "\n## Remaining standards differences",
    ...(plan.differences.length
      ? plan.differences.map((d) => `- ${d}`)
      : ["None."]),
  );
  return lines.join("\n");
}
