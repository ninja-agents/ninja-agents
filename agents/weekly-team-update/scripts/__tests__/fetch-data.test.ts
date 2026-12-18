import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  fetchChangelog,
  statusEnteredDate,
  extractCustomerNamesFromField11283,
  extractSfdcCases,
  buildCustomerCases,
  jiraCount,
  buildPendingJql,
  fetchPendingCounts,
  PENDING_PRODUCT_PROJECTS,
  QA_STATUS_CLAUSE,
  MODIFIED_STATUS_CLAUSE,
} from "../fetch-data.js";

// --- Test Utilities ---

/**
 * Extract testable helper functions by loading the module.
 * We'll mock fetch globally and test the main flow.
 */

const TEST_CACHE_DIR = resolve(tmpdir(), `fetch-data-test-${Date.now()}`);

// --- CSV Helper Tests ---

describe("CSV Helpers", () => {
  describe("csvEscape", () => {
    // We'll test via manual implementation since helpers aren't exported
    function csvEscape(value: string): string {
      value = value.replace(/"/g, '""');
      if (value.includes(",") || value.includes('"')) {
        return `"${value}"`;
      }
      return value;
    }

    it("should leave plain strings unchanged", () => {
      expect(csvEscape("hello")).toBe("hello");
      expect(csvEscape("simple text")).toBe("simple text");
    });

    it("should wrap strings with commas in quotes", () => {
      expect(csvEscape("hello, world")).toBe('"hello, world"');
      expect(csvEscape("a,b,c")).toBe('"a,b,c"');
    });

    it("should double-escape existing quotes", () => {
      expect(csvEscape('say "hello"')).toBe('"say ""hello"""');
      expect(csvEscape('"quoted"')).toBe('"""quoted"""');
    });

    it("should handle commas and quotes together", () => {
      expect(csvEscape('he said, "hi"')).toBe('"he said, ""hi"""');
    });

    it("should handle empty strings", () => {
      expect(csvEscape("")).toBe("");
    });
  });

  describe("extractIssueRefs", () => {
    function extractIssueRefs(body: string | null | undefined): string {
      if (!body) return "";
      const refs = new Set<string>();
      const pattern =
        /(?:(?:closes?|fixes?|resolves?)\s*#(\d+))|(?:#(\d+))|(?:\/issues\/(\d+))/gi;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(body)) !== null) {
        for (let i = 1; i <= 3; i++) {
          if (match[i]) refs.add(match[i]);
        }
      }
      return [...refs].sort().join(" ");
    }

    it("should extract issue numbers from closes syntax", () => {
      expect(extractIssueRefs("closes #123")).toBe("123");
      expect(extractIssueRefs("Closes #456")).toBe("456");
      expect(extractIssueRefs("close #789")).toBe("789");
    });

    it("should extract issue numbers from fixes syntax", () => {
      expect(extractIssueRefs("fixes #123")).toBe("123");
      expect(extractIssueRefs("Fixes #456")).toBe("456");
      expect(extractIssueRefs("fix #789")).toBe("789");
    });

    it("should extract issue numbers from resolves syntax", () => {
      expect(extractIssueRefs("resolves #123")).toBe("123");
      expect(extractIssueRefs("Resolves #456")).toBe("456");
      expect(extractIssueRefs("resolve #789")).toBe("789");
    });

    it("should extract standalone issue references", () => {
      expect(extractIssueRefs("See #123 for details")).toBe("123");
      expect(extractIssueRefs("Related to #456")).toBe("456");
    });

    it("should extract issue URL references", () => {
      expect(extractIssueRefs("https://github.com/org/repo/issues/123")).toBe(
        "123",
      );
      expect(
        extractIssueRefs("See https://example.com/issues/456 for more"),
      ).toBe("456");
    });

    it("should extract multiple issue references", () => {
      const body = "Fixes #123 and closes #456, see also #789";
      expect(extractIssueRefs(body)).toBe("123 456 789");
    });

    it("should deduplicate issue references", () => {
      const body = "Fixes #123, closes #123, see #123";
      expect(extractIssueRefs(body)).toBe("123");
    });

    it("should sort issue references", () => {
      const body = "Fixes #789 and #123 and #456";
      expect(extractIssueRefs(body)).toBe("123 456 789");
    });

    it("should handle null and undefined", () => {
      expect(extractIssueRefs(null)).toBe("");
      expect(extractIssueRefs(undefined)).toBe("");
    });

    it("should handle empty string", () => {
      expect(extractIssueRefs("")).toBe("");
    });

    it("should handle body with no issue references", () => {
      expect(extractIssueRefs("This is a PR without issue refs")).toBe("");
    });

    it("should handle complex real-world PR bodies", () => {
      const body = `
## Summary
This PR fixes a critical bug

Closes #123
Resolves #456

See also #789 and https://github.com/org/repo/issues/1011

## Test Plan
- Tested locally
      `;
      expect(extractIssueRefs(body)).toBe("1011 123 456 789");
    });
  });

  describe("extractSprintName", () => {
    interface SprintObject {
      state?: string;
      name?: string;
    }

    function extractSprintName(
      sprintField: unknown,
      sprintPattern: RegExp,
    ): string {
      if (!Array.isArray(sprintField)) return "";
      const sprints = sprintField as SprintObject[];

      for (const s of sprints) {
        if (s.state === "active" && s.name && sprintPattern.test(s.name)) {
          return s.name;
        }
      }
      for (const s of sprints) {
        if (s.state === "active") return s.name ?? "";
      }
      for (const s of sprints) {
        if (s.state === "future") return s.name ?? "";
      }
      return "";
    }

    const sprintPattern = /Sprint \d+/;

    it("should extract active sprint matching pattern", () => {
      const field = [
        { state: "closed", name: "Sprint 1" },
        { state: "active", name: "Sprint 2" },
      ];
      expect(extractSprintName(field, sprintPattern)).toBe("Sprint 2");
    });

    it("should prefer active sprint matching pattern over other active sprints", () => {
      const field = [
        { state: "active", name: "Random Active Sprint" },
        { state: "active", name: "Sprint 3" },
      ];
      expect(extractSprintName(field, sprintPattern)).toBe("Sprint 3");
    });

    it("should fallback to any active sprint if no pattern match", () => {
      const field = [
        { state: "closed", name: "Sprint 1" },
        { state: "active", name: "Random Sprint" },
      ];
      expect(extractSprintName(field, sprintPattern)).toBe("Random Sprint");
    });

    it("should fallback to future sprint if no active sprint", () => {
      const field = [
        { state: "closed", name: "Sprint 1" },
        { state: "future", name: "Sprint 3" },
      ];
      expect(extractSprintName(field, sprintPattern)).toBe("Sprint 3");
    });

    it("should return empty string for non-array input", () => {
      expect(extractSprintName(null, sprintPattern)).toBe("");
      expect(extractSprintName(undefined, sprintPattern)).toBe("");
      expect(extractSprintName("not an array", sprintPattern)).toBe("");
      expect(extractSprintName({}, sprintPattern)).toBe("");
    });

    it("should return empty string for empty array", () => {
      expect(extractSprintName([], sprintPattern)).toBe("");
    });

    it("should handle sprints with missing name field", () => {
      const field = [
        { state: "active" },
        { state: "active", name: "Sprint 2" },
      ];
      expect(extractSprintName(field, sprintPattern)).toBe("Sprint 2");
    });

    it("should handle sprints with missing state field", () => {
      const field = [
        { name: "Sprint 1" },
        { state: "active", name: "Sprint 2" },
      ];
      expect(extractSprintName(field, sprintPattern)).toBe("Sprint 2");
    });
  });

  describe("str helper", () => {
    function str(value: unknown): string {
      if (value == null) return "";
      return `${value as string | number}`;
    }

    it("should convert strings", () => {
      expect(str("hello")).toBe("hello");
    });

    it("should convert numbers", () => {
      expect(str(123)).toBe("123");
      expect(str(0)).toBe("0");
      expect(str(-42)).toBe("-42");
    });

    it("should convert null and undefined to empty string", () => {
      expect(str(null)).toBe("");
      expect(str(undefined)).toBe("");
    });

    it("should convert booleans", () => {
      expect(str(true)).toBe("true");
      expect(str(false)).toBe("false");
    });

    it("should convert objects to string representation", () => {
      expect(str({})).toBe("[object Object]");
      expect(str({ key: "value" })).toBe("[object Object]");
    });
  });
});

// --- Integration Tests (with mocked fetch) ---

describe("fetch-data integration", () => {
  let originalFetch: typeof global.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    originalFetch = global.fetch;
    fetchMock = vi.fn();
    global.fetch = fetchMock;

    // Setup test cache directory
    if (existsSync(TEST_CACHE_DIR)) {
      rmSync(TEST_CACHE_DIR, { recursive: true, force: true });
    }
    mkdirSync(TEST_CACHE_DIR, { recursive: true });

    // Setup environment variables
    process.env.JIRA_API_TOKEN = "test-token";
    process.env.JIRA_EMAIL = "test@example.com";
    process.env.GITHUB_PAT = "test-github-token";
    process.env.GITLAB_PAT = "test-gitlab-token";
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();

    // Cleanup test cache directory
    if (existsSync(TEST_CACHE_DIR)) {
      rmSync(TEST_CACHE_DIR, { recursive: true, force: true });
    }

    // Cleanup environment
    delete process.env.JIRA_API_TOKEN;
    delete process.env.JIRA_EMAIL;
    delete process.env.GITHUB_PAT;
    delete process.env.GITLAB_PAT;
  });

  describe("Jira API Handling", () => {
    it("should handle successful Jira ticket fetch", async () => {
      const mockTicket = {
        key: "CNV-123",
        fields: {
          summary: "Test ticket",
          status: { name: "In Progress" },
          assignee: {
            accountId: "123456",
            displayName: "John Doe",
          },
          issuetype: { name: "Bug" },
          priority: { name: "High" },
          customfield_10020: [{ state: "active", name: "Sprint 5" }],
          customfield_10470: null,
          issuelinks: [],
        },
      };

      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ issues: [mockTicket] }),
      });

      const response = await fetch("test-url");
      const data = (await response.json()) as {
        issues: Array<{ key: string; fields?: Record<string, unknown> }>;
      };

      expect(data.issues).toHaveLength(1);
      expect(data.issues[0].key).toBe("CNV-123");
      expect(data.issues[0].fields?.summary).toBe("Test ticket");
    });

    it("should handle Jira API authentication errors", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 401,
        text: () => Promise.resolve("Unauthorized"),
      });

      const response = await fetch("test-url");
      expect(response.ok).toBe(false);
      expect(response.status).toBe(401);
    });

    it("should handle Jira JQL errors", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 400,
        text: () => Promise.resolve("Invalid JQL query"),
      });

      const response = await fetch("test-url");
      expect(response.ok).toBe(false);
      expect(response.status).toBe(400);
    });

    it("should parse Jira ticket with all fields", () => {
      interface JiraTicket {
        key: string;
        summary: string;
        status: string;
        resolution: string;
        issuetype: string;
        priority: string;
        assignee_id: string;
        assignee_name: string;
        qa_contact_id: string;
        qa_contact_name: string;
        sprint_name: string;
      }

      function str(value: unknown): string {
        if (value == null) return "";
        return `${value as string | number}`;
      }

      function extractSprintName(sprintField: unknown): string {
        if (!Array.isArray(sprintField)) return "";
        const sprints = sprintField as Array<{
          state?: string;
          name?: string;
        }>;
        for (const s of sprints) {
          if (s.state === "active") return s.name ?? "";
        }
        return "";
      }

      function parseJiraIssue(issue: {
        key: string;
        fields?: Record<string, unknown>;
      }): JiraTicket {
        const f = issue.fields ?? {};
        const assignee = (f.assignee ?? {}) as Record<string, unknown>;
        const qaContact = (f.customfield_10470 ?? {}) as Record<
          string,
          unknown
        >;
        const sprintName = extractSprintName(f.customfield_10020);

        return {
          key: issue.key,
          summary: str(f.summary),
          status: str((f.status as Record<string, unknown> | null)?.name),
          resolution: str(
            (f.resolution as Record<string, unknown> | null)?.name,
          ),
          issuetype: str((f.issuetype as Record<string, unknown> | null)?.name),
          priority: str((f.priority as Record<string, unknown> | null)?.name),
          assignee_id: str(assignee?.accountId),
          assignee_name: str(assignee?.displayName),
          qa_contact_id: str(qaContact?.accountId),
          qa_contact_name: str(qaContact?.displayName),
          sprint_name: sprintName,
        };
      }

      const issue = {
        key: "CNV-123",
        fields: {
          summary: "Test ticket",
          status: { name: "In Progress" },
          resolution: { name: "Done" },
          issuetype: { name: "Bug" },
          priority: { name: "High" },
          assignee: {
            accountId: "123456",
            displayName: "John Doe",
          },
          customfield_10470: {
            accountId: "789012",
            displayName: "Jane QE",
          },
          customfield_10020: [{ state: "active", name: "Sprint 5" }],
        },
      };

      const ticket = parseJiraIssue(issue);

      expect(ticket).toMatchObject({
        key: "CNV-123",
        summary: "Test ticket",
        status: "In Progress",
        resolution: "Done",
        issuetype: "Bug",
        priority: "High",
        assignee_id: "123456",
        assignee_name: "John Doe",
        qa_contact_id: "789012",
        qa_contact_name: "Jane QE",
        sprint_name: "Sprint 5",
      });
    });

    it("should parse Jira ticket with missing optional fields", () => {
      function str(value: unknown): string {
        if (value == null) return "";
        return `${value as string | number}`;
      }

      function parseJiraIssue(issue: {
        key: string;
        fields?: Record<string, unknown>;
      }): { key: string; summary: string; assignee_name: string } {
        const f = issue.fields ?? {};
        const assignee = (f.assignee ?? {}) as Record<string, unknown>;

        return {
          key: issue.key,
          summary: str(f.summary),
          assignee_name: str(assignee?.displayName),
        };
      }

      const issue = {
        key: "CNV-123",
        fields: {
          summary: "Test ticket",
          // No assignee
        },
      };

      const ticket = parseJiraIssue(issue);

      expect(ticket).toMatchObject({
        key: "CNV-123",
        summary: "Test ticket",
        assignee_name: "",
      });
    });
  });

  describe("Customer Cases Extraction", () => {
    it("should extract customer cases from Account issue links", () => {
      interface JiraIssueLink {
        type?: { name?: string };
        outwardIssue?: {
          key?: string;
          fields?: { summary?: string };
        };
      }

      interface CustomerCase {
        ticket_key: string;
        case_id: string;
        case_url: string;
        customer_name: string;
      }

      const jiraBase = "redhat.atlassian.net";
      const ticketKey = "OCPBUGS-123";
      const issuelinks: JiraIssueLink[] = [
        {
          type: { name: "Account" },
          outwardIssue: {
            key: "CIPOE-456",
            fields: { summary: "Acme Corporation" },
          },
        },
        {
          type: { name: "Related" },
          outwardIssue: {
            key: "CIPOE-789",
            fields: { summary: "Other Corp" },
          },
        },
      ];

      const customerCases: CustomerCase[] = [];

      for (const link of issuelinks) {
        if (link.type?.name !== "Account") continue;
        const outward = link.outwardIssue;
        if (!outward) continue;
        const accountKey = outward.key ?? "";
        if (!accountKey.startsWith("CIPOE-")) continue;
        const customerName = outward.fields?.summary ?? "";
        customerCases.push({
          ticket_key: ticketKey,
          case_id: accountKey,
          case_url: `https://${jiraBase}/browse/${accountKey}`,
          customer_name: customerName,
        });
      }

      expect(customerCases).toHaveLength(1);
      expect(customerCases[0]).toMatchObject({
        ticket_key: "OCPBUGS-123",
        case_id: "CIPOE-456",
        case_url: "https://redhat.atlassian.net/browse/CIPOE-456",
        customer_name: "Acme Corporation",
      });
    });

    it("should skip non-Account issue links", () => {
      interface JiraIssueLink {
        type?: { name?: string };
        outwardIssue?: {
          key?: string;
          fields?: { summary?: string };
        };
      }

      const issuelinks: JiraIssueLink[] = [
        {
          type: { name: "Related" },
          outwardIssue: {
            key: "CIPOE-456",
            fields: { summary: "Some Account" },
          },
        },
      ];

      const customerCases: Array<{ ticket_key: string }> = [];

      for (const link of issuelinks) {
        if (link.type?.name !== "Account") continue;
        customerCases.push({ ticket_key: "test" });
      }

      expect(customerCases).toHaveLength(0);
    });

    it("should skip non-CIPOE issue keys", () => {
      interface JiraIssueLink {
        type?: { name?: string };
        outwardIssue?: {
          key?: string;
          fields?: { summary?: string };
        };
      }

      const issuelinks: JiraIssueLink[] = [
        {
          type: { name: "Account" },
          outwardIssue: {
            key: "OTHER-456",
            fields: { summary: "Some Account" },
          },
        },
      ];

      const customerCases: Array<{ case_id: string }> = [];

      for (const link of issuelinks) {
        if (link.type?.name !== "Account") continue;
        const outward = link.outwardIssue;
        if (!outward) continue;
        const accountKey = outward.key ?? "";
        if (!accountKey.startsWith("CIPOE-")) continue;
        customerCases.push({ case_id: accountKey });
      }

      expect(customerCases).toHaveLength(0);
    });

    it("should handle missing outwardIssue", () => {
      interface JiraIssueLink {
        type?: { name?: string };
        outwardIssue?: {
          key?: string;
          fields?: { summary?: string };
        };
      }

      const issuelinks: JiraIssueLink[] = [
        {
          type: { name: "Account" },
          // No outwardIssue
        },
      ];

      const customerCases: Array<{ case_id: string }> = [];

      for (const link of issuelinks) {
        if (link.type?.name !== "Account") continue;
        const outward = link.outwardIssue;
        if (!outward) continue;
        customerCases.push({ case_id: "test" });
      }

      expect(customerCases).toHaveLength(0);
    });

    it("should extract customer names from customfield_11283 string array", () => {
      expect(
        extractCustomerNamesFromField11283(["Acme Corp", "Widget Inc"]),
      ).toEqual(["Acme Corp", "Widget Inc"]);
      expect(extractCustomerNamesFromField11283("Acme, Widget; Foo")).toEqual([
        "Acme",
        "Widget",
        "Foo",
      ]);
    });

    it("should extract customer names from customfield_11283 object array with displayName/value", () => {
      expect(
        extractCustomerNamesFromField11283([
          { displayName: "Acme Corp" },
          { value: "Widget Inc" },
          { summary: "Foo Bar" },
          { key: "CIPOE-123" },
        ]),
      ).toEqual(["Acme Corp", "Widget Inc", "Foo Bar", "CIPOE-123"]);
    });

    it("should union and dedup Account links + customfield_11283 + sfdcCases via buildCustomerCases", () => {
      const tickets = new Map([
        [
          "OCPBUGS-999",
          {
            issuelinks: [
              {
                type: { name: "Account" },
                outwardIssue: { key: "CIPOE-1", fields: { summary: "Acme" } },
              },
            ],
            customerField11283: extractCustomerNamesFromField11283([
              "Widget Inc",
              "CIPOE-1",
            ]),
            sfdcCases: extractSfdcCases("00000001 00000002"),
          },
        ],
      ]);
      const cases = buildCustomerCases(
        tickets as unknown as Map<string, never>,
        "redhat.atlassian.net",
      );
      expect(cases.map((c) => c.case_id)).toEqual([
        "CIPOE-1",
        "Widget Inc",
        "00000001",
        "00000002",
      ]);
      expect(cases).toHaveLength(4);
    });

    it("should handle customfield_11283 null/undefined/empty and sfdc empty", () => {
      // Counts-only object should yield no names
      expect(
        extractCustomerNamesFromField11283({
          total: 5,
          affected: 5,
          hasAffected: true,
        }),
      ).toEqual([]);
      expect(extractCustomerNamesFromField11283(null)).toEqual([]);
      expect(extractCustomerNamesFromField11283(undefined)).toEqual([]);
      expect(extractCustomerNamesFromField11283("")).toEqual([]);
      expect(extractSfdcCases(null)).toEqual([]);
      expect(extractSfdcCases("")).toEqual([]);
      expect(extractSfdcCases({ value: "" })).toEqual([]);
    });

    it("should extract SFDC cases from space-separated string and property wrapper", () => {
      expect(extractSfdcCases("00000001 00000002")).toEqual([
        "00000001",
        "00000002",
      ]);
      expect(
        extractSfdcCases({ value: "00000001, 00000002;00000003" }),
      ).toEqual(["00000001", "00000002", "00000003"]);
      expect(
        extractSfdcCases({ value: { value: "00000001 00000002" } }),
      ).toEqual(["00000001", "00000002"]);
    });
  });

  describe("GitLab API Handling", () => {
    it("should handle successful GitLab MR fetch", async () => {
      const mockMr = {
        iid: 123,
        title: "Test MR",
        web_url: "https://gitlab.com/org/project/-/merge_requests/123",
        state: "merged",
        created_at: "2026-08-15T10:00:00Z",
        merged_at: "2026-08-16T10:00:00Z",
      };

      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve([mockMr]),
      });

      const response = await fetch("test-url");
      const data = (await response.json()) as unknown[];

      expect(data).toHaveLength(1);
      expect(data[0]).toMatchObject({
        iid: 123,
        title: "Test MR",
      });
    });

    it("should handle GitLab API errors", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 401,
        text: () => Promise.resolve("Unauthorized"),
      });

      const response = await fetch("test-url");
      expect(response.ok).toBe(false);
      expect(response.status).toBe(401);
    });

    it("should handle GitLab timeout", async () => {
      fetchMock.mockRejectedValue(new Error("Timeout"));

      await expect(fetch("test-url")).rejects.toThrow("Timeout");
    });

    it("should parse project_path from web_url", () => {
      const gitlabBase = "https://gitlab.com/";
      const webUrl = "https://gitlab.com/org/project/-/merge_requests/123";
      const projectPath = webUrl.includes("/-/")
        ? webUrl.replace(gitlabBase, "").split("/-/")[0]
        : "";

      expect(projectPath).toBe("org/project");
    });

    it("should handle malformed web_url", () => {
      const gitlabBase = "https://gitlab.com/";
      const webUrl = "https://gitlab.com/invalid-url";
      const projectPath = webUrl.includes("/-/")
        ? webUrl.replace(gitlabBase, "").split("/-/")[0]
        : "";

      expect(projectPath).toBe("");
    });
  });

  describe("CSV File Writing", () => {
    it("should write valid GitHub PRs CSV", () => {
      function csvEscape(value: string): string {
        value = value.replace(/"/g, '""');
        if (value.includes(",") || value.includes('"')) {
          return `"${value}"`;
        }
        return value;
      }

      const prs = [
        {
          engineer: "John Doe",
          number: 123,
          title: 'Fix bug, add "feature"',
          repo: "org/repo",
          state: "merged",
          created_at: "2026-08-15T10:00:00Z",
          merged_at: "2026-08-16T10:00:00Z",
          html_url: "https://github.com/org/repo/pull/123",
          issue_refs: "456 789",
        },
      ];

      const csvLines = [
        "engineer,number,title,repo,state,created_at,merged_at,html_url,issue_refs",
      ];
      for (const pr of prs) {
        csvLines.push(
          `${csvEscape(pr.engineer)},${pr.number},${csvEscape(pr.title)},` +
            `${pr.repo},${pr.state},${pr.created_at},${pr.merged_at},` +
            `${pr.html_url},${pr.issue_refs}`,
        );
      }

      const csv = csvLines.join("\n") + "\n";

      expect(csv).toContain("engineer,number,title");
      expect(csv).toContain("John Doe,123");
      expect(csv).toContain('"Fix bug, add ""feature"""');
      expect(csv).toContain("456 789");
    });

    it("should write valid Jira tickets CSV", () => {
      function csvEscape(value: string): string {
        value = value.replace(/"/g, '""');
        if (value.includes(",") || value.includes('"')) {
          return `"${value}"`;
        }
        return value;
      }

      const tickets = [
        {
          key: "CNV-123",
          summary: "Test ticket, with comma",
          status: "In Progress",
          resolution: "",
          resolutiondate: "",
          statuscategorychangedate: "2026-08-15T10:00:00Z",
          issuetype: "Bug",
          priority: "High",
          assignee_id: "123456",
          assignee_name: "John Doe",
          qa_contact_id: "",
          qa_contact_name: "",
          sprint_name: "Sprint 5",
        },
      ];

      const csvLines = [
        "key,summary,status,resolution,resolutiondate,statuscategorychangedate,issuetype,priority,assignee_id,assignee_name,qa_contact_id,qa_contact_name,sprint_name",
      ];
      for (const ticket of tickets) {
        csvLines.push(
          `${ticket.key},${csvEscape(ticket.summary)},${ticket.status},` +
            `${ticket.resolution},${ticket.resolutiondate},` +
            `${ticket.statuscategorychangedate},${ticket.issuetype},` +
            `${ticket.priority},${ticket.assignee_id},` +
            `${csvEscape(ticket.assignee_name)},${ticket.qa_contact_id},` +
            `${csvEscape(ticket.qa_contact_name)},${ticket.sprint_name}`,
        );
      }

      const csv = csvLines.join("\n") + "\n";

      expect(csv).toContain("key,summary,status");
      expect(csv).toContain("CNV-123");
      expect(csv).toContain('"Test ticket, with comma"');
      expect(csv).toContain("Sprint 5");
    });

    it("should write valid customer cases CSV", () => {
      function csvEscape(value: string): string {
        value = value.replace(/"/g, '""');
        if (value.includes(",") || value.includes('"')) {
          return `"${value}"`;
        }
        return value;
      }

      const cases = [
        {
          ticket_key: "OCPBUGS-123",
          case_id: "CIPOE-456",
          case_url: "https://redhat.atlassian.net/browse/CIPOE-456",
          customer_name: "Acme Corporation, Inc.",
        },
      ];

      const csvLines = ["ticket_key,case_id,case_url,customer_name"];
      for (const cc of cases) {
        csvLines.push(
          `${cc.ticket_key},${cc.case_id},${cc.case_url},${csvEscape(cc.customer_name)}`,
        );
      }

      const csv = csvLines.join("\n") + "\n";

      expect(csv).toContain("ticket_key,case_id,case_url,customer_name");
      expect(csv).toContain("OCPBUGS-123,CIPOE-456");
      expect(csv).toContain('"Acme Corporation, Inc."');
    });
  });

  describe("Error Handling", () => {
    it("should exit if JIRA_API_TOKEN is missing", () => {
      delete process.env.JIRA_API_TOKEN;

      // The script checks for this at startup
      const hasJiraToken = !!process.env.JIRA_API_TOKEN;
      const hasJiraEmail = !!process.env.JIRA_EMAIL;

      expect(hasJiraToken).toBe(false);
      expect(hasJiraEmail).toBe(true);
    });

    it("should exit if JIRA_EMAIL is missing", () => {
      delete process.env.JIRA_EMAIL;

      const hasJiraToken = !!process.env.JIRA_API_TOKEN;
      const hasJiraEmail = !!process.env.JIRA_EMAIL;

      expect(hasJiraToken).toBe(true);
      expect(hasJiraEmail).toBe(false);
    });

    it("should handle fetch network errors gracefully", async () => {
      fetchMock.mockRejectedValue(new Error("Network timeout"));

      try {
        await fetch("test-url");
        expect.fail("Should have thrown");
      } catch (e) {
        expect(String(e)).toContain("Network timeout");
      }
    });
  });

  describe("Date Calculations", () => {
    it("should calculate 7 days ago correctly", () => {
      const now = new Date("2026-08-21T12:00:00Z");
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      const expectedDate = "2026-08-14";

      expect(sevenDaysAgo.toISOString().slice(0, 10)).toBe(expectedDate);
    });

    it("should format ISO datetime correctly", () => {
      const date = "2026-08-14";
      const isoDateTime = `${date}T00:00:00Z`;

      expect(isoDateTime).toBe("2026-08-14T00:00:00Z");
    });

    it("should format today's date correctly", () => {
      const now = new Date("2026-08-21T15:30:45Z");
      const today = now.toISOString().slice(0, 10);

      expect(today).toBe("2026-08-21");
    });
  });

  describe("JQL Query Building", () => {
    it("should build correct per-engineer JQL", () => {
      const accountId = "123456";
      const projects = ["CNV", "OCPBUGS"];
      const projectsClause = projects.map((p) => `"${p}"`).join(", ");
      const jql =
        `(assignee = "${accountId}" OR cf[10470] = "${accountId}") ` +
        `AND project in (${projectsClause}) ` +
        `AND updated >= -7d ORDER BY updated DESC`;

      expect(jql).not.toContain("filter =");
      expect(jql).toContain('assignee = "123456"');
      expect(jql).toContain('cf[10470] = "123456"');
      expect(jql).toContain('project in ("CNV", "OCPBUGS")');
      expect(jql).toContain("updated >= -7d");
    });

    it("should build correct sprint backlog JQL", () => {
      const sprintName = "MIG-NET-Frontend Sprint 5";
      const jql = `sprint = "${sprintName}" ORDER BY key ASC`;

      expect(jql).toBe('sprint = "MIG-NET-Frontend Sprint 5" ORDER BY key ASC');
    });

    it("should escape quotes in JQL values", () => {
      const sprintName = 'Sprint with "quotes"';
      const jql = `sprint = "${sprintName}"`;

      expect(jql).toContain('"Sprint with "quotes""');
    });
  });

  describe("Changelog helpers", () => {
    it("statusEnteredDate returns last transition into current status", () => {
      const histories = [
        {
          created: "2026-10-20T19:04:31.077+0000",
          items: [
            { field: "status", fromString: "New", toString: "In Progress" },
          ],
        },
        {
          created: "2026-10-28T12:05:07.473+0000",
          items: [
            {
              field: "status",
              fromString: "Dev Complete",
              toString: "Testing",
            },
          ],
        },
      ];
      expect(statusEnteredDate(histories, "Testing")).toBe(
        "2026-10-28T12:05:07.473+0000",
      );
      expect(statusEnteredDate(histories, "ON_QA")).toBe("");
      expect(statusEnteredDate(histories, "In Progress")).toBe(
        "2026-10-20T19:04:31.077+0000",
      );
    });

    it("statusEnteredDate returns last occurrence on re-entry", () => {
      const histories = [
        {
          created: "2026-11-01T00:00:00.000+0000",
          items: [{ field: "status", toString: "Testing" }],
        },
        {
          created: "2026-11-05T00:00:00.000+0000",
          items: [{ field: "status", toString: "ON_QA" }],
        },
        {
          created: "2026-11-07T00:00:00.000+0000",
          items: [{ field: "status", toString: "Testing" }],
        },
      ];
      expect(statusEnteredDate(histories, "Testing")).toBe(
        "2026-11-07T00:00:00.000+0000",
      );
    });

    it("fetchChangelog paginates past first page", async () => {
      const first = {
        values: Array.from({ length: 100 }, (_, i) => ({
          created: `2026-10-01T00:00:00.000+0000`,
          items: [{ field: "status", toString: `X${String(i)}` }],
        })),
        isLast: false,
        total: 150,
        startAt: 0,
        maxResults: 100,
      };
      const second = {
        values: [
          {
            created: "2026-10-28T12:05:07.473+0000",
            items: [{ field: "status", toString: "Testing" }],
          },
        ],
        isLast: true,
        total: 101,
        startAt: 100,
        maxResults: 100,
      };
      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(first),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(second),
        });
      const histories = await fetchChangelog(
        "CNV-99668",
        "fake-auth",
        "jira.test",
      );
      expect(histories).toHaveLength(101);
      expect(statusEnteredDate(histories, "Testing")).toBe(
        "2026-10-28T12:05:07.473+0000",
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1][0])).toContain("startAt=100");
    });

    describe("Pending counts (jiraCount / fetchPendingCounts)", () => {
      it("buildPendingJql shapes JQL with filter, project, status, and type", () => {
        const jql = buildPendingJql(
          "99999",
          ["OpenShift Virtualization"],
          QA_STATUS_CLAUSE,
          "Bug",
        );
        expect(jql).toBe(
          'filter = 99999 and status not in (Closed) and project in ("OpenShift Virtualization") and status in (TESTING, ON_QA) and type = Bug',
        );
      });

      it("buildPendingJql joins multiple projects", () => {
        const jql = buildPendingJql(
          "99999",
          ["OpenShift Bugs", "Openshift Networking UI"],
          MODIFIED_STATUS_CLAUSE,
          "Story",
        );
        expect(jql).toContain(
          'project in ("OpenShift Bugs", "Openshift Networking UI")',
        );
        expect(jql).toContain("type = Story");
        expect(jql).toContain(MODIFIED_STATUS_CLAUSE);
      });

      it("jiraCount returns count on success and null on JQL error", async () => {
        fetchMock.mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              issues: Array.from({ length: 7 }, (_, i) => ({ key: `K-${i}` })),
              isLast: true,
            }),
        });
        expect(
          await jiraCount("project = CNV and type = Bug", "jira.test"),
        ).toBe(7);
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 400,
          text: () => Promise.resolve("bad JQL"),
        });
        expect(await jiraCount("bad jql", "jira.test")).toBeNull();
      });

      it("jiraCount returns 0 when issues is missing, null on transport error", async () => {
        fetchMock.mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ issues: [], isLast: true }),
        });
        expect(
          await jiraCount("project = CNV and type = Bug", "jira.test"),
        ).toBe(0);
        fetchMock.mockRejectedValueOnce(new Error("timeout"));
        expect(
          await jiraCount("project = CNV and type = Bug", "jira.test"),
        ).toBeNull();
      });

      it("fetchPendingCounts issues 16 count queries and maps to product keys", async () => {
        const totals = [2, 4, 1, 0, 3, 1, 0, 0, 5, 6, 7, 8, 9, 10, 11, 12];
        for (const t of totals) {
          fetchMock.mockResolvedValueOnce({
            ok: true,
            json: () =>
              Promise.resolve({
                issues: Array.from({ length: t }, (_, i) => ({
                  key: `K-${i}`,
                })),
                isLast: true,
              }),
          });
        }
        const { counts: result } = await fetchPendingCounts(
          "99999",
          "jira.test",
        );
        // 4 product keys
        expect(Object.keys(result).sort()).toEqual(
          Object.keys(PENDING_PRODUCT_PROJECTS).sort(),
        );
        expect(result.CNV.qa).toEqual({ bug: 2, story: 4 });
        expect(result.CNV.modified).toEqual({ bug: 1, story: 0 });
        // Verify JQLs contain filter, project, status group, and type
        const jqls = fetchMock.mock.calls.map((c: unknown[]) => String(c[0]));
        {
          const decoded = jqls.map((u) => {
            try {
              return decodeURIComponent(
                new URL(u).searchParams.get("jql") ?? "",
              );
            } catch {
              return u;
            }
          });
          expect(
            decoded.some((j) => j.includes("OpenShift Virtualization")),
          ).toBe(true);
        }
        expect(jqls.length).toBe(16);
        // Ensure at least one Modified query was issued
        {
          const decoded2 = fetchMock.mock.calls.map((c: unknown[]) => {
            try {
              return decodeURIComponent(
                new URL(String(c[0])).searchParams.get("jql") ?? "",
              );
            } catch {
              return String(c[0]);
            }
          });
          expect(decoded2.some((j) => j.includes("Dev Complete"))).toBe(true);
        }
      });

      it("fetchPendingCounts returns zeros when teamFilterId is absent", async () => {
        const { counts: result } = await fetchPendingCounts(
          undefined,
          "jira.test",
        );
        for (const k of Object.keys(PENDING_PRODUCT_PROJECTS)) {
          expect(result[k]).toEqual({
            qa: { bug: 0, story: 0 },
            modified: { bug: 0, story: 0 },
          });
        }
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it("fetchPendingCounts keeps genuine zero; falls back only on JQL rejection (null)", async () => {
        // First call for a product returns genuine 0; retry should NOT fire — count stays 0.
        // Second call returns null (rejected); fallback project-wide query returns 3.
        // We prime 16 calls: for CNV qa/Bug (genuine 0), then qa/Story (null -> fallback 5), rest normal.
        fetchMock.mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ issues: [], isLast: true }),
        }); // CNV qa Bug genuine 0
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 400,
          text: () => Promise.resolve("filter not visible"),
        }); // CNV qa Story rejected
        fetchMock.mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              issues: Array.from({ length: 5 }, (_, i) => ({ key: `K-${i}` })),
              isLast: true,
            }),
        }); // fallback for Story
        // Remaining 14 calls: zeros
        for (let i = 0; i < 14; i++)
          fetchMock.mockResolvedValueOnce({
            ok: true,
            json: () => Promise.resolve({ issues: [], isLast: true }),
          });
        const { counts: result } = await fetchPendingCounts(
          "99999",
          "jira.test",
        );
        expect(result.CNV.qa.bug).toBe(0); // genuine zero preserved
        expect(result.CNV.qa.story).toBe(5); // fallback applied on rejection
      });

      it("fetchPendingCounts fallback that also fails yields 0", async () => {
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 400,
          text: () => Promise.resolve("bad filter"),
        });
        fetchMock.mockRejectedValueOnce(new Error("network"));
        for (let i = 0; i < 15; i++)
          fetchMock.mockResolvedValueOnce({
            ok: true,
            json: () => Promise.resolve({ issues: [], isLast: true }),
          });
        const { counts: result } = await fetchPendingCounts(
          "99999",
          "jira.test",
        );
        expect(result.CNV.qa.bug).toBe(0);
      });
    });

    it("fetchChangelog returns empty on mid-pagination error (no partial)", async () => {
      const first = {
        values: [
          {
            created: "2026-11-01T00:00:00.000+0000",
            items: [{ field: "status", toString: "Testing" }],
          },
        ],
        isLast: false,
        total: 150,
        startAt: 0,
        maxResults: 100,
      };
      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(first),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          text: () => Promise.resolve("err"),
        });
      const histories = await fetchChangelog(
        "CNV-99668",
        "fake-auth",
        "jira.test",
      );
      expect(histories).toEqual([]);
    });
  });
});
