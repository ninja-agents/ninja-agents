#!/usr/bin/env npx tsx
/**
 * Fetch weekly team data from GitHub, GitLab, and Jira APIs.
 * TypeScript port of fetch-data.py — same logic, same CSV output.
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { parseHierarchyIssue, type HierarchyNode } from "./jira-hierarchy.js";
import {
  createGithubRequest,
  isExternalContributor,
  WAITING_STATUSES,
} from "./collector-helpers.js";

const SCRIPT_DIR = import.meta.dirname;
const DATA_DIR = resolve(SCRIPT_DIR, "..", "data");
const CACHE_DIR = resolve(DATA_DIR, "cache");
const CONFIG_PATH = resolve(DATA_DIR, "team-config.json");

const now = new Date();
const TODAY = now.toISOString().slice(0, 10);
const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
const SEVEN_DAYS_AGO = sevenDaysAgo.toISOString().slice(0, 10);
const SEVEN_DAYS_AGO_ISO = `${SEVEN_DAYS_AGO}T00:00:00Z`;

// --- Types ---

interface Engineer {
  name: string;
  github: string;
  gitlab?: string;
  jira_account_id: string;
}

interface TeamConfig {
  sprint_name_pattern: string;
  jira: {
    cloud_id: string;
    team_filter_id?: string;
    base_url?: string;
    projects: string[];
  };
  gitlab?: {
    api_url?: string;
  };
  external_contributions?: { repos: string[] };
  products: Array<{ key: string; jira_prefixes: string[] }>;
  engineers: Engineer[];
}

export interface PendingTypeCounts {
  bug: number;
  story: number;
}

export interface PendingProductCounts {
  qa: PendingTypeCounts;
  modified: PendingTypeCounts;
}

export type PendingCounts = Record<string, PendingProductCounts>;

export const PENDING_PRODUCT_PROJECTS: Record<string, string[]> = {
  CNV: ["OpenShift Virtualization"],
  MTA: ["Migration Toolkit for Applications"],
  MTV: ["Migration Toolkit for Virtualization"],
  "Networking Console Plugins": ["OpenShift Bugs", "Openshift Networking UI"],
};

export const QA_STATUS_CLAUSE = "(TESTING, ON_QA)";
export const MODIFIED_STATUS_CLAUSE = '("Dev Complete", MODIFIED)';

interface GitHubPr {
  engineer: string;
  number: number;
  title: string;
  repo: string;
  state: string;
  created_at: string;
  merged_at: string;
  updated_at: string;
  html_url: string;
  issue_refs: string;
  external: boolean;
}

interface JiraTicket {
  key: string;
  summary: string;
  status: string;
  resolution: string;
  resolutiondate: string;
  statuscategorychangedate: string;
  status_entered_date: string;
  issuetype: string;
  priority: string;
  assignee_id: string;
  assignee_name: string;
  qa_contact_id: string;
  qa_contact_name: string;
  sprint_name: string;
  resolved_by: string;
  affected_versions: string;
  fix_versions: string;
  components: string;
  issuelinks: JiraIssueLink[];
  // Dual-tracking: SFDC cases via issue entity properties (+ legacy customfield_11283 helper)
  sfdcCases: string[];
  customerField11283: string[];
}

interface JiraIssueLink {
  type?: { name?: string; inward?: string };
  outwardIssue?: {
    key?: string;
    fields?: {
      summary?: string;
      status?: { statusCategory?: { key?: string } };
    };
  };
  inwardIssue?: {
    key?: string;
    fields?: {
      summary?: string;
      status?: { statusCategory?: { key?: string } };
    };
  };
}

interface CustomerCase {
  ticket_key: string;
  case_id: string;
  case_url: string;
  customer_name: string;
}

interface CloneLink {
  parent_key: string;
  clone_key: string;
  clone_status_category: string;
  clone_fix_versions: string;
}

interface GitLabMr {
  engineer: string;
  iid: number;
  title: string;
  project_path: string;
  state: string;
  created_at: string;
  merged_at: string;
  updated_at: string;
  web_url: string;
}

// --- Load config (lazy: tests import pure helpers without real data files) ---

let _config: TeamConfig | undefined;
let _sprintPattern: RegExp | undefined;
function getConfig(): TeamConfig {
  if (!_config) {
    _config = JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) as TeamConfig;
  }
  return _config;
}
function getSprintPattern(): RegExp {
  if (!_sprintPattern) {
    _sprintPattern = new RegExp(getConfig().sprint_name_pattern);
  }
  return _sprintPattern;
}

// --- Auth ---

const GITHUB_PAT = process.env.GITHUB_PAT ?? "";
const GITLAB_PAT = process.env.GITLAB_PAT ?? "";
const JIRA_API_TOKEN = process.env.JIRA_API_TOKEN ?? "";
const JIRA_EMAIL = process.env.JIRA_EMAIL ?? "";

// --- HTTP helpers ---

const githubRequest = createGithubRequest(GITHUB_PAT);

async function gitlabRequest(url: string): Promise<unknown[]> {
  try {
    const res = await fetch(url, {
      headers: { "PRIVATE-TOKEN": GITLAB_PAT },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 100);
      console.error(`  GitLab error ${res.status}: ${body}`);
      return [];
    }
    return (await res.json()) as unknown[];
  } catch (e) {
    console.error(`  GitLab connection error: ${String(e)}`);
    return [];
  }
}

interface JiraSearchResult {
  issues?: Array<{
    key: string;
    fields?: Record<string, unknown>;
  }>;
}

async function jiraRequest(
  jql: string,
  fields: string[],
): Promise<JiraSearchResult> {
  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString(
    "base64",
  );
  const base = `https://${getConfig().jira.cloud_id}/rest/api/3/search/jql`;
  const params = new URLSearchParams({
    jql,
    maxResults: "100",
    fields: fields.join(","),
  });
  const url = `${base}?${params}`;
  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: "application/json",
        "Accept-Language": "en-US",
      },
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200);
      console.error(`  Jira error ${res.status}: ${body}`);
      return { issues: [] };
    }
    return (await res.json()) as JiraSearchResult;
  } catch (e) {
    console.error(`  Jira error: ${String(e)}`);
    return { issues: [] };
  }
}

async function jiraGetIssue(
  key: string,
  expand: string,
  fields: string[],
): Promise<Record<string, unknown>> {
  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString(
    "base64",
  );
  const base = `https://${getConfig().jira.cloud_id}/rest/api/3/issue/${key}`;
  const params = new URLSearchParams({
    expand,
    fields: fields.join(","),
  });
  const url = `${base}?${params}`;
  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: "application/json",
        "Accept-Language": "en-US",
      },
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200);
      console.error(`  Jira issue error ${res.status} for ${key}: ${body}`);
      return {};
    }
    return (await res.json()) as Record<string, unknown>;
  } catch (e) {
    console.error(`  Jira issue error for ${key}: ${String(e)}`);
    return {};
  }
}
/**
 * Count Jira issues for a JQL by paginating search/jql.
 * The enhanced endpoint has no `total`; we count issues across pages.
 * Returns null only on transport/HTTP error for the first page.
 */
export async function jiraCount(
  jql: string,
  jiraHost: string,
): Promise<number | null> {
  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString(
    "base64",
  );
  const base = `https://${jiraHost}/rest/api/3/search/jql`;
  let nextPageToken: string | undefined;
  let count = 0;
  for (let page = 0; page < 50; page++) {
    const params = new URLSearchParams({
      jql,
      maxResults: "100",
      fields: "key",
    });
    if (nextPageToken) params.set("nextPageToken", nextPageToken);
    const url = `${base}?${params}`;
    try {
      const res = await fetch(url, {
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: "application/json",
          "Accept-Language": "en-US",
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        const body = (await res.text()).slice(0, 300);
        console.warn(`  WARN: jiraCount JQL error ${res.status}: ${body}`);
        return page === 0 ? null : count;
      }
      const data = (await res.json()) as {
        issues?: unknown[];
        nextPageToken?: string;
        isLast?: boolean;
      };
      count += data.issues?.length ?? 0;
      if (data.isLast) break;
      nextPageToken = data.nextPageToken;
      if (!nextPageToken) break;
    } catch (e) {
      console.warn(`  WARN: jiraCount transport error: ${String(e)}`);
      return page === 0 ? null : count;
    }
  }
  return count;
}

export function buildPendingJql(
  teamFilterId: string,
  projectNames: string[],
  statusClause: string,
  issuetype: "Bug" | "Story",
): string {
  const projectClause = projectNames.map((p) => `"${p}"`).join(", ");
  return (
    `filter = ${teamFilterId} and status not in (Closed) ` +
    `and project in (${projectClause}) ` +
    `and status in ${statusClause} ` +
    `and type = ${issuetype}`
  );
}

function buildPendingJqlWithoutFilter(
  projectNames: string[],
  statusClause: string,
  issuetype: "Bug" | "Story",
): string {
  const projectClause = projectNames.map((p) => `"${p}"`).join(", ");
  return (
    `project in (${projectClause}) and status not in (Closed) ` +
    `and status in ${statusClause} ` +
    `and type = ${issuetype}`
  );
}

export async function fetchPendingCounts(
  teamFilterId: string | undefined,
  jiraHost: string,
): Promise<{ counts: PendingCounts; filterFallback: boolean }> {
  const result: PendingCounts = {};
  for (const key of Object.keys(PENDING_PRODUCT_PROJECTS)) {
    result[key] = { qa: { bug: 0, story: 0 }, modified: { bug: 0, story: 0 } };
  }
  if (!teamFilterId) {
    console.warn("  WARN: no jira.team_filter_id — skipping pending-counts");
    return { counts: result, filterFallback: true };
  }
  console.log(`\n=== Fetching Pending Counts (filter ${teamFilterId}) ===`);
  // Awaiting verification is always team-scoped via filter = <id>. No
  // wholesale probe/fallback: each query is filter-scoped; a single JQL
  // rejection (null) retries once project-wide for that count only.
  for (const [productKey, projects] of Object.entries(
    PENDING_PRODUCT_PROJECTS,
  )) {
    const queries: Array<{
      group: "qa" | "modified";
      issuetype: "Bug" | "Story";
      jql: string;
    }> = [
      {
        group: "qa",
        issuetype: "Bug",
        jql: buildPendingJql(teamFilterId, projects, QA_STATUS_CLAUSE, "Bug"),
      },
      {
        group: "qa",
        issuetype: "Story",
        jql: buildPendingJql(teamFilterId, projects, QA_STATUS_CLAUSE, "Story"),
      },
      {
        group: "modified",
        issuetype: "Bug",
        jql: buildPendingJql(
          teamFilterId,
          projects,
          MODIFIED_STATUS_CLAUSE,
          "Bug",
        ),
      },
      {
        group: "modified",
        issuetype: "Story",
        jql: buildPendingJql(
          teamFilterId,
          projects,
          MODIFIED_STATUS_CLAUSE,
          "Story",
        ),
      },
    ];
    for (const q of queries) {
      let count: number | null = await jiraCount(q.jql, jiraHost);
      // Only fallback when jiraCount signaled rejection (null); genuine 0 stays 0.
      if (count === null) {
        const fallbackClause =
          q.group === "qa" ? QA_STATUS_CLAUSE : MODIFIED_STATUS_CLAUSE;
        const retryJql = buildPendingJqlWithoutFilter(
          projects,
          fallbackClause,
          q.issuetype,
        );
        const retryCount = await jiraCount(retryJql, jiraHost);
        if (retryCount !== null) {
          console.warn(
            `  WARN: filter ${teamFilterId} rejected for ${productKey}/${q.group}/${q.issuetype}; using fallback count: ${retryCount}`,
          );
          count = retryCount;
        } else {
          count = 0;
        }
      }
      const field = q.issuetype === "Bug" ? "bug" : "story";
      result[productKey][q.group][field] = count;
    }
    console.log(
      `  ${productKey}: QA bug=${result[productKey].qa.bug} story=${result[productKey].qa.story} | Modified bug=${result[productKey].modified.bug} story=${result[productKey].modified.story}`,
    );
  }
  return { counts: result, filterFallback: false };
}

interface ChangelogHistory {
  created?: string;
  author?: { displayName?: string; accountId?: string };
  items?: Array<{
    field?: string;
    fromString?: string;
    toString?: string;
  }>;
}

export async function fetchChangelog(
  key: string,
  auth: string,
  jiraHost: string,
): Promise<ChangelogHistory[]> {
  const base = `https://${jiraHost}/rest/api/3/issue/${key}/changelog`;
  const histories: ChangelogHistory[] = [];
  let startAt = 0;
  let sawError = false;
  while (true) {
    const url = `${base}?startAt=${startAt}&maxResults=100`;
    try {
      const res = await fetch(url, {
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: "application/json",
          "Accept-Language": "en-US",
        },
      });
      if (!res.ok) {
        const body = (await res.text()).slice(0, 200);
        console.error(`  Changelog error ${res.status} for ${key}: ${body}`);
        sawError = true;
        break;
      }
      const data = (await res.json()) as {
        values?: ChangelogHistory[];
        isLast?: boolean;
        total?: number;
        startAt?: number;
        maxResults?: number;
      };
      const values = data.values ?? [];
      histories.push(...values);
      const total = data.total ?? 0;
      if (
        data.isLast === true ||
        startAt + values.length >= total ||
        values.length === 0
      )
        break;
      startAt += values.length;
    } catch (e) {
      console.error(`  Changelog fetch error for ${key}: ${String(e)}`);
      sawError = true;
      break;
    }
  }
  if (sawError) return [];
  return histories;
}

export function statusEnteredDate(
  histories: ChangelogHistory[],
  currentStatus: string,
): string {
  let lastMatch: string | undefined;
  for (const h of histories) {
    for (const item of h.items ?? []) {
      if (item.field === "status" && item.toString === currentStatus) {
        lastMatch = h.created;
      }
    }
  }
  return lastMatch ?? "";
}

function extractResolvedBy(
  changelog: { histories?: ChangelogHistory[] } | undefined,
): string {
  if (!changelog?.histories) return "";
  const doneStatuses = new Set(["done", "closed"]);
  for (let i = changelog.histories.length - 1; i >= 0; i--) {
    const history = changelog.histories[i];
    for (const item of history.items ?? []) {
      if (
        item.field === "status" &&
        item.toString &&
        doneStatuses.has(item.toString.toLowerCase())
      ) {
        return history.author?.displayName ?? "";
      }
    }
  }
  return "";
}

// --- CSV helpers ---

function str(value: unknown): string {
  if (value == null) return "";
  return `${value as string | number}`;
}

function csvEscape(value: string): string {
  value = value.replace(/"/g, '""');
  if (value.includes(",") || value.includes('"')) {
    return `"${value}"`;
  }
  return value;
}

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

interface SprintObject {
  state?: string;
  name?: string;
}

function extractSprintName(sprintField: unknown): string {
  if (!Array.isArray(sprintField)) return "";
  const sprints = sprintField as SprintObject[];

  for (const s of sprints) {
    if (s.state === "active" && s.name && getSprintPattern().test(s.name)) {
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

export function isCipoeKey(s: string): boolean {
  return s.startsWith("CIPOE-") || /^CIPOE-\d+$/.test(s);
}

export function extractSfdcCases(raw: unknown): string[] {
  if (raw == null) return [];
  if (typeof raw === "string") {
    return raw
      .split(/[,\s;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const e of raw as unknown[]) {
      if (typeof e === "string") {
        const t = e.trim();
        if (t) out.push(t);
      } else if (e && typeof e === "object") {
        const o = e as Record<string, unknown>;
        const v = (o.caseId ??
          o.case_id ??
          o.value ??
          o.displayName ??
          o.name ??
          o.key ??
          "") as unknown;
        if (typeof v === "string" && v.trim()) out.push(v.trim());
      }
    }
    return out;
  }
  if (typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    if ("value" in o) return extractSfdcCases(o.value);
  }
  return [];
}

export function extractCustomerNamesFromField11283(raw: unknown): string[] {
  if (raw == null) return [];
  if (typeof raw === "string") {
    return raw
      .split(/[,;]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const e of raw as unknown[]) {
      if (typeof e === "string") {
        const t = e.trim();
        if (t) out.push(t);
      } else if (e && typeof e === "object") {
        const o = e as Record<string, unknown>;
        const v = (o.displayName ??
          o.name ??
          o.value ??
          o.summary ??
          o.key ??
          "") as unknown;
        if (typeof v === "string" && v.trim()) out.push(v.trim());
      }
    }
    return out;
  }
  if (typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    if ("value" in o) {
      const v = o.value;
      if (typeof v === "string" && v.trim()) return [v.trim()];
      if (Array.isArray(v)) return extractCustomerNamesFromField11283(v);
    }
    const maybeNames: string[] = [];
    for (const k of [
      "affectedAccounts",
      "interestedAccounts",
      "accounts",
      "customers",
      "names",
    ]) {
      if (k in o) maybeNames.push(...extractCustomerNamesFromField11283(o[k]));
    }
    if (maybeNames.length) return maybeNames;
  }
  return [];
}

export function buildCustomerCases(
  jiraTickets: Map<string, JiraTicket>,
  jiraBase: string,
): CustomerCase[] {
  const customerCases: CustomerCase[] = [];
  for (const [key, ticket] of jiraTickets) {
    const seen = new Set<string>();
    const pushUnique = (entry: CustomerCase): void => {
      const dedupKey = (entry.case_id || entry.customer_name)
        .toLowerCase()
        .trim();
      if (!dedupKey || seen.has(dedupKey)) return;
      seen.add(dedupKey);
      customerCases.push(entry);
    };
    for (const link of ticket.issuelinks) {
      if (link.type?.name !== "Account") continue;
      const outward = link.outwardIssue;
      if (!outward) continue;
      const accountKey = outward.key ?? "";
      if (!accountKey.startsWith("CIPOE-")) continue;
      const customerName = outward.fields?.summary ?? "";
      pushUnique({
        ticket_key: key,
        case_id: accountKey,
        case_url: `https://${jiraBase}/browse/${accountKey}`,
        customer_name: customerName,
      });
    }
    for (const name of ticket.customerField11283 ?? []) {
      const n = name.trim();
      if (!n) continue;
      const isKey = isCipoeKey(n);
      pushUnique({
        ticket_key: key,
        case_id: n,
        case_url: isKey ? `https://${jiraBase}/browse/${n}` : "",
        customer_name: isKey ? "" : n,
      });
    }
    for (const sfdcId of ticket.sfdcCases ?? []) {
      const sid = sfdcId.trim();
      if (!sid) continue;
      pushUnique({
        ticket_key: key,
        case_id: sid,
        case_url: "",
        customer_name: "",
      });
    }
  }
  return customerCases;
}

function parseJiraIssue(
  issue: { key: string; fields?: Record<string, unknown> },
  fallbackSprint?: string,
): JiraTicket {
  const f = issue.fields ?? {};
  const assignee = (f.assignee ?? {}) as Record<string, unknown>;
  const qaContact = (f.customfield_10470 ?? {}) as Record<string, unknown>;
  const sprintName = extractSprintName(f.customfield_10020);

  const versionsArr = Array.isArray(f.versions)
    ? (f.versions as Array<Record<string, unknown>>)
        .map((v) => str(v.name))
        .filter(Boolean)
    : [];
  const fixVersionsArr = Array.isArray(f.fixVersions)
    ? (f.fixVersions as Array<Record<string, unknown>>)
        .map((v) => str(v.name))
        .filter(Boolean)
    : [];
  const componentsArr = Array.isArray(f.components)
    ? (f.components as Array<Record<string, unknown>>)
        .map((c) => str(c.name))
        .filter(Boolean)
    : [];
  return {
    key: issue.key,
    summary: str(f.summary),
    status: str((f.status as Record<string, unknown> | null)?.name),
    resolution: str((f.resolution as Record<string, unknown> | null)?.name),
    resolutiondate: str(f.resolutiondate),
    statuscategorychangedate: str(f.statuscategorychangedate),
    status_entered_date: "",
    issuetype: str((f.issuetype as Record<string, unknown> | null)?.name),
    priority: str((f.priority as Record<string, unknown> | null)?.name),
    assignee_id: str(assignee?.accountId),
    assignee_name: str(assignee?.displayName),
    qa_contact_id: str(qaContact?.accountId),
    qa_contact_name: str(qaContact?.displayName),
    sprint_name: sprintName || fallbackSprint || "",
    resolved_by: "",
    affected_versions: versionsArr.join("|"),
    fix_versions: fixVersionsArr.join("|"),
    components: componentsArr.join("|"),
    issuelinks: (f.issuelinks ?? []) as JiraIssueLink[],
    sfdcCases: [],
    customerField11283: extractCustomerNamesFromField11283(f.customfield_11283),
  };
}

// --- Main ---

async function main(): Promise<void> {
  if (!JIRA_API_TOKEN || !JIRA_EMAIL) {
    console.error(
      "JIRA_API_TOKEN and JIRA_EMAIL environment variables are required.",
    );
    console.error(
      "Get a token from: https://id.atlassian.com/manage-profile/security/api-tokens",
    );
    process.exit(1);
  }

  mkdirSync(CACHE_DIR, { recursive: true });

  // --- GITHUB ---

  console.log("=== Fetching GitHub PRs ===");
  const githubPrs: GitHubPr[] = [];
  const seenPrKeys = new Set<string>();

  for (const eng of getConfig().engineers) {
    console.log(`  ${eng.name} (${eng.github})...`);

    const mergedQuery = `author:${eng.github} is:pr is:merged merged:${SEVEN_DAYS_AGO}..${TODAY}`;
    const mergedData = await githubRequest(
      `https://api.github.com/search/issues?q=${encodeURIComponent(mergedQuery)}&per_page=100`,
    );
    const mergedItems = (mergedData.items ?? []) as Array<
      Record<string, unknown>
    >;
    for (const pr of mergedItems) {
      const repoUrl = str(pr.repository_url);
      const prNumber = Number(pr.number);
      const key = `${repoUrl}:${prNumber}`;
      const repoParts = repoUrl.split("/");
      const repo =
        repoParts.length >= 2
          ? `${repoParts[repoParts.length - 2]}/${repoParts[repoParts.length - 1]}`
          : "";
      const pullRequest = pr.pull_request as
        | Record<string, unknown>
        | undefined;
      const mergedAt = pullRequest?.merged_at ? str(pullRequest.merged_at) : "";

      githubPrs.push({
        engineer: eng.name,
        number: prNumber,
        title: str(pr.title),
        repo,
        state: "merged",
        created_at: str(pr.created_at),
        merged_at: mergedAt,
        updated_at: str(pr.updated_at),
        html_url: str(pr.html_url),
        issue_refs: extractIssueRefs(pr.body as string | undefined),
        external: false,
      });
      seenPrKeys.add(key);
    }

    const openQuery = `author:${eng.github} is:open is:pr`;
    const openData = await githubRequest(
      `https://api.github.com/search/issues?q=${encodeURIComponent(openQuery)}&per_page=100`,
    );
    const openItems = (openData.items ?? []) as Array<Record<string, unknown>>;
    for (const pr of openItems) {
      const repoUrl = str(pr.repository_url);
      const prNumber = Number(pr.number);
      const key = `${repoUrl}:${prNumber}`;
      if (seenPrKeys.has(key)) continue;
      const repoParts = repoUrl.split("/");
      const repo =
        repoParts.length >= 2
          ? `${repoParts[repoParts.length - 2]}/${repoParts[repoParts.length - 1]}`
          : "";

      githubPrs.push({
        engineer: eng.name,
        number: prNumber,
        title: str(pr.title),
        repo,
        state: "open",
        created_at: str(pr.created_at),
        merged_at: "",
        updated_at: str(pr.updated_at),
        html_url: str(pr.html_url),
        issue_refs: extractIssueRefs(pr.body as string | undefined),
        external: false,
      });
      seenPrKeys.add(key);
    }
  }

  const externalRepos = getConfig().external_contributions?.repos ?? [];
  const teamLogins = new Set(
    getConfig().engineers.map((e) => e.github.toLowerCase()),
  );
  let externalCount = 0;
  for (const repo of externalRepos) {
    const query = `repo:${repo} is:pr is:merged merged:${SEVEN_DAYS_AGO}..${TODAY}`;
    let data: Record<string, unknown>;
    try {
      data = await githubRequest(
        `https://api.github.com/search/issues?q=${encodeURIComponent(query)}&per_page=100`,
      );
    } catch (e: unknown) {
      console.warn(
        `  WARN: outside contributions for ${repo} unavailable: ${String(e)}`,
      );
      continue;
    }
    const items = (data.items ?? []) as Array<Record<string, unknown>>;
    const totalCount = Number(data.total_count ?? items.length);
    if (totalCount > items.length) {
      console.warn(
        `  WARN: outside contributions for ${repo} truncated (${items.length}/${totalCount})`,
      );
    }
    for (const pr of items) {
      const login = str(
        (pr.user as Record<string, unknown> | undefined)?.login,
      );
      if (!isExternalContributor(login, teamLogins)) continue;
      const repoUrl = str(pr.repository_url);
      const prNumber = Number(pr.number);
      const key = `${repoUrl}:${prNumber}`;
      if (seenPrKeys.has(key)) continue;
      const repoParts = repoUrl.split("/");
      const prRepo =
        repoParts.length >= 2
          ? `${repoParts[repoParts.length - 2]}/${repoParts[repoParts.length - 1]}`
          : "";
      const pullRequest = pr.pull_request as
        | Record<string, unknown>
        | undefined;
      githubPrs.push({
        engineer: login,
        number: prNumber,
        title: str(pr.title),
        repo: prRepo,
        state: "merged",
        created_at: str(pr.created_at),
        merged_at: pullRequest?.merged_at ? str(pullRequest.merged_at) : "",
        updated_at: str(pr.updated_at),
        html_url: str(pr.html_url),
        issue_refs: extractIssueRefs(pr.body as string | undefined),
        external: true,
      });
      seenPrKeys.add(key);
      externalCount++;
    }
  }
  console.log(`  External contributions: ${externalCount}`);

  console.log(`  Total GitHub PRs: ${githubPrs.length}`);

  const githubCsvLines = [
    "engineer,number,title,repo,state,created_at,merged_at,updated_at,html_url,issue_refs,external",
  ];
  for (const pr of githubPrs) {
    githubCsvLines.push(
      `${csvEscape(pr.engineer)},${pr.number},${csvEscape(pr.title)},` +
        `${pr.repo},${pr.state},${pr.created_at},${pr.merged_at},` +
        `${pr.updated_at},${pr.html_url},${pr.issue_refs},` +
        `${pr.external ? 1 : 0}`,
    );
  }
  writeFileSync(
    resolve(CACHE_DIR, "github-prs.csv"),
    githubCsvLines.join("\n") + "\n",
  );

  // --- JIRA ---

  console.log("\n=== Fetching Jira Tickets ===");
  const jiraTickets = new Map<string, JiraTicket>();
  const hierarchyNodes = new Map<string, HierarchyNode>();
  let activeSprintName = "";

  function rememberHierarchy(issue: unknown): void {
    const parsed = parseHierarchyIssue(issue);
    if (!parsed) return;
    hierarchyNodes.set(parsed.node.key, parsed.node);
    if (parsed.parent && !hierarchyNodes.has(parsed.parent.key)) {
      hierarchyNodes.set(parsed.parent.key, parsed.parent);
    }
  }

  const projectsClause = getConfig()
    .jira.projects.map((p) => `"${p}"`)
    .join(", ");
  const jiraFields = [
    "summary",
    "status",
    "assignee",
    "resolution",
    "resolutiondate",
    "statuscategorychangedate",
    "issuetype",
    "priority",
    "updated",
    "created",
    "customfield_10470",
    "customfield_10020",
    // Plan: customfield_11283 (Interested_Parties counts today; harvest names if shape changes) — SFDC cases come from entity properties
    "customfield_11283",
    "issuelinks",
    "versions",
    "fixVersions",
    "components",
    "parent",
  ];

  for (const eng of getConfig().engineers) {
    console.log(`  ${eng.name} (${eng.jira_account_id.slice(0, 20)}...)...`);

    const jql =
      `(assignee = "${eng.jira_account_id}" OR cf[10470] = "${eng.jira_account_id}") ` +
      `AND project in (${projectsClause}) ` +
      `AND updated >= -7d ORDER BY updated DESC`;
    const data = await jiraRequest(jql, jiraFields);
    const issues = data.issues ?? [];
    console.log(`    Found ${issues.length} tickets`);

    for (const issue of issues) {
      if (jiraTickets.has(issue.key)) continue;
      rememberHierarchy(issue);
      const ticket = parseJiraIssue(issue);
      if (
        ticket.sprint_name &&
        getSprintPattern().test(ticket.sprint_name) &&
        !activeSprintName
      ) {
        activeSprintName = ticket.sprint_name;
      }
      jiraTickets.set(issue.key, ticket);
    }
  }

  console.log(`  Total unique Jira tickets: ${jiraTickets.size}`);
  console.log(`  Active sprint: ${activeSprintName || "not found"}`);

  if (activeSprintName) {
    console.log(`\n=== Fetching Sprint Backlog: ${activeSprintName} ===`);
    const jql = `sprint = "${activeSprintName}" ORDER BY key ASC`;
    const data = await jiraRequest(jql, jiraFields);
    const sprintIssues = data.issues ?? [];
    console.log(`  Sprint backlog: ${sprintIssues.length} tickets`);

    let added = 0;
    for (const issue of sprintIssues) {
      if (jiraTickets.has(issue.key)) continue;
      rememberHierarchy(issue);
      jiraTickets.set(issue.key, parseJiraIssue(issue, activeSprintName));
      added++;
    }
    console.log(`  Added ${added} new tickets from sprint backlog`);
  }
  console.log(`  Final Jira ticket count: ${jiraTickets.size}`);

  const waitingKeys = [...jiraTickets.entries()]
    .filter(([, t]) => WAITING_STATUSES[t.status])
    .map(([k]) => k);

  if (waitingKeys.length > 0) {
    const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString(
      "base64",
    );
    console.log(
      `\n=== Fetching Changelogs for ${waitingKeys.length} Waiting-Status Tickets ===`,
    );
    for (const key of waitingKeys) {
      const ticket = jiraTickets.get(key);
      if (!ticket) continue;
      const histories = await fetchChangelog(
        key,
        auth,
        getConfig().jira.cloud_id,
      );
      const entered = statusEnteredDate(histories, ticket.status);
      if (entered) {
        ticket.status_entered_date = entered;
        console.log(`  ${key} (${ticket.status}): entered ${entered}`);
      }
    }
  }

  // Fetch changelog for resolved tickets to determine who resolved them
  const resolvedKeys = [...jiraTickets.entries()]
    .filter(([, t]) => t.resolution === "Done")
    .map(([k]) => k);
  console.log(
    `\n=== Fetching Changelogs for ${resolvedKeys.length} Resolved Tickets ===`,
  );
  for (const key of resolvedKeys) {
    const data = await jiraGetIssue(key, "changelog", ["summary"]);
    const changelog = data.changelog as
      | { histories?: ChangelogHistory[] }
      | undefined;
    const resolvedBy = extractResolvedBy(changelog);
    const ticket = jiraTickets.get(key);
    if (ticket) {
      ticket.resolved_by = resolvedBy;
    }
    if (resolvedBy) {
      console.log(`  ${key}: resolved by "${resolvedBy}"`);
    }
  }

  const jiraCsvLines = [
    "key,summary,status,resolution,resolutiondate,statuscategorychangedate,status_entered_date,issuetype,priority,assignee_id,assignee_name,qa_contact_id,qa_contact_name,sprint_name,resolved_by,affected_versions,fix_versions,components",
  ];
  for (const ticket of jiraTickets.values()) {
    jiraCsvLines.push(
      `${ticket.key},${csvEscape(ticket.summary)},${ticket.status},` +
        `${ticket.resolution},${ticket.resolutiondate},` +
        `${ticket.statuscategorychangedate},${ticket.status_entered_date},${ticket.issuetype},` +
        `${ticket.priority},${ticket.assignee_id},` +
        `${csvEscape(ticket.assignee_name)},${ticket.qa_contact_id},` +
        `${csvEscape(ticket.qa_contact_name)},${ticket.sprint_name},` +
        `${csvEscape(ticket.resolved_by)},${csvEscape(ticket.affected_versions)},` +
        `${csvEscape(ticket.fix_versions)},${csvEscape(ticket.components)}`,
    );
  }
  writeFileSync(
    resolve(CACHE_DIR, "jira-tickets.csv"),
    jiraCsvLines.join("\n") + "\n",
  );

  // --- SFDC CASES (new tracking system) — hydrate from entity properties ---
  // Field customfield_11283 (Interested_Parties) holds only counts today; live customer cases live in
  // issue properties `sfdc-cases-links` (space-separated case IDs). Fetch those here so customer-cases.csv
  // can union both systems. Failures are non-fatal and leave legacy CIPOE path intact.
  {
    const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString(
      "base64",
    );
    console.log("\n=== Fetching SFDC Case Links (entity properties) ===");
    const entries = [...jiraTickets.entries()];
    const CONCURRENCY = 8;
    let withCases = 0;
    for (let i = 0; i < entries.length; i += CONCURRENCY) {
      const batch = entries.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        batch.map(async ([key]) => {
          try {
            const res = await fetch(
              `https://${getConfig().jira.cloud_id}/rest/api/3/issue/${key}/properties/sfdc-cases-links`,
              {
                headers: {
                  Authorization: `Basic ${auth}`,
                  Accept: "application/json",
                },
                signal: AbortSignal.timeout(10_000),
              },
            );
            if (!res.ok) return 0;
            const data = (await res.json()) as { value?: { value?: unknown } };
            const ids = extractSfdcCases(data?.value?.value);
            if (ids.length) {
              const ticket = jiraTickets.get(key);
              if (ticket) ticket.sfdcCases = ids;
              return 1;
            }
            return 0;
          } catch {
            return 0;
          }
        }),
      );
      withCases += (results as number[]).reduce((a, b) => a + b, 0);
    }
    console.log(
      `  Checked ${entries.length} tickets via properties, ${withCases} with SFDC cases`,
    );
  }

  // --- PENDING COUNTS (ON_QA/TESTING + Modified) for In Progress summary ---
  {
    try {
      const { counts: pendingCounts, filterFallback } =
        await fetchPendingCounts(
          getConfig().jira.team_filter_id,
          getConfig().jira.cloud_id,
        );
      writeFileSync(
        resolve(CACHE_DIR, "pending-counts.json"),
        JSON.stringify({ counts: pendingCounts, filterFallback }, null, 2) +
          "\n",
      );
    } catch (e) {
      console.warn(`  WARN: pending-counts phase failed: ${String(e)}`);
      const empty: PendingCounts = {};
      for (const k of Object.keys(PENDING_PRODUCT_PROJECTS)) {
        empty[k] = { qa: { bug: 0, story: 0 }, modified: { bug: 0, story: 0 } };
      }
      writeFileSync(
        resolve(CACHE_DIR, "pending-counts.json"),
        JSON.stringify({ counts: empty, filterFallback: true }, null, 2) + "\n",
      );
    }
  }

  console.log("\n=== Extracting Customer Accounts from Issue Links ===");
  const jiraBase = getConfig().jira.cloud_id;
  const customerCases = buildCustomerCases(jiraTickets, jiraBase);

  const ticketsWithCases = new Set(customerCases.map((c) => c.ticket_key)).size;
  console.log(
    `  Found ${customerCases.length} customer accounts across ${ticketsWithCases} tickets`,
  );

  const customerCsvLines = ["ticket_key,case_id,case_url,customer_name"];
  for (const cc of customerCases) {
    customerCsvLines.push(
      `${cc.ticket_key},${cc.case_id},${cc.case_url},${csvEscape(cc.customer_name)}`,
    );
  }
  writeFileSync(
    resolve(CACHE_DIR, "customer-cases.csv"),
    customerCsvLines.join("\n") + "\n",
  );

  // --- CLONE LINKS (for backport detection) ---

  console.log("\n=== Extracting Clone Links for Backport Detection ===");
  const cloneLinks: CloneLink[] = [];
  const cloneKeysToFetch = new Set<string>();

  for (const [key, ticket] of jiraTickets) {
    if (ticket.issuetype !== "Bug") continue;
    if (!ticket.affected_versions) continue;
    for (const link of ticket.issuelinks) {
      if (link.type?.name !== "Cloners") continue;
      const clone = link.inwardIssue ?? link.outwardIssue;
      if (!clone?.key) continue;
      const statusCategory = clone.fields?.status?.statusCategory?.key ?? "";
      cloneLinks.push({
        parent_key: key,
        clone_key: clone.key,
        clone_status_category: statusCategory,
        clone_fix_versions: "",
      });
      cloneKeysToFetch.add(clone.key);
    }
  }

  if (cloneKeysToFetch.size > 0) {
    console.log(
      `  Found ${cloneLinks.length} clone links, fetching fix versions for ${cloneKeysToFetch.size} clones...`,
    );
    const cloneFixVersions = new Map<string, string>();
    for (const cloneKey of cloneKeysToFetch) {
      const data = await jiraGetIssue(cloneKey, "", ["fixVersions"]);
      const fields = (data.fields ?? {}) as Record<string, unknown>;
      const fv = Array.isArray(fields.fixVersions)
        ? (fields.fixVersions as Array<Record<string, unknown>>)
            .map((v) => str(v.name))
            .filter(Boolean)
            .join("|")
        : "";
      cloneFixVersions.set(cloneKey, fv);
    }
    for (const cl of cloneLinks) {
      cl.clone_fix_versions = cloneFixVersions.get(cl.clone_key) ?? "";
    }
  } else {
    console.log("  No clone links found for bugs with affected versions");
  }

  const cloneCsvLines = [
    "parent_key,clone_key,clone_status_category,clone_fix_versions",
  ];
  for (const cl of cloneLinks) {
    cloneCsvLines.push(
      `${cl.parent_key},${cl.clone_key},${cl.clone_status_category},${csvEscape(cl.clone_fix_versions)}`,
    );
  }
  writeFileSync(
    resolve(CACHE_DIR, "clone-links.csv"),
    cloneCsvLines.join("\n") + "\n",
  );

  // --- GITLAB ---

  console.log("\n=== Fetching GitLab MRs ===");
  const gitlabMrs: GitLabMr[] = [];
  const GITLAB_API =
    getConfig().gitlab?.api_url ?? process.env.GITLAB_API_URL ?? "";

  if (!GITLAB_API) {
    console.log(
      "  No GitLab API URL configured (config.gitlab.api_url or GITLAB_API_URL env). Skipping.",
    );
  } else {
    const gitlabBase = GITLAB_API.split("/api/")[0] + "/";

    for (const eng of getConfig().engineers) {
      if (!eng.gitlab) {
        console.log(`  ${eng.name} (no GitLab account configured, skipping)`);
        continue;
      }
      console.log(`  ${eng.name} (${eng.gitlab})...`);

      const mergedUrl =
        `${GITLAB_API}/merge_requests?` +
        `author_username=${eng.gitlab}&scope=all&state=merged` +
        `&updated_after=${SEVEN_DAYS_AGO_ISO}&per_page=100`;
      const mergedData = await gitlabRequest(mergedUrl);
      for (const mr of mergedData) {
        const mrObj = mr as Record<string, unknown>;
        const webUrl = str(mrObj.web_url);
        const projectPath = webUrl.includes("/-/")
          ? webUrl.replace(gitlabBase, "").split("/-/")[0]
          : "";
        gitlabMrs.push({
          engineer: eng.name,
          iid: Number(mrObj.iid ?? 0),
          title: str(mrObj.title),
          project_path: projectPath,
          state: "merged",
          created_at: str(mrObj.created_at),
          merged_at: str(mrObj.merged_at),
          updated_at: str(mrObj.updated_at ?? ""),
          web_url: webUrl,
        });
      }

      const openUrl =
        `${GITLAB_API}/merge_requests?` +
        `author_username=${eng.gitlab}&scope=all&state=opened&per_page=100`;
      const openData = await gitlabRequest(openUrl);
      for (const mr of openData) {
        const mrObj = mr as Record<string, unknown>;
        const webUrl = str(mrObj.web_url);
        const projectPath = webUrl.includes("/-/")
          ? webUrl.replace(gitlabBase, "").split("/-/")[0]
          : "";
        gitlabMrs.push({
          engineer: eng.name,
          iid: Number(mrObj.iid ?? 0),
          title: str(mrObj.title),
          project_path: projectPath,
          state: "open",
          created_at: str(mrObj.created_at),
          merged_at: "",
          updated_at: str(mrObj.updated_at ?? ""),
          web_url: webUrl,
        });
      }
    }
  }

  console.log(`  Total GitLab MRs: ${gitlabMrs.length}`);

  const gitlabCsvLines = [
    "engineer,iid,title,project_path,state,created_at,merged_at,updated_at,web_url",
  ];
  for (const mr of gitlabMrs) {
    gitlabCsvLines.push(
      `${csvEscape(mr.engineer)},${mr.iid},${csvEscape(mr.title)},` +
        `${mr.project_path},${mr.state},${mr.created_at},` +
        `${mr.merged_at},${mr.updated_at},${mr.web_url}`,
    );
  }
  writeFileSync(
    resolve(CACHE_DIR, "gitlab-mrs.csv"),
    gitlabCsvLines.join("\n") + "\n",
  );

  const prefixes = getConfig().products.flatMap(
    (product) => product.jira_prefixes,
  );
  const ticketRef = new RegExp(
    "\\b(?:" + prefixes.join("|") + ")-\\d+\\b",
    "g",
  );
  const pending = new Set<string>();
  for (const pr of githubPrs) {
    for (const key of pr.title.match(ticketRef) ?? []) pending.add(key);
  }
  for (const mr of gitlabMrs) {
    for (const key of mr.title.match(ticketRef) ?? []) pending.add(key);
  }
  for (const node of hierarchyNodes.values()) {
    if (node.parent_key) pending.add(node.parent_key);
  }
  const fetched = new Set(jiraTickets.keys());
  let hierarchyFailures = 0;
  while (pending.size > 0) {
    const key = pending.values().next().value;
    if (!key) break;
    pending.delete(key);
    if (fetched.has(key)) continue;
    fetched.add(key);
    const issue = await jiraGetIssue(key, "", [
      "summary",
      "issuetype",
      "parent",
    ]);
    const parsed = parseHierarchyIssue(issue);
    if (!parsed) {
      hierarchyFailures++;
      continue;
    }
    hierarchyNodes.set(parsed.node.key, parsed.node);
    if (parsed.parent) {
      if (!hierarchyNodes.has(parsed.parent.key))
        hierarchyNodes.set(parsed.parent.key, parsed.parent);
      pending.add(parsed.parent.key);
    }
  }
  const hierarchyCsv = ["key,summary,issue_type,parent_key"];
  for (const node of [...hierarchyNodes.values()].sort((a, b) =>
    a.key.localeCompare(b.key),
  )) {
    hierarchyCsv.push(
      [node.key, node.summary, node.issue_type, node.parent_key]
        .map(csvEscape)
        .join(","),
    );
  }
  writeFileSync(
    resolve(CACHE_DIR, "jira-hierarchy.csv"),
    hierarchyCsv.join("\n") + "\n",
  );
  console.log(
    `  Jira hierarchy: ${hierarchyNodes.size} nodes (${hierarchyFailures} lookup warnings)`,
  );

  writeFileSync(
    resolve(CACHE_DIR, "last-updated.txt"),
    new Date().toISOString() + "\n",
  );

  // --- Summary ---

  console.log("\n=== Summary ===");
  console.log(`GitHub PRs: ${githubPrs.length}`);
  console.log(`Jira Tickets: ${jiraTickets.size}`);
  console.log(`GitLab MRs: ${gitlabMrs.length}`);
  console.log(`Customer Accounts: ${customerCases.length}`);
  console.log(`Clone Links: ${cloneLinks.length}`);
  console.log(`Active Sprint: ${activeSprintName || "not found"}`);
  console.log(`Cache saved to: ${CACHE_DIR}`);
}

const isDirectRun = process.argv[1]?.endsWith("fetch-data.ts");
if (isDirectRun) {
  void main().catch((error: unknown) => {
    console.error(`Fatal collection error: ${String(error)}`);
    process.exitCode = 1;
  });
}
