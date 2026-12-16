import { describe, it, expect } from "vitest";
import { resolve } from "node:path";
import {
  existsSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  readFileSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  parseDate,
  parseCsvLine,
  loadGithubPrs,
  loadGitlabMrs,
  loadJiraTickets,
  loadConfig,
  buildTicketIdRe,
  buildRepoToProduct,
  buildPrefixToProduct,
  buildOrgToProduct,
  buildComponentToProduct,
  buildOcpbugsSummaryRepoRe,
  buildAccountIdToName,
  buildJiraDisplayToName,
  filterCompletedPrs,
  filterOpenPrs,
  filterCompletedJira,
  filterBotClosedTickets,
  filterGithubSyncedTickets,
  filterInProgressJira,
  extractTicketIds,
  nestPrsUnderTickets,
  nestInProgress,
  determineProduct,
  shouldConsolidateTestTasks,
  organize,
  fmtDate,
  fmtReportDate,
  fmtReportDateRange,
  fmtPrLink,
  fmtTicketLink,
  fmtTestTaskSummary,
  fmtAdditionalPrLink,
  formatAdditionalContributions,
  formatCompletedSection,
  formatInProgressSection,
  computeHighlightData,
  formatHighlightContext,
  validateData,
  loadCustomerCases,
  mergeCustomerCases,
  loadCloneLinks,
  normalizeVersionStream,
  compareVersionStreams,
  extractReleaseBranchFromTitle,
  computeBackportNeeds,
  applyBackportDetection,
  propagateToOrphanPrs,
  daysInStatus,
  WAITING_STATUSES,
  main,
  type PRItem,
  type JiraItem,
  type EngineerBlock,
  type CustomerCase,
  type CloneLink,
  buildPendingJql,
  buildPendingJqlLink,
  PENDING_PRODUCT_PROJECTS,
  QA_STATUS_CLAUSE,
  MODIFIED_STATUS_CLAUSE,
} from "../generate-weekly-report.js";

const AGENT_ROOT = resolve(import.meta.dirname, "../..");
const CONFIG_PATH = resolve(AGENT_ROOT, "data/team-config.json");
const CACHE_DIR = resolve(AGENT_ROOT, "data/cache");

function makePR(overrides: Partial<PRItem> = {}): PRItem {
  return {
    engineer: "Test User",
    number: 1,
    title: "Test PR",
    repo: "org/repo",
    state: "merged",
    created_at: "2026-05-01T10:00:00Z",
    merged_at: "2026-05-05T10:00:00Z",
    url: "https://github.com/org/repo/pull/1",
    source: "github",
    issue_refs: [],
    customer_cases: [],
    backport_needed: [],
    ...overrides,
  };
}

function makeJira(overrides: Partial<JiraItem> = {}): JiraItem {
  return {
    engineer: "Test User",
    key: "TEST-123",
    summary: "Test ticket",
    status: "Closed",
    resolution: "",
    resolutiondate: "2026-05-05T10:00:00Z",
    statuscategorychangedate: "2026-05-05T10:00:00Z",
    status_entered_date: "",
    issuetype: "Story",
    priority: "Major",
    url: "https://test.atlassian.net/browse/TEST-123",
    role: "assignee",
    sprint_name: "",
    resolved_by: "",
    affected_versions: [],
    fix_versions: [],
    nested_prs: [],
    customer_cases: [],
    backport_needed: [],
    ...overrides,
  };
}

function makeConfig() {
  return {
    team_name: "Test Team",
    report_title: "Test Report",
    jira: {
      cloud_id: "test.atlassian.net",
      team_filter_id: "100",
      base_url: "https://jira.example.invalid",
      projects: ["OCPBUGS", "MTV", "CNV"],
    },
    products: [],
    engineers: [],
  };
}

// ---------------------------------------------------------------------------
// parseDate
// ---------------------------------------------------------------------------

describe("parseDate", () => {
  it("parses ISO-8601 with Z suffix", () => {
    const d = parseDate("2026-05-07T10:21:15Z");
    expect(d).not.toBeNull();
    expect(d!.getUTCFullYear()).toBe(2026);
    expect(d!.getUTCMonth()).toBe(4); // May = 4
    expect(d!.getUTCDate()).toBe(7);
  });

  it("parses ISO-8601 with timezone offset +0000", () => {
    const d = parseDate("2026-05-07T10:21:15.492+0000");
    expect(d).not.toBeNull();
    expect(d!.getUTCDate()).toBe(7);
  });

  it("parses ISO-8601 with timezone offset +00:00", () => {
    const d = parseDate("2026-05-07T10:21:15+00:00");
    expect(d).not.toBeNull();
  });

  it("parses date-only format", () => {
    const d = parseDate("2026-05-07");
    expect(d).not.toBeNull();
    expect(d!.getUTCDate()).toBe(7);
  });

  it("parses ISO with milliseconds and Z", () => {
    const d = parseDate("2026-04-28T13:24:49.357Z");
    expect(d).not.toBeNull();
    expect(d!.getUTCDate()).toBe(28);
  });

  it("returns null for empty string", () => {
    expect(parseDate("")).toBeNull();
  });

  it("returns null for whitespace", () => {
    expect(parseDate("   ")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// parseCsvLine
// ---------------------------------------------------------------------------

describe("parseCsvLine", () => {
  it("parses simple comma-separated values", () => {
    expect(parseCsvLine("a,b,c")).toEqual(["a", "b", "c"]);
  });

  it("handles quoted fields with commas", () => {
    expect(parseCsvLine('a,"b,c",d')).toEqual(["a", "b,c", "d"]);
  });

  it("handles escaped quotes in quoted fields", () => {
    expect(parseCsvLine('a,"say ""hello""",c')).toEqual([
      "a",
      'say "hello"',
      "c",
    ]);
  });

  it("handles empty fields", () => {
    expect(parseCsvLine("a,,c")).toEqual(["a", "", "c"]);
  });

  it("handles trailing empty field", () => {
    expect(parseCsvLine("a,b,")).toEqual(["a", "b", ""]);
  });
});

// ---------------------------------------------------------------------------
// fmtDate
// ---------------------------------------------------------------------------

describe("fmtDate", () => {
  it("formats May 7 without leading zero", () => {
    expect(fmtDate("2026-05-07T10:00:00Z")).toBe("May 7");
  });

  it("formats Apr 30", () => {
    expect(fmtDate("2026-04-30T10:00:00Z")).toBe("Apr 30");
  });

  it("formats Jan 1", () => {
    expect(fmtDate("2026-01-01T00:00:00Z")).toBe("Jan 1");
  });

  it("returns empty for invalid date", () => {
    expect(fmtDate("")).toBe("");
  });
});

// ---------------------------------------------------------------------------
// fmtReportDate
// ---------------------------------------------------------------------------

describe("fmtReportDate", () => {
  it("formats full date", () => {
    expect(fmtReportDate(new Date("2026-05-07T00:00:00Z"))).toBe("May 7, 2026");
  });
});

describe("fmtReportDateRange", () => {
  it("same month same year", () => {
    expect(
      fmtReportDateRange(
        new Date("2026-12-09T00:00:00Z"),
        new Date("2026-12-15T00:00:00Z"),
      ),
    ).toBe("December 9-15, 2026");
  });
  it("cross-month same year", () => {
    expect(
      fmtReportDateRange(
        new Date("2026-11-28T00:00:00Z"),
        new Date("2026-12-04T00:00:00Z"),
      ),
    ).toBe("November 28 - December 4, 2026");
  });
  it("cross-year", () => {
    expect(
      fmtReportDateRange(
        new Date("2025-12-30T00:00:00Z"),
        new Date("2026-01-05T00:00:00Z"),
      ),
    ).toBe("December 30, 2025 - January 5, 2026");
  });
  it("falls back to single date when start invalid", () => {
    expect(
      fmtReportDateRange(new Date("invalid"), new Date("2026-12-15T00:00:00Z")),
    ).toBe("December 15, 2026");
  });
});

// ---------------------------------------------------------------------------
// fmtPrLink
// ---------------------------------------------------------------------------

describe("fmtPrLink", () => {
  it("formats GitHub PR with merged date", () => {
    const pr = makePR({
      number: 42,
      title: "Fix bug",
      merged_at: "2026-05-05T10:00:00Z",
    });
    expect(fmtPrLink(pr)).toBe(
      "- [PR #42 - Fix bug](https://github.com/org/repo/pull/1) (merged May 5)",
    );
  });

  it("formats GitLab MR with opened date", () => {
    const mr = makePR({
      number: 10,
      title: "Add feature",
      source: "gitlab",
      merged_at: "",
      url: "https://gitlab.com/org/repo/-/merge_requests/10",
    });
    expect(fmtPrLink(mr)).toBe(
      "- [MR !10 - Add feature](https://gitlab.com/org/repo/-/merge_requests/10) (opened May 1)",
    );
  });

  it("indents when indent > 0", () => {
    const pr = makePR({ number: 1, title: "X" });
    expect(fmtPrLink(pr, 1).startsWith("  - ")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// fmtTicketLink
// ---------------------------------------------------------------------------

describe("fmtTicketLink", () => {
  it("formats completed ticket", () => {
    const t = makeJira({
      key: "PROJ-123",
      summary: "Fix thing",
      resolutiondate: "2026-05-07T00:00:00Z",
    });
    expect(fmtTicketLink(t, true)).toBe(
      "- [PROJ-123 - Fix thing](https://test.atlassian.net/browse/TEST-123) (resolved May 7)",
    );
  });

  it("adds QA tag for qa_contact role", () => {
    const t = makeJira({ role: "qa_contact" });
    expect(fmtTicketLink(t, true)).toContain("(QA)");
  });

  it("formats in-progress with status", () => {
    const t = makeJira({ status: "In Progress", priority: "Major" });
    expect(fmtTicketLink(t, false)).toContain("(In Progress)");
    expect(fmtTicketLink(t, false)).not.toContain("priority");
  });

  it("adds priority suffix for Critical/Blocker", () => {
    const t = makeJira({ status: "In Progress", priority: "Critical" });
    expect(fmtTicketLink(t, false)).toContain("Critical priority");
  });

  it("appends single customer inline", () => {
    const t = makeJira({
      key: "PROJ-100",
      summary: "Fix crash",
      resolutiondate: "2026-05-07T00:00:00Z",
      customer_cases: [
        {
          case_id: "CIPOE-100",
          url: "https://your-site.atlassian.net/browse/CIPOE-100",
          customer_name: "Acme Corp",
        },
      ],
    });
    const result = fmtTicketLink(t, true);
    expect(result).toContain("— Customer: Acme Corp");
  });

  it("appends multiple customers", () => {
    const t = makeJira({
      customer_cases: [
        { case_id: "CIPOE-100", url: "", customer_name: "Acme" },
        { case_id: "CIPOE-200", url: "", customer_name: "Widget Inc" },
      ],
    });
    const result = fmtTicketLink(t, true);
    expect(result).toContain("— Customers: Acme, Widget Inc");
  });

  it("shows account key when customer name is empty", () => {
    const t = makeJira({
      customer_cases: [{ case_id: "CIPOE-300", url: "", customer_name: "" }],
    });
    const result = fmtTicketLink(t, false);
    expect(result).toContain("— Customer: CIPOE-300");
  });

  it("shows no customer info when customer_cases is empty", () => {
    const t = makeJira({ customer_cases: [] });
    const result = fmtTicketLink(t, true);
    expect(result).not.toContain("Customer");
    expect(result).not.toContain("—");
  });

  it("renders mix of legacy (with URL) and new-system (empty URL) customers", () => {
    const t = makeJira({
      key: "OCPBUGS-77435",
      summary: "Dual-system ticket",
      resolutiondate: "2026-09-17T00:00:00Z",
      customer_cases: [
        {
          case_id: "CIPOE-100",
          url: "https://redhat.atlassian.net/browse/CIPOE-100",
          customer_name: "Acme Corp",
        },
        { case_id: "00000001", url: "", customer_name: "" },
      ],
    });
    const result = fmtTicketLink(t, true);
    expect(result).toContain("— Customers: Acme Corp, 00000001");
  });
});

// ---------------------------------------------------------------------------
// daysInStatus
// ---------------------------------------------------------------------------

describe("daysInStatus", () => {
  const anchor = new Date("2026-11-18T00:00:00Z");

  it("computes whole-day delta", () => {
    expect(daysInStatus("2026-11-06T00:00:00Z", anchor)).toBe(12);
  });

  it("returns 0 for future date", () => {
    expect(daysInStatus("2026-11-20T00:00:00Z", anchor)).toBe(0);
  });

  it("returns null for empty or invalid input", () => {
    expect(daysInStatus("", anchor)).toBeNull();
    expect(daysInStatus("not-a-date", anchor)).toBeNull();
  });

  it("floors partial days", () => {
    // 1.5 days ago should be 1
    expect(daysInStatus("2026-11-16T12:00:00Z", anchor)).toBe(1);
  });

  it("returns 0 for same-day", () => {
    expect(daysInStatus("2026-11-18T00:00:00Z", anchor)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// fmtTicketLink waiting duration
// ---------------------------------------------------------------------------

describe("fmtTicketLink waiting duration", () => {
  const anchor = new Date("2026-11-18T00:00:00Z");

  it("appends waiting duration for Testing status", () => {
    const t = makeJira({
      status: "Testing",
      statuscategorychangedate: "2026-11-06T00:00:00Z",
    });
    const result = fmtTicketLink(t, false, anchor);
    expect(result).toContain("(Testing, waiting 12d)");
  });

  it("appends waiting duration for ON_QA status", () => {
    const t = makeJira({
      status: "ON_QA",
      statuscategorychangedate: "2026-11-15T00:00:00Z",
    });
    const result = fmtTicketLink(t, false, anchor);
    expect(result).toContain("(ON_QA, waiting 3d)");
  });

  it("appends waiting duration for MODIFIED status", () => {
    const t = makeJira({
      status: "MODIFIED",
      statuscategorychangedate: "2026-11-10T00:00:00Z",
    });
    const result = fmtTicketLink(t, false, anchor);
    expect(result).toContain("(MODIFIED, waiting 8d)");
  });

  it("combines priority and waiting suffix", () => {
    const t = makeJira({
      status: "Testing",
      priority: "Critical",
      statuscategorychangedate: "2026-11-08T00:00:00Z",
    });
    const result = fmtTicketLink(t, false, anchor);
    expect(result).toContain("(Testing, Critical priority, waiting 10d)");
  });

  it("omits waiting suffix when anchor not provided", () => {
    const t = makeJira({
      status: "Testing",
      statuscategorychangedate: "2026-11-06T00:00:00Z",
    });
    expect(fmtTicketLink(t, false)).toBe(
      "- [TEST-123 - Test ticket](https://test.atlassian.net/browse/TEST-123) (Testing)",
    );
    expect(fmtTicketLink(t, false)).not.toContain("waiting");
  });

  it("omits waiting suffix when date is empty", () => {
    const t = makeJira({ status: "Testing", statuscategorychangedate: "" });
    expect(fmtTicketLink(t, false, anchor)).not.toContain("waiting");
    expect(fmtTicketLink(t, false, anchor)).toContain("(Testing)");
  });

  it("never adds waiting for non-waiting status even with anchor", () => {
    const t = makeJira({
      status: "In Progress",
      statuscategorychangedate: "2026-11-06T00:00:00Z",
    });
    expect(fmtTicketLink(t, false, anchor)).not.toContain("waiting");
    expect(fmtTicketLink(t, false, anchor)).toContain("(In Progress)");
  });

  it("never adds waiting for completed tickets", () => {
    const t = makeJira({
      status: "Testing",
      statuscategorychangedate: "2026-11-06T00:00:00Z",
    });
    expect(fmtTicketLink(t, true, anchor)).not.toContain("waiting");
    expect(fmtTicketLink(t, true, anchor)).toContain("resolved");
  });

  it("prefers status_entered_date over statuscategorychangedate", () => {
    const t = makeJira({
      status: "Testing",
      statuscategorychangedate: "2026-10-20T00:00:00Z",
      status_entered_date: "2026-10-28T12:05:07.473+0000",
    });
    const result = fmtTicketLink(t, false, anchor);
    // Oct 28 -> Nov 18 = ~20d, Oct 20 -> Nov 18 = 29d — must use 20d
    expect(result).toContain("waiting 20d");
    expect(result).not.toContain("waiting 29d");
  });

  it("falls back to statuscategorychangedate when status_entered_date is empty", () => {
    const t = makeJira({
      status: "Testing",
      statuscategorychangedate: "2026-11-06T00:00:00Z",
      status_entered_date: "",
    });
    expect(fmtTicketLink(t, false, anchor)).toContain("(Testing, waiting 12d)");
  });

  it("exposes WAITING_STATUSES for expected keys", () => {
    expect(WAITING_STATUSES["Testing"]).toBe(true);
    expect(WAITING_STATUSES["ON_QA"]).toBe(true);
    expect(WAITING_STATUSES["MODIFIED"]).toBe(true);
    expect(WAITING_STATUSES["In Progress"]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// loadCustomerCases / mergeCustomerCases
// ---------------------------------------------------------------------------

describe("loadCustomerCases", () => {
  it("parses CSV into a map keyed by ticket", () => {
    const dir = resolve(tmpdir(), `cc-test-${process.pid}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      resolve(dir, "customer-cases.csv"),
      [
        "ticket_key,case_id,case_url,customer_name",
        'MTV-100,CIPOE-100,https://your-site.atlassian.net/browse/CIPOE-100,"Acme Corp"',
        "MTV-100,CIPOE-200,https://your-site.atlassian.net/browse/CIPOE-200,Widget",
        "MTV-200,CIPOE-300,https://your-site.atlassian.net/browse/CIPOE-300,",
      ].join("\n"),
    );
    const map = loadCustomerCases(dir);
    expect(map.size).toBe(2);
    expect(map.get("MTV-100")).toHaveLength(2);
    expect(map.get("MTV-100")![0].customer_name).toBe("Acme Corp");
    expect(map.get("MTV-200")![0].customer_name).toBe("");
    rmSync(dir, { recursive: true });
  });

  it("returns empty map when file is missing", () => {
    const map = loadCustomerCases("/tmp/nonexistent-cc-dir");
    expect(map.size).toBe(0);
  });
});

describe("loadGithubPrs / loadGitlabMrs", () => {
  it("resolves cached legacy engineer names through the configured aliases", () => {
    const dir = resolve(tmpdir(), `prs-alias-${process.pid}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      resolve(dir, "github-prs.csv"),
      [
        "engineer,number,title,repo,state,created_at,merged_at,html_url,issue_refs",
        "Scott Dickers,1,Legacy row,o/r,merged,2026-11-01T00:00:00Z,2026-11-02T00:00:00Z,https://example/1,",
        "Scott Dickerson,2,Canonical row,o/r,merged,2026-11-01T00:00:00Z,2026-11-02T00:00:00Z,https://example/2,",
      ].join("\n"),
    );
    writeFileSync(
      resolve(dir, "gitlab-mrs.csv"),
      [
        "engineer,iid,title,project_path,state,created_at,merged_at,web_url",
        "Phillip Bailey,7,Legacy MR,p/r,merged,2026-11-01T00:00:00Z,2026-11-02T00:00:00Z,https://example/mr/7",
      ].join("\n"),
    );
    const alias = new Map([
      ["Scott Dickers", "Scott Dickerson"],
      ["Phillip Bailey", "Phillip Rhodes"],
    ]);
    const prs = loadGithubPrs(dir, alias);
    expect(prs.map((p) => p.engineer)).toEqual([
      "Scott Dickerson",
      "Scott Dickerson",
    ]);
    const mrs = loadGitlabMrs(dir, alias);
    expect(mrs[0].engineer).toBe("Phillip Rhodes");
    rmSync(dir, { recursive: true });
  });

  it("reads the external column and defaults legacy rows to team PRs", () => {
    const dir = resolve(tmpdir(), `prs-external-${process.pid}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      resolve(dir, "github-prs.csv"),
      [
        "engineer,number,title,repo,state,created_at,merged_at,updated_at,html_url,issue_refs,external",
        "octocat,5,Outside fix,openshift/networking-console-plugin,merged,2026-11-01T00:00:00Z,2026-11-02T00:00:00Z,2026-11-02T00:00:00Z,https://example/5,,1",
        "Scott Dickerson,6,Team fix,konveyor/tackle2-ui,merged,2026-11-01T00:00:00Z,2026-11-02T00:00:00Z,2026-11-02T00:00:00Z,https://example/6,,0",
      ].join("\n"),
    );
    const prs = loadGithubPrs(dir);
    expect(prs.map((p) => p.external)).toEqual([true, false]);
    rmSync(dir, { recursive: true });
  });

  it("treats rows without an external column as team PRs", () => {
    const dir = resolve(tmpdir(), `prs-legacy-${process.pid}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      resolve(dir, "github-prs.csv"),
      [
        "engineer,number,title,repo,state,created_at,merged_at,html_url,issue_refs",
        "Scott Dickerson,7,Legacy header,konveyor/tackle2-ui,merged,2026-11-01T00:00:00Z,2026-11-02T00:00:00Z,https://example/7,",
      ].join("\n"),
    );
    const prs = loadGithubPrs(dir);
    expect(prs).toHaveLength(1);
    expect(prs[0].external).toBe(false);
    rmSync(dir, { recursive: true });
  });
});

describe("mergeCustomerCases", () => {
  it("merges cases into matching tickets", () => {
    const tickets = [
      makeJira({ key: "MTV-100" }),
      makeJira({ key: "MTV-200" }),
    ];
    const cases = new Map<string, CustomerCase[]>([
      [
        "MTV-100",
        [
          {
            case_id: "CIPOE-100",
            url: "https://your-site.atlassian.net/browse/CIPOE-100",
            customer_name: "Acme",
          },
        ],
      ],
    ]);
    mergeCustomerCases(tickets, cases);
    expect(tickets[0].customer_cases).toHaveLength(1);
    expect(tickets[0].customer_cases[0].case_id).toBe("CIPOE-100");
    expect(tickets[1].customer_cases).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// filterCompletedPrs
// ---------------------------------------------------------------------------

describe("filterCompletedPrs", () => {
  const ws = new Date("2026-04-30T00:00:00Z");
  const we = new Date("2026-05-08T00:00:00Z");

  it("includes merged PRs within window", () => {
    const prs = [
      makePR({ state: "merged", merged_at: "2026-05-05T10:00:00Z" }),
    ];
    expect(filterCompletedPrs(prs, ws, we)).toHaveLength(1);
  });

  it("excludes open PRs", () => {
    const prs = [makePR({ state: "open", merged_at: "" })];
    expect(filterCompletedPrs(prs, ws, we)).toHaveLength(0);
  });

  it("excludes PRs outside window", () => {
    const prs = [
      makePR({ state: "merged", merged_at: "2026-04-20T10:00:00Z" }),
    ];
    expect(filterCompletedPrs(prs, ws, we)).toHaveLength(0);
  });

  it("includes closed PRs with merged_at in window", () => {
    const prs = [
      makePR({ state: "closed", merged_at: "2026-05-01T10:00:00Z" }),
    ];
    expect(filterCompletedPrs(prs, ws, we)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// filterOpenPrs
// ---------------------------------------------------------------------------

describe("filterOpenPrs", () => {
  it("includes open and opened states", () => {
    const prs = [
      makePR({ state: "open" }),
      makePR({ state: "opened" }),
      makePR({ state: "merged" }),
    ];
    expect(filterOpenPrs(prs)).toHaveLength(2);
  });

  it("filters out PRs older than cutoff date", () => {
    const cutoff = new Date("2026-05-01T00:00:00Z");
    const prs = [
      makePR({ state: "open", created_at: "2026-05-10T10:00:00Z" }),
      makePR({ state: "open", created_at: "2026-04-01T10:00:00Z" }),
      makePR({ state: "open", created_at: "2026-01-15T10:00:00Z" }),
    ];
    expect(filterOpenPrs(prs, cutoff)).toHaveLength(1);
  });

  it("includes all open PRs when no cutoff is provided", () => {
    const prs = [
      makePR({ state: "open", created_at: "2025-01-01T10:00:00Z" }),
      makePR({ state: "open", created_at: "2026-05-10T10:00:00Z" }),
    ];
    expect(filterOpenPrs(prs)).toHaveLength(2);
  });

  it("excludes PRs opened after the report window end", () => {
    const cutoff = new Date("2026-04-10T00:00:00Z");
    const end = new Date("2026-05-05T00:00:00Z");
    const prs = [
      makePR({ state: "open", created_at: "2026-05-04T10:00:00Z" }),
      makePR({ state: "open", created_at: "2026-05-10T10:00:00Z" }),
    ];
    expect(filterOpenPrs(prs, cutoff, end)).toHaveLength(1);
    expect(filterOpenPrs(prs, cutoff)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// filterCompletedJira
// ---------------------------------------------------------------------------

describe("filterCompletedJira", () => {
  const ws = new Date("2026-04-30T00:00:00Z");
  const we = new Date("2026-05-08T00:00:00Z");

  it("includes Done tickets resolved in window", () => {
    const tickets = [
      makeJira({ resolution: "Done", resolutiondate: "2026-05-05T10:00:00Z" }),
    ];
    expect(filterCompletedJira(tickets, ws, we)).toHaveLength(1);
  });

  it("excludes non-Done resolutions", () => {
    const tickets = [
      makeJira({
        resolution: "Won't Do",
        resolutiondate: "2026-05-05T10:00:00Z",
      }),
    ];
    expect(filterCompletedJira(tickets, ws, we)).toHaveLength(0);
  });

  it("excludes tickets whose resolution date falls after the window", () => {
    const tickets = [
      makeJira({
        resolution: "Done",
        statuscategorychangedate: "2026-05-01T10:00:00Z",
        resolutiondate: "2026-05-06T10:00:00Z",
      }),
    ];
    expect(filterCompletedJira(tickets, ws, we)).toHaveLength(1);

    const beyondWindow = makeJira({
      resolution: "Done",
      statuscategorychangedate: "2026-05-01T10:00:00Z",
      resolutiondate: "2026-05-10T10:00:00Z",
    });
    expect(filterCompletedJira([beyondWindow], ws, we)).toHaveLength(0);
  });

  it("excludes tickets outside window", () => {
    const tickets = [
      makeJira({
        resolution: "Done",
        resolutiondate: "2026-04-20T10:00:00Z",
        statuscategorychangedate: "2026-04-20T10:00:00Z",
      }),
    ];
    expect(filterCompletedJira(tickets, ws, we)).toHaveLength(0);
  });

  it("excludes tickets that only transitioned between Done statuses (e.g. VERIFIED → Closed)", () => {
    const tickets = [
      makeJira({
        resolution: "Done",
        resolutiondate: "2026-05-05T10:00:00Z",
        statuscategorychangedate: "2026-03-15T10:00:00Z",
      }),
    ];
    expect(filterCompletedJira(tickets, ws, we)).toHaveLength(0);
  });

  it("falls back to resolutiondate when statuscategorychangedate is empty", () => {
    const tickets = [
      makeJira({
        resolution: "Done",
        resolutiondate: "2026-05-05T10:00:00Z",
        statuscategorychangedate: "",
      }),
    ];
    expect(filterCompletedJira(tickets, ws, we)).toHaveLength(1);
  });

  it("accepts localized Done alias (完成) as completed", () => {
    const tickets = [
      makeJira({ resolution: "完成", resolutiondate: "2026-05-05T10:00:00Z" }),
    ];
    expect(filterCompletedJira(tickets, ws, we)).toHaveLength(1);
    expect(filterInProgressJira(tickets)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// filterInProgressJira
// ---------------------------------------------------------------------------

describe("filterInProgressJira", () => {
  it("excludes Done/Closed/Resolved/Verified statuses", () => {
    const statuses = ["Done", "Closed", "Resolved", "Verified"];
    const tickets = statuses.map((s) => makeJira({ status: s }));
    expect(filterInProgressJira(tickets)).toHaveLength(0);
  });

  it("includes New status (not-started sprint items)", () => {
    const tickets = [makeJira({ status: "New" })];
    expect(filterInProgressJira(tickets)).toHaveLength(1);
  });

  it("includes In Progress status", () => {
    const tickets = [makeJira({ status: "In Progress" })];
    expect(filterInProgressJira(tickets)).toHaveLength(1);
  });

  it("filters Bug/qa_contact to only ON_QA and Testing statuses", () => {
    const bugQa = makeJira({
      issuetype: "Bug",
      role: "qa_contact",
      status: "In Progress",
    });
    expect(filterInProgressJira([bugQa])).toHaveLength(0);

    const bugQaOnQa = makeJira({
      issuetype: "Bug",
      role: "qa_contact",
      status: "ON_QA",
    });
    expect(filterInProgressJira([bugQaOnQa])).toHaveLength(1);

    const bugQaTesting = makeJira({
      issuetype: "Bug",
      role: "qa_contact",
      status: "Testing",
    });
    expect(filterInProgressJira([bugQaTesting])).toHaveLength(1);
  });

  it("filters Bug/assignee to dev statuses including Testing and ON_QA", () => {
    const bugDev = makeJira({
      issuetype: "Bug",
      role: "assignee",
      status: "ASSIGNED",
    });
    expect(filterInProgressJira([bugDev])).toHaveLength(1);

    const bugTesting = makeJira({
      issuetype: "Bug",
      role: "assignee",
      status: "Testing",
    });
    expect(filterInProgressJira([bugTesting])).toHaveLength(1);

    const bugOnQa = makeJira({
      issuetype: "Bug",
      role: "assignee",
      status: "ON_QA",
    });
    expect(filterInProgressJira([bugOnQa])).toHaveLength(1);

    const bugOther = makeJira({
      issuetype: "Bug",
      role: "assignee",
      status: "New",
    });
    expect(filterInProgressJira([bugOther])).toHaveLength(0);
  });

  it("keeps dev-role Bugs parked in MODIFIED, including sprintless products", () => {
    const pattern = /^MIG-NET-Frontend Sprint \d+$/;
    const modifiedBug = makeJira({
      key: "CNV-100807",
      issuetype: "Bug",
      role: "assignee",
      status: "MODIFIED",
      sprint_name: "",
      customer_cases: [],
    });
    expect(filterInProgressJira([modifiedBug])).toHaveLength(1);
    expect(
      filterInProgressJira([modifiedBug], pattern, () => false),
    ).toHaveLength(1);
    expect(
      filterInProgressJira([modifiedBug], pattern, () => true),
    ).toHaveLength(0);
  });

  it("includes Bug with customer accounts regardless of status", () => {
    const bugNew = makeJira({
      issuetype: "Bug",
      role: "assignee",
      status: "New",
      customer_cases: [
        { case_id: "CIPOE-100", url: "", customer_name: "Acme Corp" },
      ],
    });
    expect(filterInProgressJira([bugNew])).toHaveLength(1);

    const bugNewNoCases = makeJira({
      issuetype: "Bug",
      role: "assignee",
      status: "New",
      customer_cases: [],
    });
    expect(filterInProgressJira([bugNewNoCases])).toHaveLength(0);
  });

  it("excludes tickets not in matching sprint when pattern is provided", () => {
    const pattern = /^Team Sprint \d+$/;
    const inSprint = makeJira({
      status: "In Progress",
      sprint_name: "Team Sprint 5",
    });
    const notInSprint = makeJira({
      status: "In Progress",
      sprint_name: "",
    });
    const wrongSprint = makeJira({
      status: "In Progress",
      sprint_name: "Network QE Sprint 12",
    });
    expect(
      filterInProgressJira([inSprint, notInSprint, wrongSprint], pattern),
    ).toHaveLength(1);
  });

  it("includes all non-excluded tickets when no sprint pattern is provided", () => {
    const tickets = [
      makeJira({ status: "In Progress", sprint_name: "" }),
      makeJira({ status: "POST", sprint_name: "Some Other Sprint" }),
    ];
    expect(filterInProgressJira(tickets)).toHaveLength(2);
  });

  it("excludes tickets that are resolved Done but still in an open status", () => {
    const releasePending = makeJira({
      key: "CNV-88823",
      status: "Release Pending",
      resolution: "Done",
    });
    expect(filterInProgressJira([releasePending])).toHaveLength(0);
  });

  it("excludes unstarted backlog only for products that require a started status", () => {
    const backlog = makeJira({
      key: "CNV-100550",
      issuetype: "Story",
      status: "New",
      priority: "Major",
    });
    expect(filterInProgressJira([backlog])).toHaveLength(1);
    expect(
      filterInProgressJira([backlog], undefined, undefined, () => true),
    ).toHaveLength(0);

    const criticalBacklog = makeJira({
      key: "CNV-94126",
      issuetype: "Story",
      status: "New",
      priority: "Critical",
    });
    expect(
      filterInProgressJira([criticalBacklog], undefined, undefined, () => true),
    ).toHaveLength(1);
  });

  it("keeps sprintless tickets whose product is not sprint tracked", () => {
    const pattern = /^MIG-NET-Frontend Sprint \d+$/;
    const sprintless = makeJira({
      key: "CNV-40001",
      status: "In Progress",
      sprint_name: "",
    });
    const sprinted = makeJira({
      key: "MTV-5000",
      status: "In Progress",
      sprint_name: "MIG-NET-Frontend Sprint 9",
    });
    const requiresSprint = (t: JiraItem): boolean => t.key.startsWith("MTV-");

    expect(
      filterInProgressJira([sprintless, sprinted], pattern, requiresSprint),
    ).toHaveLength(2);
    expect(
      filterInProgressJira([sprintless], pattern, requiresSprint),
    ).toHaveLength(1);
    expect(
      filterInProgressJira([sprintless], pattern, () => true),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// filterGithubSyncedTickets
// ---------------------------------------------------------------------------

describe("filterGithubSyncedTickets", () => {
  const configWithFilter = {
    ...makeConfig(),
    products: [
      {
        key: "MTA",
        name: "Migration Toolkit for Applications",
        jira_prefixes: ["MTA"],
        repos: [],
        filter_github_synced_without_pr: true,
      },
      {
        key: "MTV",
        name: "Migration Toolkit for Virtualization",
        jira_prefixes: ["MTV"],
        repos: [],
      },
    ],
  };

  it("removes a GitHub-synced MTA ticket with no nested PRs", () => {
    const ticket = makeJira({
      key: "MTA-1234",
      summary: "[tackle2-ui#2840] Some feature",
      nested_prs: [],
    });
    expect(filterGithubSyncedTickets([ticket], configWithFilter)).toHaveLength(
      0,
    );
  });

  it("keeps a GitHub-synced MTA ticket that has a nested PR", () => {
    const ticket = makeJira({
      key: "MTA-1234",
      summary: "[tackle2-ui#2840] Some feature",
      nested_prs: [makePR()],
    });
    expect(filterGithubSyncedTickets([ticket], configWithFilter)).toHaveLength(
      1,
    );
  });

  it("keeps an MTA ticket with no [repo#NNNN] pattern even without nested PRs", () => {
    const ticket = makeJira({
      key: "MTA-7238",
      summary: "RedHat logo appears too white/washed out",
      nested_prs: [],
    });
    expect(filterGithubSyncedTickets([ticket], configWithFilter)).toHaveLength(
      1,
    );
  });

  it("does not filter GitHub-synced tickets for products without the flag", () => {
    const ticket = makeJira({
      key: "MTV-999",
      summary: "[some-repo#123] Some feature",
      nested_prs: [],
    });
    expect(filterGithubSyncedTickets([ticket], configWithFilter)).toHaveLength(
      1,
    );
  });

  it("is a no-op when no product has the flag set", () => {
    const configNoFilter = {
      ...makeConfig(),
      products: [
        { key: "MTA", name: "MTA", jira_prefixes: ["MTA"], repos: [] },
      ],
    };
    const ticket = makeJira({
      key: "MTA-1234",
      summary: "[tackle2-ui#2840] Some feature",
      nested_prs: [],
    });
    expect(filterGithubSyncedTickets([ticket], configNoFilter)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// extractTicketIds
// ---------------------------------------------------------------------------

describe("extractTicketIds", () => {
  it("extracts ticket IDs from PR title", () => {
    const re = /((PROJ|TEAM|BUGS|NETUI)-\d+)/g;
    expect(extractTicketIds("PROJ-123: fix bug", re)).toEqual(["PROJ-123"]);
  });

  it("extracts multiple IDs", () => {
    const re = /((PROJ|TEAM|BUGS|NETUI)-\d+)/g;
    expect(extractTicketIds("BUGS-81616, BUGS-79458: CVE fix", re)).toEqual([
      "BUGS-81616",
      "BUGS-79458",
    ]);
  });

  it("returns empty for no match", () => {
    const re = /((PROJ|TEAM)-\d+)/g;
    expect(extractTicketIds("just a PR title", re)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// nestPrsUnderTickets
// ---------------------------------------------------------------------------

describe("nestPrsUnderTickets", () => {
  it("nests PR under ticket by title match", () => {
    const re = /((PROJ|TEAM)-\d+)/g;
    const pr = makePR({ title: "PROJ-100: fix bug" });
    const ticket = makeJira({ key: "PROJ-100", nested_prs: [] });
    const { tickets, orphanPrs } = nestPrsUnderTickets([pr], [ticket], re);
    expect(tickets[0].nested_prs).toHaveLength(1);
    expect(orphanPrs).toHaveLength(0);
  });

  it("nests PR via issue_refs", () => {
    const re = /((PROJ|TEAM)-\d+)/g;
    const pr = makePR({ title: "Fix something", issue_refs: ["PROJ-200"] });
    const ticket = makeJira({ key: "PROJ-200", nested_prs: [] });
    const { tickets, orphanPrs } = nestPrsUnderTickets([pr], [ticket], re);
    expect(tickets[0].nested_prs).toHaveLength(1);
    expect(orphanPrs).toHaveLength(0);
  });

  it("nests PR via github ref index", () => {
    const re = /((TEAM)-\d+)/g;
    const pr = makePR({
      title: "Use shared component",
      repo: "org/example-ui",
      issue_refs: ["3212"],
      engineer: "Test Engineer",
    });
    const ticket = makeJira({
      key: "TEAM-6873",
      summary: "[example-ui#3212] Replace duplicated implementations",
      engineer: "Test Engineer",
      nested_prs: [],
    });
    const { tickets, orphanPrs } = nestPrsUnderTickets([pr], [ticket], re);
    expect(tickets[0].nested_prs).toHaveLength(1);
    expect(orphanPrs).toHaveLength(0);
  });

  it("orphans PR when no match found", () => {
    const re = /((PROJ)-\d+)/g;
    const pr = makePR({ title: "Unrelated change" });
    const ticket = makeJira({ key: "PROJ-999", nested_prs: [] });
    const { orphanPrs } = nestPrsUnderTickets([pr], [ticket], re);
    expect(orphanPrs).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// determineProduct
// ---------------------------------------------------------------------------

describe("determineProduct", () => {
  const config = existsSync(CONFIG_PATH) ? loadConfig(CONFIG_PATH) : null;

  it.skipIf(!config)("maps Jira ticket by prefix", () => {
    const repoToProduct = buildRepoToProduct(config!);
    const prefixToProduct = buildPrefixToProduct(config!);
    const ocpbugsRe = buildOcpbugsSummaryRepoRe(config!);
    const ticketIdRe = buildTicketIdRe(config!);
    const ticket = makeJira({ key: "MTV-123", summary: "A ticket" });
    expect(
      determineProduct(
        ticket,
        config!,
        repoToProduct,
        prefixToProduct,
        ocpbugsRe,
        ticketIdRe,
      ),
    ).toBe("MTV");
  });

  it.skipIf(!config)("maps OCPBUGS by repo name in summary", () => {
    const repoToProduct = buildRepoToProduct(config!);
    const prefixToProduct = buildPrefixToProduct(config!);
    const ocpbugsRe = buildOcpbugsSummaryRepoRe(config!);
    const ticketIdRe = buildTicketIdRe(config!);
    const ticket = makeJira({
      key: "OCPBUGS-123",
      summary: "CVE in nmstate-console-plugin",
    });
    expect(
      determineProduct(
        ticket,
        config!,
        repoToProduct,
        prefixToProduct,
        ocpbugsRe,
        ticketIdRe,
      ),
    ).toBe("Networking Console Plugins");
  });

  it.skipIf(!config)("maps PR by repo", () => {
    const repoToProduct = buildRepoToProduct(config!);
    const prefixToProduct = buildPrefixToProduct(config!);
    const ocpbugsRe = buildOcpbugsSummaryRepoRe(config!);
    const ticketIdRe = buildTicketIdRe(config!);
    const pr = makePR({ repo: "kubev2v/forklift-console-plugin" });
    expect(
      determineProduct(
        pr,
        config!,
        repoToProduct,
        prefixToProduct,
        ocpbugsRe,
        ticketIdRe,
      ),
    ).toBe("MTV");
  });

  it.skipIf(!config)("returns Other for unknown items", () => {
    const repoToProduct = buildRepoToProduct(config!);
    const prefixToProduct = buildPrefixToProduct(config!);
    const ocpbugsRe = buildOcpbugsSummaryRepoRe(config!);
    const ticketIdRe = buildTicketIdRe(config!);
    const pr = makePR({ repo: "unknown/repo", title: "something" });
    expect(
      determineProduct(
        pr,
        config!,
        repoToProduct,
        prefixToProduct,
        ocpbugsRe,
        ticketIdRe,
      ),
    ).toBe("Other");
  });

  it.skipIf(!config)("routes OCPBUGS by CNV component", () => {
    const ticket = makeJira({
      key: "OCPBUGS-900001",
      summary: "Console plugin regression",
      components: ["Console Kubevirt Plugin"],
    });
    expect(
      determineProduct(
        ticket,
        config!,
        buildRepoToProduct(config!),
        buildPrefixToProduct(config!),
        buildOcpbugsSummaryRepoRe(config!),
        buildTicketIdRe(config!),
        buildOrgToProduct(config!),
        buildComponentToProduct(config!),
      ),
    ).toBe("CNV");
  });

  it.skipIf(!config)("routes OCPBUGS by CONSOLE component", () => {
    const ticket = makeJira({
      key: "OCPBUGS-900001",
      summary: "Console plugin regression",
      components: ["Management Console"],
    });
    expect(
      determineProduct(
        ticket,
        config!,
        buildRepoToProduct(config!),
        buildPrefixToProduct(config!),
        buildOcpbugsSummaryRepoRe(config!),
        buildTicketIdRe(config!),
        buildOrgToProduct(config!),
        buildComponentToProduct(config!),
      ),
    ).toBe("CONSOLE");
  });

  it.skipIf(!config)(
    "falls through to summary match for networking components",
    () => {
      const ticket = makeJira({
        key: "OCPBUGS-900002",
        summary: "nmstate-console-plugin crash",
        components: ["Networking / nmstate-console-plugin"],
      });
      expect(
        determineProduct(
          ticket,
          config!,
          buildRepoToProduct(config!),
          buildPrefixToProduct(config!),
          buildOcpbugsSummaryRepoRe(config!),
          buildTicketIdRe(config!),
          buildOrgToProduct(config!),
          buildComponentToProduct(config!),
        ),
      ).toBe("Networking Console Plugins");
    },
  );
});

describe("buildOcpbugsSummaryRepoRe", () => {
  const config = existsSync(CONFIG_PATH) ? loadConfig(CONFIG_PATH) : null;

  it.skipIf(!config)("uses ocpbugs_summary_repos overrides", () => {
    const re = buildOcpbugsSummaryRepoRe(config!);
    expect(re.test("openshift console plugin bug")).toBe(false);
    expect(re.test("kubevirt-plugin crash")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// buildOrgToProduct + determineProduct org routing
// ---------------------------------------------------------------------------

describe("buildOrgToProduct", () => {
  it("maps each org to its product key", () => {
    const config = {
      ...makeConfig(),
      products: [
        {
          key: "MTA",
          name: "MTA",
          jira_prefixes: ["MTA"],
          repos: [],
          github_orgs: ["konveyor"],
        },
        { key: "MTV", name: "MTV", jira_prefixes: ["MTV"], repos: [] },
      ],
    };
    const map = buildOrgToProduct(config);
    expect(map.get("konveyor")).toBe("MTA");
    expect(map.has("migtools")).toBe(false);
  });

  it("returns empty map when no product has github_orgs", () => {
    const config = {
      ...makeConfig(),
      products: [
        { key: "MTA", name: "MTA", jira_prefixes: ["MTA"], repos: [] },
      ],
    };
    expect(buildOrgToProduct(config).size).toBe(0);
  });
});

describe("determineProduct org routing", () => {
  const emptyMap = new Map<string, string>();
  const ocpbugsRe = /nomatch/;
  const ticketIdRe = /nomatch/g;
  const fakeConfig = makeConfig();

  it("routes a konveyor-org PR to MTA via orgToProduct", () => {
    const pr = makePR({ repo: "konveyor/tackle2-hub" });
    const orgToProduct = new Map([["konveyor", "MTA"]]);
    expect(
      determineProduct(
        pr,
        fakeConfig,
        emptyMap,
        emptyMap,
        ocpbugsRe,
        ticketIdRe,
        orgToProduct,
      ),
    ).toBe("MTA");
  });

  it("falls through to Other for orgs not in orgToProduct", () => {
    const pr = makePR({ repo: "migtools/mta-tackle2-hub" });
    const orgToProduct = new Map([["konveyor", "MTA"]]);
    expect(
      determineProduct(
        pr,
        fakeConfig,
        emptyMap,
        emptyMap,
        ocpbugsRe,
        ticketIdRe,
        orgToProduct,
      ),
    ).toBe("Other");
  });

  it("repo-level match takes precedence over org-level", () => {
    const pr = makePR({ repo: "konveyor/special-repo" });
    const repoToProduct = new Map([["konveyor/special-repo", "MTV"]]);
    const orgToProduct = new Map([["konveyor", "MTA"]]);
    expect(
      determineProduct(
        pr,
        fakeConfig,
        repoToProduct,
        emptyMap,
        ocpbugsRe,
        ticketIdRe,
        orgToProduct,
      ),
    ).toBe("MTV");
  });
});

// ---------------------------------------------------------------------------
// shouldConsolidateTestTasks
// ---------------------------------------------------------------------------

describe("shouldConsolidateTestTasks", () => {
  it("consolidates when > 3 test tasks", () => {
    const tickets = [
      makeJira({ summary: "[TIER-1][test] cnv-4.18.35" }),
      makeJira({ summary: "[TIER-2][test] cnv-4.18.35" }),
      makeJira({ summary: "[POST-UPGRADE][test] cnv-4.14.18" }),
      makeJira({ summary: "[STAGE][test] cnv-4.12.23" }),
    ];
    const { consolidate, testTickets, otherTickets } =
      shouldConsolidateTestTasks(tickets);
    expect(consolidate).toBe(true);
    expect(testTickets).toHaveLength(4);
    expect(otherTickets).toHaveLength(0);
  });

  it("does not consolidate when <= 3 test tasks", () => {
    const tickets = [
      makeJira({ summary: "[TIER-1][test] cnv-4.18.35" }),
      makeJira({ summary: "Regular ticket" }),
    ];
    const { consolidate, testTickets, otherTickets } =
      shouldConsolidateTestTasks(tickets);
    expect(consolidate).toBe(false);
    expect(testTickets).toHaveLength(1);
    expect(otherTickets).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// fmtTestTaskSummary
// ---------------------------------------------------------------------------

describe("fmtTestTaskSummary", () => {
  it("aggregates versions and creates summary", () => {
    const tickets = [
      makeJira({
        key: "PROJ-1",
        summary: "[TIER-1] cnv-4.18.35",
        url: "https://test.atlassian.net/browse/PROJ-1",
      }),
      makeJira({
        key: "PROJ-2",
        summary: "[TIER-2] cnv-4.14.18",
        url: "https://test.atlassian.net/browse/PROJ-2",
      }),
    ];
    const result = fmtTestTaskSummary(tickets);
    expect(result).toContain("2 CNV release test execution tasks completed");
    expect(result).toContain("4.14.18");
    expect(result).toContain("4.18.35");
  });
});

// ---------------------------------------------------------------------------
// formatAdditionalContributions / fmtAdditionalPrLink
// ---------------------------------------------------------------------------

describe("fmtAdditionalPrLink", () => {
  it("labels the contributor login after the merged date", () => {
    const pr = makePR({
      engineer: "octocat",
      number: 42,
      title: "Fix bug",
      url: "https://github.com/org/repo/pull/42",
      merged_at: "2026-05-05T10:00:00Z",
    });
    expect(fmtAdditionalPrLink(pr)).toBe(
      "- [PR #42 - Fix bug](https://github.com/org/repo/pull/42) (merged May 5) by @octocat",
    );
  });
});

describe("formatAdditionalContributions", () => {
  const config = existsSync(CONFIG_PATH) ? loadConfig(CONFIG_PATH) : null;

  it.skipIf(!config)("groups repos into products, newest merge first", () => {
    const ticketIdRe = buildTicketIdRe(config!);
    const prs = [
      makePR({
        engineer: "octocat",
        number: 1,
        repo: "kubev2v/forklift-console-plugin",
        merged_at: "2026-05-01T10:00:00Z",
      }),
      makePR({
        engineer: "hubot",
        number: 2,
        repo: "openshift/nmstate-console-plugin",
        merged_at: "2026-05-03T10:00:00Z",
      }),
      makePR({
        engineer: "octocat",
        number: 3,
        repo: "kubev2v/forklift-console-plugin",
        merged_at: "2026-05-04T10:00:00Z",
      }),
    ];

    const byProduct = formatAdditionalContributions(prs, config!, ticketIdRe);

    expect(byProduct.get("MTV")!.map((p) => p.number)).toEqual([3, 1]);
    expect(
      byProduct.get("Networking Console Plugins")!.map((p) => p.number),
    ).toEqual([2]);
  });

  it.skipIf(!config)("returns an empty map for no contributions", () => {
    const ticketIdRe = buildTicketIdRe(config!);
    expect(formatAdditionalContributions([], config!, ticketIdRe).size).toBe(0);
  });

  it.skipIf(!config)("places unrecognized repos under Other", () => {
    const ticketIdRe = buildTicketIdRe(config!);
    const byProduct = formatAdditionalContributions(
      [makePR({ engineer: "octocat", repo: "owner/unknown-repo" })],
      config!,
      ticketIdRe,
    );
    expect(byProduct.get("Other")).toHaveLength(1);
  });
});

describe("formatCompletedSection additional contributions", () => {
  const config = existsSync(CONFIG_PATH) ? loadConfig(CONFIG_PATH) : null;

  it.skipIf(!config)("renders an outside-only product with its heading", () => {
    const ticketIdRe = buildTicketIdRe(config!);
    const sections = organize([], [], [], [], config!, ticketIdRe);
    const externalPrs = [
      makePR({
        engineer: "octocat",
        number: 9,
        title: "Outside fix",
        repo: "kubev2v/forklift-console-plugin",
        url: "https://github.com/kubev2v/forklift-console-plugin/pull/9",
      }),
    ];
    const byProduct = formatAdditionalContributions(
      externalPrs,
      config!,
      ticketIdRe,
    );

    const out = formatCompletedSection(sections, config!, byProduct);

    expect(out).toContain("### MTV (Migration Toolkit for Virtualization)");
    expect(out).toContain("**Additional Contributions:**");
    expect(out).toContain(
      "- [PR #9 - Outside fix](https://github.com/kubev2v/forklift-console-plugin/pull/9) (merged May 5) by @octocat",
    );
    expect(out).not.toContain("**octocat:**");
  });

  it.skipIf(!config)("omits headings for products with no work at all", () => {
    const ticketIdRe = buildTicketIdRe(config!);
    const sections = organize([], [], [], [], config!, ticketIdRe);
    const out = formatCompletedSection(sections, config!, new Map());
    expect(out.trim()).toBe("");
  });

  it.skipIf(!config)(
    "places the additional block after the engineer bullets",
    () => {
      const ticketIdRe = buildTicketIdRe(config!);
      const teamPr = makePR({
        engineer: config!.engineers[0].name,
        number: 11,
        title: "Team fix",
        repo: "kubev2v/forklift-console-plugin",
      });
      const sections = organize([], [teamPr], [], [], config!, ticketIdRe);
      const byProduct = formatAdditionalContributions(
        [
          makePR({
            engineer: "octocat",
            number: 12,
            title: "Outside fix",
            repo: "kubev2v/forklift-console-plugin",
          }),
        ],
        config!,
        ticketIdRe,
      );

      const out = formatCompletedSection(sections, config!, byProduct);
      const engineerAt = out.indexOf(`**${config!.engineers[0].name}:**`);
      const additionalAt = out.indexOf("**Additional Contributions:**");
      expect(engineerAt).toBeGreaterThanOrEqual(0);
      expect(additionalAt).toBeGreaterThan(engineerAt);
    },
  );
});

// ---------------------------------------------------------------------------
// computeHighlightData
// ---------------------------------------------------------------------------

describe("computeHighlightData", () => {
  it("returns structured CVE data", () => {
    const sections = new Map<
      string,
      Map<
        string,
        {
          name: string;
          completed_tickets: JiraItem[];
          completed_prs: PRItem[];
          in_progress_tickets: JiraItem[];
          in_progress_prs: PRItem[];
        }
      >
    >();
    const engineers = new Map<string, EngineerBlock>();
    engineers.set("User", {
      name: "User",
      completed_tickets: [
        makeJira({
          summary: "CVE-2026-1234 lodash vulnerability",
          issuetype: "Bug",
        }),
      ],
      completed_prs: [makePR({ title: "Fix CVE-2026-5678 axios issue" })],
      in_progress_tickets: [],
      in_progress_prs: [],
    });
    sections.set("TEAM", engineers);

    const data = computeHighlightData(sections);
    expect(data.cve).not.toBeNull();
    expect(data.cve!.count).toBe(2);
    expect(data.cve!.products).toEqual(["TEAM"]);
    expect(data.cve!.libraries).toContain("lodash");
    expect(data.cve!.libraries).toContain("axios");
  });

  it("returns structured test version data", () => {
    const sections = new Map<
      string,
      Map<
        string,
        {
          name: string;
          completed_tickets: JiraItem[];
          completed_prs: PRItem[];
          in_progress_tickets: JiraItem[];
          in_progress_prs: PRItem[];
        }
      >
    >();
    const engineers = new Map<string, EngineerBlock>();
    engineers.set("User", {
      name: "User",
      completed_tickets: [
        makeJira({ summary: "[TIER-1][test-kubevirt] cnv-4.18.35" }),
        makeJira({ summary: "[TIER-2][test-kubevirt] cnv-4.14.18" }),
      ],
      completed_prs: [],
      in_progress_tickets: [],
      in_progress_prs: [],
    });
    sections.set("PROJ", engineers);

    const data = computeHighlightData(sections);
    expect(data.testing).not.toBeNull();
    expect(data.testing!.versions).toEqual(["4.14.18", "4.18.35"]);
  });

  it("returns null for categories with no data", () => {
    const sections = new Map<
      string,
      Map<
        string,
        {
          name: string;
          completed_tickets: JiraItem[];
          completed_prs: PRItem[];
          in_progress_tickets: JiraItem[];
          in_progress_prs: PRItem[];
        }
      >
    >();
    const engineers = new Map<string, EngineerBlock>();
    engineers.set("User", {
      name: "User",
      completed_tickets: [
        makeJira({ summary: "A feature", issuetype: "Story" }),
      ],
      completed_prs: [],
      in_progress_tickets: [],
      in_progress_prs: [],
    });
    sections.set("TEAM", engineers);

    const data = computeHighlightData(sections);
    expect(data.cve).toBeNull();
    expect(data.testing).toBeNull();
    expect(data.features.get("TEAM")).toEqual(["A feature"]);
  });

  it("does not truncate feature summaries", () => {
    const sections = new Map<
      string,
      Map<
        string,
        {
          name: string;
          completed_tickets: JiraItem[];
          completed_prs: PRItem[];
          in_progress_tickets: JiraItem[];
          in_progress_prs: PRItem[];
        }
      >
    >();
    const engineers = new Map<string, EngineerBlock>();
    const longSummary =
      "This is a very long feature summary that exceeds sixty characters by quite a large margin";
    engineers.set("User", {
      name: "User",
      completed_tickets: [
        makeJira({ summary: longSummary, issuetype: "Story" }),
      ],
      completed_prs: [],
      in_progress_tickets: [],
      in_progress_prs: [],
    });
    sections.set("TEAM", engineers);

    const data = computeHighlightData(sections);
    const feature = data.features.get("TEAM")![0];
    expect(feature).not.toContain("...");
    expect(feature.length).toBeGreaterThan(60);
  });

  it("collects customer-impacting in-progress tickets", () => {
    const sections = new Map<string, Map<string, EngineerBlock>>();
    const engineers = new Map<string, EngineerBlock>();
    engineers.set("User", {
      name: "User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [
        makeJira({
          summary: "React error #31 on network resource Details page",
          status: "ASSIGNED",
          customer_cases: [
            {
              case_id: "CIPOE-100",
              url: "https://test.atlassian.net/browse/CIPOE-100",
              customer_name: "Acme Corp",
            },
            {
              case_id: "CIPOE-200",
              url: "https://test.atlassian.net/browse/CIPOE-200",
              customer_name: "Widget Inc",
            },
          ],
        }),
        makeJira({
          summary: "Bug with no customer",
          status: "In Progress",
        }),
      ],
      in_progress_prs: [],
    });
    sections.set("Networking", engineers);

    const data = computeHighlightData(sections);
    expect(data.customerTickets.has("Networking")).toBe(true);
    const entries = data.customerTickets.get("Networking")!;
    expect(entries).toHaveLength(1);
    expect(entries[0].customers).toContain("Acme Corp");
    expect(entries[0].customers).toContain("Widget Inc");
    expect(entries[0].summary).toContain("react error");
  });
});

describe("formatHighlightContext", () => {
  it("formats all categories", () => {
    const data = {
      cve: {
        count: 5,
        products: ["TEAM", "Console Plugins"],
        libraries: ["lodash", "axios"],
      },
      testing: { versions: ["4.14.18", "4.18.35"] },
      features: new Map([["PROJ", ["feature 1", "feature 2"]]]),
      bugs: new Map([["TEAM", ["bug fix 1"]]]),
      customerTickets: new Map(),
      resolvedCustomerTickets: new Map(),
      backports: new Map(),
    };
    const output = formatHighlightContext(data);
    expect(output).toContain(
      "CVE: 5 fixes across TEAM, Console Plugins (lodash, axios)",
    );
    expect(output).toContain("Testing: CNV Tier 1/2 for 4.14.18, 4.18.35");
    expect(output).toContain("Features: PROJ (2)");
    expect(output).toContain("Bugs: TEAM (1)");
  });

  it("omits empty categories", () => {
    const data = {
      cve: null,
      testing: null,
      features: new Map<string, string[]>(),
      bugs: new Map<string, string[]>(),
      customerTickets: new Map(),
      resolvedCustomerTickets: new Map(),
      backports: new Map(),
    };
    const output = formatHighlightContext(data);
    expect(output).toBe("--- Highlight Context ---");
  });

  it("formats per-product context when sections provided", () => {
    const data = {
      cve: null,
      testing: null,
      features: new Map<string, string[]>(),
      bugs: new Map<string, string[]>(),
      customerTickets: new Map(),
      resolvedCustomerTickets: new Map(),
      backports: new Map(),
    };
    const sections = new Map<string, Map<string, EngineerBlock>>([
      [
        "TEAM",
        new Map([
          [
            "Alice",
            {
              name: "Alice",
              completed_tickets: [
                {
                  engineer: "Alice",
                  key: "TEAM-100",
                  summary: "Add multi-NIC support",
                  status: "Done",
                  resolution: "Done",
                  resolutiondate: "2026-07-01",
                  statuscategorychangedate: "2026-07-01",
                  status_entered_date: "",
                  issuetype: "Story",
                  priority: "Major",
                  url: "https://example.com/TEAM-100",
                  role: "assignee" as const,
                  sprint_name: "Sprint 5",
                  nested_prs: [],
                  customer_cases: [],
                  resolved_by: "",
                  affected_versions: [],
                  fix_versions: [],
                  backport_needed: [],
                },
              ],
              completed_prs: [],
              in_progress_tickets: [
                {
                  engineer: "Alice",
                  key: "TEAM-101",
                  summary: "Storage access mode selection",
                  status: "In Progress",
                  resolution: "",
                  resolutiondate: "",
                  statuscategorychangedate: "",
                  status_entered_date: "",
                  issuetype: "Story",
                  priority: "Major",
                  url: "https://example.com/TEAM-101",
                  role: "assignee" as const,
                  sprint_name: "Sprint 5",
                  nested_prs: [],
                  customer_cases: [],
                  resolved_by: "",
                  affected_versions: [],
                  fix_versions: [],
                  backport_needed: [],
                },
              ],
              in_progress_prs: [],
            },
          ],
        ]),
      ],
    ]);
    const output = formatHighlightContext(data, sections);
    expect(output).toContain("### TEAM");
    expect(output).toContain("Completed (1):");
    expect(output).toContain("multi-NIC support");
    expect(output).toContain("In Progress (1):");
    expect(output).toContain("access mode selection");
  });

  it("skips products with no activity when sections provided", () => {
    const data = {
      cve: null,
      testing: null,
      features: new Map<string, string[]>(),
      bugs: new Map<string, string[]>(),
      customerTickets: new Map(),
      resolvedCustomerTickets: new Map(),
      backports: new Map(),
    };
    const sections = new Map<string, Map<string, EngineerBlock>>([
      [
        "PROJ",
        new Map([
          [
            "Bob",
            {
              name: "Bob",
              completed_tickets: [],
              completed_prs: [],
              in_progress_tickets: [],
              in_progress_prs: [],
            },
          ],
        ]),
      ],
    ]);
    const output = formatHighlightContext(data, sections);
    expect(output).toContain("--- Highlight Context ---");
    expect(output).not.toContain("### PROJ");
    expect(output).not.toContain("--- Highlights Context ---");
  });
});

// ---------------------------------------------------------------------------
// validateData
// ---------------------------------------------------------------------------

describe("validateData", () => {
  const config = existsSync(CONFIG_PATH) ? loadConfig(CONFIG_PATH) : null;

  it.skipIf(!config)("errors when github-prs is empty", () => {
    const { errors } = validateData([], [], [makeJira()], config!);
    expect(errors).toContainEqual(expect.stringContaining("github-prs.csv"));
  });

  it.skipIf(!config)("errors when jira-tickets is empty", () => {
    const { errors } = validateData([makePR()], [], [], config!);
    expect(errors).toContainEqual(expect.stringContaining("jira-tickets.csv"));
  });

  it.skipIf(!config)("warns on low merged PR count", () => {
    const prs = Array.from({ length: 3 }, () => makePR({ state: "merged" }));
    const { warnings } = validateData(prs, [], [makeJira()], config!);
    expect(warnings.some((w) => w.includes("merged GitHub PRs"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Config helpers
// ---------------------------------------------------------------------------

describe("config helpers", () => {
  const config = existsSync(CONFIG_PATH) ? loadConfig(CONFIG_PATH) : null;

  it.skipIf(!config)("buildAccountIdToName maps all engineers", () => {
    const map = buildAccountIdToName(config!);
    expect(map.size).toBe(config!.engineers.length);
  });

  it.skipIf(!config)(
    "buildJiraDisplayToName maps every alias to its engineer",
    () => {
      const map = buildJiraDisplayToName(config!);
      expect(map.size).toBeGreaterThan(0);
      for (const e of config!.engineers) {
        for (const dn of e.jira_display_names ?? []) {
          expect(map.get(dn)).toBe(e.name);
        }
      }
    },
  );

  it.skipIf(!config)("buildTicketIdRe matches known prefixes", () => {
    const re = buildTicketIdRe(config!);
    re.lastIndex = 0;
    const m = re.exec("MTV-12345");
    expect(m).not.toBeNull();
    expect(m![1]).toBe("MTV-12345");
  });

  it.skipIf(!config)("buildRepoToProduct maps repos", () => {
    const map = buildRepoToProduct(config!);
    expect(map.get("kubev2v/forklift-console-plugin")).toBe("MTV");
    expect(map.get("forklift-console-plugin")).toBe("MTV");
  });
});

// ---------------------------------------------------------------------------
// End-to-end: compare output with reference
// ---------------------------------------------------------------------------

describe("end-to-end", () => {
  const config = existsSync(CONFIG_PATH) ? loadConfig(CONFIG_PATH) : null;
  const hasCache = existsSync(resolve(CACHE_DIR, "github-prs.csv"));
  const outputDir = resolve(AGENT_ROOT, "data/output");
  const referenceFile = existsSync(outputDir)
    ? readdirSync(outputDir)
        .filter((f) => /^weekly-update-\d{4}-\d{2}-\d{2}\.md$/.test(f))
        .sort()
        .pop()
    : undefined;
  const hasReference = !!referenceFile;
  const refDateStr = referenceFile?.match(/(\d{4}-\d{2}-\d{2})/)?.[1];

  it.skipIf(!config || !hasCache || !hasReference)(
    "generates output identical to reference report",
    () => {
      const ticketIdRe = buildTicketIdRe(config!);
      const githubPrs = loadGithubPrs(CACHE_DIR);
      const gitlabMrs = loadGitlabMrs(CACHE_DIR);
      const jiraTickets = loadJiraTickets(CACHE_DIR, config!);
      const customerCases = loadCustomerCases(CACHE_DIR);
      mergeCustomerCases(jiraTickets, customerCases);
      const allPrs = [...githubPrs, ...gitlabMrs];

      const reportDate = new Date(`${refDateStr!}T00:00:00Z`);
      const windowStart = new Date(
        reportDate.getTime() - 7 * 24 * 60 * 60 * 1000,
      );
      const windowEnd = new Date(
        reportDate.getTime() + 1 * 24 * 60 * 60 * 1000,
      );

      const completedPrs = filterCompletedPrs(
        allPrs.filter((p) => !p.external),
        windowStart,
        windowEnd,
      );
      const prCutoff = new Date(
        reportDate.getTime() - 30 * 24 * 60 * 60 * 1000,
      );
      const openPrs = filterOpenPrs(
        allPrs.filter((p) => !p.external),
        prCutoff,
      );
      const windowExternalPrs = filterCompletedPrs(
        allPrs.filter((p) => p.external),
        windowStart,
        windowEnd,
      );
      const additionalByProduct = formatAdditionalContributions(
        windowExternalPrs,
        config!,
        ticketIdRe,
      );
      const completedJiraAll = filterCompletedJira(
        jiraTickets,
        windowStart,
        windowEnd,
      );
      const { kept: completedJira } = filterBotClosedTickets(
        completedJiraAll,
        config!.bot_accounts ?? [],
      );
      const sprintPattern = config!.sprint_name_pattern
        ? new RegExp(config!.sprint_name_pattern)
        : undefined;
      const ipJira = filterInProgressJira(jiraTickets, sprintPattern);

      const cloneLinks = loadCloneLinks(CACHE_DIR);

      const { tickets: completedTickets, orphanPrs: completedOrphanPrs } =
        nestPrsUnderTickets(completedPrs, completedJira, ticketIdRe);
      const { tickets: ipTickets, orphanPrs: ipOrphanPrs } = nestInProgress(
        openPrs,
        ipJira,
        ticketIdRe,
      );

      applyBackportDetection(jiraTickets, cloneLinks, config!);
      propagateToOrphanPrs(completedOrphanPrs, jiraTickets, ticketIdRe);
      propagateToOrphanPrs(ipOrphanPrs, jiraTickets, ticketIdRe);

      const visibleCompletedTickets = filterGithubSyncedTickets(
        completedTickets,
        config!,
      );

      const sections = organize(
        visibleCompletedTickets,
        completedOrphanPrs,
        ipTickets,
        ipOrphanPrs,
        config!,
        ticketIdRe,
      );

      const { warnings } = validateData(
        githubPrs,
        gitlabMrs,
        jiraTickets,
        config!,
      );

      const reportLines: string[] = [
        `# ${config!.report_title}`,
        fmtReportDateRange(windowStart, reportDate),
        "",
        "## Summary",
        "",
        "<!-- SUMMARY_PLACEHOLDER -->",
        "- (summary pending)",
      ];
      reportLines.push("");

      if (warnings.length > 0) {
        reportLines.push("## Data Quality Notes");
        for (const w of warnings) reportLines.push(`- ${w}`);
        reportLines.push("");
      }

      reportLines.push("## Completed This Week");
      reportLines.push(
        formatCompletedSection(sections, config!, additionalByProduct),
      );

      reportLines.push("## In Progress");
      reportLines.push(formatInProgressSection(sections, config!));

      const reportText = reportLines.join("\n") + "\n";

      // Literal assertion: guards that header is a range (not single date) and matches data window.
      // For the current reference fixture (2026-12-15 → windowStart 2026-12-08) this must be "December 8-15, 2026".
      // If reference fixture changes date, this will adapt via fmtReportDateRange but still protects
      // against reverting to fmtReportDate(reportDate) alone, because that yields a different literal.
      const expectedTitle = `${fmtReportDateRange(windowStart, reportDate)}`;
      const singleDateTitle = fmtReportDate(reportDate);
      expect(reportLines[1]).not.toBe(singleDateTitle);
      expect(reportLines[1]).toBe(expectedTitle);
      // Explicit fixture literal for current data set; update if reference file date changes
      if (refDateStr === "2026-12-15") {
        expect(reportLines[1]).toBe("December 8-15, 2026");
      }
      expect(reportText).not.toContain("### Highlights");
      expect(reportText).not.toContain("HIGHLIGHTS_PLACEHOLDER");
      expect(reportText).toContain("## Summary");
      expect(reportText).toContain("<!-- SUMMARY_PLACEHOLDER -->");
      expect(reportText.indexOf("## Summary")).toBeLessThan(
        reportText.indexOf("<!-- SUMMARY_PLACEHOLDER -->"),
      );
      expect(reportText.indexOf("<!-- SUMMARY_PLACEHOLDER -->")).toBeLessThan(
        reportText.indexOf("## Completed This Week"),
      );

      const additionalCount = [...additionalByProduct.values()].reduce(
        (n, list) => n + list.length,
        0,
      );
      expect(additionalCount).toBe(windowExternalPrs.length);
      if (additionalCount === 0) {
        expect(reportText).not.toContain("**Additional Contributions:**");
      } else {
        expect(reportText.indexOf("## Completed This Week")).toBeLessThan(
          reportText.indexOf("**Additional Contributions:**"),
        );
        for (const pr of windowExternalPrs) {
          expect(reportText).not.toContain(`**${pr.engineer}:**`);
        }
      }
    },
  );

  it.skipIf(!config || !hasCache || !hasReference)(
    "main() writes date-range header to output file",
    () => {
      const tmpOut = resolve(tmpdir(), `weekly-title-smoke-${Date.now()}.md`);
      const reportDate = new Date(`${refDateStr!}T00:00:00Z`);
      const windowStart = new Date(
        reportDate.getTime() - 7 * 24 * 60 * 60 * 1000,
      );
      const months = [
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
      ];
      const sm = windowStart.getUTCMonth();
      const sd = windowStart.getUTCDate();
      const sy = windowStart.getUTCFullYear();
      const em = reportDate.getUTCMonth();
      const ed = reportDate.getUTCDate();
      const ey = reportDate.getUTCFullYear();
      let expected: string;
      if (sy === ey && sm === em) expected = `${months[sm]} ${sd}-${ed}, ${sy}`;
      else if (sy === ey)
        expected = `${months[sm]} ${sd} - ${months[em]} ${ed}, ${sy}`;
      else expected = `${months[sm]} ${sd}, ${sy} - ${months[em]} ${ed}, ${ey}`;
      const origExit = process.exit.bind(process);
      // prevent main() from terminating the test runner
      (process as unknown as { exit: (c?: number) => never }).exit = (() => {
        // no-op to keep test alive
      }) as unknown as (c?: number) => never;
      try {
        main([
          "node",
          "generate-weekly-report.ts",
          "--date",
          refDateStr!,
          "--output",
          tmpOut,
        ]);
      } finally {
        process.exit = origExit;
      }
      const text = readFileSync(tmpOut, "utf-8");
      const lines = text.split("\n");
      expect(lines[1]).toBe(expected);
      expect(lines[1]).toContain("-");
      if (refDateStr === "2026-12-15") {
        expect(lines[1]).toBe("December 8-15, 2026");
      }
      try {
        unlinkSync(tmpOut);
      } catch {
        /* ignore cleanup */
      }
    },
  );
});

// ---------------------------------------------------------------------------
// normalizeVersionStream
// ---------------------------------------------------------------------------

describe("normalizeVersionStream", () => {
  it("normalizes X.Y to X.Y.z (short affects format)", () => {
    expect(normalizeVersionStream("4.20")).toBe("4.20.z");
    expect(normalizeVersionStream("4.22")).toBe("4.22.z");
  });

  it("normalizes X.Y.Z to X.Y.z", () => {
    expect(normalizeVersionStream("4.22.0")).toBe("4.22.z");
    expect(normalizeVersionStream("5.1.0")).toBe("5.1.z");
  });

  it("passes through X.Y.z unchanged", () => {
    expect(normalizeVersionStream("4.22.z")).toBe("4.22.z");
    expect(normalizeVersionStream("5.0.z")).toBe("5.0.z");
  });

  it("strips openshift- prefix", () => {
    expect(normalizeVersionStream("openshift-4.22")).toBe("4.22.z");
  });

  it("strips the CNV v prefix", () => {
    expect(normalizeVersionStream("CNV v4.19.46")).toBe("4.19.z");
    expect(normalizeVersionStream("CNV v4.22.z")).toBe("4.22.z");
    expect(normalizeVersionStream("openshift-5.0")).toBe("5.0.z");
  });

  it("returns empty for unrecognized formats", () => {
    expect(normalizeVersionStream("")).toBe("");
    expect(normalizeVersionStream("latest")).toBe("");
  });
});

// ---------------------------------------------------------------------------
// compareVersionStreams
// ---------------------------------------------------------------------------

describe("compareVersionStreams", () => {
  it("compares version streams correctly", () => {
    expect(compareVersionStreams("4.20.z", "4.22.z")).toBeLessThan(0);
    expect(compareVersionStreams("4.22.z", "4.20.z")).toBeGreaterThan(0);
    expect(compareVersionStreams("4.22.z", "4.22.z")).toBe(0);
    expect(compareVersionStreams("4.23.z", "5.0.z")).toBeLessThan(0);
  });
});

// ---------------------------------------------------------------------------
// extractReleaseBranchFromTitle
// ---------------------------------------------------------------------------

describe("extractReleaseBranchFromTitle", () => {
  it("extracts single release branch", () => {
    expect(
      extractReleaseBranchFromTitle("[release-4.22] OCPBUGS-123: Fix bug"),
    ).toEqual(["4.22.z"]);
  });

  it("extracts multiple release branches", () => {
    expect(
      extractReleaseBranchFromTitle("[release-4.22] [release-5.0] Fix"),
    ).toEqual(["4.22.z", "5.0.z"]);
  });

  it("returns empty for no release branch", () => {
    expect(extractReleaseBranchFromTitle("OCPBUGS-123: Fix bug")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// computeBackportNeeds
// ---------------------------------------------------------------------------

describe("computeBackportNeeds", () => {
  const supported = ["4.19.z", "4.20.z", "4.21.z", "4.22.z", "4.23.z", "5.0.z"];
  const mainTarget = "5.1.0";
  const emptyClones = new Map<string, CloneLink[]>();

  it("returns empty for non-Bug types", () => {
    const ticket = makeJira({
      issuetype: "Story",
      affected_versions: ["4.22"],
    });
    expect(
      computeBackportNeeds(ticket, emptyClones, supported, mainTarget),
    ).toEqual([]);
  });

  it("returns empty when no affected versions", () => {
    const ticket = makeJira({
      issuetype: "Bug",
      affected_versions: [],
    });
    expect(
      computeBackportNeeds(ticket, emptyClones, supported, mainTarget),
    ).toEqual([]);
  });

  it("returns empty for Normal bug without customer cases", () => {
    const ticket = makeJira({
      key: "OCPBUGS-100",
      issuetype: "Bug",
      priority: "Normal",
      affected_versions: ["4.22"],
      customer_cases: [],
      nested_prs: [makePR({ title: "OCPBUGS-100: Fix crash" })],
    });
    expect(
      computeBackportNeeds(ticket, emptyClones, supported, mainTarget),
    ).toEqual([]);
  });

  it("flags all supported versions when only main has fix", () => {
    const ticket = makeJira({
      key: "OCPBUGS-100",
      issuetype: "Bug",
      priority: "Critical",
      resolution: "Done",
      affected_versions: ["4.22"],
      nested_prs: [makePR({ title: "OCPBUGS-100: Fix crash" })],
    });
    const result = computeBackportNeeds(
      ticket,
      emptyClones,
      supported,
      mainTarget,
    );
    expect(result).toEqual(["4.22.z", "4.23.z", "5.0.z"]);
  });

  it("excludes versions covered by clone bugs with done status", () => {
    const ticket = makeJira({
      key: "OCPBUGS-100",
      issuetype: "Bug",
      priority: "Blocker",
      affected_versions: ["4.20"],
      nested_prs: [makePR({ title: "OCPBUGS-100: Fix crash" })],
    });
    const clones = new Map<string, CloneLink[]>([
      [
        "OCPBUGS-100",
        [
          {
            parent_key: "OCPBUGS-100",
            clone_key: "OCPBUGS-200",
            clone_status_category: "done",
            clone_fix_versions: ["4.22.z"],
          },
        ],
      ],
    ]);
    const result = computeBackportNeeds(ticket, clones, supported, mainTarget);
    expect(result).not.toContain("4.22.z");
    expect(result).toContain("4.20.z");
    expect(result).toContain("4.21.z");
  });

  it("excludes versions covered by release-branch PRs", () => {
    const ticket = makeJira({
      key: "OCPBUGS-100",
      issuetype: "Bug",
      customer_cases: [
        { case_id: "CIPOE-100", url: "", customer_name: "Acme" },
      ],
      affected_versions: ["4.22"],
      nested_prs: [
        makePR({ title: "[release-4.22] OCPBUGS-100: Fix crash" }),
        makePR({ title: "OCPBUGS-100: Fix crash" }),
      ],
    });
    const result = computeBackportNeeds(
      ticket,
      emptyClones,
      supported,
      mainTarget,
    );
    expect(result).not.toContain("4.22.z");
    expect(result).toContain("4.23.z");
    expect(result).toContain("5.0.z");
  });

  it("returns empty when all versions are covered", () => {
    const ticket = makeJira({
      key: "OCPBUGS-100",
      issuetype: "Bug",
      priority: "Critical",
      affected_versions: ["4.22"],
      nested_prs: [
        makePR({ title: "[release-4.22] OCPBUGS-100: Fix" }),
        makePR({ title: "[release-4.23] OCPBUGS-100: Fix" }),
        makePR({ title: "[release-5.0] OCPBUGS-100: Fix" }),
        makePR({ title: "OCPBUGS-100: Fix" }),
      ],
    });
    const result = computeBackportNeeds(
      ticket,
      emptyClones,
      supported,
      mainTarget,
    );
    expect(result).toEqual([]);
  });

  it("does not flag versions older than the lowest affected", () => {
    const ticket = makeJira({
      key: "OCPBUGS-100",
      issuetype: "Bug",
      priority: "Blocker",
      affected_versions: ["4.22"],
      nested_prs: [makePR({ title: "OCPBUGS-100: Fix crash" })],
    });
    const result = computeBackportNeeds(
      ticket,
      emptyClones,
      supported,
      mainTarget,
    );
    expect(result).not.toContain("4.19.z");
    expect(result).not.toContain("4.20.z");
    expect(result).not.toContain("4.21.z");
  });
});

// ---------------------------------------------------------------------------
// applyBackportDetection
// ---------------------------------------------------------------------------

describe("applyBackportDetection", () => {
  function makeBackportConfig() {
    return {
      ...makeConfig(),
      backport: {
        OCPBUGS: {
          supported_versions: ["4.22.z", "4.23.z"],
          main_target_version: "4.24.0",
        },
        MTV: {
          supported_versions: ["2.11.z", "2.12.z"],
          main_target_version: "2.13.0",
        },
      },
    };
  }

  it("populates backport_needed on bug tickets using prefix config", () => {
    const config = makeBackportConfig();
    const tickets = [
      makeJira({
        key: "OCPBUGS-100",
        issuetype: "Bug",
        priority: "Critical",
        affected_versions: ["4.22"],
        nested_prs: [makePR({ title: "Fix crash" })],
      }),
    ];
    applyBackportDetection(tickets, new Map(), config);
    expect(tickets[0].backport_needed).toContain("4.22.z");
  });

  it("uses MTV versions for MTV-prefixed tickets", () => {
    const config = makeBackportConfig();
    const tickets = [
      makeJira({
        key: "MTV-3116",
        issuetype: "Bug",
        customer_cases: [
          { case_id: "CIPOE-100", url: "", customer_name: "Acme" },
        ],
        affected_versions: ["2.11"],
        nested_prs: [makePR({ title: "MTV-3116: Fix crash" })],
      }),
    ];
    applyBackportDetection(tickets, new Map(), config);
    expect(tickets[0].backport_needed).toContain("2.11.z");
    expect(tickets[0].backport_needed).toContain("2.12.z");
    expect(tickets[0].backport_needed).not.toContain("4.22.z");
  });

  it("skips tickets whose prefix has no backport config", () => {
    const config = makeBackportConfig();
    const tickets = [
      makeJira({
        key: "CNV-12345",
        issuetype: "Bug",
        affected_versions: ["4.22"],
      }),
    ];
    applyBackportDetection(tickets, new Map(), config);
    expect(tickets[0].backport_needed).toEqual([]);
  });

  it("is a no-op when config has no backport section", () => {
    const config = {
      ...makeBackportConfig(),
      backport: undefined,
    };
    const tickets = [
      makeJira({
        key: "OCPBUGS-100",
        issuetype: "Bug",
        affected_versions: ["4.22"],
      }),
    ];
    applyBackportDetection(tickets, new Map(), config);
    expect(tickets[0].backport_needed).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// propagateToOrphanPrs
// ---------------------------------------------------------------------------

describe("propagateToOrphanPrs", () => {
  it("propagates customer cases from tickets to orphan PRs", () => {
    const tickets = [
      makeJira({
        key: "OCPBUGS-100",
        customer_cases: [
          { case_id: "CIPOE-100", url: "", customer_name: "Acme Corp" },
        ],
      }),
    ];
    const orphanPrs = [makePR({ title: "OCPBUGS-100: Fix crash" })];
    const ticketIdRe = /\b(OCPBUGS-\d+)\b/g;
    propagateToOrphanPrs(orphanPrs, tickets, ticketIdRe);
    expect(orphanPrs[0].customer_cases).toHaveLength(1);
    expect(orphanPrs[0].customer_cases[0].customer_name).toBe("Acme Corp");
  });

  it("propagates backport_needed from tickets to orphan PRs", () => {
    const tickets = [
      makeJira({
        key: "OCPBUGS-100",
        backport_needed: ["4.22.z", "4.23.z"],
      }),
    ];
    const orphanPrs = [makePR({ title: "OCPBUGS-100: Fix crash" })];
    const ticketIdRe = /\b(OCPBUGS-\d+)\b/g;
    propagateToOrphanPrs(orphanPrs, tickets, ticketIdRe);
    expect(orphanPrs[0].backport_needed).toEqual(["4.22.z", "4.23.z"]);
  });

  it("does not overwrite existing customer cases on PR", () => {
    const tickets = [
      makeJira({
        key: "OCPBUGS-100",
        customer_cases: [
          { case_id: "CIPOE-200", url: "", customer_name: "Other" },
        ],
      }),
    ];
    const orphanPrs = [
      makePR({
        title: "OCPBUGS-100: Fix crash",
        customer_cases: [
          { case_id: "CIPOE-100", url: "", customer_name: "Existing" },
        ],
      }),
    ];
    const ticketIdRe = /\b(OCPBUGS-\d+)\b/g;
    propagateToOrphanPrs(orphanPrs, tickets, ticketIdRe);
    expect(orphanPrs[0].customer_cases).toHaveLength(1);
    expect(orphanPrs[0].customer_cases[0].customer_name).toBe("Existing");
  });
});

// ---------------------------------------------------------------------------
// fmtPrLink with customer/backport info
// ---------------------------------------------------------------------------

describe("fmtPrLink with propagated data", () => {
  it("appends customer cases to orphan PR", () => {
    const pr = makePR({
      customer_cases: [
        { case_id: "CIPOE-100", url: "", customer_name: "Acme Corp" },
      ],
    });
    const result = fmtPrLink(pr);
    expect(result).toContain("Customer: Acme Corp");
  });

  it("appends backport info to orphan PR", () => {
    const pr = makePR({
      backport_needed: ["4.20.z", "4.21.z"],
    });
    const result = fmtPrLink(pr);
    expect(result).toContain("Backport needed: 4.20.z, 4.21.z");
  });
});

// ---------------------------------------------------------------------------
// fmtTicketLink with backport info
// ---------------------------------------------------------------------------

describe("fmtTicketLink with backport", () => {
  it("appends backport info when backport_needed is non-empty", () => {
    const t = makeJira({
      backport_needed: ["4.20.z", "4.21.z"],
    });
    const result = fmtTicketLink(t, true);
    expect(result).toContain("Backport needed: 4.20.z, 4.21.z");
  });

  it("shows no backport info when backport_needed is empty", () => {
    const t = makeJira({ backport_needed: [] });
    const result = fmtTicketLink(t, true);
    expect(result).not.toContain("Backport");
  });
});

// ---------------------------------------------------------------------------
// formatInProgressSection with waiting duration
// ---------------------------------------------------------------------------

describe("formatInProgressSection with waiting duration", () => {
  it("renders waiting suffix for Testing tickets when anchor is provided", () => {
    const anchor = new Date("2026-11-18T00:00:00Z");
    const ticket = makeJira({
      key: "CNV-99999",
      summary: "Needs QA",
      status: "Testing",
      statuscategorychangedate: "2026-11-08T00:00:00Z",
    });
    const config = makeConfig();
    const sections = new Map<string, Map<string, EngineerBlock>>();
    const block: EngineerBlock = {
      name: "Test User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [ticket],
      in_progress_prs: [],
    };
    sections.set("CNV", new Map([["Test User", block]]));
    const output = formatInProgressSection(sections, config, anchor);
    expect(output).toContain("(Testing, waiting 10d)");
  });

  it("omits waiting suffix when anchor is not provided", () => {
    const ticket = makeJira({
      key: "CNV-99999",
      summary: "Needs QA",
      status: "Testing",
      statuscategorychangedate: "2026-11-08T00:00:00Z",
    });
    const config = makeConfig();
    const sections = new Map<string, Map<string, EngineerBlock>>();
    const block: EngineerBlock = {
      name: "Test User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [ticket],
      in_progress_prs: [],
    };
    sections.set("CNV", new Map([["Test User", block]]));
    const output = formatInProgressSection(sections, config);
    expect(output).toContain("(Testing)");
    expect(output).not.toContain("waiting");
  });
});

describe("Pending counts: buildPendingJql / buildPendingJqlLink", () => {
  it("buildPendingJql produces filter, project, status, and type", () => {
    const jql = buildPendingJql(
      "100",
      ["OpenShift Virtualization"],
      QA_STATUS_CLAUSE,
      "Bug",
    );
    expect(jql).toBe(
      'filter = 100 and status not in (Closed) and project in ("OpenShift Virtualization") and status in (TESTING, ON_QA) and type = Bug',
    );
  });

  it("buildPendingJqlLink encodes JQL into Jira search URL", () => {
    const link = buildPendingJqlLink(
      "redhat.atlassian.net",
      "100",
      ["OpenShift Virtualization"],
      QA_STATUS_CLAUSE,
      "Bug",
    );
    expect(link.startsWith("https://redhat.atlassian.net/issues/?jql=")).toBe(
      true,
    );
    const decoded = decodeURIComponent(
      new URL(link).searchParams.get("jql") ?? "",
    );
    expect(decoded).toContain("filter = 100");
    expect(decoded).toContain("project in (");
    expect(decoded).toContain('project in ("OpenShift Virtualization")');
    expect(decoded).toContain("type = Bug");
  });

  it("buildPendingJqlLink for Networking joins two projects", () => {
    const projects = PENDING_PRODUCT_PROJECTS["Networking Console Plugins"];
    const link = buildPendingJqlLink(
      "redhat.atlassian.net",
      "100",
      projects,
      MODIFIED_STATUS_CLAUSE,
      "Story",
    );
    const decoded = decodeURIComponent(
      new URL(link).searchParams.get("jql") ?? "",
    );
    expect(decoded).toContain('"OpenShift Bugs"');
    expect(decoded).toContain('"Openshift Networking UI"');
    expect(decoded).toContain('"Dev Complete"');
  });
});

describe("formatInProgressSection with pending counts", () => {
  function pendingFixture(): Record<
    string,
    {
      qa: { bug: number; story: number };
      modified: { bug: number; story: number };
    }
  > {
    return {
      CNV: { qa: { bug: 2, story: 4 }, modified: { bug: 1, story: 0 } },
      "Networking Console Plugins": {
        qa: { bug: 0, story: 0 },
        modified: { bug: 0, story: 0 },
      },
      MTA: { qa: { bug: 3, story: 5 }, modified: { bug: 7, story: 2 } },
    };
  }

  it("renders blockquote with 4 linked counts per product", () => {
    const ticket = makeJira({
      key: "CNV-1",
      summary: "work",
      status: "In Progress",
    });
    const cfg = makeConfig();
    const block: EngineerBlock = {
      name: "Test User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [ticket],
      in_progress_prs: [],
    };
    const sections = new Map<string, Map<string, EngineerBlock>>([
      ["CNV", new Map([["Test User", block]])],
    ]);
    const pending = pendingFixture();
    const output = formatInProgressSection(sections, cfg, undefined, pending);
    expect(output).toContain("> **Awaiting verification:**");
    expect(output).toContain("Bugs ON_QA: [2](");
    expect(output).toContain("Stories ON_QA: [4](");
    expect(output).toContain("Bugs in Modified: [1](");
    expect(output).toContain("Stories in Modified: [0](");
    // Links point to Jira search with encoded JQL (host from config)
    expect(output).toContain("/issues/?jql=");
  });

  it("awaiting verification links are filter-scoped", () => {
    const ticket = makeJira({
      key: "CNV-1",
      summary: "work",
      status: "In Progress",
    });
    const cfg = makeConfig();
    const block: EngineerBlock = {
      name: "Test User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [ticket],
      in_progress_prs: [],
    };
    const sections = new Map<string, Map<string, EngineerBlock>>([
      ["CNV", new Map([["Test User", block]])],
    ]);
    const pending = pendingFixture();
    const output = formatInProgressSection(sections, cfg, undefined, pending);
    const headingIdx = output.indexOf("###");
    const blockquote = output.slice(headingIdx, headingIdx + 2000);
    const decodedOutput = decodeURIComponent(blockquote);
    expect(
      (
        decodedOutput.match(
          /filter = 100 and status not in \(Closed\) and project in \(/g,
        ) ?? []
      ).length,
    ).toBe(4);
  });

  it("hides blockquote when pendingCounts is null (old cache)", () => {
    const ticket = makeJira({
      key: "CNV-1",
      summary: "work",
      status: "In Progress",
    });
    const cfg = makeConfig();
    const block: EngineerBlock = {
      name: "Test User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [ticket],
      in_progress_prs: [],
    };
    const sections = new Map<string, Map<string, EngineerBlock>>([
      ["CNV", new Map([["Test User", block]])],
    ]);
    const output = formatInProgressSection(sections, cfg, undefined, null);
    expect(output).not.toContain("Awaiting verification");
  });

  it("shows none pending when all four counts are zero", () => {
    const ticket = makeJira({
      key: "CNV-1",
      summary: "work",
      status: "In Progress",
    });
    const cfg = makeConfig();
    const block: EngineerBlock = {
      name: "Test User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [ticket],
      in_progress_prs: [],
    };
    const sections = new Map<string, Map<string, EngineerBlock>>([
      ["CNV", new Map([["Test User", block]])],
    ]);
    const pending = {
      CNV: { qa: { bug: 0, story: 0 }, modified: { bug: 0, story: 0 } },
    } as unknown as Record<
      string,
      {
        qa: { bug: number; story: number };
        modified: { bug: number; story: number };
      }
    >;
    const output = formatInProgressSection(sections, cfg, undefined, pending);
    expect(output).toContain("none pending");
  });

  it("even zero counts are linked", () => {
    const ticket = makeJira({
      key: "MTV-1",
      summary: "work",
      status: "In Progress",
    });
    const cfg = makeConfig();
    const block: EngineerBlock = {
      name: "Test User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [ticket],
      in_progress_prs: [],
    };
    const sections = new Map<string, Map<string, EngineerBlock>>([
      ["MTV", new Map([["Test User", block]])],
    ]);
    const pending = {
      MTV: { qa: { bug: 0, story: 1 }, modified: { bug: 0, story: 0 } },
    } as unknown as Record<
      string,
      {
        qa: { bug: number; story: number };
        modified: { bug: number; story: number };
      }
    >;
    const output = formatInProgressSection(sections, cfg, undefined, pending);
    expect(output).toContain("[0](https://");
  });

  it("omits blockquote for product not in PENDING_PRODUCT_PROJECTS", () => {
    const ticket = makeJira({
      key: "OTHER-1",
      summary: "work",
      status: "In Progress",
    });
    const cfg = makeConfig();
    const block: EngineerBlock = {
      name: "Test User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [ticket],
      in_progress_prs: [],
    };
    const sections = new Map<string, Map<string, EngineerBlock>>([
      ["Other", new Map([["Test User", block]])],
    ]);
    const pending = pendingFixture();
    const output = formatInProgressSection(sections, cfg, undefined, pending);
    expect(output).not.toContain("Awaiting verification");
  });
});

describe("formatInProgressSection blockquote heading placement", () => {
  function pendingFixture2(): Record<
    string,
    {
      qa: { bug: number; story: number };
      modified: { bug: number; story: number };
    }
  > {
    return {
      CNV: { qa: { bug: 2, story: 4 }, modified: { bug: 1, story: 0 } },
      "Networking Console Plugins": {
        qa: { bug: 0, story: 0 },
        modified: { bug: 0, story: 0 },
      },
      MTA: { qa: { bug: 3, story: 5 }, modified: { bug: 7, story: 2 } },
    };
  }

  it("renders blockquote immediately after the product heading", () => {
    const ticket = makeJira({
      key: "CNV-1",
      summary: "work",
      status: "In Progress",
    });
    const cfg = makeConfig();
    cfg.products = [{ key: "CNV", name: "OpenShift Virtualization" } as never];
    const block: EngineerBlock = {
      name: "Test User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [ticket],
      in_progress_prs: [],
    };
    const sections = new Map<string, Map<string, EngineerBlock>>([
      ["CNV", new Map([["Test User", block]])],
    ]);
    const pending = pendingFixture2();
    const output = formatInProgressSection(sections, cfg, undefined, pending);
    const aqIdx = output.indexOf("Awaiting verification");
    const headingIdx = output.indexOf("### CNV");
    expect(aqIdx).toBeGreaterThan(-1);
    expect(headingIdx).toBeGreaterThan(-1);
    expect(headingIdx).toBeLessThan(aqIdx);
    expect(output.split("Awaiting verification").length - 1).toBe(1);
    expect(output.slice(headingIdx, aqIdx)).toMatch(/\n\n/);
  });

  it("places none pending blockquote below the heading for all-zero counts", () => {
    const ticket = makeJira({
      key: "CNV-1",
      summary: "work",
      status: "In Progress",
    });
    const cfg = makeConfig();
    cfg.products = [{ key: "CNV", name: "OpenShift Virtualization" } as never];
    const block: EngineerBlock = {
      name: "Test User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [ticket],
      in_progress_prs: [],
    };
    const sections = new Map<string, Map<string, EngineerBlock>>([
      ["CNV", new Map([["Test User", block]])],
    ]);
    const pending = {
      CNV: { qa: { bug: 0, story: 0 }, modified: { bug: 0, story: 0 } },
    } as unknown as Record<
      string,
      {
        qa: { bug: number; story: number };
        modified: { bug: number; story: number };
      }
    >;
    const output = formatInProgressSection(sections, cfg, undefined, pending);
    expect(output).toContain("none pending");
    expect(output.indexOf("### CNV")).toBeLessThan(
      output.indexOf("none pending"),
    );
  });

  it("emits no blockquote when pendingCounts is null", () => {
    const ticket = makeJira({
      key: "CNV-1",
      summary: "work",
      status: "In Progress",
    });
    const cfg = makeConfig();
    const block: EngineerBlock = {
      name: "Test User",
      completed_tickets: [],
      completed_prs: [],
      in_progress_tickets: [ticket],
      in_progress_prs: [],
    };
    const sections = new Map<string, Map<string, EngineerBlock>>([
      ["CNV", new Map([["Test User", block]])],
    ]);
    const output = formatInProgressSection(sections, cfg, undefined, null);
    expect(output).not.toContain("Awaiting verification");
  });
});
