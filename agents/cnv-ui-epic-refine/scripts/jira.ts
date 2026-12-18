import { isIP } from "node:net";
import {
  WorkflowError,
  validateConfig,
  validateAdf,
  type Config,
  type Issue,
  type Snapshot,
  type CreateMetadata,
  type FieldMetadata,
  type Operation,
  type JsonObject,
  type AdfDocument,
} from "./refinement.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Dependencies {
  fetcher: typeof fetch;
  readJira: (args: string[]) => Promise<unknown>;
  env: NodeJS.ProcessEnv;
  now: () => Date;
}

export interface JiraClient {
  issue(key: string, native?: boolean): Promise<Issue>;
  search(jql: string, native?: boolean): Promise<Issue[]>;
  createMetadata(): Promise<CreateMetadata>;
  editMetadata(key: string): Promise<Record<string, FieldMetadata>>;
  owners(): Promise<Snapshot["owners"]>;
  mutate(op: Operation, fields: JsonObject): Promise<{ key?: string }>;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;
const CUSTOMFIELD_RE = /^customfield_\d+$/;
const BUILTIN_RETIRED = "upgrade-ui-epic";

function isObject(v: unknown): v is JsonObject {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 32 || c === 127) return true;
  }
  return false;
}

function hostname(value: string): string {
  if (
    value.length > 253 ||
    isIP(value) ||
    /^[\d.]+$/.test(value) ||
    !value
      .split(".")
      .every(
        (label) =>
          label.length <= 63 &&
          /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label),
      )
  )
    throw new WorkflowError("CONFIG_INVALID", 1);
  const host = value.toLowerCase();
  if (new URL(`https://${host}`).hostname !== host)
    throw new WorkflowError("CONFIG_INVALID", 1);
  return host;
}

// ---------------------------------------------------------------------------
// issueKey
// ---------------------------------------------------------------------------

export function issueKey(input: string, site: string): string {
  const host = hostname(site);
  const trimmed = input.trim();
  if (ISSUE_KEY_RE.test(trimmed)) return trimmed;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new WorkflowError("ISSUE_KEY_INVALID", 1);
  }
  // Strict https origin + no userinfo/port/query/hash
  if (url.protocol !== "https:")
    throw new WorkflowError("ISSUE_KEY_INVALID", 1);
  if (url.hostname.toLowerCase() !== host)
    throw new WorkflowError("ISSUE_KEY_SITE_MISMATCH", 1);
  if (url.username || url.password)
    throw new WorkflowError("ISSUE_KEY_INVALID", 1);
  if (url.port) throw new WorkflowError("ISSUE_KEY_INVALID", 1);
  if (url.search || url.hash) throw new WorkflowError("ISSUE_KEY_INVALID", 1);
  // Path must be exactly /browse/KEY or /browse/KEY/ (no extra segments)
  if (!/^\/browse\/[A-Z][A-Z0-9_]*-\d+\/?$/.test(url.pathname))
    throw new WorkflowError("ISSUE_KEY_INVALID", 1);
  const match = url.pathname.match(/^\/browse\/([A-Z][A-Z0-9_]*-\d+)\/?$/);
  if (!match) throw new WorkflowError("ISSUE_KEY_INVALID", 1);
  const key = match[1];
  if (!ISSUE_KEY_RE.test(key)) throw new WorkflowError("ISSUE_KEY_INVALID", 1);
  return key;
}

// ---------------------------------------------------------------------------
// Helpers for validation
// ---------------------------------------------------------------------------

function requireIssueFields(raw: Issue): void {
  const f = raw.fields;
  // summary
  if (!nonEmptyString(f["summary"]))
    throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
  // issuetype
  const itype = f["issuetype"];
  if (
    !isObject(itype) ||
    !nonEmptyString(itype["name"]) ||
    !nonEmptyString(itype["id"])
  )
    throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
  // project
  const proj = f["project"];
  if (!isObject(proj) || !nonEmptyString(proj["key"]))
    throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
  // status
  const status = f["status"];
  if (!isObject(status)) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
  const cat = status["statusCategory"];
  if (!isObject(cat) || !nonEmptyString(cat["key"]))
    throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
  // updated
  const upd = f["updated"];
  if (!nonEmptyString(upd) || Number.isNaN(Date.parse(upd)))
    throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
  // parent if present must be valid key
  if (
    Object.hasOwn(f, "parent") &&
    f["parent"] !== null &&
    f["parent"] !== undefined
  ) {
    const par = f["parent"];
    if (
      !isObject(par) ||
      !nonEmptyString(par["key"]) ||
      !ISSUE_KEY_RE.test(par["key"])
    )
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
  }
  // fixVersions if present must be array of objects with id/name
  if (
    Object.hasOwn(f, "fixVersions") &&
    f["fixVersions"] !== undefined &&
    f["fixVersions"] !== null
  ) {
    if (!Array.isArray(f["fixVersions"]))
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    for (const v of f["fixVersions"] as unknown[]) {
      if (!isObject(v) || !nonEmptyString(v["id"]))
        throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    }
  }
  // components if present
  if (
    Object.hasOwn(f, "components") &&
    f["components"] !== undefined &&
    f["components"] !== null
  ) {
    if (!Array.isArray(f["components"]))
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
  }
  // labels if present
  if (
    Object.hasOwn(f, "labels") &&
    f["labels"] !== undefined &&
    f["labels"] !== null
  ) {
    if (!Array.isArray(f["labels"]))
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    for (const lab of f["labels"] as unknown[])
      if (typeof lab !== "string")
        throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
  }
}

// ---------------------------------------------------------------------------
// makeJira
// ---------------------------------------------------------------------------

export function makeJira(config: Config, deps: Dependencies): JiraClient {
  validateConfig(config);
  const site = hostname(config.jira.cloud_id);
  const projectKey = config.jira.project_key;
  const targetVersionField = config.fields.target_version;
  const activityTypeField = config.fields.activity_type;

  const allowedCustomFields: Record<string, true> = {
    [targetVersionField]: true,
    [activityTypeField]: true,
  };

  const managedFields = [
    "summary",
    "description",
    "issuetype",
    "project",
    "parent",
    "fixVersions",
    "components",
    "labels",
    "assignee",
    "priority",
    "status",
    "updated",
    targetVersionField,
    activityTypeField,
  ];
  const fieldsParam = managedFields.join(",");

  function requireAuth(): string {
    const email = deps.env.JIRA_EMAIL;
    const token = deps.env.JIRA_API_TOKEN;
    if (
      !nonEmptyString(email) ||
      !nonEmptyString(token) ||
      hasControlCharacter(email) ||
      email.includes(":") ||
      hasControlCharacter(token)
    ) {
      throw new WorkflowError("JIRA_AUTH_UNAVAILABLE", 1);
    }
    return `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;
  }

  function getAction(args: string[]): string {
    // CLI fixture uses args[0] as action; production also args[0] (first non-flag). Support both.
    if (args.length === 0) throw new WorkflowError("ROOT_READ_FAILED", 1);
    // Find first non-flag that looks like action
    for (const a of args) {
      if (
        !a.startsWith("--") &&
        (a === "issue" ||
          a === "search" ||
          a === "user-search" ||
          a === "project" ||
          a === "changelog")
      )
        return a;
    }
    // fallback: assume args[0] is action when it doesn't start with --
    if (!args[0].startsWith("--")) return args[0];
    // for production execFile case: args[0] may be "issue"
    return args[0];
  }

  function getFlag(args: string[], name: string): string | undefined {
    const idx = args.indexOf(`--${name}`);
    if (idx === -1 || idx + 1 >= args.length) return undefined;
    return args[idx + 1];
  }

  // Generic fetch that returns unknown (could be object or array) and validates transport safety.
  async function apiFetch(url: URL, method = "GET"): Promise<unknown> {
    const auth = requireAuth();
    if (url.origin !== `https://${site}`)
      throw new WorkflowError("JIRA_REQUEST_ORIGIN_INVALID", 1);
    let response: Response;
    try {
      response = await deps.fetcher(url.href, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
        headers: { Accept: "application/json", Authorization: auth },
      });
    } catch {
      throw new WorkflowError("JIRA_ACCESS_FAILED", 1);
    }
    // Strong fixed response validation: redirected means failure
    if (response.redirected || (response.url && response.url !== url.href))
      throw new WorkflowError("JIRA_ACCESS_FAILED", 1);
    if (!response.ok)
      throw new WorkflowError("JIRA_HTTP_FAILED", 1, response.status);
    // For 204, return empty object
    if (response.status === 204) return {};
    let value: unknown;
    try {
      value = await response.json();
    } catch {
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    }
    // Do not assume object; caller validates shape
    if (value === null || value === undefined)
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    return value;
  }

  async function apiGetObject(url: URL): Promise<JsonObject> {
    const raw = await apiFetch(url, "GET");
    if (!isObject(raw)) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    return raw;
  }

  async function apiMutate(
    url: URL,
    method: "POST" | "PUT",
    body: unknown,
  ): Promise<JsonObject> {
    const auth = requireAuth();
    if (url.origin !== `https://${site}`)
      throw new WorkflowError("JIRA_REQUEST_ORIGIN_INVALID", 1);
    const allowedCreate = url.pathname === "/rest/api/3/issue";
    const allowedUpdate = /^\/rest\/api\/3\/issue\/[A-Z][A-Z0-9_]*-\d+$/.test(
      url.pathname,
    );
    if (method === "POST" && !allowedCreate)
      throw new WorkflowError("JIRA_REQUEST_PATH_INVALID", 1);
    if (method === "PUT" && !allowedUpdate)
      throw new WorkflowError("JIRA_REQUEST_PATH_INVALID", 1);
    let response: Response;
    try {
      response = await deps.fetcher(url.href, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
        headers: {
          Accept: "application/json",
          Authorization: auth,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new WorkflowError("JIRA_ACCESS_FAILED", 1);
    }
    if (response.redirected || (response.url && response.url !== url.href))
      throw new WorkflowError("JIRA_ACCESS_FAILED", 1);
    if (!response.ok)
      throw new WorkflowError("JIRA_HTTP_FAILED", 1, response.status);
    if (response.status === 204) return {};
    let value: unknown;
    try {
      value = await response.json();
    } catch {
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    }
    if (!isObject(value)) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    return value;
  }

  function validateIssueShape(raw: unknown, expectedKey?: string): Issue {
    if (!isObject(raw)) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    const key = raw["key"];
    if (typeof key !== "string" || !ISSUE_KEY_RE.test(key))
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    if (expectedKey && key !== expectedKey)
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    const fields = raw["fields"];
    if (!isObject(fields)) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    const iss: Issue = { key, fields: fields };
    requireIssueFields(iss);
    return iss;
  }

  async function fetchNative(
    key: string,
    expectedUpdated: unknown,
  ): Promise<{ adf: AdfDocument | null; updated: unknown }> {
    const url = new URL(
      `https://${site}/rest/api/3/issue/${encodeURIComponent(key)}`,
    );
    url.searchParams.set("fields", "description,updated");
    const data = await apiGetObject(url);
    const fields = data["fields"];
    if (!isObject(fields)) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    const fieldsObj = fields;
    // description and updated must both be present (strong validation)
    if (!Object.hasOwn(fieldsObj, "updated"))
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    if (!Object.hasOwn(fieldsObj, "description"))
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    const updated = fieldsObj["updated"];
    if (!nonEmptyString(updated))
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    if (expectedUpdated !== undefined && updated !== expectedUpdated) {
      throw new WorkflowError("NATIVE_CONSISTENCY_FAILED", 2);
    }
    const desc = fieldsObj["description"];
    if (desc === null) return { adf: null, updated };
    if (desc === undefined) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    if (!isObject(desc)) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    const d = desc;
    if (
      d["type"] !== "doc" ||
      d["version"] !== 1 ||
      !Array.isArray(d["content"])
    ) {
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    }
    try {
      validateAdf(desc);
    } catch {
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    }
    return { adf: desc as unknown as AdfDocument, updated };
  }

  // -----------------------------------------------------------------------
  // issue
  // -----------------------------------------------------------------------
  async function issue(key: string, native?: boolean): Promise<Issue> {
    if (!ISSUE_KEY_RE.test(key))
      throw new WorkflowError("ISSUE_KEY_INVALID", 1);
    // Support both calling conventions: action may be args[0] or args[2] depending on wrapper
    // Use flexible flag extraction
    let raw: unknown;
    try {
      // Try to deduce which flag names are used by checking caller style: cli.test uses "--key"
      // Our production uses "--key" as well. So we just call readJira with standard args.
      raw = await deps.readJira([
        "issue",
        "--site",
        site,
        "--key",
        key,
        "--fields",
        fieldsParam,
      ]);
    } catch {
      throw new WorkflowError("ROOT_READ_FAILED", 1);
    }
    if (raw === null || raw === undefined)
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    const normalized = validateIssueShape(raw, key);
    if (!native) return normalized;
    const expectedUpdated = normalized.fields["updated"];
    const { adf } = await fetchNative(key, expectedUpdated);
    return {
      key: normalized.key,
      fields: normalized.fields,
      native_description: adf,
    };
  }

  // Expose helpers for inspect's fallback: need to read with custom args handling for alternative wrappers
  async function readIssueViaArgs(actionArgs: string[]): Promise<unknown> {
    // actionArgs already includes site etc
    return deps.readJira(actionArgs);
  }

  // -----------------------------------------------------------------------
  // search
  // -----------------------------------------------------------------------
  async function search(jql: string, native?: boolean): Promise<Issue[]> {
    if (!nonEmptyString(jql)) throw new WorkflowError("JQL_INVALID", 1);
    let raw: unknown;
    try {
      raw = await deps.readJira([
        "search",
        "--site",
        site,
        "--jql",
        jql,
        "--fields",
        fieldsParam,
      ]);
    } catch {
      throw new WorkflowError("ROOT_READ_FAILED", 1);
    }
    if (!isObject(raw)) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    const issuesRaw = raw["issues"];
    if (!Array.isArray(issuesRaw))
      throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    const issues: Issue[] = [];
    for (const entry of issuesRaw) {
      const iss = validateIssueShape(entry);
      issues.push(iss);
    }
    if (!native) return issues;
    // Fetch native only for Story/Epic, not other children
    const result: Issue[] = [];
    for (const iss of issues) {
      const typeName = (iss.fields["issuetype"] as JsonObject | undefined)?.[
        "name"
      ] as string | undefined;
      if (typeName !== "Epic" && typeName !== "Story") {
        result.push(iss);
        continue;
      }
      const expectedUpdated = iss.fields["updated"];
      const { adf } = await fetchNative(iss.key, expectedUpdated);
      result.push({
        key: iss.key,
        fields: iss.fields,
        native_description: adf,
      });
    }
    return result;
  }

  // -----------------------------------------------------------------------
  // createMetadata — strong validation
  // -----------------------------------------------------------------------
  async function createMetadata(): Promise<CreateMetadata> {
    const issueTypes: { id: string; name: string }[] = [];
    const seenIssueTypeIds = new Set<string>();
    const seenIssueTypeNames = new Set<string>();
    let startAt = 0;
    const maxResults = 100;
    let total: number | undefined;
    const seenStartAts = new Set<number>();
    while (true) {
      if (seenStartAts.has(startAt))
        throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
      seenStartAts.add(startAt);
      const url = new URL(
        `https://${site}/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`,
      );
      url.searchParams.set("startAt", String(startAt));
      url.searchParams.set("maxResults", String(maxResults));
      const page = await apiGetObject(url);
      const pageStartAt = page["startAt"];
      const pageMaxResults = page["maxResults"];
      const pageTotal = page["total"];
      const pageIssueTypes = page["issueTypes"];
      if (
        typeof pageStartAt !== "number" ||
        !Number.isSafeInteger(pageStartAt) ||
        pageStartAt !== startAt
      )
        throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
      if (
        typeof pageMaxResults !== "number" ||
        !Number.isSafeInteger(pageMaxResults) ||
        pageMaxResults <= 0
      )
        throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
      if (
        typeof pageTotal !== "number" ||
        !Number.isSafeInteger(pageTotal) ||
        pageTotal < 0
      )
        throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
      if (total !== undefined && pageTotal !== total)
        throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
      if (!Array.isArray(pageIssueTypes))
        throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
      for (const entry of pageIssueTypes) {
        if (
          !isObject(entry) ||
          typeof entry["id"] !== "string" ||
          !nonEmptyString(entry["id"]) ||
          typeof entry["name"] !== "string" ||
          !nonEmptyString(entry["name"])
        )
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        const id = entry["id"];
        const name = entry["name"];
        if (seenIssueTypeIds.has(id))
          throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        if (seenIssueTypeNames.has(name)) {
          // Exact duplicate Epic/Story name ambiguous
          if (name === "Epic" || name === "Story")
            throw new WorkflowError("TYPE_AMBIGUOUS", 2);
        }
        seenIssueTypeIds.add(id);
        seenIssueTypeNames.add(name);
        issueTypes.push({ id, name });
      }
      total = pageTotal;
      const next = startAt + pageIssueTypes.length;
      if (pageIssueTypes.length > pageMaxResults)
        throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
      if (next > total) throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
      const remaining = next < total;
      if (!pageIssueTypes.length && remaining)
        throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
      if (remaining) {
        if (next <= startAt)
          throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        startAt = next;
        continue;
      }
      break;
    }
    if (total !== undefined && issueTypes.length !== total)
      throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
    const epicMatches = issueTypes.filter((t) => t.name === "Epic");
    const storyMatches = issueTypes.filter((t) => t.name === "Story");
    if (epicMatches.length !== 1 || storyMatches.length !== 1) {
      if (epicMatches.length === 0 || storyMatches.length === 0)
        throw new WorkflowError("TYPE_NOT_FOUND", 2);
      throw new WorkflowError("TYPE_AMBIGUOUS", 2);
    }
    const epicType = epicMatches[0];
    const storyType = storyMatches[0];

    async function fetchFields(
      typeId: string,
    ): Promise<Record<string, FieldMetadata>> {
      const fieldsMap: Record<string, FieldMetadata> = {};
      const seenFieldIds = new Set<string>();
      let s = 0;
      let t: number | undefined;
      const seenS = new Set<number>();
      while (true) {
        if (seenS.has(s)) throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        seenS.add(s);
        const url = new URL(
          `https://${site}/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes/${encodeURIComponent(typeId)}`,
        );
        url.searchParams.set("startAt", String(s));
        url.searchParams.set("maxResults", String(maxResults));
        const page = await apiGetObject(url);
        const pageStartAt = page["startAt"];
        const pageMaxResults = page["maxResults"];
        const pageTotal = page["total"];
        const pageFields = page["fields"];
        if (
          typeof pageStartAt !== "number" ||
          !Number.isSafeInteger(pageStartAt) ||
          pageStartAt !== s
        )
          throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        if (
          typeof pageMaxResults !== "number" ||
          !Number.isSafeInteger(pageMaxResults) ||
          pageMaxResults <= 0
        )
          throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        if (
          typeof pageTotal !== "number" ||
          !Number.isSafeInteger(pageTotal) ||
          pageTotal < 0
        )
          throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        if (t !== undefined && pageTotal !== t)
          throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        if (!Array.isArray(pageFields))
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        for (const entry of pageFields) {
          if (!isObject(entry))
            throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
          const fieldId = entry["fieldId"] as string | undefined;
          if (
            !fieldId ||
            typeof fieldId !== "string" ||
            !nonEmptyString(fieldId)
          )
            throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
          if (seenFieldIds.has(fieldId))
            throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
          seenFieldIds.add(fieldId);
          const meta: FieldMetadata = {};
          if (Object.hasOwn(entry, "fieldId")) {
            const v = entry["fieldId"];
            if (typeof v !== "string")
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            meta.fieldId = v;
          }
          if (Object.hasOwn(entry, "key")) {
            const v = entry["key"];
            if (typeof v !== "string")
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            meta.key = v;
          }
          if (Object.hasOwn(entry, "name")) {
            const v = entry["name"];
            if (typeof v !== "string")
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            meta.name = v;
          }
          if (Object.hasOwn(entry, "required")) {
            const v = entry["required"];
            if (typeof v !== "boolean")
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            meta.required = v;
          }
          if (Object.hasOwn(entry, "hasDefaultValue")) {
            const v = entry["hasDefaultValue"];
            if (typeof v !== "boolean")
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            meta.hasDefaultValue = v;
          }
          if (Object.hasOwn(entry, "schema")) {
            const v = entry["schema"];
            if (!isObject(v))
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            const sv = v;
            // Validate schema fields types
            if (Object.hasOwn(sv, "type") && typeof sv["type"] !== "string")
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            if (Object.hasOwn(sv, "items") && typeof sv["items"] !== "string")
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            if (Object.hasOwn(sv, "system") && typeof sv["system"] !== "string")
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            if (Object.hasOwn(sv, "custom") && typeof sv["custom"] !== "string")
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            meta.schema = sv;
          }
          if (Object.hasOwn(entry, "operations")) {
            const v = entry["operations"];
            if (!Array.isArray(v))
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            for (const op of v as unknown[])
              if (typeof op !== "string")
                throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            meta.operations = v as string[];
          }
          if (Object.hasOwn(entry, "allowedValues")) {
            const v = entry["allowedValues"];
            if (!Array.isArray(v))
              throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            for (const av of v as unknown[]) {
              if (!isObject(av))
                throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
            }
            meta.allowedValues = v as JsonObject[];
          }
          fieldsMap[fieldId] = meta;
        }
        t = pageTotal;
        const next = s + pageFields.length;
        if (pageFields.length > pageMaxResults)
          throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        if (next > t) throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        const remaining = next < t;
        if (!pageFields.length && remaining)
          throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        if (remaining) {
          if (next <= s) throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
          s = next;
        } else break;
      }
      if (t !== undefined && Object.keys(fieldsMap).length !== t)
        throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
      return fieldsMap;
    }

    const epicFields = await fetchFields(epicType.id);
    const storyFields = await fetchFields(storyType.id);

    // Strong validation before success: target_version and fixVersions must be array/version, activity option.
    for (const typeFields of [epicFields, storyFields]) {
      const fv = typeFields["fixVersions"];
      if (fv) {
        if (
          !fv.schema ||
          fv.schema.type !== "array" ||
          fv.schema.items !== "version"
        )
          throw new WorkflowError("VERSION_SCHEMA_INVALID", 2);
        if (!Array.isArray(fv.allowedValues))
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
      }
      const tv = typeFields[targetVersionField];
      if (tv) {
        if (
          !tv.schema ||
          tv.schema.type !== "array" ||
          tv.schema.items !== "version"
        )
          throw new WorkflowError("VERSION_SCHEMA_INVALID", 2);
        if (!Array.isArray(tv.allowedValues))
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
      }
      const act = typeFields[activityTypeField];
      if (act) {
        if (!act.schema || act.schema.type !== "option")
          throw new WorkflowError("ACTIVITY_SCHEMA_INVALID", 2);
        if (!Array.isArray(act.allowedValues))
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
      }
    }

    return {
      epic: { id: epicType.id, name: epicType.name, fields: epicFields },
      story: { id: storyType.id, name: storyType.name, fields: storyFields },
    };
  }

  // -----------------------------------------------------------------------
  // editMetadata
  // -----------------------------------------------------------------------
  async function editMetadata(
    key: string,
  ): Promise<Record<string, FieldMetadata>> {
    if (!ISSUE_KEY_RE.test(key))
      throw new WorkflowError("ISSUE_KEY_INVALID", 1);
    const url = new URL(
      `https://${site}/rest/api/3/issue/${encodeURIComponent(key)}/editmeta`,
    );
    const data = await apiGetObject(url);
    const fields = data["fields"];
    if (!isObject(fields)) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
    const out: Record<string, FieldMetadata> = {};
    for (const [fieldId, value] of Object.entries(fields)) {
      if (!isObject(value)) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
      const v = value;
      const meta: FieldMetadata = {};
      if (Object.hasOwn(v, "fieldId")) {
        if (typeof v["fieldId"] !== "string")
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        meta.fieldId = v["fieldId"];
      } else meta.fieldId = fieldId;
      if (Object.hasOwn(v, "key")) {
        if (typeof v["key"] !== "string")
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        meta.key = v["key"];
      }
      if (Object.hasOwn(v, "name")) {
        if (typeof v["name"] !== "string")
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        meta.name = v["name"];
      }
      if (Object.hasOwn(v, "required")) {
        if (typeof v["required"] !== "boolean")
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        meta.required = v["required"];
      }
      if (Object.hasOwn(v, "hasDefaultValue")) {
        if (typeof v["hasDefaultValue"] !== "boolean")
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        meta.hasDefaultValue = v["hasDefaultValue"];
      }
      if (Object.hasOwn(v, "schema")) {
        if (!isObject(v["schema"]))
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        const sv = v["schema"];
        if (Object.hasOwn(sv, "type") && typeof sv["type"] !== "string")
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        if (Object.hasOwn(sv, "items") && typeof sv["items"] !== "string")
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        meta.schema = sv;
      }
      if (Object.hasOwn(v, "operations")) {
        if (!Array.isArray(v["operations"]))
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        for (const op of v["operations"] as unknown[])
          if (typeof op !== "string")
            throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        meta.operations = v["operations"] as string[];
      }
      if (Object.hasOwn(v, "allowedValues")) {
        if (!Array.isArray(v["allowedValues"]))
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        for (const av of v["allowedValues"] as unknown[])
          if (!isObject(av))
            throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        meta.allowedValues = v["allowedValues"] as JsonObject[];
      }
      out[fieldId] = meta;
    }
    return out;
  }

  // -----------------------------------------------------------------------
  // owners — strict active===true, complete pagination via progress IDs
  // -----------------------------------------------------------------------
  async function owners(): Promise<Snapshot["owners"]> {
    const result: Partial<Snapshot["owners"]> = {};
    for (const role of ["epic", "doc"] as const) {
      const cfg = config.assignees[role];
      const query = cfg.account_id ?? cfg.display_name;
      let raw: unknown;
      try {
        raw = await deps.readJira([
          "user-search",
          "--site",
          site,
          "--query",
          query,
        ]);
      } catch {
        throw new WorkflowError("ROOT_READ_FAILED", 1);
      }
      if (!Array.isArray(raw))
        throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
      let candidates: JsonObject[];
      if (cfg.account_id) {
        candidates = (raw as JsonObject[]).filter(
          (u) =>
            isObject(u) &&
            u["active"] === true &&
            u["accountId"] === cfg.account_id,
        );
        if (candidates.length !== 1) {
          if (candidates.length === 0)
            throw new WorkflowError("OWNER_NOT_FOUND", 2);
          throw new WorkflowError("OWNER_AMBIGUOUS", 2);
        }
      } else {
        candidates = (raw as JsonObject[]).filter(
          (u) =>
            isObject(u) &&
            u["active"] === true &&
            u["displayName"] === cfg.display_name,
        );
        if (candidates.length !== 1) {
          if (candidates.length === 0)
            throw new WorkflowError("OWNER_NOT_FOUND", 2);
          throw new WorkflowError("OWNER_AMBIGUOUS", 2);
        }
      }
      const chosen = candidates[0];
      const accountId = chosen["accountId"] as string;
      const displayName = chosen["displayName"] as string;
      // assignable search with complete pagination based on accountIds seen
      let startAtAssignable = 0;
      let found = false;
      const seenAccountIds = new Set<string>();
      while (true) {
        const url = new URL(
          `https://${site}/rest/api/3/user/assignable/search`,
        );
        url.searchParams.set("project", projectKey);
        url.searchParams.set("accountId", accountId);
        url.searchParams.set("startAt", String(startAtAssignable));
        url.searchParams.set("maxResults", "100");
        const rawData = await apiFetch(url);
        let entries: unknown[];
        if (Array.isArray(rawData)) {
          entries = rawData;
        } else if (isObject(rawData) && Array.isArray(rawData["values"])) {
          entries = rawData["values"] as unknown[];
        } else if (isObject(rawData) && Array.isArray(rawData["users"])) {
          entries = rawData["users"] as unknown[];
        } else {
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        }
        // Validate entries shape if non-empty
        for (const e of entries) {
          if (!isObject(e)) throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
          if (!nonEmptyString(e["accountId"]))
            throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        }
        // Track progress via accountIds to catch repeated pages
        let progress = false;
        for (const e of entries) {
          const id = (e as JsonObject)["accountId"] as string;
          if (!seenAccountIds.has(id)) {
            seenAccountIds.add(id);
            progress = true;
          }
        }
        // Check if target account is in this page
        for (const e of entries) {
          const obj = e as JsonObject;
          if (obj["accountId"] === accountId && obj["active"] === true)
            found = true;
        }
        if (found) break;
        if (entries.length === 0) break;
        if (entries.length < 100) break;
        // Prevent repeated pages: if no new accountIds, fail
        if (!progress) throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        const next = startAtAssignable + entries.length;
        if (next <= startAtAssignable)
          throw new WorkflowError("JIRA_PAGINATION_INVALID", 2);
        startAtAssignable = next;
      }
      if (!found) throw new WorkflowError("OWNER_NOT_ASSIGNABLE", 2);
      result[role] = { accountId, displayName, active: true };
    }
    return result as Snapshot["owners"];
  }

  // -----------------------------------------------------------------------
  // mutate — fixed-origin, whitelist, retired built-in, priority guards
  // -----------------------------------------------------------------------
  async function mutate(
    op: Operation,
    fields: JsonObject,
  ): Promise<{ key?: string }> {
    if (!isObject(fields)) throw new WorkflowError("JIRA_BODY_INVALID", 2);
    // Whitelist: only allow explicit fields + configured 2 customfields
    const ALLOWED_FIELDS: Record<string, true> = {
      summary: true,
      description: true,
      parent: true,
      fixVersions: true,
      components: true,
      labels: true,
      assignee: true,
      project: true,
      issuetype: true,
      priority: true,
    };
    for (const k of Object.keys(fields)) {
      if (allowedCustomFields[k]) continue;
      if (CUSTOMFIELD_RE.test(k))
        throw new WorkflowError("PAYLOAD_FIELD_NOT_ALLOWED", 2);
      if (!ALLOWED_FIELDS[k])
        throw new WorkflowError("PAYLOAD_FIELD_NOT_ALLOWED", 2);
    }
    // Priority only for new Epic creates, never for updates or Story creates
    if ("priority" in fields) {
      if (op.action !== "create" || op.role !== "epic")
        throw new WorkflowError("PAYLOAD_FIELD_NOT_ALLOWED", 2);
    }
    // Update must not contain project/issuetype (priority already blocked above)
    if (op.action === "update") {
      if ("project" in fields)
        throw new WorkflowError("UPDATE_PROJECT_NOT_ALLOWED", 2);
      if ("issuetype" in fields)
        throw new WorkflowError("UPDATE_ISSUETYPE_NOT_ALLOWED", 2);
    }
    // No transition via status field
    if ("status" in fields)
      throw new WorkflowError("TRANSITION_NOT_ALLOWED", 2);
    // Always reject built-in retired trigger regardless of config
    const labels = fields["labels"];
    if (Array.isArray(labels)) {
      for (const lab of labels) {
        if (typeof lab !== "string")
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        if (lab === BUILTIN_RETIRED)
          throw new WorkflowError("PAYLOAD_RETIRED_LABEL", 2);
        if (config.removed_automation_labels.includes(lab))
          throw new WorkflowError("PAYLOAD_RETIRED_LABEL", 2);
      }
    }
    // Parent literal guard
    const parent = fields["parent"];
    if (parent !== undefined && parent !== null) {
      if (!isObject(parent))
        throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
      const pk = parent["key"];
      if (pk === "new-epic")
        throw new WorkflowError("PAYLOAD_PARENT_NEW_EPIC_LITERAL", 2);
      if (typeof pk !== "string" || !ISSUE_KEY_RE.test(pk))
        throw new WorkflowError("PAYLOAD_PARENT_INVALID", 2);
    }

    if (op.action !== "create" && op.action !== "update")
      throw new WorkflowError("MUTATE_ACTION_INVALID", 2);

    if (op.action === "create") {
      const url = new URL(`https://${site}/rest/api/3/issue`);
      const body = { fields };
      const res = await apiMutate(url, "POST", body);
      const key = res["key"] as string | undefined;
      if (key !== undefined) {
        if (typeof key !== "string" || !ISSUE_KEY_RE.test(key))
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
        if (!key.startsWith(`${projectKey}-`))
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
      }
      return key ? { key } : {};
    } else {
      if (!op.key || !ISSUE_KEY_RE.test(op.key))
        throw new WorkflowError("MUTATE_KEY_INVALID", 1);
      const url = new URL(
        `https://${site}/rest/api/3/issue/${encodeURIComponent(op.key)}`,
      );
      const body = { fields };
      const res = await apiMutate(url, "PUT", body);
      const key = res["key"] as string | undefined;
      if (key !== undefined) {
        if (typeof key !== "string" || !ISSUE_KEY_RE.test(key))
          throw new WorkflowError("JIRA_RESPONSE_INVALID", 1);
      }
      return key ? { key } : {};
    }
  }

  // Retain reference to avoid unused warning
  void readIssueViaArgs;
  void getAction;
  void getFlag;

  return { issue, search, createMetadata, editMetadata, owners, mutate };
}

// ---------------------------------------------------------------------------
// inspect — strict required reads, parent logic without catch-all
// ---------------------------------------------------------------------------

export async function inspect(
  config: Config,
  input: string,
  deps: Dependencies,
  featureKey?: string,
): Promise<Snapshot> {
  validateConfig(config);
  const site = hostname(config.jira.cloud_id);
  const key = issueKey(input, site);
  if (featureKey) {
    issueKey(featureKey, site);
  }
  const jira = makeJira(config, deps);
  let source: Issue;
  try {
    source = await jira.issue(key, true);
  } catch (e) {
    if (e instanceof WorkflowError) throw e;
    throw new WorkflowError("SOURCE_READ_FAILED", 1);
  }
  const issuetypeName = (
    source.fields["issuetype"] as JsonObject | undefined
  )?.["name"] as string | undefined;
  if (!issuetypeName) throw new WorkflowError("ISSUE_TYPE_MISSING", 2);

  if (issuetypeName === "Feature") {
    if (featureKey && featureKey !== key) {
      throw new WorkflowError("FEATURE_KEY_MISMATCH", 1);
    }
    const jql = `parent = ${key} AND project = ${config.jira.project_key} AND issuetype = Epic ORDER BY key`;
    let candidates: Issue[];
    try {
      candidates = await jira.search(jql, false);
    } catch (e) {
      if (e instanceof WorkflowError) throw e;
      throw new WorkflowError("CANDIDATE_SEARCH_FAILED", 1);
    }
    const create_metadata = await jira.createMetadata();
    const owners = await jira.owners();
    return {
      schema_version: 1,
      collected_at: deps.now().toISOString(),
      config,
      source,
      feature: source,
      epic: null,
      candidates,
      children: [],
      owners,
      create_metadata,
    };
  } else if (issuetypeName === "Epic") {
    const projectOfEpic = (
      source.fields["project"] as JsonObject | undefined
    )?.["key"] as string | undefined;
    if (projectOfEpic !== config.jira.project_key)
      throw new WorkflowError("EPIC_PROJECT_MISMATCH", 2);
    let feature: Issue | null;
    const existingParentKey = (
      source.fields["parent"] as JsonObject | undefined
    )?.["key"] as string | undefined;
    if (featureKey) {
      let explicit: Issue;
      try {
        explicit = await jira.issue(featureKey, true);
      } catch (e) {
        if (e instanceof WorkflowError) throw e;
        throw new WorkflowError("FEATURE_READ_FAILED", 1);
      }
      const explicitType = (
        explicit.fields["issuetype"] as JsonObject | undefined
      )?.["name"] as string | undefined;
      if (explicitType !== "Feature")
        throw new WorkflowError("FEATURE_TYPE_INVALID", 2);
      feature = explicit;
    } else if (existingParentKey) {
      // Parent present — try to fetch it; only absent/non-Feature yields null, any read failure propagates as exit 1
      let parent: Issue;
      try {
        parent = await jira.issue(existingParentKey, true);
      } catch (e) {
        if (e instanceof WorkflowError) {
          // If root read failed (transient), treat as fatal (exit 1) — do not swallow as missing parent
          // Only swallow if the issue truly not found? But we have no way to distinguish; spec says only absent/non-Feature yields null.
          // So any thrown error here should propagate unless it's a JIRA_RESPONSE_INVALID indicating not found?
          // To satisfy spec strictly: failed read must stop exit 1, not become null.
          throw e;
        }
        throw e;
      }
      const pType = (parent.fields["issuetype"] as JsonObject | undefined)?.[
        "name"
      ] as string | undefined;
      if (pType === "Feature") feature = parent;
      else feature = null;
    } else {
      feature = null;
    }
    const jql = `parent = ${key} ORDER BY key`;
    let children: Issue[];
    try {
      children = await jira.search(jql, true);
    } catch (e) {
      if (e instanceof WorkflowError) throw e;
      throw new WorkflowError("CHILDREN_SEARCH_FAILED", 1);
    }
    const create_metadata = await jira.createMetadata();
    const owners = await jira.owners();
    return {
      schema_version: 1,
      collected_at: deps.now().toISOString(),
      config,
      source,
      feature,
      epic: source,
      create_metadata,
      candidates: [],
      children,
      owners,
    };
  } else {
    throw new WorkflowError("UNSUPPORTED_ISSUE_TYPE", 2);
  }
}
