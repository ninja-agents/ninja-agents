#!/usr/bin/env tsx
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  formatHierarchyContext,
  type HierarchyNode,
  type HierarchyWork,
} from "./jira-hierarchy.js";
import { WAITING_STATUSES } from "./collector-helpers.js";

const GREEN = "\x1b[92m";
const YELLOW = "\x1b[93m";
const RED = "\x1b[91m";
const RESET = "\x1b[0m";

const JIRA_GITHUB_REF_RE = /\[([a-zA-Z0-9_-]+)#(\d+)\]/;

// Jira localization: Atlassian returns translated names when the caller's
// profile locale is not English. Keep both forms so older caches still work.
const RESOLUTION_DONE_ALIASES: Record<string, true> = {
  Done: true,
  完成: true,
  Completed: true,
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PRItem {
  engineer: string;
  number: number;
  title: string;
  repo: string;
  state: string;
  created_at: string;
  merged_at: string;
  url: string;
  source: "github" | "gitlab";
  issue_refs: string[];
  ticket_id?: string;
  customer_cases: CustomerCase[];
  backport_needed: string[];
  external?: boolean;
}

export interface CustomerCase {
  case_id: string;
  url: string;
  customer_name: string;
}

export interface JiraItem {
  engineer: string;
  key: string;
  summary: string;
  status: string;
  resolution: string;
  resolutiondate: string;
  statuscategorychangedate: string;
  status_entered_date: string;
  issuetype: string;
  priority: string;
  url: string;
  role: "assignee" | "qa_contact";
  sprint_name: string;
  resolved_by: string;
  affected_versions: string[];
  fix_versions: string[];
  components?: string[];
  nested_prs: PRItem[];
  customer_cases: CustomerCase[];
  backport_needed: string[];
}

export interface EngineerBlock {
  name: string;
  completed_tickets: JiraItem[];
  completed_prs: PRItem[];
  in_progress_tickets: JiraItem[];
  in_progress_prs: PRItem[];
}

export interface CloneLink {
  parent_key: string;
  clone_key: string;
  clone_status_category: string;
  clone_fix_versions: string[];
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

interface TeamConfig {
  team_name: string;
  report_title: string;
  sprint_name_pattern?: string;
  backport?: Record<
    string,
    { supported_versions: string[]; main_target_version: string }
  >;
  jira: {
    cloud_id: string;
    team_filter_id: string;
    base_url: string;
    projects: string[];
  };
  products: {
    key: string;
    name: string;
    jira_prefixes: string[];
    jira_components?: string[];
    ocpbugs_summary_repos?: string[];
    sprint_tracked?: boolean;
    repos: string[];
    filter_github_synced_without_pr?: boolean;
    github_orgs?: string[];
  }[];
  engineers: {
    name: string;
    directory: string;
    github: string;
    gitlab?: string;
    jira_account_id: string;
    jira_display_names: string[];
    role: string;
  }[];
  bot_accounts?: string[];
}

// ---------------------------------------------------------------------------
// Config loading
// ---------------------------------------------------------------------------

export function loadConfig(configPath: string): TeamConfig {
  if (!existsSync(configPath)) {
    process.stderr.write(
      `${RED}ERROR: team config not found: ${configPath}${RESET}\n`,
    );
    process.exit(1);
  }
  return JSON.parse(readFileSync(configPath, "utf-8")) as TeamConfig;
}

export function buildAccountIdToName(config: TeamConfig): Map<string, string> {
  return new Map(config.engineers.map((e) => [e.jira_account_id, e.name]));
}

export function buildJiraDisplayToName(
  config: TeamConfig,
): Map<string, string> {
  const mapping = new Map<string, string>();
  for (const e of config.engineers) {
    for (const dn of e.jira_display_names ?? []) {
      mapping.set(dn, e.name);
    }
  }
  return mapping;
}

export function buildTicketIdRe(config: TeamConfig): RegExp {
  const prefixes = new Set<string>();
  for (const p of config.products) {
    for (const prefix of p.jira_prefixes) {
      prefixes.add(prefix);
    }
  }
  const sorted = [...prefixes].sort((a, b) => b.length - a.length);
  const pattern = `((?:${sorted.join("|")})-\\d+)`;
  return new RegExp(pattern, "g");
}

export function buildRepoToProduct(config: TeamConfig): Map<string, string> {
  const mapping = new Map<string, string>();
  for (const p of config.products) {
    for (const repo of p.repos) {
      mapping.set(repo, p.key);
      const parts = repo.split("/");
      if (parts.length === 2) {
        mapping.set(parts[1], p.key);
      }
    }
  }
  return mapping;
}

export function buildOrgToProduct(config: TeamConfig): Map<string, string> {
  const mapping = new Map<string, string>();
  for (const p of config.products) {
    for (const org of p.github_orgs ?? []) {
      mapping.set(org, p.key);
    }
  }
  return mapping;
}

export function buildPrefixToProduct(config: TeamConfig): Map<string, string> {
  const mapping = new Map<string, string>();
  for (const p of config.products) {
    for (const prefix of p.jira_prefixes) {
      mapping.set(prefix, p.key);
    }
  }
  return mapping;
}

export function buildComponentToProduct(
  config: TeamConfig,
): Map<string, string> {
  const mapping = new Map<string, string>();
  for (const p of config.products) {
    for (const component of p.jira_components ?? []) {
      mapping.set(component, p.key);
    }
  }
  return mapping;
}

export function buildOcpbugsSummaryRepoRe(config: TeamConfig): RegExp {
  const repoNames = new Set<string>();
  for (const p of config.products) {
    if (p.ocpbugs_summary_repos !== undefined) {
      for (const name of p.ocpbugs_summary_repos) repoNames.add(name);
      continue;
    }
    for (const repo of p.repos) {
      const parts = repo.split("/");
      if (parts.length === 2 && parts[1].length > 3) {
        repoNames.add(parts[1]);
      }
    }
  }
  if (repoNames.size === 0) {
    return /(?!)/;
  }
  const sorted = [...repoNames].sort((a, b) => b.length - a.length);
  const pattern = `\\b(?:${sorted.map(escapeRegExp).join("|")})\\b`;
  return new RegExp(pattern);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---------------------------------------------------------------------------
// CSV loading
// ---------------------------------------------------------------------------

export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        fields.push(current);
        current = "";
      } else {
        current += ch;
      }
    }
  }
  fields.push(current);
  return fields;
}

export function loadCsvFile(path: string): Record<string, string>[] {
  if (!existsSync(path)) return [];
  const content = readFileSync(path, "utf-8").trim();
  if (!content) return [];
  const lines = content.split("\n").map((l) => l.replace(/\r$/, ""));
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]);
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const values = parseCsvLine(lines[i]);
    const row: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]] = values[j] ?? "";
    }
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Date parsing
// ---------------------------------------------------------------------------

export function parseDate(s: string): Date | null {
  if (!s || s.trim() === "") return null;
  s = s.trim();

  // Try ISO-8601 variants
  // Remove trailing Z and timezone for uniform parsing
  let normalized = s;

  // Handle "+0000" style (no colon)
  normalized = normalized.replace(/([+-])(\d{2})(\d{2})$/, "$1$2:$3");

  // Try direct parse
  const d = new Date(normalized);
  if (!isNaN(d.getTime())) {
    return d;
  }

  // Try date-only format
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d2 = new Date(s + "T00:00:00Z");
    if (!isNaN(d2.getTime())) return d2;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------

// The cache stores the engineer name resolved at fetch time. Resolve it again
// through the configured jira_display_names aliases so an engineer renamed
// after the cache was built keeps their PRs instead of splitting into a second
// group under the old name.
function resolveCachedEngineer(
  name: string,
  jiraDisplayToName?: Map<string, string>,
): string {
  if (!name) return name;
  return jiraDisplayToName?.get(name) ?? name;
}

export function loadGithubPrs(
  cacheDir: string,
  jiraDisplayToName?: Map<string, string>,
): PRItem[] {
  const rows = loadCsvFile(resolve(cacheDir, "github-prs.csv"));
  const items: PRItem[] = [];
  for (const r of rows) {
    try {
      const refsStr = r.issue_refs ?? "";
      const refsRaw = refsStr
        ? refsStr
            .replace(/;/g, ",")
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean)
        : [];
      const refs = refsRaw.map((x) => x.replace(/^#/, ""));
      items.push({
        engineer: resolveCachedEngineer(r.engineer ?? "", jiraDisplayToName),
        number: parseInt(r.number ?? "0", 10),
        title: r.title ?? "",
        repo: r.repo ?? "",
        state: r.state ?? "",
        created_at: r.created_at ?? "",
        merged_at: r.merged_at ?? "",
        url: r.html_url ?? "",
        source: "github",
        issue_refs: refs,
        customer_cases: [],
        backport_needed: [],
        external: r.external === "1",
      });
    } catch (e: unknown) {
      process.stderr.write(
        `${YELLOW}WARN: skipping malformed GitHub PR row: ${String(e)}${RESET}\n`,
      );
    }
  }
  return items;
}

export function loadGitlabMrs(
  cacheDir: string,
  jiraDisplayToName?: Map<string, string>,
): PRItem[] {
  const rows = loadCsvFile(resolve(cacheDir, "gitlab-mrs.csv"));
  const items: PRItem[] = [];
  for (const r of rows) {
    try {
      items.push({
        engineer: resolveCachedEngineer(r.engineer ?? "", jiraDisplayToName),
        number: parseInt(r.iid ?? "0", 10),
        title: r.title ?? "",
        repo: r.project_path ?? "",
        state: r.state ?? "",
        created_at: r.created_at ?? "",
        merged_at: r.merged_at ?? "",
        url: r.web_url ?? "",
        source: "gitlab",
        issue_refs: [],
        customer_cases: [],
        backport_needed: [],
      });
    } catch (e: unknown) {
      process.stderr.write(
        `${YELLOW}WARN: skipping malformed GitLab MR row: ${String(e)}${RESET}\n`,
      );
    }
  }
  return items;
}

export function loadJiraTickets(
  cacheDir: string,
  config: TeamConfig,
): JiraItem[] {
  const rows = loadCsvFile(resolve(cacheDir, "jira-tickets.csv"));
  const accountIdToName = buildAccountIdToName(config);
  const jiraDisplayToName = buildJiraDisplayToName(config);
  const items: JiraItem[] = [];
  for (const r of rows) {
    const key = r.key ?? "";
    let url = r.url ?? "";
    if (!url || !url.startsWith("http")) {
      url = `${config.jira.base_url}/${key}`;
    }

    let engineer = r.engineer ?? "";
    let role: "assignee" | "qa_contact" =
      (r.role as "assignee" | "qa_contact") ?? "assignee";

    if (!engineer) {
      const assigneeId = r.assignee_id ?? "";
      const assigneeName = r.assignee_name ?? "";
      const qaId = r.qa_contact_id ?? "";
      const qaName = r.qa_contact_name ?? "";

      if (assigneeId && accountIdToName.has(assigneeId)) {
        engineer = accountIdToName.get(assigneeId)!;
        role = "assignee";
      } else if (assigneeName && jiraDisplayToName.has(assigneeName)) {
        engineer = jiraDisplayToName.get(assigneeName)!;
        role = "assignee";
      } else if (qaId && accountIdToName.has(qaId)) {
        engineer = accountIdToName.get(qaId)!;
        role = "qa_contact";
      } else if (qaName && jiraDisplayToName.has(qaName)) {
        engineer = jiraDisplayToName.get(qaName)!;
        role = "qa_contact";
      } else {
        continue;
      }
    }

    items.push({
      engineer,
      key,
      summary: r.summary ?? "",
      status: r.status ?? "",
      resolution: r.resolution ?? "",
      resolutiondate: r.resolutiondate ?? "",
      statuscategorychangedate: r.statuscategorychangedate ?? "",
      status_entered_date: r.status_entered_date ?? "",
      issuetype: r.issuetype ?? "",
      priority: r.priority ?? "",
      url,
      role,
      sprint_name: r.sprint_name ?? "",
      resolved_by: r.resolved_by ?? "",
      affected_versions: (r.affected_versions ?? "").split("|").filter(Boolean),
      fix_versions: (r.fix_versions ?? "").split("|").filter(Boolean),
      components: (r.components ?? "").split("|").filter(Boolean),
      nested_prs: [],
      customer_cases: [],
      backport_needed: [],
    });
  }
  return items;
}

export function loadCustomerCases(
  cacheDir: string,
): Map<string, CustomerCase[]> {
  const rows = loadCsvFile(resolve(cacheDir, "customer-cases.csv"));
  const map = new Map<string, CustomerCase[]>();
  for (const r of rows) {
    const key = r.ticket_key ?? "";
    if (!key) continue;
    const entry: CustomerCase = {
      case_id: r.case_id ?? "",
      url: r.case_url ?? "",
      customer_name: r.customer_name ?? "",
    };
    if (!entry.case_id) continue;
    const list = map.get(key) ?? [];
    list.push(entry);
    map.set(key, list);
  }
  return map;
}

export function mergeCustomerCases(
  tickets: JiraItem[],
  cases: Map<string, CustomerCase[]>,
): void {
  for (const t of tickets) {
    const cc = cases.get(t.key);
    if (cc) t.customer_cases = cc;
  }
}

export function loadCloneLinks(cacheDir: string): Map<string, CloneLink[]> {
  const rows = loadCsvFile(resolve(cacheDir, "clone-links.csv"));
  const map = new Map<string, CloneLink[]>();
  for (const r of rows) {
    const parentKey = r.parent_key ?? "";
    if (!parentKey) continue;
    const entry: CloneLink = {
      parent_key: parentKey,
      clone_key: r.clone_key ?? "",
      clone_status_category: r.clone_status_category ?? "",
      clone_fix_versions: (r.clone_fix_versions ?? "")
        .split("|")
        .filter(Boolean),
    };
    if (!entry.clone_key) continue;
    const list = map.get(parentKey) ?? [];
    list.push(entry);
    map.set(parentKey, list);
  }
  return map;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export function validateData(
  githubPrs: PRItem[],
  _gitlabMrs: PRItem[],
  jiraTickets: JiraItem[],
  config: TeamConfig,
): { warnings: string[]; errors: string[] } {
  const warnings: string[] = [];
  const errors: string[] = [];

  if (githubPrs.length === 0) {
    errors.push("github-prs.csv is empty or missing");
  }
  if (jiraTickets.length === 0) {
    errors.push("jira-tickets.csv is empty or missing");
  }

  const mergedPrs = githubPrs.filter(
    (p) => (p.state === "merged" || p.state === "closed") && p.merged_at,
  );
  if (mergedPrs.length < 5) {
    warnings.push(
      `Only ${mergedPrs.length} merged GitHub PRs found (expected 10-50)`,
    );
  } else if (mergedPrs.length < 10) {
    warnings.push(
      `Low GitHub PR count: ${mergedPrs.length} merged (expected 15-50)`,
    );
  }

  const engineerNames = new Set(config.engineers.map((e) => e.name));
  const activeEngineers = new Set<string>();
  for (const p of githubPrs) {
    if (engineerNames.has(p.engineer)) activeEngineers.add(p.engineer);
  }
  for (const m of _gitlabMrs) {
    if (engineerNames.has(m.engineer)) activeEngineers.add(m.engineer);
  }
  for (const t of jiraTickets) {
    if (engineerNames.has(t.engineer)) activeEngineers.add(t.engineer);
  }
  const missing = [...engineerNames].filter((n) => !activeEngineers.has(n));
  if (missing.length > 2) {
    warnings.push(`Engineers with 0 activity: ${missing.sort().join(", ")}`);
  }

  return { warnings, errors };
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

export function filterCompletedPrs(
  prs: PRItem[],
  windowStart: Date,
  windowEnd: Date,
): PRItem[] {
  return prs.filter((p) => {
    if (p.state !== "merged" && p.state !== "closed") return false;
    if (!p.merged_at) return false;
    const merged = parseDate(p.merged_at);
    return merged !== null && merged >= windowStart && merged <= windowEnd;
  });
}

export function filterOpenPrs(
  prs: PRItem[],
  cutoffDate?: Date,
  endDate?: Date,
): PRItem[] {
  return prs.filter((p) => {
    if (p.state !== "open" && p.state !== "opened") return false;
    const created = parseDate(p.created_at);
    if (cutoffDate && created !== null && created < cutoffDate) return false;
    // A report must not list a PR opened after its own date.
    if (endDate && created !== null && created >= endDate) return false;
    return true;
  });
}

export function filterCompletedJira(
  tickets: JiraItem[],
  windowStart: Date,
  windowEnd: Date,
): JiraItem[] {
  return tickets.filter((t) => {
    if (!RESOLUTION_DONE_ALIASES[t.resolution]) return false;
    const filterDate =
      parseDate(t.statuscategorychangedate) ?? parseDate(t.resolutiondate);
    if (
      filterDate === null ||
      filterDate < windowStart ||
      filterDate > windowEnd
    ) {
      return false;
    }
    // Completed rows print the resolution date, so a resolution dated after the
    // window would make a back-dated report describe a future event.
    const shownDate = parseDate(t.resolutiondate);
    return shownDate === null || shownDate <= windowEnd;
  });
}

export function filterBotClosedTickets(
  tickets: JiraItem[],
  botAccounts: string[],
): { kept: JiraItem[]; removed: JiraItem[] } {
  if (botAccounts.length === 0) return { kept: tickets, removed: [] };
  const botNames = new Set(botAccounts.map((n) => n.toLowerCase()));
  const kept: JiraItem[] = [];
  const removed: JiraItem[] = [];
  for (const t of tickets) {
    if (t.resolved_by && botNames.has(t.resolved_by.toLowerCase())) {
      removed.push(t);
    } else {
      kept.push(t);
    }
  }
  return { kept, removed };
}

export function filterGithubSyncedTickets(
  tickets: JiraItem[],
  config: TeamConfig,
): JiraItem[] {
  const filteredPrefixes = new Set<string>(
    config.products
      .filter((p) => p.filter_github_synced_without_pr)
      .flatMap((p) => p.jira_prefixes),
  );
  if (filteredPrefixes.size === 0) return tickets;

  return tickets.filter((t) => {
    const prefix = t.key.includes("-") ? t.key.split("-")[0] : "";
    if (!filteredPrefixes.has(prefix)) return true;
    return !(JIRA_GITHUB_REF_RE.test(t.summary) && t.nested_prs.length === 0);
  });
}

export function filterInProgressJira(
  tickets: JiraItem[],
  sprintPattern?: RegExp,
  requiresSprint: (ticket: JiraItem) => boolean = () => true,
  requiresStarted: (ticket: JiraItem) => boolean = () => false,
): JiraItem[] {
  const excludedStatuses: Record<string, true> = {
    Done: true,
    Closed: true,
    已关闭: true,
    Resolved: true,
    Verified: true,
  };
  const notStartedStatuses: Record<string, true> = {
    New: true,
    全新: true,
    Refinement: true,
    "To Do": true,
    Backlog: true,
    Grooming: true,
  };
  const devStatuses: Record<string, true> = {
    ASSIGNED: true,
    "In Progress": true,
    "Dev Complete": true,
    Review: true,
    POST: true,
    MODIFIED: true,
    "To Do": true,
    "Release Pending": true,
    Testing: true,
    ON_QA: true,
  };
  const qeStatuses: Record<string, true> = { ON_QA: true, Testing: true };
  return tickets.filter((t) => {
    if (excludedStatuses[t.status]) return false;
    if (RESOLUTION_DONE_ALIASES[t.resolution]) return false;
    if (
      sprintPattern &&
      requiresSprint(t) &&
      !sprintPattern.test(t.sprint_name)
    )
      return false;
    const isHighPriority =
      t.priority === "Blocker" || t.priority === "Critical";
    // Products without sprints have no committed-but-unstarted state, so their
    // untriaged backlog stays out of the in-progress section unless it is a
    // blocker or critical ticket.
    if (requiresStarted(t) && notStartedStatuses[t.status] && !isHighPriority)
      return false;
    if (t.issuetype === "Bug" || t.issuetype === "Vulnerability") {
      if (t.customer_cases.length === 0) {
        const relevant = t.role === "qa_contact" ? qeStatuses : devStatuses;
        if (!relevant[t.status]) return false;
      }
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// Nesting & product mapping
// ---------------------------------------------------------------------------

export function extractTicketIds(title: string, ticketIdRe: RegExp): string[] {
  const results: string[] = [];
  // Reset lastIndex since the regex has global flag
  ticketIdRe.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ticketIdRe.exec(title)) !== null) {
    results.push(m[1]);
  }
  return results;
}

function buildGithubRefIndex(tickets: JiraItem[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const t of tickets) {
    const m = JIRA_GITHUB_REF_RE.exec(t.summary);
    if (m) {
      const repoName = m[1];
      const issueNum = m[2];
      index.set(`${repoName}|${issueNum}|${t.engineer}`, t.key);
    }
  }
  return index;
}

export function nestPrsUnderTickets(
  completedPrs: PRItem[],
  completedTickets: JiraItem[],
  ticketIdRe: RegExp,
): { tickets: JiraItem[]; orphanPrs: PRItem[] } {
  const ticketMap = new Map(completedTickets.map((t) => [t.key, t]));
  const githubRefIndex = buildGithubRefIndex(completedTickets);
  const orphanPrs: PRItem[] = [];

  for (const pr of completedPrs) {
    const ids = extractTicketIds(pr.title, ticketIdRe);
    let nested = false;
    for (const tid of ids) {
      if (ticketMap.has(tid)) {
        ticketMap.get(tid)!.nested_prs.push(pr);
        pr.ticket_id = tid;
        nested = true;
        break;
      }
    }
    if (nested) continue;

    let matched = false;
    for (const ref of pr.issue_refs) {
      if (ticketMap.has(ref)) {
        ticketMap.get(ref)!.nested_prs.push(pr);
        pr.ticket_id = ref;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    const repoName = pr.repo.includes("/")
      ? pr.repo.split("/").pop()!
      : pr.repo;
    for (const ref of pr.issue_refs) {
      const ticketKey = githubRefIndex.get(`${repoName}|${ref}|${pr.engineer}`);
      if (ticketKey && ticketMap.has(ticketKey)) {
        ticketMap.get(ticketKey)!.nested_prs.push(pr);
        pr.ticket_id = ticketKey;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    orphanPrs.push(pr);
  }

  return { tickets: [...ticketMap.values()], orphanPrs };
}

export function nestInProgress(
  openPrs: PRItem[],
  ipTickets: JiraItem[],
  ticketIdRe: RegExp,
): { tickets: JiraItem[]; orphanPrs: PRItem[] } {
  return nestPrsUnderTickets(openPrs, ipTickets, ticketIdRe);
}

export function determineProduct(
  item: PRItem | JiraItem,
  config: TeamConfig,
  repoToProduct: Map<string, string>,
  prefixToProduct: Map<string, string>,
  ocpbugsSummaryRe: RegExp,
  ticketIdRe: RegExp,
  orgToProduct: Map<string, string> = new Map(),
  componentToProduct: Map<string, string> = new Map(),
): string {
  if (
    "key" in item &&
    "summary" in item &&
    "status" in item &&
    !("source" in item)
  ) {
    // JiraItem
    const jira = item;
    const prefix = jira.key.includes("-") ? jira.key.split("-")[0] : "";

    if (prefix === "OCPBUGS") {
      for (const component of jira.components ?? []) {
        const mapped = componentToProduct.get(component);
        if (mapped) return mapped;
      }
      const m = ocpbugsSummaryRe.exec(jira.summary);
      if (m && repoToProduct.has(m[0])) {
        return repoToProduct.get(m[0])!;
      }
      const titleIds = extractTicketIds(jira.summary, ticketIdRe);
      for (const tid of titleIds) {
        const tidPrefix = tid.split("-")[0];
        if (tidPrefix !== "OCPBUGS" && prefixToProduct.has(tidPrefix)) {
          return prefixToProduct.get(tidPrefix)!;
        }
      }
      for (const pr of jira.nested_prs) {
        if (repoToProduct.has(pr.repo)) return repoToProduct.get(pr.repo)!;
        const prRepoName = pr.repo.includes("/")
          ? pr.repo.split("/").pop()!
          : pr.repo;
        if (repoToProduct.has(prRepoName))
          return repoToProduct.get(prRepoName)!;
      }
    }

    if (prefixToProduct.has(prefix)) return prefixToProduct.get(prefix)!;
    return "Other";
  }

  // PRItem
  const pr = item as PRItem;
  if (repoToProduct.has(pr.repo)) return repoToProduct.get(pr.repo)!;
  const repoName = pr.repo.includes("/") ? pr.repo.split("/").pop()! : pr.repo;
  if (repoToProduct.has(repoName)) return repoToProduct.get(repoName)!;
  const titleIds = extractTicketIds(pr.title, ticketIdRe);
  for (const tid of titleIds) {
    const tidPrefix = tid.split("-")[0];
    if (prefixToProduct.has(tidPrefix)) return prefixToProduct.get(tidPrefix)!;
  }
  const m = ocpbugsSummaryRe.exec(pr.title);
  if (m && repoToProduct.has(m[0])) return repoToProduct.get(m[0])!;
  const org = pr.repo.includes("/") ? pr.repo.split("/")[0] : "";
  if (org && orgToProduct.has(org)) return orgToProduct.get(org)!;
  return "Other";
}

export function shouldConsolidateTestTasks(tickets: JiraItem[]): {
  consolidate: boolean;
  testTickets: JiraItem[];
  otherTickets: JiraItem[];
} {
  const testPattern = /^\[(?:TIER-\d|POST-UPGRADE|STAGE)/i;
  const testTickets = tickets.filter((t) => testPattern.test(t.summary));
  const otherTickets = tickets.filter((t) => !testPattern.test(t.summary));
  return { consolidate: testTickets.length > 3, testTickets, otherTickets };
}

// ---------------------------------------------------------------------------
// Backport detection
// ---------------------------------------------------------------------------

export function normalizeVersionStream(version: string): string {
  const v = version
    .replace(/^openshift-/i, "")
    .replace(/^cnv\s+v/i, "")
    .trim();
  if (/^\d+\.\d+\.z$/.test(v)) return v;
  const m = v.match(/^(\d+\.\d+)(?:\.\d+)?$/);
  if (m) return `${m[1]}.z`;
  return "";
}

export function parseVersionStream(stream: string): [number, number] | null {
  const m = stream.match(/^(\d+)\.(\d+)\.z$/);
  if (!m) return null;
  return [parseInt(m[1], 10), parseInt(m[2], 10)];
}

export function compareVersionStreams(a: string, b: string): number {
  const pa = parseVersionStream(a);
  const pb = parseVersionStream(b);
  if (!pa || !pb) return 0;
  if (pa[0] !== pb[0]) return pa[0] - pb[0];
  return pa[1] - pb[1];
}

export function extractReleaseBranchFromTitle(title: string): string[] {
  const streams: string[] = [];
  const re = /\[release-(\d+\.\d+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(title)) !== null) {
    streams.push(`${m[1]}.z`);
  }
  return streams;
}

export function computeBackportNeeds(
  ticket: JiraItem,
  cloneLinks: Map<string, CloneLink[]>,
  supportedVersions: string[],
  mainTargetVersion: string,
): string[] {
  if (ticket.issuetype !== "Bug") return [];
  const isHighPriority =
    ticket.priority === "Blocker" ||
    ticket.priority === "Critical" ||
    ticket.priority === "Major";
  if (ticket.customer_cases.length === 0 && !isHighPriority) return [];
  if (ticket.affected_versions.length === 0) return [];

  const affectedStreams = new Set(
    ticket.affected_versions.map(normalizeVersionStream).filter(Boolean),
  );
  if (affectedStreams.size === 0) return [];

  const coveredStreams = new Set<string>();

  // Clone bugs with done status category cover their fix version streams
  const clones = cloneLinks.get(ticket.key) ?? [];
  for (const clone of clones) {
    if (clone.clone_status_category === "done") {
      for (const fv of clone.clone_fix_versions) {
        const stream = normalizeVersionStream(fv);
        if (stream) coveredStreams.add(stream);
      }
    }
  }

  // Nested PRs with [release-X.Y] in title cover those streams
  for (const pr of ticket.nested_prs) {
    for (const stream of extractReleaseBranchFromTitle(pr.title)) {
      coveredStreams.add(stream);
    }
  }

  // A main-branch PR (no release prefix) covers the main target version
  const mainStream = normalizeVersionStream(mainTargetVersion);
  const hasMainPr = ticket.nested_prs.some(
    (pr) => extractReleaseBranchFromTitle(pr.title).length === 0,
  );
  if (hasMainPr && mainStream) {
    coveredStreams.add(mainStream);
  }

  const affectedSorted = [...affectedStreams].sort(compareVersionStreams);
  const lowestAffected = affectedSorted[0];

  const needed: string[] = [];
  for (const sv of supportedVersions) {
    if (compareVersionStreams(sv, lowestAffected) < 0) continue;
    if (coveredStreams.has(sv)) continue;
    needed.push(sv);
  }

  return needed.sort(compareVersionStreams);
}

export function applyBackportDetection(
  tickets: JiraItem[],
  cloneLinks: Map<string, CloneLink[]>,
  config: TeamConfig,
): void {
  const backportMap = config.backport;
  if (!backportMap) return;

  for (const t of tickets) {
    const prefix = t.key.includes("-") ? t.key.split("-")[0] : "";
    const prefixConfig = backportMap[prefix];
    if (!prefixConfig) continue;
    t.backport_needed = computeBackportNeeds(
      t,
      cloneLinks,
      prefixConfig.supported_versions,
      prefixConfig.main_target_version,
    );
  }
}

// ---------------------------------------------------------------------------
// Customer case & backport propagation to orphan PRs
// ---------------------------------------------------------------------------

export function propagateToOrphanPrs(
  orphanPrs: PRItem[],
  allTickets: JiraItem[],
  ticketIdRe: RegExp,
): void {
  const ticketMap = new Map(allTickets.map((t) => [t.key, t]));

  for (const pr of orphanPrs) {
    const ids = extractTicketIds(pr.title, ticketIdRe);
    for (const tid of ids) {
      const ticket = ticketMap.get(tid);
      if (!ticket) continue;
      if (ticket.customer_cases.length > 0 && pr.customer_cases.length === 0) {
        pr.customer_cases = [...ticket.customer_cases];
      }
      if (
        ticket.backport_needed.length > 0 &&
        pr.backport_needed.length === 0
      ) {
        pr.backport_needed = [...ticket.backport_needed];
      }
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Organization
// ---------------------------------------------------------------------------

export function organize(
  completedTickets: JiraItem[],
  completedOrphanPrs: PRItem[],
  ipTickets: JiraItem[],
  ipOrphanPrs: PRItem[],
  config: TeamConfig,
  ticketIdRe: RegExp,
): Map<string, Map<string, EngineerBlock>> {
  const repoToProduct = buildRepoToProduct(config);
  const prefixToProduct = buildPrefixToProduct(config);
  const orgToProduct = buildOrgToProduct(config);
  const ocpbugsSummaryRe = buildOcpbugsSummaryRepoRe(config);
  const componentToProduct = buildComponentToProduct(config);
  const productOrder = [...config.products.map((p) => p.key), "Other"];
  const engineerNames = config.engineers.map((e) => e.name);

  const sections = new Map<string, Map<string, EngineerBlock>>();
  for (const pk of productOrder) {
    sections.set(pk, new Map());
  }

  function getBlock(product: string, engineer: string): EngineerBlock {
    if (!sections.has(product)) {
      sections.set(product, new Map());
    }
    const productMap = sections.get(product)!;
    if (!productMap.has(engineer)) {
      productMap.set(engineer, {
        name: engineer,
        completed_tickets: [],
        completed_prs: [],
        in_progress_tickets: [],
        in_progress_prs: [],
      });
    }
    return productMap.get(engineer)!;
  }

  for (const t of completedTickets) {
    const product = determineProduct(
      t,
      config,
      repoToProduct,
      prefixToProduct,
      ocpbugsSummaryRe,
      ticketIdRe,
      orgToProduct,
      componentToProduct,
    );
    getBlock(product, t.engineer).completed_tickets.push(t);
  }
  for (const p of completedOrphanPrs) {
    const product = determineProduct(
      p,
      config,
      repoToProduct,
      prefixToProduct,
      ocpbugsSummaryRe,
      ticketIdRe,
      orgToProduct,
      componentToProduct,
    );
    getBlock(product, p.engineer).completed_prs.push(p);
  }
  for (const t of ipTickets) {
    const product = determineProduct(
      t,
      config,
      repoToProduct,
      prefixToProduct,
      ocpbugsSummaryRe,
      ticketIdRe,
      orgToProduct,
      componentToProduct,
    );
    getBlock(product, t.engineer).in_progress_tickets.push(t);
  }
  for (const p of ipOrphanPrs) {
    const product = determineProduct(
      p,
      config,
      repoToProduct,
      prefixToProduct,
      ocpbugsSummaryRe,
      ticketIdRe,
      orgToProduct,
      componentToProduct,
    );
    getBlock(product, p.engineer).in_progress_prs.push(p);
  }

  const nameOrder = new Map(engineerNames.map((n, i) => [n, i]));
  for (const [pk, engineers] of sections) {
    const sorted = new Map(
      [...engineers.entries()].sort(
        (a, b) => (nameOrder.get(a[0]) ?? 99) - (nameOrder.get(b[0]) ?? 99),
      ),
    );
    sections.set(pk, sorted);
  }

  return sections;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const FULL_MONTH_NAMES = [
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

export function fmtDate(datestr: string): string {
  const dt = parseDate(datestr);
  if (!dt) return "";
  const month = MONTH_NAMES[dt.getUTCMonth()];
  const day = dt.getUTCDate();
  return `${month} ${day}`;
}

export function fmtReportDate(d: Date): string {
  const month = FULL_MONTH_NAMES[d.getUTCMonth()];
  const day = d.getUTCDate();
  const year = d.getUTCFullYear();
  return `${month} ${day}, ${year}`;
}

export function fmtReportDateRange(start: Date, end: Date): string {
  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    if (!isNaN(end.getTime())) return fmtReportDate(end);
    if (!isNaN(start.getTime())) return fmtReportDate(start);
    return "";
  }
  const sm = start.getUTCMonth();
  const sd = start.getUTCDate();
  const sy = start.getUTCFullYear();
  const em = end.getUTCMonth();
  const ed = end.getUTCDate();
  const ey = end.getUTCFullYear();
  if (sy === ey && sm === em) {
    return `${FULL_MONTH_NAMES[sm]} ${sd}-${ed}, ${sy}`;
  }
  if (sy === ey) {
    return `${FULL_MONTH_NAMES[sm]} ${sd} - ${FULL_MONTH_NAMES[em]} ${ed}, ${sy}`;
  }
  return `${FULL_MONTH_NAMES[sm]} ${sd}, ${sy} - ${FULL_MONTH_NAMES[em]} ${ed}, ${ey}`;
}
export { WAITING_STATUSES } from "./collector-helpers.js";

const DAY_MS = 86_400_000;

export function daysInStatus(iso: string, now: Date): number | null {
  const parsed = parseDate(iso);
  if (!parsed) return null;
  const days = Math.floor((now.getTime() - parsed.getTime()) / DAY_MS);
  return days < 0 ? 0 : days;
}

function fmtBackportNeeded(versions: string[]): string {
  if (versions.length === 0) return "";
  return ` — Backport needed: ${versions.join(", ")}`;
}

export function fmtPrLink(pr: PRItem, indent: number = 0): string {
  const prefix = "  ".repeat(indent) + "- ";
  const label = pr.source === "github" ? "PR" : "MR";
  const num = pr.source === "github" ? `#${pr.number}` : `!${pr.number}`;
  const mergedStr = pr.merged_at
    ? ` (merged ${fmtDate(pr.merged_at)})`
    : ` (opened ${fmtDate(pr.created_at)})`;
  const ccStr = fmtCustomerCases(pr.customer_cases);
  const bpStr = fmtBackportNeeded(pr.backport_needed);
  return `${prefix}[${label} ${num} - ${pr.title}](${pr.url})${mergedStr}${ccStr}${bpStr}`;
}

function fmtCustomerCases(cases: CustomerCase[]): string {
  if (cases.length === 0) return "";
  const names = cases.map((c) => c.customer_name || c.case_id);
  const label = names.length === 1 ? "Customer" : "Customers";
  return ` — ${label}: ${names.join(", ")}`;
}

export function fmtTicketLink(
  t: JiraItem,
  completed: boolean = true,
  now?: Date,
): string {
  const qaTag = t.role === "qa_contact" ? " (QA)" : "";
  const ccStr = fmtCustomerCases(t.customer_cases);
  const bpStr = fmtBackportNeeded(t.backport_needed);
  if (completed) {
    return `- [${t.key} - ${t.summary}](${t.url}) (resolved ${fmtDate(t.resolutiondate)})${qaTag}${ccStr}${bpStr}`;
  }
  const statusStr = t.status;
  const prioritySuffix =
    t.priority === "Blocker" || t.priority === "Critical"
      ? `, ${t.priority} priority`
      : "";
  let waiting = "";
  if (WAITING_STATUSES[t.status] && now) {
    const source = t.status_entered_date || t.statuscategorychangedate;
    const age = daysInStatus(source, now);
    if (age !== null) {
      waiting = `, waiting ${age}d`;
    }
  }
  return `- [${t.key} - ${t.summary}](${t.url}) (${statusStr}${prioritySuffix}${waiting})${qaTag}${ccStr}${bpStr}`;
}

export function fmtTestTaskSummary(testTickets: JiraItem[]): string {
  const versions = new Set<string>();
  for (const t of testTickets) {
    const matches = t.summary.matchAll(/cnv-(\d+\.\d+\.\d+)/gi);
    for (const m of matches) {
      versions.add(m[1]);
    }
  }
  const versionStr =
    versions.size > 0 ? [...versions].sort().join(", ") : "multiple versions";
  const links = testTickets
    .slice(0, 5)
    .map((t) => `[${t.key}](${t.url})`)
    .join(", ");
  const extra =
    testTickets.length > 5 ? `, and ${testTickets.length - 5} more` : "";
  return `- ${testTickets.length} CNV release test execution tasks completed — Tier 1/2 testing for CNV ${versionStr} (${links}${extra})`;
}

export function formatAdditionalContributions(
  prs: PRItem[],
  config: TeamConfig,
  ticketIdRe: RegExp,
): Map<string, PRItem[]> {
  const repoToProduct = buildRepoToProduct(config);
  const prefixToProduct = buildPrefixToProduct(config);
  const orgToProduct = buildOrgToProduct(config);
  const ocpbugsSummaryRe = buildOcpbugsSummaryRepoRe(config);
  const byProduct = new Map<string, PRItem[]>();

  for (const pr of prs) {
    const product = determineProduct(
      pr,
      config,
      repoToProduct,
      prefixToProduct,
      ocpbugsSummaryRe,
      ticketIdRe,
      orgToProduct,
    );
    const list = byProduct.get(product);
    if (list) {
      list.push(pr);
    } else {
      byProduct.set(product, [pr]);
    }
  }

  for (const list of byProduct.values()) {
    list.sort((a, b) => {
      const aTime = parseDate(a.merged_at)?.getTime();
      const bTime = parseDate(b.merged_at)?.getTime();
      if (aTime === undefined && bTime === undefined) return 0;
      if (aTime === undefined) return 1;
      if (bTime === undefined) return -1;
      return bTime - aTime;
    });
  }

  return byProduct;
}

export function fmtAdditionalPrLink(pr: PRItem): string {
  const label = pr.source === "github" ? "PR" : "MR";
  const num = pr.source === "github" ? `#${pr.number}` : `!${pr.number}`;
  return `- [${label} ${num} - ${pr.title}](${pr.url}) (merged ${fmtDate(pr.merged_at)}) by @${pr.engineer}`;
}

export function formatCompletedSection(
  sections: Map<string, Map<string, EngineerBlock>>,
  config: TeamConfig,
  additionalByProduct: Map<string, PRItem[]> = new Map(),
): string {
  const lines: string[] = [];
  const productNames = new Map(config.products.map((p) => [p.key, p.name]));
  productNames.set("Other", "Cross-Product & General");

  for (const [pk, engineers] of sections) {
    let hasCompleted = false;
    for (const [, block] of engineers) {
      if (
        block.completed_tickets.length > 0 ||
        block.completed_prs.length > 0
      ) {
        hasCompleted = true;
        break;
      }
    }
    const additional = additionalByProduct.get(pk) ?? [];
    if (!hasCompleted && additional.length === 0) continue;

    const pn = productNames.get(pk) ?? pk;
    lines.push(pn !== pk ? `\n### ${pk} (${pn})\n` : `\n### ${pk}\n`);

    for (const [engName, block] of engineers) {
      if (
        block.completed_tickets.length === 0 &&
        block.completed_prs.length === 0
      )
        continue;
      lines.push(`**${engName}:**`);

      const { consolidate, testTickets, otherTickets } =
        shouldConsolidateTestTasks(block.completed_tickets);

      for (const t of otherTickets) {
        lines.push(fmtTicketLink(t, true));
        for (const pr of t.nested_prs) {
          lines.push(fmtPrLink(pr, 1));
        }
      }

      if (consolidate && testTickets.length > 0) {
        lines.push(fmtTestTaskSummary(testTickets));
      } else if (testTickets.length > 0) {
        for (const t of testTickets) {
          lines.push(fmtTicketLink(t, true));
        }
      }

      for (const pr of block.completed_prs) {
        lines.push(fmtPrLink(pr, 0));
      }

      lines.push("");
    }

    if (additional.length > 0) {
      lines.push("**Additional Contributions:**");
      for (const pr of additional) lines.push(fmtAdditionalPrLink(pr));
      lines.push("");
    }
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Pending counts helpers
// ---------------------------------------------------------------------------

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

export function buildPendingJqlWithoutFilter(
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

export function buildPendingJqlLink(
  cloudId: string,
  teamFilterId: string,
  projectNames: string[],
  statusClause: string,
  issuetype: "Bug" | "Story",
): string {
  const jql = buildPendingJql(
    teamFilterId,
    projectNames,
    statusClause,
    issuetype,
  );
  return `https://${cloudId}/issues/?jql=${encodeURIComponent(jql)}`;
}

export function buildPendingJqlLinkForReport(
  cloudId: string,
  teamFilterId: string,
  projectNames: string[],
  statusClause: string,
  issuetype: "Bug" | "Story",
  filterFallback: boolean,
): string {
  const jql = filterFallback
    ? buildPendingJqlWithoutFilter(projectNames, statusClause, issuetype)
    : buildPendingJql(teamFilterId, projectNames, statusClause, issuetype);
  return `https://${cloudId}/issues/?jql=${encodeURIComponent(jql)}`;
}

function formatPendingBlockquote(
  productKey: string,
  counts: PendingProductCounts | undefined,
  config: TeamConfig,
): string | null {
  if (!counts) return null;
  const total =
    counts.qa.bug +
    counts.qa.story +
    counts.modified.bug +
    counts.modified.story;
  if (total === 0) return "> **Awaiting verification:** none pending";
  const teamFilterId = config.jira.team_filter_id;
  if (!teamFilterId) return null;
  const projects = PENDING_PRODUCT_PROJECTS[productKey];
  if (!projects) return null;
  const cloudId = config.jira.cloud_id;
  const qaBugLink = buildPendingJqlLink(
    cloudId,
    teamFilterId,
    projects,
    QA_STATUS_CLAUSE,
    "Bug",
  );
  const qaStoryLink = buildPendingJqlLink(
    cloudId,
    teamFilterId,
    projects,
    QA_STATUS_CLAUSE,
    "Story",
  );
  const modBugLink = buildPendingJqlLink(
    cloudId,
    teamFilterId,
    projects,
    MODIFIED_STATUS_CLAUSE,
    "Bug",
  );
  const modStoryLink = buildPendingJqlLink(
    cloudId,
    teamFilterId,
    projects,
    MODIFIED_STATUS_CLAUSE,
    "Story",
  );
  return (
    `> **Awaiting verification:** Bugs ON_QA: [${counts.qa.bug}](${qaBugLink}) ` +
    `· Stories ON_QA: [${counts.qa.story}](${qaStoryLink}) ` +
    `— Bugs in Modified: [${counts.modified.bug}](${modBugLink}) ` +
    `· Stories in Modified: [${counts.modified.story}](${modStoryLink})`
  );
}

export function formatInProgressSection(
  sections: Map<string, Map<string, EngineerBlock>>,
  config: TeamConfig,
  now?: Date,
  pendingCounts?: PendingCounts | null,
): string {
  const lines: string[] = [];
  const productNames = new Map(config.products.map((p) => [p.key, p.name]));
  productNames.set("Other", "Cross-Product & General");

  for (const [pk, engineers] of sections) {
    let hasIp = false;
    for (const [, block] of engineers) {
      if (
        block.in_progress_tickets.length > 0 ||
        block.in_progress_prs.length > 0
      ) {
        hasIp = true;
        break;
      }
    }
    if (!hasIp) continue;

    if (lines.length === 0) lines.push("");
    const pn = productNames.get(pk) ?? pk;
    lines.push(pn !== pk ? `### ${pk} (${pn})` : `### ${pk}`);
    lines.push("");
    // Awaiting-verification blockquote directly under heading; skip if absent.
    if (pendingCounts) {
      const pendingLine = formatPendingBlockquote(
        pk,
        pendingCounts[pk],
        config,
      );
      if (pendingLine) {
        lines.push(pendingLine);
        lines.push("");
      }
    }

    for (const [engName, block] of engineers) {
      if (
        block.in_progress_tickets.length === 0 &&
        block.in_progress_prs.length === 0
      )
        continue;
      lines.push(`**${engName}:**`);

      for (const t of block.in_progress_tickets) {
        lines.push(fmtTicketLink(t, false, now));
        for (const pr of t.nested_prs) {
          lines.push(fmtPrLink(pr, 1));
        }
      }

      for (const pr of block.in_progress_prs) {
        lines.push(fmtPrLink(pr, 0));
      }

      lines.push("");
    }
  }

  return lines.join("\n").trimEnd();
}

// ---------------------------------------------------------------------------
// Key highlights
// ---------------------------------------------------------------------------

function cleanSummary(summary: string): string {
  let s = summary.replace(/^\[(?:UI|QE|RFE|TP)\]\s*/i, "");
  s = s.replace(/^\[(?:UI|QE|RFE|TP)\]\s*/i, "");
  s = s.replace(/^\[tackle2-ui#\d+\]\s*/, "");
  s = s.trim();
  if (
    s.length > 0 &&
    s[0] === s[0].toUpperCase() &&
    (s.length < 2 || s[1] !== s[1].toUpperCase())
  ) {
    s = s[0].toLowerCase() + s.slice(1);
  }
  return s;
}

function isFillerTicket(summary: string): boolean {
  return /AI Challenge|Polarion test plan/i.test(summary);
}

function extractCveLibs(texts: string[]): string[] {
  const libPatterns: [RegExp, string][] = [
    [/\blodash\b/, "lodash"],
    [/\bimmutable\b/, "immutable"],
    [/\baxios\b/, "axios"],
    [/\bfast-xml-parser\b/, "fast-xml-parser"],
    [/\bqs\b/, "qs"],
    [/\bfollow-redirects\b/, "follow-redirects"],
    [/\breact.router\b/, "react-router"],
  ];
  const found: string[] = [];
  const combined = texts.join(" ").toLowerCase();
  for (const [pattern, name] of libPatterns) {
    if (pattern.test(combined)) {
      found.push(name);
    }
  }
  return found;
}

export interface CustomerHighlight {
  key: string;
  url: string;
  summary: string;
  customers: string[];
}

export interface BackportHighlight {
  key: string;
  url: string;
  summary: string;
  needed: string[];
}

export interface HighlightData {
  cve: { count: number; products: string[]; libraries: string[] } | null;
  testing: { versions: string[] } | null;
  features: Map<string, string[]>;
  bugs: Map<string, string[]>;
  customerTickets: Map<string, CustomerHighlight[]>;
  resolvedCustomerTickets: Map<string, CustomerHighlight[]>;
  backports: Map<string, BackportHighlight[]>;
}

export function computeHighlightData(
  sections: Map<string, Map<string, EngineerBlock>>,
): HighlightData {
  let cveCount = 0;
  const cveProducts = new Set<string>();
  const cveTexts: string[] = [];
  const testVersions = new Set<string>();
  const features = new Map<string, string[]>();
  const bugs = new Map<string, string[]>();
  const customerTickets = new Map<string, CustomerHighlight[]>();
  const resolvedCustomerTickets = new Map<string, CustomerHighlight[]>();
  const backports = new Map<string, BackportHighlight[]>();

  for (const [pk, engineers] of sections) {
    for (const [, block] of engineers) {
      for (const t of block.in_progress_tickets) {
        if (t.customer_cases.length > 0) {
          if (!customerTickets.has(pk)) customerTickets.set(pk, []);
          const names = [
            ...new Set(
              t.customer_cases.map((c) => c.customer_name || c.case_id),
            ),
          ];
          customerTickets.get(pk)!.push({
            key: t.key,
            url: t.url,
            summary: cleanSummary(t.summary),
            customers: names,
          });
        }
      }

      for (const t of block.completed_tickets) {
        if (t.customer_cases.length > 0) {
          if (!resolvedCustomerTickets.has(pk))
            resolvedCustomerTickets.set(pk, []);
          const names = [
            ...new Set(
              t.customer_cases.map((c) => c.customer_name || c.case_id),
            ),
          ];
          resolvedCustomerTickets.get(pk)!.push({
            key: t.key,
            url: t.url,
            summary: cleanSummary(t.summary),
            customers: names,
          });
        }

        if (t.backport_needed.length > 0) {
          if (!backports.has(pk)) backports.set(pk, []);
          backports.get(pk)!.push({
            key: t.key,
            url: t.url,
            summary: cleanSummary(t.summary),
            needed: t.backport_needed,
          });
        }

        const isTest = /^\[(?:TIER|POST|STAGE)/i.test(t.summary);
        const isCve = t.summary.toUpperCase().includes("CVE");
        if (isTest) {
          const matches = t.summary.matchAll(/cnv-(\d+\.\d+\.\d+)/gi);
          for (const m of matches) {
            testVersions.add(m[1]);
          }
        } else if (isCve) {
          cveCount += 1 + t.nested_prs.length;
          cveProducts.add(pk);
          cveTexts.push(t.summary);
          for (const pr of t.nested_prs) {
            cveTexts.push(pr.title);
          }
        } else if (!isFillerTicket(t.summary)) {
          if (t.issuetype === "Story" || t.issuetype === "Epic") {
            if (!features.has(pk)) features.set(pk, []);
            features.get(pk)!.push(cleanSummary(t.summary));
          } else if (t.issuetype === "Bug") {
            if (!bugs.has(pk)) bugs.set(pk, []);
            bugs.get(pk)!.push(cleanSummary(t.summary));
          }
        }
      }

      for (const pr of block.completed_prs) {
        if (pr.title.toUpperCase().includes("CVE")) {
          cveCount++;
          cveProducts.add(pk);
          cveTexts.push(pr.title);
        }
        if (pr.backport_needed.length > 0) {
          if (!backports.has(pk)) backports.set(pk, []);
          const ticketIds = pr.title.match(/[A-Z]+-\d+/);
          const key = ticketIds ? ticketIds[0] : `PR #${pr.number}`;
          backports.get(pk)!.push({
            key,
            url: pr.url,
            summary: cleanSummary(pr.title),
            needed: pr.backport_needed,
          });
        }
      }
    }
  }

  return {
    cve:
      cveCount > 0
        ? {
            count: cveCount,
            products: [...cveProducts].sort(),
            libraries: extractCveLibs(cveTexts),
          }
        : null,
    testing:
      testVersions.size > 0 ? { versions: [...testVersions].sort() } : null,
    features,
    bugs,
    customerTickets,
    resolvedCustomerTickets,
    backports,
  };
}

export function formatHighlightContext(
  data: HighlightData,
  sections?: Map<string, Map<string, EngineerBlock>>,
): string {
  const lines: string[] = ["--- Highlight Context ---"];

  if (!sections) {
    if (data.cve) {
      const libStr =
        data.cve.libraries.length > 0
          ? ` (${data.cve.libraries.join(", ")})`
          : "";
      lines.push(
        `  CVE: ${data.cve.count} fixes across ${data.cve.products.join(", ")}${libStr}`,
      );
    }
    if (data.testing) {
      lines.push(
        `  Testing: CNV Tier 1/2 for ${data.testing.versions.join(", ")}`,
      );
    }
    const fmtMap = (label: string, m: Map<string, string[]>) => {
      const parts = [...m.entries()]
        .filter(([, v]) => v.length > 0)
        .map(([k, v]) => `${k} (${v.length})`);
      if (parts.length > 0) lines.push(`  ${label}: ${parts.join(", ")}`);
    };
    fmtMap("Features", data.features);
    fmtMap("Bugs", data.bugs);
    return lines.join("\n");
  }

  for (const [pk, engineers] of sections) {
    const completed: string[] = [];
    const inProgress: string[] = [];
    const notable: string[] = [];

    for (const [, block] of engineers) {
      for (const t of block.completed_tickets) {
        completed.push(cleanSummary(t.summary));
        if (t.summary.toUpperCase().includes("CVE")) notable.push(t.summary);
      }
      for (const pr of block.completed_prs) {
        completed.push(cleanSummary(pr.title));
        if (pr.title.toUpperCase().includes("CVE")) notable.push(pr.title);
      }
      for (const t of block.in_progress_tickets) {
        inProgress.push(cleanSummary(t.summary));
      }
      for (const pr of block.in_progress_prs) {
        inProgress.push(cleanSummary(pr.title));
      }
    }

    if (completed.length === 0 && inProgress.length === 0) continue;

    lines.push("");
    lines.push(`### ${pk}`);
    if (completed.length > 0) {
      lines.push(`Completed (${completed.length}): ${completed.join("; ")}`);
    }
    if (inProgress.length > 0) {
      lines.push(
        `In Progress (${inProgress.length}): ${inProgress.join("; ")}`,
      );
    }
    if (notable.length > 0) {
      lines.push(`Notable: ${notable.join("; ")}`);
    }

    const custEntries = data.customerTickets.get(pk);
    if (custEntries && custEntries.length > 0) {
      const parts = custEntries.map(
        (e) => `${e.summary} (${e.customers.join(", ")})`,
      );
      lines.push(
        `Customer-impacting (${custEntries.length}): ${parts.join("; ")}`,
      );
    }

    const resolvedCustEntries = data.resolvedCustomerTickets.get(pk);
    if (resolvedCustEntries && resolvedCustEntries.length > 0) {
      const parts = resolvedCustEntries.map(
        (e) => `[${e.key}](${e.url}) ${e.summary} (${e.customers.join(", ")})`,
      );
      lines.push(
        `Resolved customer-impacting (${resolvedCustEntries.length}): ${parts.join("; ")}`,
      );
    }

    const bpEntries = data.backports.get(pk);
    if (bpEntries && bpEntries.length > 0) {
      const parts = bpEntries.map(
        (e) =>
          `[${e.key}](${e.url}) ${e.summary} (needs: ${e.needed.join(", ")})`,
      );
      lines.push(`Backport needed (${bpEntries.length}): ${parts.join("; ")}`);
    }
  }

  const highlightBullets: string[] = [];
  if (data.cve) {
    highlightBullets.push(
      `  CVE batch: ${data.cve.count} fixes across ${data.cve.products.join(", ")}`,
    );
  }
  for (const [pk, items] of data.features) {
    if (items.length > 0)
      highlightBullets.push(
        `  ${pk} features (${items.length}): ${items.slice(0, 3).join("; ")}`,
      );
  }
  for (const [, entries] of data.resolvedCustomerTickets) {
    for (const e of entries) {
      highlightBullets.push(
        `  Resolved customer issue: [${e.key}](${e.url}) ${e.summary} (${e.customers.join(", ")})`,
      );
    }
  }
  for (const [, entries] of data.backports) {
    for (const e of entries) {
      if (e.needed.length >= 3) {
        highlightBullets.push(
          `  Backport risk: [${e.key}](${e.url}) ${e.summary} (needs: ${e.needed.join(", ")})`,
        );
      }
    }
  }

  if (highlightBullets.length > 0) {
    lines.push("");
    lines.push("--- Highlights Context ---");
    lines.push(
      "Write 2-4 bullets (150-200 words max) for ## Summary > ### Highlights.",
    );
    lines.push(
      "Only completed milestones. Peer-VP test: would a peer VP mention this?",
    );
    lines.push(...highlightBullets);
  }

  return lines.join("\n");
}

export function generateHighlights(
  sections: Map<string, Map<string, EngineerBlock>>,
): string[] {
  const data = computeHighlightData(sections);
  const highlights: string[] = [];

  if (data.cve) {
    const libStr =
      data.cve.libraries.length > 0
        ? ` for ${data.cve.libraries.join(", ")}`
        : "";
    highlights.push(
      `- CVE remediation across ${data.cve.products.join(" and ")} — ${data.cve.count} fixes shipped${libStr}`,
    );
  }

  if (data.testing) {
    highlights.push(
      `- Completed Tier 1/2 release testing for CNV ${data.testing.versions.join(", ")}`,
    );
  }

  for (const [pk, items] of data.features) {
    if (items.length > 0) {
      const detail = items.slice(0, 3).join("; ");
      highlights.push(`- ${pk} feature delivery: ${detail}`);
    }
  }

  for (const [pk, items] of data.bugs) {
    if (items.length > 0) {
      const detail = items.slice(0, 3).join("; ");
      highlights.push(`- ${pk} bug fixes: ${detail}`);
    }
  }

  for (const [, entries] of data.customerTickets) {
    for (const e of entries) {
      highlights.push(
        `- Customer-impacting issue in progress: [${e.key}](${e.url}) ${e.summary} (${e.customers.join(", ")})`,
      );
    }
  }

  for (const [, entries] of data.resolvedCustomerTickets) {
    for (const e of entries) {
      highlights.push(
        `- Resolved customer issue: [${e.key}](${e.url}) ${e.summary} (${e.customers.join(", ")})`,
      );
    }
  }

  for (const [, entries] of data.backports) {
    for (const e of entries) {
      if (e.needed.length >= 3) {
        highlights.push(
          `- Backport risk: [${e.key}](${e.url}) ${e.summary} (needs: ${e.needed.join(", ")})`,
        );
      }
    }
  }

  return highlights.slice(0, 4);
}

// ---------------------------------------------------------------------------
// CLI argument parsing
// ---------------------------------------------------------------------------

interface CliArgs {
  date: string;
  cacheDir: string;
  output: string | null;
  config: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    date: "",
    cacheDir: "agents/weekly-team-update/data/cache",
    output: null,
    config: "agents/weekly-team-update/data/team-config.json",
  };

  for (let i = 2; i < argv.length; i++) {
    switch (argv[i]) {
      case "--date":
        args.date = argv[++i];
        break;
      case "--cache-dir":
        args.cacheDir = argv[++i];
        break;
      case "--output":
        args.output = argv[++i];
        break;
      case "--config":
        args.config = argv[++i];
        break;
    }
  }

  if (!args.date) {
    process.stderr.write(
      `${RED}ERROR: --date is required (YYYY-MM-DD)${RESET}\n`,
    );
    process.exit(1);
  }

  return args;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export function main(argv: string[] = process.argv): void {
  const args = parseArgs(argv);

  const reportDate = new Date(args.date + "T00:00:00Z");
  if (isNaN(reportDate.getTime())) {
    process.stderr.write(
      `${RED}ERROR: invalid date format: ${args.date} (use YYYY-MM-DD)${RESET}\n`,
    );
    process.exit(1);
  }

  const windowStart = new Date(reportDate.getTime() - 7 * 24 * 60 * 60 * 1000);
  const windowEnd = new Date(reportDate.getTime() + 1 * 24 * 60 * 60 * 1000);
  const cacheDir = args.cacheDir;
  const outputPath =
    args.output ??
    `agents/weekly-team-update/data/output/weekly-update-${args.date}.md`;

  const config = loadConfig(args.config);
  const ticketIdRe = buildTicketIdRe(config);

  // Load data
  console.log(`Loading CSVs from ${cacheDir}/...`);
  const jiraDisplayToName = buildJiraDisplayToName(config);
  const githubPrs = loadGithubPrs(cacheDir, jiraDisplayToName);
  const gitlabMrs = loadGitlabMrs(cacheDir, jiraDisplayToName);
  const jiraTickets = loadJiraTickets(cacheDir, config);
  const customerCases = loadCustomerCases(cacheDir);
  mergeCustomerCases(jiraTickets, customerCases);
  const cloneLinks = loadCloneLinks(cacheDir);
  const hierarchyPath = resolve(cacheDir, "jira-hierarchy.csv");
  const hierarchyNodes = new Map<string, HierarchyNode>();
  if (existsSync(hierarchyPath)) {
    for (const row of loadCsvFile(hierarchyPath)) {
      hierarchyNodes.set(row.key, {
        key: row.key,
        summary: row.summary,
        issue_type: row.issue_type,
        parent_key: row.parent_key,
      });
    }
  }
  // Optional pending counts (written by fetch-data.ts); absent -> skip blockquotes silently.
  let pendingCounts: PendingCounts | null = null;
  const pendingPath = resolve(cacheDir, "pending-counts.json");
  if (existsSync(pendingPath)) {
    try {
      const raw = JSON.parse(readFileSync(pendingPath, "utf-8")) as Record<
        string,
        unknown
      >;
      // New shape: { counts: PendingCounts, filterFallback: boolean } or legacy flat map
      if (raw && typeof raw === "object" && "counts" in raw) {
        pendingCounts = (raw as { counts: PendingCounts }).counts;
      } else {
        pendingCounts = raw as unknown as PendingCounts;
      }
    } catch {
      pendingCounts = null;
    }
  }

  const allPrs = [...githubPrs, ...gitlabMrs];

  console.log(`  GitHub PRs: ${githubPrs.length} rows`);
  console.log(`  GitLab MRs: ${gitlabMrs.length} rows`);
  console.log(`  Jira tickets: ${jiraTickets.length} rows`);
  console.log(`  Customer cases: ${customerCases.size} tickets with cases`);
  console.log(`  Clone links: ${cloneLinks.size} tickets with clones`);

  // Validate
  const { warnings, errors } = validateData(
    githubPrs,
    gitlabMrs,
    jiraTickets,
    config,
  );
  if (errors.length > 0) {
    for (const e of errors) {
      process.stderr.write(`${RED}ERROR: ${e}${RESET}\n`);
    }
    process.stderr.write(
      `\n${RED}Cannot generate report — fix data issues above and retry.${RESET}\n`,
    );
    process.exit(2);
  }

  // Filter
  const teamPrs = allPrs.filter((p) => !p.external);
  const externalPrs = allPrs.filter((p) => p.external);
  const completedPrs = filterCompletedPrs(teamPrs, windowStart, windowEnd);
  const prCutoff = new Date(reportDate.getTime() - 30 * 24 * 60 * 60 * 1000);
  const openPrs = filterOpenPrs(teamPrs, prCutoff, windowEnd);
  const additionalByProduct = formatAdditionalContributions(
    filterCompletedPrs(externalPrs, windowStart, windowEnd),
    config,
    ticketIdRe,
  );
  const completedJiraAll = filterCompletedJira(
    jiraTickets,
    windowStart,
    windowEnd,
  );
  const { kept: completedJira, removed: botClosed } = filterBotClosedTickets(
    completedJiraAll,
    config.bot_accounts ?? [],
  );
  if (botClosed.length > 0) {
    console.log(
      `  Excluded ${botClosed.length} bot-closed ticket(s): ${botClosed.map((t) => t.key).join(", ")}`,
    );
  }
  const sprintPattern = config.sprint_name_pattern
    ? new RegExp(config.sprint_name_pattern)
    : undefined;
  const repoToProduct = buildRepoToProduct(config);
  const prefixToProduct = buildPrefixToProduct(config);
  const ocpbugsSummaryRe = buildOcpbugsSummaryRepoRe(config);
  const orgToProduct = buildOrgToProduct(config);
  const componentToProduct = buildComponentToProduct(config);
  const sprintTrackedProducts = new Set(
    config.products.filter((p) => p.sprint_tracked !== false).map((p) => p.key),
  );
  const requiresSprint = (t: JiraItem): boolean =>
    sprintTrackedProducts.has(
      determineProduct(
        t,
        config,
        repoToProduct,
        prefixToProduct,
        ocpbugsSummaryRe,
        ticketIdRe,
        orgToProduct,
        componentToProduct,
      ),
    );
  const requiresStarted = (t: JiraItem): boolean => !requiresSprint(t);
  const ipJira = filterInProgressJira(
    jiraTickets,
    sprintPattern,
    requiresSprint,
    requiresStarted,
  );

  const wsStr = windowStart.toISOString().slice(0, 10);
  const rdStr = reportDate.toISOString().slice(0, 10);
  console.log(`\nFiltered (7-day window ${wsStr} to ${rdStr}):`);
  console.log(`  Completed PRs/MRs: ${completedPrs.length}`);
  console.log(`  Open PRs/MRs: ${openPrs.length}`);
  console.log(`  Jira resolved (Done): ${completedJira.length}`);
  console.log(`  Jira in progress: ${ipJira.length}`);

  if (completedJira.length === 0) {
    warnings.push(
      "0 Jira tickets resolved in window — report may be incomplete",
    );
  }

  // Nest PRs under Jira tickets
  const { tickets: completedTickets, orphanPrs: completedOrphanPrs } =
    nestPrsUnderTickets(completedPrs, completedJira, ticketIdRe);
  const { tickets: ipTickets, orphanPrs: ipOrphanPrs } = nestInProgress(
    openPrs,
    ipJira,
    ticketIdRe,
  );

  // Backport detection and customer/backport propagation to orphan PRs
  applyBackportDetection(jiraTickets, cloneLinks, config);
  propagateToOrphanPrs(completedOrphanPrs, jiraTickets, ticketIdRe);
  propagateToOrphanPrs(ipOrphanPrs, jiraTickets, ticketIdRe);

  const visibleCompletedTickets = filterGithubSyncedTickets(
    completedTickets,
    config,
  );

  const nestedCount = visibleCompletedTickets.reduce(
    (s, t) => s + t.nested_prs.length,
    0,
  );
  const ticketsWithPrs = visibleCompletedTickets.filter(
    (t) => t.nested_prs.length > 0,
  ).length;
  console.log(
    `\nNesting: ${nestedCount} PRs nested under ${ticketsWithPrs} Jira tickets`,
  );

  // Organize by product
  const sections = organize(
    visibleCompletedTickets,
    completedOrphanPrs,
    ipTickets,
    ipOrphanPrs,
    config,
    ticketIdRe,
  );

  // Compute highlight data (printed to stdout for agent consumption)
  const highlightData = computeHighlightData(sections);
  const hierarchyWork: HierarchyWork[] = [];
  for (const [product, engineers] of sections) {
    for (const block of engineers.values()) {
      for (const [tickets, completed] of [
        [block.completed_tickets, true],
        [block.in_progress_tickets, false],
      ] as const) {
        for (const ticket of tickets) {
          hierarchyWork.push({
            product,
            key: ticket.key,
            summary: ticket.summary,
            kind: ticket.issuetype,
            completed,
          });
        }
      }
      for (const [prs, completed] of [
        [block.completed_prs, true],
        [block.in_progress_prs, false],
      ] as const) {
        for (const pr of prs) {
          const key = extractTicketIds(pr.title, ticketIdRe).find((id) =>
            hierarchyNodes.has(id),
          );
          if (key)
            hierarchyWork.push({
              product,
              key,
              summary: pr.title,
              kind: "PR",
              completed,
            });
        }
      }
    }
  }

  const reportLines: string[] = [
    `# ${config.report_title}`,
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
    for (const w of warnings) {
      reportLines.push(`- ${w}`);
    }
    reportLines.push("");
  }

  reportLines.push("## Completed This Week");
  reportLines.push(
    formatCompletedSection(sections, config, additionalByProduct),
  );

  reportLines.push("## In Progress");
  reportLines.push(
    formatInProgressSection(sections, config, windowEnd, pendingCounts),
  );

  const reportText = reportLines.join("\n") + "\n";

  // Save
  const outputDir = dirname(outputPath);
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(outputPath, reportText);
  console.log(`\n${GREEN}Report saved to ${outputPath}${RESET}`);

  // Summary
  const totalCompleted = completedPrs.length + completedJira.length;
  const totalIp = openPrs.length + ipJira.length;
  console.log(`\n--- Report Statistics ---`);
  console.log(
    `  GitHub PRs merged: ${completedPrs.filter((p) => p.source === "github").length}`,
  );
  console.log(
    `  Additional PRs (outside team): ${[...additionalByProduct.values()].reduce((n, l) => n + l.length, 0)}`,
  );
  console.log(
    `  GitLab MRs merged: ${completedPrs.filter((p) => p.source === "gitlab").length}`,
  );
  console.log(`  Jira tickets closed (Done): ${completedJira.length}`);
  console.log(`  Total completed items: ${totalCompleted}`);
  console.log(`  Total in-progress items: ${totalIp}`);
  console.log(`  Date range: ${wsStr} to ${rdStr}`);
  console.log(`\n${formatHighlightContext(highlightData, sections)}`);
  console.log(
    `\n${formatHierarchyContext(
      hierarchyWork,
      hierarchyNodes,
      config.jira.base_url,
      config.products.map((product) => product.key),
    )}`,
  );

  if (warnings.length > 0) {
    process.stderr.write(
      `\n${YELLOW}Warnings present — review report before sharing.${RESET}\n`,
    );
    process.exit(3);
  }

  process.exit(0);
}

// Run if executed directly
const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(import.meta.url.replace("file://", ""));
if (isMain) {
  main();
}
