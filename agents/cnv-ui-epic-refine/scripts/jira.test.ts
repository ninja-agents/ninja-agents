import { describe, expect, it } from "vitest";
import {
  WorkflowError,
  type AdfDocument,
  type AdfNode,
  type Config,
  type Issue,
  type JsonObject,
} from "./refinement.js";
import { issueKey, makeJira, inspect, type Dependencies } from "./jira.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const site = "jira.synthetic.invalid";
const env = {
  JIRA_EMAIL: "synthetic@example.invalid",
  JIRA_API_TOKEN: "SYNTHETIC_SECRET",
};
const date = "2026-06-01T12:00:00.000Z";
const config: Config = {
  jira: { cloud_id: site, project_key: "TEST" },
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
const ownerEpic = {
  accountId: "epic-acct",
  displayName: "Epic Owner",
  active: true,
};
const ownerDoc = {
  accountId: "doc-acct",
  displayName: "Doc Owner",
  active: true,
};
const p = (text: string): AdfNode => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
function doc(body: string): AdfDocument {
  return { version: 1, type: "doc", content: [p(body)] };
}
type FetchHandler = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;
type ReadHandler = (args: string[]) => Promise<unknown>;

function depsOf(opts: {
  read?: ReadHandler;
  fetch?: FetchHandler;
  envOverride?: Record<string, string | undefined>;
}): Dependencies {
  return {
    fetcher:
      opts.fetch ??
      (() => Promise.resolve(new Response("{}", { status: 200 }))),
    readJira: opts.read ?? (() => Promise.resolve({} as unknown)),
    env: opts.envOverride !== undefined ? opts.envOverride : env,
    now: () => new Date(date),
  };
}
function json(
  value: unknown,
  status = 200,
  extra: Partial<Response> = {},
): Response {
  return new Response(JSON.stringify(value), {
    status,
    ...extra,
  });
}
function okJson(value: unknown): Response {
  return json(value, 200);
}
function toUrlString(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  if (input instanceof Request) return input.url;
  return String(input);
}

// Standard metadata fields set
function baseFields(): Record<string, JsonObject> {
  const versions = [{ id: "target-v", name: "Release 1", archived: false }];
  return {
    project: { required: false, hasDefaultValue: false },
    issuetype: { required: false },
    summary: { required: true },
    description: { required: false },
    parent: { required: false },
    fixVersions: {
      schema: { type: "array", items: "version" },
      allowedValues: versions,
    },
    customfield_10001: {
      schema: { type: "array", items: "version" },
      allowedValues: versions,
    },
    customfield_10002: {
      schema: { type: "option" },
      allowedValues: [{ id: "activity", value: "Product work" }],
    },
    components: {
      schema: { type: "array", items: "component" },
      allowedValues: [
        { id: "ui-component", name: "UI" },
        { id: "doc-component", name: "Documentation" },
      ],
    },
    labels: {},
    assignee: {},
    priority: { allowedValues: [{ id: "p1", name: "Normal" }] },
    reporter: { required: true, hasDefaultValue: true },
  };
}

// ---------------------------------------------------------------------------
// issueKey
// ---------------------------------------------------------------------------
describe("issueKey", () => {
  it("accepts bare key", () => expect(issueKey("TEST-1", site)).toBe("TEST-1"));
  it("accepts https browse URL", () =>
    expect(issueKey(`https://${site}/browse/TEST-123`, site)).toBe("TEST-123"));
  it("accepts browse URL with slash", () =>
    expect(issueKey(`https://${site}/browse/TEST-1/`, site)).toBe("TEST-1"));
  it("rejects cross-site URL", () =>
    expect(() => issueKey(`https://other.invalid/browse/TEST-1`, site)).toThrow(
      WorkflowError,
    ));
  it("rejects http URL", () =>
    expect(() => issueKey(`http://${site}/browse/TEST-1`, site)).toThrow(
      WorkflowError,
    ));
  it("rejects malformed", () =>
    expect(() => issueKey("bad", site)).toThrow(WorkflowError));
  it("rejects extra path after browse", () =>
    expect(() =>
      issueKey(`https://${site}/x/browse/TEST-1/anything`, site),
    ).toThrow(WorkflowError));
  it("rejects URL with username/password", () =>
    expect(() =>
      issueKey(`https://user:pass@${site}/browse/TEST-1`, site),
    ).toThrow(WorkflowError));
  it("rejects URL with port", () =>
    expect(() => issueKey(`https://${site}:8080/browse/TEST-1`, site)).toThrow(
      WorkflowError,
    ));
  it("rejects URL with query", () =>
    expect(() =>
      issueKey(`https://${site}/browse/TEST-1?foo=bar`, site),
    ).toThrow(WorkflowError));
});

// ---------------------------------------------------------------------------
// makeJira.issue — root delegation + native consistency
// ---------------------------------------------------------------------------
describe("makeJira.issue", () => {
  it("delegates root read with managed fields", async () => {
    await Promise.resolve();
    const calls: string[][] = [];
    const read: ReadHandler = async (args) => {
      await Promise.resolve();
      calls.push(args);
      return {
        key: "TEST-1",
        fields: {
          summary: "hi",
          issuetype: { id: "1", name: "Story" },
          project: { key: "TEST" },
          status: { name: "Open", statusCategory: { key: "new" } },
          updated: date,
        },
      };
    };
    const jira = makeJira(config, depsOf({ read }));
    const result = await jira.issue("TEST-1");
    expect(result.key).toBe("TEST-1");
    expect(calls[0]).toContain("--key");
    expect(calls[0].join(" ")).toContain(config.fields.target_version);
  });
  it("native=true fetches ADF and checks updated consistency", async () => {
    await Promise.resolve();
    const nativeDoc = doc("native body");
    const read: ReadHandler = () =>
      Promise.resolve({
        key: "TEST-1",
        fields: {
          summary: "hi",
          issuetype: { id: "1", name: "Story" },
          project: { key: "TEST" },
          status: { name: "Open", statusCategory: { key: "new" } },
          updated: date,
        },
      });
    const fetchH: FetchHandler = async (input) => {
      await Promise.resolve();
      const url = new URL(toUrlString(input));
      expect(url.searchParams.get("fields")).toBe("description,updated");
      return okJson({ fields: { description: nativeDoc, updated: date } });
    };
    const jira = makeJira(config, depsOf({ read, fetch: fetchH }));
    const result = await jira.issue("TEST-1", true);
    expect(result.native_description).toEqual(nativeDoc);
  });
  it("native mismatch throws, not empty", async () => {
    await Promise.resolve();
    const read: ReadHandler = () =>
      Promise.resolve({
        key: "TEST-1",
        fields: {
          summary: "hi",
          issuetype: { id: "1", name: "Story" },
          project: { key: "TEST" },
          status: { name: "Open", statusCategory: { key: "new" } },
          updated: date,
        },
      });
    const fetchH: FetchHandler = () =>
      Promise.resolve(
        okJson({
          fields: {
            description: doc("x"),
            updated: "2026-06-02T00:00:00.000Z",
          },
        }),
      );
    const jira = makeJira(config, depsOf({ read, fetch: fetchH }));
    await expect(jira.issue("TEST-1", true)).rejects.toThrow(WorkflowError);
  });
  it("native fetch failure does not become empty", async () => {
    await Promise.resolve();
    const read: ReadHandler = () =>
      Promise.resolve({
        key: "TEST-1",
        fields: {
          summary: "hi",
          issuetype: { id: "1", name: "Story" },
          project: { key: "TEST" },
          status: { name: "Open", statusCategory: { key: "new" } },
          updated: date,
        },
      });
    const fetchH: FetchHandler = () =>
      Promise.resolve(new Response("{}", { status: 404 }));
    const jira = makeJira(config, depsOf({ read, fetch: fetchH }));
    await expect(jira.issue("TEST-1", true)).rejects.toThrow(WorkflowError);
  });
  it("native returns null when description null", async () => {
    await Promise.resolve();
    const read: ReadHandler = () =>
      Promise.resolve({
        key: "TEST-1",
        fields: {
          summary: "hi",
          issuetype: { id: "1", name: "Story" },
          project: { key: "TEST" },
          status: { name: "Open", statusCategory: { key: "new" } },
          updated: date,
        },
      });
    const fetchH: FetchHandler = () =>
      Promise.resolve(okJson({ fields: { description: null, updated: date } }));
    const jira = makeJira(config, depsOf({ read, fetch: fetchH }));
    const result = await jira.issue("TEST-1", true);
    expect(result.native_description).toBeNull();
  });
  it("root read failure maps to ROOT_READ_FAILED", async () => {
    await Promise.resolve();
    const read: ReadHandler = async () => {
      await Promise.resolve();
      throw new Error("boom");
    };
    const jira = makeJira(config, depsOf({ read }));
    await expect(jira.issue("TEST-1")).rejects.toMatchObject({
      code: "ROOT_READ_FAILED",
    });
  });
  it("invalid response shape throws", async () => {
    await Promise.resolve();
    const read: ReadHandler = () =>
      Promise.resolve({ key: "BAD", fields: null });
    const jira = makeJira(config, depsOf({ read }));
    await expect(jira.issue("TEST-1")).rejects.toThrow(WorkflowError);
  });
  it("missing required fields (summary) throws", async () => {
    await Promise.resolve();
    const read: ReadHandler = () =>
      Promise.resolve({
        key: "TEST-1",
        fields: {
          issuetype: { id: "1", name: "Story" },
          project: { key: "TEST" },
          status: { name: "Open", statusCategory: { key: "new" } },
          updated: date,
        },
      });
    const jira = makeJira(config, depsOf({ read }));
    await expect(jira.issue("TEST-1")).rejects.toMatchObject({
      code: "JIRA_RESPONSE_INVALID",
    });
  });
});

// ---------------------------------------------------------------------------
// makeJira.search — native per-issue + >100 pagination
// ---------------------------------------------------------------------------
describe("makeJira.search", () => {
  it("delegates search and returns issues", async () => {
    await Promise.resolve();
    const read: ReadHandler = () =>
      Promise.resolve({
        issues: [
          {
            key: "TEST-2",
            fields: {
              summary: "s",
              issuetype: { id: "1", name: "Story" },
              project: { key: "TEST" },
              status: { name: "Open", statusCategory: { key: "new" } },
              updated: date,
            },
          },
        ],
      });
    const jira = makeJira(config, depsOf({ read }));
    const results = await jira.search("parent = TEST-1 ORDER BY key");
    expect(results).toHaveLength(1);
  });
  it("native=true fetches each child ADF", async () => {
    await Promise.resolve();
    const read: ReadHandler = () =>
      Promise.resolve({
        issues: [
          {
            key: "TEST-2",
            fields: {
              summary: "a",
              issuetype: { id: "1", name: "Story" },
              project: { key: "TEST" },
              status: { name: "Open", statusCategory: { key: "new" } },
              updated: date,
            },
          },
          {
            key: "TEST-3",
            fields: {
              summary: "b",
              issuetype: { id: "1", name: "Story" },
              project: { key: "TEST" },
              status: { name: "Open", statusCategory: { key: "new" } },
              updated: date,
            },
          },
        ],
      });
    const fetchH: FetchHandler = async (input) => {
      await Promise.resolve();
      const key = new URL(toUrlString(input)).pathname.split("/").pop()!;
      return okJson({
        fields: { description: doc(`body ${key}`), updated: date },
      });
    };
    const jira = makeJira(config, depsOf({ read, fetch: fetchH }));
    const results = await jira.search("parent = TEST-1 ORDER BY key", true);
    expect(results[0].native_description).toEqual(doc("body TEST-2"));
    expect(results[1].native_description).toEqual(doc("body TEST-3"));
  });
  it("native search skips Bug children (only Story/Epic get native)", async () => {
    await Promise.resolve();
    const fetchedKeys: string[] = [];
    const read: ReadHandler = () =>
      Promise.resolve({
        issues: [
          {
            key: "TEST-2",
            fields: {
              summary: "story",
              issuetype: { id: "1", name: "Story" },
              project: { key: "TEST" },
              status: { name: "Open", statusCategory: { key: "new" } },
              updated: date,
            },
          },
          {
            key: "TEST-3",
            fields: {
              summary: "bug",
              issuetype: { id: "2", name: "Bug" },
              project: { key: "TEST" },
              status: { name: "Open", statusCategory: { key: "new" } },
              updated: date,
            },
          },
        ],
      });
    const fetchH: FetchHandler = async (input) => {
      await Promise.resolve();
      fetchedKeys.push(toUrlString(input));
      return okJson({ fields: { description: doc("x"), updated: date } });
    };
    const jira = makeJira(config, depsOf({ read, fetch: fetchH }));
    const results = await jira.search("parent = TEST-1 ORDER BY key", true);
    expect(fetchedKeys).toHaveLength(1);
    expect(fetchedKeys[0]).toContain("TEST-2");
    expect(
      results.find((r) => r.key === "TEST-3")?.native_description,
    ).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// createMetadata — pagination >100, broken pages
// ---------------------------------------------------------------------------
describe("makeJira.createMetadata", () => {
  function createmetaDeps(opts: {
    issueTypes: Array<{ id: string; name: string }>;
    fields: Record<string, JsonObject>;
    breakPagination?:
      | "empty-nonterminal"
      | "nonprogressing"
      | "missing-total"
      | "malformed";
    totalOverride?: number;
    pageSize?: number;
  }): Dependencies {
    const allTypes = opts.issueTypes;
    const allFields = Object.entries(opts.fields);
    const fetchH: FetchHandler = async (input) => {
      await Promise.resolve();
      const url = new URL(toUrlString(input));
      if (url.pathname.endsWith("/issuetypes")) {
        const startAt = Number(url.searchParams.get("startAt") ?? "0");
        const maxResults = Number(url.searchParams.get("maxResults") ?? "100");
        if (opts.breakPagination === "empty-nonterminal") {
          return okJson({
            startAt,
            maxResults,
            total: allTypes.length + 10,
            issueTypes: [],
          });
        }
        if (opts.breakPagination === "nonprogressing") {
          return okJson({
            startAt,
            maxResults,
            total: allTypes.length,
            issueTypes: allTypes.slice(0, 1),
          });
        }
        if (opts.breakPagination === "malformed") {
          return okJson({
            startAt: "bad",
            maxResults,
            total: allTypes.length,
            issueTypes: [],
          });
        }
        const slice = allTypes.slice(startAt, startAt + maxResults);
        return okJson({
          startAt,
          maxResults,
          total: allTypes.length,
          issueTypes: slice,
        });
      }
      // createmeta fields per type
      const startAt = Number(url.searchParams.get("startAt") ?? "0");
      const maxResults = Number(url.searchParams.get("maxResults") ?? "100");
      if (opts.breakPagination === "empty-nonterminal") {
        return okJson({
          startAt,
          maxResults,
          total: allFields.length + 5,
          fields: [],
        });
      }
      const slice = allFields
        .slice(startAt, startAt + maxResults)
        .map(([fieldId, v]) => ({ ...v, fieldId }));
      const total = opts.totalOverride ?? allFields.length;
      return okJson({ startAt, maxResults, total, fields: slice });
    };
    // need user-search for owners not called here, but makeJira validates config only
    return depsOf({
      fetch: fetchH,
      read: () => Promise.resolve({} as unknown),
    });
  }

  it("paginates >100 issueTypes (101 types)", async () => {
    await Promise.resolve();
    const manyTypes = Array.from({ length: 101 }, (_, i) => ({
      id: `t${i}`,
      name: i === 0 ? "Epic" : i === 1 ? "Story" : `Type${i}`,
    }));
    const jira = makeJira(
      config,
      createmetaDeps({ issueTypes: manyTypes, fields: baseFields() }),
    );
    const meta = await jira.createMetadata();
    expect(meta.epic.id).toBe("t0");
    expect(meta.story.id).toBe("t1");
  });
  it("paginates >100 fields per type", async () => {
    await Promise.resolve();
    const manyFields: Record<string, JsonObject> = {};
    for (let i = 0; i < 120; i++)
      manyFields[`customfield_${20000 + i}`] = { required: false };
    Object.assign(manyFields, baseFields());
    const jira = makeJira(
      config,
      createmetaDeps({
        issueTypes: [
          { id: "epic-type", name: "Epic" },
          { id: "story-type", name: "Story" },
        ],
        fields: manyFields,
      }),
    );
    const meta = await jira.createMetadata();
    expect(Object.keys(meta.epic.fields).length).toBe(
      Object.keys(manyFields).length,
    );
  });
  it("rejects empty nonterminal page", async () => {
    await Promise.resolve();
    const jira = makeJira(
      config,
      createmetaDeps({
        issueTypes: [
          { id: "e", name: "Epic" },
          { id: "s", name: "Story" },
        ],
        fields: baseFields(),
        breakPagination: "empty-nonterminal",
      }),
    );
    await expect(jira.createMetadata()).rejects.toMatchObject({
      code: "JIRA_PAGINATION_INVALID",
    });
  });
  it("rejects non-progressing metadata (same startAt)", async () => {
    await Promise.resolve();
    // Simulate server returning same slice forever — we detect next <= startAt inside loop, but if server keeps returning 1 item with same startAt we need to check nonprogression
    // Our handler for nonprogressing always returns first slice regardless of startAt, so second call startAt=1 but we return slice 0 — triggers pagination invalid due to startAt mismatch
    const jira = makeJira(
      config,
      createmetaDeps({
        issueTypes: Array.from({ length: 101 }, (_, i) => ({
          id: `e${i}`,
          name: i === 0 ? "Epic" : i === 1 ? "Story" : `Z${i}`,
        })),
        fields: baseFields(),
        breakPagination: "nonprogressing",
      }),
    );
    await expect(jira.createMetadata()).rejects.toThrow(WorkflowError);
  });
  it("rejects malformed pagination", async () => {
    await Promise.resolve();
    const jira = makeJira(
      config,
      createmetaDeps({
        issueTypes: [
          { id: "e", name: "Epic" },
          { id: "s", name: "Story" },
        ],
        fields: baseFields(),
        breakPagination: "malformed",
      }),
    );
    await expect(jira.createMetadata()).rejects.toThrow(WorkflowError);
  });
  it("rejects missing Epic/Story type", async () => {
    await Promise.resolve();
    const jira = makeJira(
      config,
      createmetaDeps({
        issueTypes: [{ id: "x", name: "Bug" }],
        fields: baseFields(),
      }),
    );
    await expect(jira.createMetadata()).rejects.toMatchObject({
      code: "TYPE_NOT_FOUND",
    });
  });
  it("validates required pagination fields", async () => {
    await Promise.resolve();
    const fetchH: FetchHandler = async (input) => {
      await Promise.resolve();
      const url = new URL(toUrlString(input));
      if (url.pathname.endsWith("/issuetypes"))
        return okJson({
          maxResults: 100,
          total: 2,
          issueTypes: [
            { id: "e", name: "Epic" },
            { id: "s", name: "Story" },
          ],
        });
      return okJson({ startAt: 0, maxResults: 100, total: 1, fields: [] });
    };
    const jira = makeJira(config, depsOf({ fetch: fetchH }));
    await expect(jira.createMetadata()).rejects.toThrow(WorkflowError);
  });
});

// ---------------------------------------------------------------------------
// editMetadata — schema validation
// ---------------------------------------------------------------------------
describe("makeJira.editMetadata", () => {
  it("parses editmeta fields", async () => {
    await Promise.resolve();
    const fetchH: FetchHandler = () =>
      Promise.resolve(
        okJson({
          fields: {
            summary: { required: true, operations: ["set"] },
            customfield_10001: { required: false, operations: ["set"] },
          },
        }),
      );
    const jira = makeJira(config, depsOf({ fetch: fetchH }));
    const meta = await jira.editMetadata("TEST-1");
    expect(meta.summary.required).toBe(true);
  });
  it("rejects invalid key", async () => {
    await Promise.resolve();
    const jira = makeJira(config, depsOf({}));
    await expect(jira.editMetadata("bad")).rejects.toMatchObject({
      code: "ISSUE_KEY_INVALID",
    });
  });
  it("rejects malformed response", async () => {
    await Promise.resolve();
    const fetchH: FetchHandler = () =>
      Promise.resolve(okJson({ fields: null }));
    const jira = makeJira(config, depsOf({ fetch: fetchH }));
    await expect(jira.editMetadata("TEST-1")).rejects.toThrow(WorkflowError);
  });
});

// ---------------------------------------------------------------------------
// owners — active exact-name, assignable pagination
// ---------------------------------------------------------------------------
describe("makeJira.owners", () => {
  it("resolves epic/doc owners via exact active name", async () => {
    await Promise.resolve();
    const read: ReadHandler = async (args) => {
      await Promise.resolve();
      const q = args[args.indexOf("--query") + 1];
      if (q === "Epic Owner") return [ownerEpic];
      if (q === "Doc Owner") return [ownerDoc];
      return [];
    };
    // Need two assignable calls (epic, doc)
    const fetchBoth: FetchHandler = async (input) => {
      await Promise.resolve();
      const url = new URL(toUrlString(input));
      const acct = url.searchParams.get("accountId");
      if (acct === "epic-acct") return okJson([ownerEpic]);
      if (acct === "doc-acct") return okJson([ownerDoc]);
      return okJson([]);
    };
    const jira = makeJira(config, depsOf({ read, fetch: fetchBoth }));
    const owners = await jira.owners();
    expect(owners.epic.accountId).toBe("epic-acct");
    expect(owners.doc.accountId).toBe("doc-acct");
  });

  it("rejects ambiguous owner (multiple active exact-name matches)", async () => {
    await Promise.resolve();
    const read: ReadHandler = () =>
      Promise.resolve([ownerEpic, { ...ownerEpic, accountId: "other" }]);
    const jira = makeJira(config, depsOf({ read }));
    await expect(jira.owners()).rejects.toMatchObject({
      code: "OWNER_AMBIGUOUS",
    });
  });
  it("rejects inactive owner filtered out", async () => {
    await Promise.resolve();
    const read: ReadHandler = async () => {
      await Promise.resolve();
      return [{ ...ownerEpic, active: false }];
    };
    const jira = makeJira(config, depsOf({ read }));
    await expect(jira.owners()).rejects.toMatchObject({
      code: "OWNER_NOT_FOUND",
    });
  });
  it("rejects unassignable owner", async () => {
    await Promise.resolve();
    const read: ReadHandler = async (args) => {
      await Promise.resolve();
      const q = args[args.indexOf("--query") + 1];
      if (q === "Epic Owner") return [ownerEpic];
      return [ownerDoc];
    };
    const fetchH: FetchHandler = async (input) => {
      await Promise.resolve();
      const url = new URL(toUrlString(input));
      if (url.pathname.includes("assignable")) {
        // epic not assignable, doc is
        if (url.searchParams.get("accountId") === "epic-acct")
          return okJson([]);
        return okJson([ownerDoc]);
      }
      return okJson({});
    };
    const jira = makeJira(config, depsOf({ read, fetch: fetchH }));
    await expect(jira.owners()).rejects.toMatchObject({
      code: "OWNER_NOT_ASSIGNABLE",
    });
  });
  it("paginates assignable search >100 entries", async () => {
    await Promise.resolve();
    const manyOthers = Array.from({ length: 100 }, (_, i) => ({
      accountId: `other-${i}`,
      displayName: `Other ${i}`,
      active: true,
    }));
    const pages = [manyOthers, [ownerEpic]];
    let call = 0;
    const read: ReadHandler = async (args) => {
      await Promise.resolve();
      const q = args[args.indexOf("--query") + 1];
      if (q === "Epic Owner") return [ownerEpic];
      return [ownerDoc];
    };
    const fetchH: FetchHandler = async (input) => {
      await Promise.resolve();
      const url = new URL(toUrlString(input));
      if (url.pathname.includes("assignable")) {
        const acct = url.searchParams.get("accountId");
        if (acct === "epic-acct") {
          const page = pages[call++] ?? [];
          return okJson(page);
        }
        return okJson([ownerDoc]);
      }
      return okJson({});
    };
    const jira = makeJira(config, depsOf({ read, fetch: fetchH }));
    const owners = await jira.owners();
    expect(owners.epic.accountId).toBe("epic-acct");
  });
  it("rejects owner when root user-search throws", async () => {
    await Promise.resolve();
    const read: ReadHandler = async () => {
      await Promise.resolve();
      throw new Error("boom");
    };
    const jira = makeJira(config, depsOf({ read }));
    await expect(jira.owners()).rejects.toMatchObject({
      code: "ROOT_READ_FAILED",
    });
  });
  it("explicit account_id resolves via accountId filter", async () => {
    await Promise.resolve();
    const cfg2: Config = {
      ...config,
      assignees: {
        epic: { display_name: "Epic Owner", account_id: "epic-acct" },
        doc: { display_name: "Doc Owner", account_id: "doc-acct" },
      },
    };
    // For doc, need second call; handler must return doc for doc query
    const readBoth: ReadHandler = async (args) => {
      await Promise.resolve();
      const q = args[args.indexOf("--query") + 1];
      if (q === "epic-acct") return [ownerEpic];
      if (q === "doc-acct") return [ownerDoc];
      return [];
    };
    const fetchBoth: FetchHandler = async (input) => {
      await Promise.resolve();
      const url = new URL(toUrlString(input));
      const acct = url.searchParams.get("accountId");
      if (acct === "epic-acct") return okJson([ownerEpic]);
      if (acct === "doc-acct") return okJson([ownerDoc]);
      return okJson([]);
    };
    const jira = makeJira(cfg2, depsOf({ read: readBoth, fetch: fetchBoth }));
    const owners = await jira.owners();
    expect(owners.epic.accountId).toBe("epic-acct");
  });
});

// ---------------------------------------------------------------------------
// mutate — fixed-origin, whitelist, retired labels, new-epic guard
// ---------------------------------------------------------------------------
describe("makeJira.mutate", () => {
  function mutateDeps(extraFetch?: FetchHandler): Dependencies {
    const fetchH: FetchHandler =
      extraFetch ?? (() => Promise.resolve(okJson({ key: "TEST-99" })));
    return depsOf({ fetch: fetchH });
  }

  it("creates issue at fixed-origin /rest/api/3/issue", async () => {
    await Promise.resolve();
    const captured: { url: string; method?: string } = { url: "" };
    const fetchH: FetchHandler = async (input, init) => {
      await Promise.resolve();
      captured.url = toUrlString(input);
      captured.method = init?.method;
      return okJson({ key: "TEST-10" });
    };
    const jira = makeJira(config, mutateDeps(fetchH));
    const res = await jira.mutate(
      {
        role: "epic",
        action: "create",
        key: null,
        parent: { kind: "issue", key: "FEAT-1" },
        fields: {
          summary: "x",
          project: { key: "TEST" },
          issuetype: { id: "epic-type" },
        },
        baseline: {},
        reason: "new",
        completed: false,
      },
      {
        summary: "x",
        project: { key: "TEST" },
        issuetype: { id: "epic-type" },
      },
    );
    expect(res.key).toBe("TEST-10");
    expect(captured.url).toBe(`https://${site}/rest/api/3/issue`);
  });

  it("updates issue at /rest/api/3/issue/KEY", async () => {
    await Promise.resolve();
    const captured: { url: string } = { url: "" };
    const fetchH: FetchHandler = async (input) => {
      await Promise.resolve();
      captured.url = toUrlString(input);
      return okJson({});
    };
    const jira = makeJira(config, mutateDeps(fetchH));
    await jira.mutate(
      {
        role: "dev",
        action: "update",
        key: "TEST-2",
        parent: { kind: "issue", key: "TEST-1" },
        fields: { summary: "y" },
        baseline: {},
        reason: "fix",
        completed: false,
      },
      { summary: "y" },
    );
    expect(captured.url).toBe(`https://${site}/rest/api/3/issue/TEST-2`);
  });

  it("rejects unknown field", async () => {
    await Promise.resolve();
    const jira = makeJira(config, mutateDeps());
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { unknownField: "x" },
      ),
    ).rejects.toMatchObject({ code: "PAYLOAD_FIELD_NOT_ALLOWED" });
  });
  it("rejects update containing project", async () => {
    await Promise.resolve();
    const jira = makeJira(config, mutateDeps());
    await expect(
      jira.mutate(
        {
          role: "dev",
          action: "update",
          key: "TEST-2",
          parent: { kind: "issue", key: "TEST-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { project: { key: "TEST" } },
      ),
    ).rejects.toMatchObject({ code: "UPDATE_PROJECT_NOT_ALLOWED" });
  });
  it("rejects update containing issuetype", async () => {
    await Promise.resolve();
    const jira = makeJira(config, mutateDeps());
    await expect(
      jira.mutate(
        {
          role: "dev",
          action: "update",
          key: "TEST-2",
          parent: { kind: "issue", key: "TEST-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { issuetype: { id: "story-type" } },
      ),
    ).rejects.toMatchObject({ code: "UPDATE_ISSUETYPE_NOT_ALLOWED" });
  });
  it("rejects transition/status field", async () => {
    await Promise.resolve();
    const jira = makeJira(config, mutateDeps());
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { status: "Done" },
      ),
    ).rejects.toThrow(WorkflowError);
  });
  it("rejects retired label", async () => {
    await Promise.resolve();
    const jira = makeJira(config, mutateDeps());
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x", labels: ["old-trigger"] },
      ),
    ).rejects.toMatchObject({ code: "PAYLOAD_RETIRED_LABEL" });
  });
  it("rejects parent new-epic literal", async () => {
    await Promise.resolve();
    const jira = makeJira(config, mutateDeps());
    await expect(
      jira.mutate(
        {
          role: "dev",
          action: "create",
          key: null,
          parent: { kind: "new-epic" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x", parent: { key: "new-epic" } },
      ),
    ).rejects.toMatchObject({ code: "PAYLOAD_PARENT_NEW_EPIC_LITERAL" });
  });
  it("rejects non-issue-key parent", async () => {
    await Promise.resolve();
    const jira = makeJira(config, mutateDeps());
    await expect(
      jira.mutate(
        {
          role: "dev",
          action: "create",
          key: null,
          parent: { kind: "new-epic" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x", parent: { key: "bad" } },
      ),
    ).rejects.toMatchObject({ code: "PAYLOAD_PARENT_INVALID" });
  });
  it("allows configured customfields only", async () => {
    await Promise.resolve();
    const jira = makeJira(config, mutateDeps());
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x", customfield_10001: [{ id: "target-v" }] },
      ),
    ).resolves.toBeDefined();
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        {
          summary: "x",
          customfield_99999: [{ id: "v" }],
        },
      ),
    ).rejects.toMatchObject({ code: "PAYLOAD_FIELD_NOT_ALLOWED" });
  });
  it("priority only allowed for new Epic create", async () => {
    await Promise.resolve();
    const jira = makeJira(config, mutateDeps());
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x", priority: { id: "1" } },
      ),
    ).resolves.toBeDefined();
    await expect(
      jira.mutate(
        {
          role: "dev",
          action: "create",
          key: null,
          parent: { kind: "new-epic" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x", priority: { id: "1" } },
      ),
    ).rejects.toMatchObject({ code: "PAYLOAD_FIELD_NOT_ALLOWED" });
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "update",
          key: "TEST-1",
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x", priority: { id: "1" } },
      ),
    ).rejects.toMatchObject({ code: "PAYLOAD_FIELD_NOT_ALLOWED" });
  });
  it("always rejects built-in retired trigger upgrade-ui-epic", async () => {
    await Promise.resolve();
    const jira = makeJira(config, mutateDeps());
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x", labels: ["upgrade-ui-epic"] },
      ),
    ).rejects.toMatchObject({ code: "PAYLOAD_RETIRED_LABEL" });
  });
  it("rejects invalid action", async () => {
    await Promise.resolve();
    const jira = makeJira(config, mutateDeps());
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "noop",
          key: "TEST-1",
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x" },
      ),
    ).rejects.toMatchObject({ code: "MUTATE_ACTION_INVALID" });
  });
  it("redirect rejection", async () => {
    await Promise.resolve();
    const fetchH: FetchHandler = async () => {
      await Promise.resolve();
      const res = okJson({ key: "TEST-1" });
      Object.defineProperty(res, "redirected", { value: true });
      return res;
    };
    const jira = makeJira(config, mutateDeps(fetchH));
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x" },
      ),
    ).rejects.toMatchObject({ code: "JIRA_ACCESS_FAILED" });
  });
  it("timeout maps to JIRA_ACCESS_FAILED safe diagnostic", async () => {
    await Promise.resolve();
    const fetchH: FetchHandler = async () => {
      await Promise.resolve();
      throw new Error("timeout");
    };
    const jira = makeJira(config, mutateDeps(fetchH));
    try {
      await jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x" },
      );
      expect.fail("should throw");
    } catch (e) {
      expect((e as WorkflowError).code).toBe("JIRA_ACCESS_FAILED");
      expect(String(e)).not.toContain(env.JIRA_API_TOKEN);
    }
  });
  it("HTTP failure preserves status", async () => {
    await Promise.resolve();
    const fetchH: FetchHandler = () =>
      Promise.resolve(new Response("{}", { status: 403 }));
    const jira = makeJira(config, mutateDeps(fetchH));
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x" },
      ),
    ).rejects.toMatchObject({ code: "JIRA_HTTP_FAILED", status: 403 });
  });
  it("safe diagnostics do not leak token or body", async () => {
    await Promise.resolve();
    const fetchH: FetchHandler = () =>
      Promise.resolve(
        new Response(JSON.stringify({ secret: env.JIRA_API_TOKEN }), {
          status: 500,
        }),
      );
    const jira = makeJira(config, mutateDeps(fetchH));
    try {
      await jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x" },
      );
      expect.fail();
    } catch (e) {
      expect(String(e)).not.toContain(env.JIRA_API_TOKEN);
      expect(String(e)).not.toContain("secret");
    }
  });
  it("auth missing -> JIRA_AUTH_UNAVAILABLE", async () => {
    await Promise.resolve();
    const jira = makeJira(
      config,
      depsOf({ fetch: () => Promise.resolve(okJson({})), envOverride: {} }),
    );
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x" },
      ),
    ).rejects.toMatchObject({ code: "JIRA_AUTH_UNAVAILABLE" });
  });
  it("control character in email -> auth unavailable", async () => {
    await Promise.resolve();
    const jira = makeJira(
      config,
      depsOf({
        fetch: () => Promise.resolve(okJson({})),
        envOverride: { JIRA_EMAIL: "a\x00b", JIRA_API_TOKEN: "tok" },
      }),
    );
    await expect(
      jira.mutate(
        {
          role: "epic",
          action: "create",
          key: null,
          parent: { kind: "issue", key: "FEAT-1" },
          fields: {},
          baseline: {},
          reason: "",
          completed: false,
        },
        { summary: "x" },
      ),
    ).rejects.toMatchObject({ code: "JIRA_AUTH_UNAVAILABLE" });
  });
});

// ---------------------------------------------------------------------------
// inspect — Feature vs Epic, featureKey override, missing/invalid parent => null
// ---------------------------------------------------------------------------
describe("inspect", () => {
  function inspectDeps(opts: {
    issues: Record<string, JsonObject>;
    searchResults?: Record<string, unknown>;
    createmetaTypes?: Array<{ id: string; name: string }>;
    fetchOverride?: FetchHandler;
  }): Dependencies {
    const getAction = (args: string[]): string => {
      for (const a of args)
        if (
          !a.startsWith("--") &&
          (a === "issue" || a === "search" || a === "user-search")
        )
          return a;
      return args[0] ?? "";
    };
    const read: ReadHandler = async (args) => {
      await Promise.resolve();
      const action = getAction(args);
      if (action === "issue") {
        const key = args[args.indexOf("--key") + 1];
        const entry = opts.issues[key];
        if (!entry) throw new Error("not found");
        return entry;
      }
      if (action === "search") {
        const jql = args[args.indexOf("--jql") + 1];
        for (const [needle, result] of Object.entries(opts.searchResults ?? {}))
          if (jql.includes(needle)) return result;
        return { issues: [] };
      }
      if (action === "user-search") {
        const q = args[args.indexOf("--query") + 1];
        if (q === "Epic Owner") return [ownerEpic];
        if (q === "Doc Owner") return [ownerDoc];
        if (q === "epic-acct") return [ownerEpic];
        if (q === "doc-acct") return [ownerDoc];
        return [ownerEpic];
      }
      throw new Error(`unexpected read ${action}`);
    };
    const fetchH: FetchHandler =
      opts.fetchOverride ??
      (async (input) => {
        await Promise.resolve();
        const url = new URL(toUrlString(input));
        if (url.pathname.endsWith("/issuetypes")) {
          const types = opts.createmetaTypes ?? [
            { id: "epic-type", name: "Epic" },
            { id: "story-type", name: "Story" },
          ];
          return okJson({
            startAt: 0,
            maxResults: 100,
            total: types.length,
            issueTypes: types,
          });
        }
        if (url.pathname.includes("/createmeta/")) {
          const fields = baseFields();
          return okJson({
            startAt: 0,
            maxResults: 100,
            total: Object.keys(fields).length,
            fields: Object.entries(fields).map(([fieldId, v]) => ({
              ...v,
              fieldId,
            })),
          });
        }
        if (url.pathname.includes("/user/assignable/search")) {
          const acct = url.searchParams.get("accountId");
          if (acct === "epic-acct") return okJson([ownerEpic]);
          if (acct === "doc-acct") return okJson([ownerDoc]);
          return okJson([ownerEpic]);
        }
        if (url.pathname.includes("/editmeta")) return okJson({ fields: {} });
        // native description fetch
        const key = url.pathname.split("/").pop()!;
        const iss = opts.issues[decodeURIComponent(key)] as unknown as
          | Record<string, unknown>
          | undefined;
        if (iss) {
          const updated = (iss.fields as JsonObject)["updated"] ?? date;
          // Return stored native if present else null
          const storedNative =
            (iss as unknown as Issue).native_description ?? null;
          return okJson({ fields: { description: storedNative, updated } });
        }
        return okJson({ fields: { description: null, updated: date } });
      });
    return depsOf({ read, fetch: fetchH });
  }

  it("Feature inspect populates candidates, feature=self", async () => {
    await Promise.resolve();
    const deps = inspectDeps({
      issues: {
        "FEAT-1": {
          key: "FEAT-1",
          fields: {
            summary: "Feature",
            issuetype: { id: "feat-type", name: "Feature" },
            project: { key: "FEAT" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
      },
      searchResults: {
        "issuetype = Epic": {
          issues: [
            {
              key: "TEST-1",
              fields: {
                summary: "Epic cand",
                issuetype: { id: "epic-type", name: "Epic" },
                project: { key: "TEST" },
                status: { name: "Open", statusCategory: { key: "new" } },
                updated: date,
              },
            },
          ],
        },
      },
    });
    const snap = await inspect(config, "FEAT-1", deps);
    expect(snap.feature?.key).toBe("FEAT-1");
    expect(snap.epic).toBeNull();
    expect(snap.candidates[0].key).toBe("TEST-1");
  });

  it("Epic inspect resolves feature via parent, children native", async () => {
    await Promise.resolve();
    const deps = inspectDeps({
      issues: {
        "TEST-1": {
          key: "TEST-1",
          fields: {
            summary: "Epic",
            issuetype: { id: "epic-type", name: "Epic" },
            project: { key: "TEST" },
            parent: { key: "FEAT-1" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
        "FEAT-1": {
          key: "FEAT-1",
          fields: {
            summary: "Feature",
            issuetype: { id: "feat-type", name: "Feature" },
            project: { key: "FEAT" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
      },
      searchResults: {
        "parent = TEST-1": {
          issues: [
            {
              key: "TEST-2",
              fields: {
                summary: "DEV: x",
                issuetype: { id: "story-type", name: "Story" },
                project: { key: "TEST" },
                parent: { key: "TEST-1" },
                status: { name: "Open", statusCategory: { key: "new" } },
                updated: date,
              },
            },
          ],
        },
      },
    });
    const snap = await inspect(config, "TEST-1", deps);
    expect(snap.feature?.key).toBe("FEAT-1");
    expect(snap.epic?.key).toBe("TEST-1");
    expect(snap.children[0].key).toBe("TEST-2");
  });

  it("Epic with missing parent -> feature:null (workflow can ask)", async () => {
    await Promise.resolve();
    const deps = inspectDeps({
      issues: {
        "TEST-1": {
          key: "TEST-1",
          fields: {
            summary: "Epic",
            issuetype: { id: "epic-type", name: "Epic" },
            project: { key: "TEST" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
      },
      searchResults: { "parent = TEST-1": { issues: [] } },
    });
    const snap = await inspect(config, "TEST-1", deps);
    expect(snap.feature).toBeNull();
  });

  it("Epic with invalid parent type -> feature:null", async () => {
    await Promise.resolve();
    const deps = inspectDeps({
      issues: {
        "TEST-1": {
          key: "TEST-1",
          fields: {
            summary: "Epic",
            issuetype: { id: "epic-type", name: "Epic" },
            project: { key: "TEST" },
            parent: { key: "OTHER-1" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
        "OTHER-1": {
          key: "OTHER-1",
          fields: {
            summary: "Bug",
            issuetype: { id: "bug-type", name: "Bug" },
            project: { key: "OTHER" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
      },
      searchResults: { "parent = TEST-1": { issues: [] } },
    });
    const snap = await inspect(config, "TEST-1", deps);
    expect(snap.feature).toBeNull();
  });
  it("Epic parent read failure propagates (not feature:null)", async () => {
    await Promise.resolve();
    const read: ReadHandler = async (args) => {
      await Promise.resolve();
      const action = args[2];
      if (action === "issue") {
        const key = args[args.indexOf("--key") + 1];
        if (key === "TEST-1")
          return {
            key: "TEST-1",
            fields: {
              summary: "Epic",
              issuetype: { id: "e", name: "Epic" },
              project: { key: "TEST" },
              parent: { key: "FEAT-1" },
              status: { name: "Open", statusCategory: { key: "new" } },
              updated: date,
            },
          };
        if (key === "FEAT-1") throw new Error("transient failure");
      }
      if (action === "search") return { issues: [] };
      if (action === "user-search") return [ownerEpic];
      throw new Error("unexpected");
    };
    const fetchH: FetchHandler = async (input) => {
      await Promise.resolve();
      const url = new URL(toUrlString(input));
      if (
        url.pathname.includes("/createmeta") ||
        url.pathname.includes("/assignable")
      ) {
        // Return valid but parent fetch already failed before reaching here
        if (url.pathname.endsWith("/issuetypes"))
          return okJson({
            startAt: 0,
            maxResults: 100,
            total: 2,
            issueTypes: [
              { id: "e", name: "Epic" },
              { id: "s", name: "Story" },
            ],
          });
        const fields = baseFields();
        return okJson({
          startAt: 0,
          maxResults: 100,
          total: Object.keys(fields).length,
          fields: Object.entries(fields).map(([fieldId, v]) => ({
            ...v,
            fieldId,
          })),
        });
      }
      // native fetch for TEST-1
      return okJson({ fields: { description: null, updated: date } });
    };
    await expect(
      inspect(config, "TEST-1", depsOf({ read, fetch: fetchH })),
    ).rejects.toMatchObject({ code: "ROOT_READ_FAILED" });
  });

  it("Epic with explicit featureKey override validates Feature type", async () => {
    await Promise.resolve();
    const deps = inspectDeps({
      issues: {
        "TEST-1": {
          key: "TEST-1",
          fields: {
            summary: "Epic",
            issuetype: { id: "epic-type", name: "Epic" },
            project: { key: "TEST" },
            parent: { key: "FEAT-1" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
        "FEAT-9": {
          key: "FEAT-9",
          fields: {
            summary: "Explicit Feature",
            issuetype: { id: "feat-type", name: "Feature" },
            project: { key: "FEAT" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
      },
      searchResults: { "parent = TEST-1": { issues: [] } },
    });
    const snap = await inspect(config, "TEST-1", deps, "FEAT-9");
    expect(snap.feature?.key).toBe("FEAT-9");
  });

  it("Epic with explicit non-Feature featureKey -> FEATURE_TYPE_INVALID", async () => {
    await Promise.resolve();
    const deps = inspectDeps({
      issues: {
        "TEST-1": {
          key: "TEST-1",
          fields: {
            summary: "Epic",
            issuetype: { id: "epic-type", name: "Epic" },
            project: { key: "TEST" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
        "OTHER-1": {
          key: "OTHER-1",
          fields: {
            summary: "Bug",
            issuetype: { id: "bug-type", name: "Bug" },
            project: { key: "OTHER" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
      },
      searchResults: { "parent = TEST-1": { issues: [] } },
    });
    await expect(
      inspect(config, "TEST-1", deps, "OTHER-1"),
    ).rejects.toMatchObject({ code: "FEATURE_TYPE_INVALID" });
  });

  it("Epic project mismatch -> EPIC_PROJECT_MISMATCH", async () => {
    await Promise.resolve();
    const deps = inspectDeps({
      issues: {
        "OTHER-1": {
          key: "OTHER-1",
          fields: {
            summary: "Epic",
            issuetype: { id: "epic-type", name: "Epic" },
            project: { key: "OTHER" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
      },
    });
    await expect(inspect(config, "OTHER-1", deps)).rejects.toMatchObject({
      code: "EPIC_PROJECT_MISMATCH",
    });
  });

  it("unsupported issuetype -> UNSUPPORTED_ISSUE_TYPE", async () => {
    await Promise.resolve();
    const deps = inspectDeps({
      issues: {
        "TEST-1": {
          key: "TEST-1",
          fields: {
            summary: "Bug",
            issuetype: { id: "bug-type", name: "Bug" },
            project: { key: "TEST" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
      },
    });
    await expect(inspect(config, "TEST-1", deps)).rejects.toMatchObject({
      code: "UNSUPPORTED_ISSUE_TYPE",
    });
  });

  it("Feature with explicit mismatched featureKey -> FEATURE_KEY_MISMATCH", async () => {
    await Promise.resolve();
    const deps = inspectDeps({
      issues: {
        "FEAT-1": {
          key: "FEAT-1",
          fields: {
            summary: "Feature",
            issuetype: { id: "feat-type", name: "Feature" },
            project: { key: "FEAT" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
      },
    });
    await expect(
      inspect(config, "FEAT-1", deps, "FEAT-9"),
    ).rejects.toMatchObject({ code: "FEATURE_KEY_MISMATCH" });
  });

  it("native consistency failure bubbles as WorkflowError", async () => {
    await Promise.resolve();
    const deps = inspectDeps({
      issues: {
        "FEAT-1": {
          key: "FEAT-1",
          fields: {
            summary: "Feature",
            issuetype: { id: "feat-type", name: "Feature" },
            project: { key: "FEAT" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
      },
      fetchOverride: async (input) => {
        await Promise.resolve();
        const url = new URL(toUrlString(input));
        if (url.pathname.endsWith("/issuetypes"))
          return okJson({
            startAt: 0,
            maxResults: 100,
            total: 2,
            issueTypes: [
              { id: "e", name: "Epic" },
              { id: "s", name: "Story" },
            ],
          });
        if (url.pathname.includes("/createmeta/")) {
          const fields = baseFields();
          return okJson({
            startAt: 0,
            maxResults: 100,
            total: Object.keys(fields).length,
            fields: Object.entries(fields).map(([fieldId, v]) => ({
              ...v,
              fieldId,
            })),
          });
        }
        if (url.pathname.includes("/user/assignable"))
          return okJson([ownerEpic]);
        // native fetch returns different updated
        return okJson({
          fields: {
            description: doc("x"),
            updated: "2099-01-01T00:00:00.000Z",
          },
        });
      },
    });
    await expect(inspect(config, "FEAT-1", deps)).rejects.toMatchObject({
      code: "NATIVE_CONSISTENCY_FAILED",
    });
  });

  it("native fetch HTTP failure does not become empty snapshot", async () => {
    await Promise.resolve();
    const deps = inspectDeps({
      issues: {
        "FEAT-1": {
          key: "FEAT-1",
          fields: {
            summary: "Feature",
            issuetype: { id: "feat-type", name: "Feature" },
            project: { key: "FEAT" },
            status: { name: "Open", statusCategory: { key: "new" } },
            updated: date,
          },
        },
      },
      fetchOverride: async (input) => {
        await Promise.resolve();
        const url = new URL(toUrlString(input));
        if (url.pathname.endsWith("/issuetypes"))
          return okJson({
            startAt: 0,
            maxResults: 100,
            total: 2,
            issueTypes: [
              { id: "e", name: "Epic" },
              { id: "s", name: "Story" },
            ],
          });
        if (url.pathname.includes("/createmeta/")) {
          const fields = baseFields();
          return okJson({
            startAt: 0,
            maxResults: 100,
            total: Object.keys(fields).length,
            fields: Object.entries(fields).map(([fieldId, v]) => ({
              ...v,
              fieldId,
            })),
          });
        }
        if (url.pathname.includes("/user/assignable"))
          return okJson([ownerEpic]);
        return new Response("{}", { status: 500 });
      },
    });
    await expect(inspect(config, "FEAT-1", deps)).rejects.toThrow(
      WorkflowError,
    );
  });

  it("invalid config -> CONFIG_INVALID", async () => {
    await Promise.resolve();
    const badConfig = {
      ...config,
      jira: { cloud_id: "not a host!!!", project_key: "TEST" },
    };
    const deps = inspectDeps({ issues: {} });
    await expect(inspect(badConfig, "TEST-1", deps)).rejects.toMatchObject({
      code: "CONFIG_SITE_INVALID",
    });
  });

  it("invalid input URL -> ISSUE_KEY_INVALID", async () => {
    await Promise.resolve();
    const deps = inspectDeps({ issues: {} });
    await expect(inspect(config, "not-a-key", deps)).rejects.toThrow(
      WorkflowError,
    );
  });
});

// ---------------------------------------------------------------------------
// Transport safety — fixed-origin, redirect, timeout, private diagnostics
// ---------------------------------------------------------------------------
describe("transport safety", () => {
  it("redirected response -> JIRA_ACCESS_FAILED", async () => {
    await Promise.resolve();
    const read: ReadHandler = () =>
      Promise.resolve({
        key: "TEST-1",
        fields: {
          summary: "hi",
          issuetype: { id: "1", name: "Story" },
          project: { key: "TEST" },
          status: { name: "Open", statusCategory: { key: "new" } },
          updated: date,
        },
      });
    const fetchH: FetchHandler = async () => {
      await Promise.resolve();
      const r = okJson({ fields: { description: null, updated: date } });
      Object.defineProperty(r, "redirected", { value: true });
      return r;
    };
    const jira = makeJira(config, depsOf({ read, fetch: fetchH }));
    await expect(jira.issue("TEST-1", true)).rejects.toMatchObject({
      code: "JIRA_ACCESS_FAILED",
    });
  });
  it("fetcher throw -> JIRA_ACCESS_FAILED without leaking token", async () => {
    await Promise.resolve();
    const fetchH: FetchHandler = async () => {
      await Promise.resolve();
      throw new Error("network down");
    };
    const jira = makeJira(
      config,
      depsOf({
        fetch: fetchH,
        read: () =>
          Promise.resolve({
            key: "TEST-1",
            fields: {
              summary: "hi",
              issuetype: { id: "1", name: "Story" },
              project: { key: "TEST" },
              status: { name: "Open", statusCategory: { key: "new" } },
              updated: date,
            },
          } as unknown),
      }),
    );
    try {
      await jira.issue("TEST-1", true);
      expect.fail();
    } catch (e) {
      expect((e as WorkflowError).code).toBe("JIRA_ACCESS_FAILED");
      expect(String(e)).not.toContain(env.JIRA_API_TOKEN);
    }
  });
  it("non-OK status -> JIRA_HTTP_FAILED with status", async () => {
    await Promise.resolve();
    const fetchH: FetchHandler = () =>
      Promise.resolve(new Response("{}", { status: 401 }));
    const jira = makeJira(
      config,
      depsOf({
        fetch: fetchH,
        read: () =>
          Promise.resolve({
            key: "TEST-1",
            fields: {
              summary: "hi",
              issuetype: { id: "1", name: "Story" },
              project: { key: "TEST" },
              status: { name: "Open", statusCategory: { key: "new" } },
              updated: date,
            },
          } as unknown),
      }),
    );
    await expect(jira.issue("TEST-1", true)).rejects.toMatchObject({
      code: "JIRA_HTTP_FAILED",
      status: 401,
    });
  });
  it("invalid JSON -> JIRA_RESPONSE_INVALID", async () => {
    await Promise.resolve();
    const fetchH: FetchHandler = () =>
      Promise.resolve(new Response("not json", { status: 200 }));
    const jira = makeJira(
      config,
      depsOf({
        fetch: fetchH,
        read: () =>
          Promise.resolve({
            key: "TEST-1",
            fields: {
              summary: "hi",
              issuetype: { id: "1", name: "Story" },
              project: { key: "TEST" },
              status: { name: "Open", statusCategory: { key: "new" } },
              updated: date,
            },
          } as unknown),
      }),
    );
    await expect(jira.issue("TEST-1", true)).rejects.toMatchObject({
      code: "JIRA_RESPONSE_INVALID",
    });
  });
});

// ---------------------------------------------------------------------------
// Response validation
// ---------------------------------------------------------------------------
describe("response validation", () => {
  it("search malformed issues array -> JIRA_RESPONSE_INVALID", async () => {
    await Promise.resolve();
    const read: ReadHandler = () => Promise.resolve({ issues: "not-array" });
    const jira = makeJira(config, depsOf({ read }));
    await expect(
      jira.search("parent = TEST-1 ORDER BY key"),
    ).rejects.toMatchObject({ code: "JIRA_RESPONSE_INVALID" });
  });
  it("issue missing fields -> JIRA_RESPONSE_INVALID", async () => {
    await Promise.resolve();
    const read: ReadHandler = () => Promise.resolve({ key: "TEST-1" });
    const jira = makeJira(config, depsOf({ read }));
    await expect(jira.issue("TEST-1")).rejects.toMatchObject({
      code: "JIRA_RESPONSE_INVALID",
    });
  });
});
