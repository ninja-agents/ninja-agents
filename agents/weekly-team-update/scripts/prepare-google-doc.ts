#!/usr/bin/env tsx
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { marked, type MarkedToken, type Token, type Tokens } from "marked";
import { extractSummary } from "./prepare-summary.js";

interface Target {
  tab_id: string;
}
interface Range extends Target {
  start_index: number;
  end_index: number;
}
interface TextStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  font_size?: number;
  font_family?: string;
  font_weight?: number;
  text_color?: string;
  background_color?: string;
  clear_link?: boolean;
  link_url?: string;
  baseline_offset?: string;
  small_caps?: boolean;
}
export type GoogleDocOperation =
  | (Target & { type: "insert_text"; index: number; text: string })
  | (Target & {
      type: "insert_table";
      index: number;
      rows: number;
      columns: number;
    })
  | (Range & TextStyle & { type: "format_text" })
  | (Range & {
      type: "update_paragraph_style";
      heading_level: number;
      alignment?: string;
      indent_start?: number;
      indent_end?: number;
      indent_first_line?: number;
      space_above?: number;
      space_below?: number;
      line_spacing?: number;
      keep_with_next?: boolean;
      page_break_before?: boolean;
    })
  | (Range & {
      type: "create_bullet_list";
      list_type: "NONE" | "ORDERED" | "UNORDERED";
      nesting_level?: number;
      paragraph_start_indices?: number[];
    })
  | (Range & { type: "create_named_range"; name: string });

export interface PreparedGoogleDocReport {
  reportDate: string;
  reportHash: string;
  markerName: string;
  expectedMarkdown: string;
  insertedLength: number;
  operations: GoogleDocOperation[];
}
interface GoogleDocTarget {
  document_id: string;
  tab_id: string;
  user_google_email: string;
}
interface Artifact extends PreparedGoogleDocReport {
  sourcePath: string;
  mcpArguments: {
    document_id: string;
    operations: GoogleDocOperation[];
  };
}
interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strikethrough?: boolean;
  code?: boolean;
  link?: string;
}
interface Paragraph {
  type: "paragraph";
  spans: Span[];
  heading: number;
  quote: number;
  list?: { type: "ORDERED" | "UNORDERED"; level: number; checked?: boolean };
}
interface Table {
  type: "table";
  rows: Span[][][];
}
type Block = Paragraph | Table;
const separator = "────────────────────";
const requiredSections = [
  "Summary",
  "Completed This Week",
  "In Progress",
  "Recommendations",
];
const outputDirectory = resolve(import.meta.dirname, "../data/output");

class PreparationError extends Error {}
function fail(message: string): never {
  throw new PreparationError(message);
}
function validDate(date: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    date.slice(0, 4) !== "0000" &&
    !Number.isNaN(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
  );
}
function safeText(text: string): string {
  // insertText strips these ranges, invalidating every subsequent UTF-16 offset.
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      code <= 8 ||
      (code >= 12 && code <= 31) ||
      (code >= 0xe000 && code <= 0xf8ff)
    )
      fail("Unsupported stripped character");
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff))
        fail("Invalid Unicode surrogate");
    } else if (code >= 0xdc00 && code <= 0xdfff)
      fail("Invalid Unicode surrogate");
  }
  return text;
}
function decodeText(text: string): string {
  const entities: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00a0",
  };
  return text.replace(
    /&(#x[\da-f]+|#\d+|[a-z][a-z\d]+);/gi,
    (_, name: string) => {
      if (name[0] === "#") {
        const value =
          name[1].toLowerCase() === "x"
            ? parseInt(name.slice(2), 16)
            : Number(name.slice(1));
        if (value > 0x10ffff || value < 1) fail("Invalid character reference");
        return String.fromCodePoint(value);
      }
      if (!(name in entities)) fail("Unsupported character reference");
      return entities[name];
    },
  );
}
function linkDestination(value: string): string {
  const href = decodeText(value);
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return fail("Invalid link destination");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    /\s/u.test(href)
  )
    fail("Unsupported link scheme or destination");
  return safeText(href);
}
function inline(tokens: Token[], inherited: Omit<Span, "text"> = {}): Span[] {
  const result: Span[] = [];
  for (const generic of tokens) {
    const token = generic as MarkedToken;
    switch (token.type) {
      case "text":
        if (token.tokens) result.push(...inline(token.tokens, inherited));
        else
          result.push({
            ...inherited,
            text: safeText(decodeText(token.text).replace(/\n/g, " ")),
          });
        break;
      case "escape":
        result.push({ ...inherited, text: safeText(token.text) });
        break;
      case "codespan":
        result.push({ ...inherited, code: true, text: safeText(token.text) });
        break;
      case "strong":
        result.push(...inline(token.tokens, { ...inherited, bold: true }));
        break;
      case "em":
        result.push(...inline(token.tokens, { ...inherited, italic: true }));
        break;
      case "del":
        result.push(
          ...inline(token.tokens, { ...inherited, strikethrough: true }),
        );
        break;
      case "link":
        result.push(
          ...inline(token.tokens, {
            ...inherited,
            link: linkDestination(token.href),
          }),
        );
        break;
      case "br":
        result.push({ ...inherited, text: "\n" });
        break;
      case "html":
        if (!/^<br\s*\/?\s*>$/i.test(token.text.trim()))
          fail("Unsupported token: html");
        result.push({ ...inherited, text: "\n" });
        break;
      default:
        fail(`Unsupported token: ${token.type}`);
    }
  }
  return result;
}
function plain(spans: Span[]): string {
  return spans.map((span) => span.text).join("");
}
function paragraph(
  spans: Span[],
  heading = 0,
  quote = 0,
  list?: Paragraph["list"],
): Paragraph {
  return {
    type: "paragraph",
    spans,
    heading,
    quote,
    ...(list ? { list } : {}),
  };
}
function blocks(
  tokens: Token[],
  quote = 0,
  list?: Paragraph["list"],
  retainedContent = false,
): Block[] {
  const result: Block[] = [];
  for (const generic of tokens) {
    const token = generic as MarkedToken;
    switch (token.type) {
      case "space":
      case "def":
        break;
      case "checkbox":
        if (!retainedContent || list?.checked !== token.checked)
          fail("Unsupported token: checkbox");
        // Checked state is retained on the surrounding list paragraph.
        break;
      case "heading":
        result.push(paragraph(inline(token.tokens), token.depth, quote, list));
        break;
      case "paragraph":
      case "text":
        result.push(
          paragraph(
            inline(
              token.tokens ?? [
                { type: "text", raw: token.raw, text: token.text },
              ],
            ),
            0,
            quote,
            list,
          ),
        );
        break;
      case "list": {
        const level = list ? list.level + 1 : 0;
        if (level > 8) fail("Unsupported list nesting depth");
        for (const item of token.items) {
          if (item.task && !retainedContent)
            fail("Unsupported token: task list");
          const children = blocks(
            item.tokens,
            quote,
            {
              type: token.ordered ? "ORDERED" : "UNORDERED",
              level,
              ...(item.task ? { checked: item.checked === true } : {}),
            },
            retainedContent,
          );
          // Continuation paragraphs are indented, not new bullets. Nested lists retain their own bullets.
          let first = true;
          for (const child of children) {
            if (child.type === "paragraph" && child.list?.level === level) {
              if (!first) {
                delete child.list;
                child.quote += level + 1;
              }
              first = false;
            }
            result.push(child);
          }
        }
        break;
      }
      case "blockquote":
        result.push(...blocks(token.tokens, quote + 1, list, retainedContent));
        break;
      case "code":
        for (const line of token.text.split("\n"))
          result.push(
            paragraph([{ text: safeText(line), code: true }], 0, quote, list),
          );
        break;
      case "hr":
        result.push(paragraph([{ text: separator }], 0, quote, list));
        break;
      case "table": {
        if (list || quote) fail("Unsupported token: nested table");
        const rows = [token.header, ...token.rows];
        if (
          !token.header.length ||
          rows.some((row) => row.length !== token.header.length)
        )
          fail("Invalid table dimensions");
        result.push({
          type: "table",
          rows: rows.map((row) => row.map((cell) => inline(cell.tokens))),
        });
        break;
      }
      case "html":
        result.push(paragraph(inline([token]), 0, quote, list));
        break;
      default:
        fail(`Unsupported token: ${token.type}`);
    }
  }
  return result;
}
function validateDateRange(text: string, reportDate: string): void {
  const isoDates = text.match(/\d{4}-\d{2}-\d{2}/g);
  if (isoDates) {
    if (
      isoDates.some((date) => !validDate(date)) ||
      isoDates.at(-1) !== reportDate
    )
      fail("Report date-range does not match source date");
    return;
  }
  // The generator emits English month names, including compact same-month ranges.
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
  const end =
    /([A-Za-z]+)\s+(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?,\s*(\d{4})\s*$/.exec(text);
  if (!end || !months.includes(end[1])) fail("Invalid report date-range");
  const date = `${end[4]}-${String(months.indexOf(end[1]) + 1).padStart(2, "0")}-${(end[3] ?? end[2]).padStart(2, "0")}`;
  if (!validDate(date) || date !== reportDate)
    fail("Report date-range does not match source date");
}
function validateReport(report: string, reportDate: string): Token[] {
  if (!validDate(reportDate)) fail("Invalid report date");
  if (!report.trim()) fail("Empty report");
  if (/<!--|\(summary pending\)/i.test(report))
    fail("Unfinished report content");
  // Hashing happens on original bytes; CRLF normalization belongs only to parsing.
  safeText(report.replace(/\r\n/g, "\n"));
  const tokens = marked.lexer(report, { gfm: true });
  const meaningful = tokens.filter(
    (token) => token.type !== "space" && token.type !== "def",
  ) as MarkedToken[];
  const headings = meaningful.filter(
    (token): token is Tokens.Heading => token.type === "heading",
  );
  if (
    headings.filter((token) => token.depth === 1).length !== 1 ||
    meaningful[0]?.type !== "heading" ||
    meaningful[0].depth !== 1
  )
    fail("Report needs exactly one leading H1 title");
  if (
    meaningful[1]?.type !== "paragraph" ||
    !plain(inline(meaningful[1].tokens)).trim()
  )
    fail("Missing date-range paragraph");
  validateDateRange(plain(inline(meaningful[1].tokens)), reportDate);
  const sectionNames = headings
    .filter((token) => token.depth === 2)
    .map((token) => plain(inline(token.tokens)));
  let previous = -1;
  for (const name of requiredSections) {
    const index = sectionNames.indexOf(name);
    if (index <= previous || sectionNames.lastIndexOf(name) !== index)
      fail("Missing, duplicate, or out-of-order required section");
    previous = index;
  }
  try {
    extractSummary(report);
  } catch {
    fail("Unfinished Summary content");
  }
  return tokens;
}
function validateTab(tabId: string): void {
  if (
    !/^[a-zA-Z0-9._-]+$/.test(tabId) ||
    /placeholder|GOOGLE_DOCUMENT|TAB_ID/i.test(tabId)
  )
    fail("Missing or invalid Google Docs tab setting");
}
const ordinary: TextStyle = {
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  font_family: "Arial",
  font_size: 11,
  font_weight: 400,
  clear_link: true,
  text_color: "#000000",
  background_color: "#ffffff",
  baseline_offset: "NONE",
  small_caps: false,
};
function reset(
  operations: GoogleDocOperation[],
  tabId: string,
  start: number,
  end: number,
  tableCell = false,
): void {
  if (end <= start) return;
  const range = { tab_id: tabId, start_index: start, end_index: end };
  operations.push(
    { type: "create_bullet_list", ...range, list_type: "NONE" },
    {
      type: "update_paragraph_style",
      ...range,
      heading_level: 0,
      alignment: "START",
      indent_start: 0,
      indent_end: 0,
      indent_first_line: 0,
      space_above: 0,
      space_below: 0,
      line_spacing: 1,
      keep_with_next: false,
      // Docs rejects pageBreakBefore on paragraphs inside table cells.
      ...(tableCell ? {} : { page_break_before: false }),
    },
    { type: "format_text", ...range, ...ordinary },
  );
}
function styleSpans(
  operations: GoogleDocOperation[],
  tabId: string,
  start: number,
  spans: Span[],
): void {
  let index = start;
  for (const span of spans) {
    const style: TextStyle = {};
    if (span.bold) style.bold = true;
    if (span.italic) style.italic = true;
    if (span.strikethrough) style.strikethrough = true;
    if (span.code) style.font_family = "Courier New";
    if (span.link) style.link_url = span.link;
    if (span.text.length && Object.keys(style).length)
      operations.push({
        type: "format_text",
        tab_id: tabId,
        start_index: index,
        end_index: index + span.text.length,
        ...style,
      });
    index += span.text.length;
  }
}
function paragraphStarts(text: string, start: number): number[] {
  const starts = [start];
  for (let i = 0; i < text.length - 1; i++)
    if (text[i] === "\n") starts.push(start + i + 1);
  return starts;
}
function renderRun(
  run: Paragraph[],
  tabId: string,
  operations: GoogleDocOperation[],
): number {
  const text = run.map((block) => plain(block.spans) + "\n").join("");
  operations.push({ type: "insert_text", tab_id: tabId, index: 1, text });
  reset(operations, tabId, 1, 1 + text.length);
  let start = 1;
  for (const block of run) {
    const content = plain(block.spans) + "\n";
    const range = {
      tab_id: tabId,
      start_index: start,
      end_index: start + content.length,
    };
    if (block.heading) {
      operations.push({
        type: "update_paragraph_style",
        ...range,
        heading_level: block.heading,
      });
      operations.push({
        type: "format_text",
        ...range,
        bold: true,
        font_size: [20, 16, 14, 12, 11, 11][block.heading - 1],
      });
    }
    if (block.quote)
      operations.push({
        type: "update_paragraph_style",
        ...range,
        heading_level: block.heading,
        indent_start: block.quote * 18,
        indent_first_line: block.quote * 18,
      });
    if (block.list)
      operations.push({
        type: "create_bullet_list",
        ...range,
        list_type: block.list.type,
        nesting_level: block.list.level,
        paragraph_start_indices: paragraphStarts(content, start),
      });
    styleSpans(operations, tabId, start, block.spans);
    start += content.length;
  }
  return text.length;
}
function renderTable(
  table: Table,
  tabId: string,
  operations: GoogleDocOperation[],
): number {
  const rows = table.rows.length;
  const columns = table.rows[0].length;
  operations.push({
    type: "insert_table",
    tab_id: tabId,
    index: 1,
    rows,
    columns,
  });
  // Live Docs probe: each empty cell occupies its structural start and paragraph newline.
  // A 2x3 table at index 1 adds 17 positions; cell insertions are 5,7,9 / 12,14,16.
  let width = 3 + rows * (1 + 2 * columns);
  reset(operations, tabId, 1, 2); // only the newly inserted preceding paragraph
  for (let row = rows - 1; row >= 0; row--) {
    for (let column = columns - 1; column >= 0; column--) {
      const spans = table.rows[row][column];
      const text = plain(spans);
      const index = 5 + row * (1 + 2 * columns) + 2 * column;
      if (text.length)
        operations.push({ type: "insert_text", tab_id: tabId, index, text });
      // The existing empty-cell newline belongs to this new table, never the old document.
      reset(operations, tabId, index, index + text.length + 1, true);
      if (row === 0 && text.length)
        operations.push({
          type: "format_text",
          tab_id: tabId,
          start_index: index,
          end_index: index + text.length,
          bold: true,
        });
      styleSpans(operations, tabId, index, spans);
      width += text.length;
    }
  }
  return width;
}
export function prepareGoogleDocReport(
  report: string,
  reportDate: string,
  tabId: string,
): PreparedGoogleDocReport {
  validateTab(tabId);
  const parsed = blocks(validateReport(report, reportDate));
  if (
    parsed.filter((block) => block.type === "paragraph" && block.heading === 1)
      .length !== 1
  )
    fail("Report needs exactly one H1 title");
  const groups: (Paragraph[] | Table)[] = [];
  for (const block of parsed) {
    if (block.type === "table") groups.push(block);
    else {
      const last = groups.at(-1);
      if (Array.isArray(last)) last.push(block);
      else groups.push([block]);
    }
  }
  const operations: GoogleDocOperation[] = [
    { type: "insert_text", tab_id: tabId, index: 1, text: "\n" },
  ];
  reset(operations, tabId, 1, 2);
  let insertedLength = 1;
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i];
    insertedLength += Array.isArray(group)
      ? renderRun(group, tabId, operations)
      : renderTable(group, tabId, operations);
  }
  const reportHash = createHash("sha256").update(report, "utf8").digest("hex");
  const markerName = `weekly-team-update:${reportDate}:${reportHash}`;
  operations.push({
    type: "create_named_range",
    tab_id: tabId,
    name: markerName,
    start_index: 1,
    end_index: 1 + insertedLength,
  });
  return {
    reportDate,
    reportHash,
    markerName,
    expectedMarkdown: report,
    insertedLength,
    operations,
  };
}

// Compare rendered semantics, not Markdown spelling. Native headings/header cells add bold;
// the hosted reader represents indented quotes as paragraphs and monospace blocks as code spans.
function canonicalSpans(spans: Span[], ignoreBold = false): Span[] {
  const result: Span[] = [];
  for (const span of spans) {
    const text = span.code
      ? span.text
      : span.text.replace(/[\t \r\n\u00a0]+/g, " ");
    const normalized: Span = {
      text,
      ...(!ignoreBold && span.bold ? { bold: true } : {}),
      ...(span.italic ? { italic: true } : {}),
      ...(span.strikethrough ? { strikethrough: true } : {}),
      ...(span.code ? { code: true } : {}),
      ...(span.link ? { link: span.link } : {}),
    };
    const previous = result.at(-1);
    if (
      previous &&
      JSON.stringify({ ...previous, text: "" }) ===
        JSON.stringify({ ...normalized, text: "" })
    )
      previous.text += text;
    else result.push(normalized);
  }
  if (result[0] && !result[0].code) result[0].text = result[0].text.trimStart();
  const last = result.at(-1);
  if (last && !last.code) last.text = last.text.trimEnd();
  return result.filter((span) => span.text.length > 0 || span.code);
}
function semanticBlocks(markdown: string): string[] {
  const result: string[] = [];
  // Existing document checkboxes are compared, never compiled into new operations.
  for (const block of blocks(
    marked.lexer(markdown, { gfm: true }),
    0,
    undefined,
    true,
  )) {
    if (block.type === "table") {
      result.push(
        JSON.stringify({
          type: "table",
          rows: block.rows.map((row, r) =>
            row.map((cell) => canonicalSpans(cell, r === 0)),
          ),
        }),
      );
    } else {
      // Hard breaks become native paragraph boundaries; soft Markdown wraps remain spaces.
      const lines: Span[][] = [[]];
      for (const span of block.spans) {
        const parts = span.text.split("\n");
        for (let i = 0; i < parts.length; i++) {
          if (i) lines.push([]);
          lines[lines.length - 1].push({ ...span, text: parts[i] });
        }
      }
      for (const line of lines) {
        const spans = canonicalSpans(line, block.heading > 0);
        if (spans.length || block.list?.checked !== undefined)
          result.push(
            JSON.stringify({
              type: "paragraph",
              heading: block.heading,
              ...(block.list ? { list: block.list } : {}),
              spans,
            }),
          );
      }
    }
  }
  return result;
}
export function verifyGoogleDocPrepend(
  expectedMarkdown: string,
  beforeMarkdown: string,
  afterMarkdown: string,
): void {
  const expected = [
    ...semanticBlocks(expectedMarkdown),
    ...semanticBlocks(beforeMarkdown),
  ];
  const actual = semanticBlocks(afterMarkdown);
  if (
    expected.length !== actual.length ||
    expected.some((block, i) => block !== actual[i])
  )
    fail("Google Docs prepend mismatch: report or retained content differs");
}
function occurrences(haystack: string[], needle: string[]): number {
  let count = 0;
  for (let i = 0; i <= haystack.length - needle.length; i++)
    if (needle.every((block, j) => block === haystack[i + j])) count++;
  return count;
}
export function checkGoogleDocPublication(
  prepared: PreparedGoogleDocReport,
  namedRangeNames: string[],
  currentMarkdown: string,
): "ready" | "already_published" {
  const prefix = `weekly-team-update:${prepared.reportDate}:`;
  const names = namedRangeNames.filter((name) => name.startsWith(prefix));
  const expected = semanticBlocks(prepared.expectedMarkdown);
  const current = semanticBlocks(currentMarkdown);
  const titles = occurrences(current, expected.slice(0, 2));
  const reports = occurrences(current, expected);
  if (!names.length && !titles) return "ready";
  if (
    names.length === 1 &&
    names[0] === prepared.markerName &&
    titles === 1 &&
    reports === 1
  )
    return "already_published";
  return fail("Google Docs publication conflict");
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function targetConfig(): GoogleDocTarget {
  const config = JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, "../data/team-config.json"),
      "utf8",
    ),
  ) as unknown;
  if (
    !record(config) ||
    !record(config.publishing) ||
    !record(config.publishing.google_docs)
  )
    fail("Missing Google Docs settings");
  const target = config.publishing.google_docs;
  if (
    typeof target.document_id !== "string" ||
    !/^[\w-]+$/.test(target.document_id) ||
    /placeholder|GOOGLE_DOCUMENT|DOCUMENT_ID/i.test(target.document_id) ||
    typeof target.tab_id !== "string" ||
    typeof target.user_google_email !== "string" ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target.user_google_email) ||
    /@example\.(com|org|net)$|placeholder/i.test(target.user_google_email)
  )
    fail("Missing or invalid Google Docs settings");
  validateTab(target.tab_id);
  return {
    document_id: target.document_id,
    tab_id: target.tab_id,
    user_google_email: target.user_google_email,
  };
}
function readSource(path: string): { report: string; date: string } {
  const match = /^weekly-update-(\d{4}-\d{2}-\d{2})\.md$/.exec(basename(path));
  if (!match || !validDate(match[1])) fail("Invalid report filename date");
  const bytes = readFileSync(path);
  const report = bytes.toString("utf8");
  if (!Buffer.from(report, "utf8").equals(bytes)) fail("Invalid UTF-8 source");
  return { report, date: match[1] };
}
function prepareFile(sourcePath: string, outputPath: string): void {
  const source = readSource(sourcePath);
  const target = targetConfig();
  const prepared = prepareGoogleDocReport(
    source.report,
    source.date,
    target.tab_id,
  );
  const artifact: Artifact = {
    ...prepared,
    sourcePath: realpathSync(sourcePath),
    mcpArguments: {
      document_id: target.document_id,
      operations: prepared.operations,
    },
  };
  const path = resolve(outputPath);
  if (dirname(path) !== outputDirectory || !path.endsWith(".json"))
    fail("Artifact must be JSON in the private output directory");
  mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
  if (realpathSync(outputDirectory) !== outputDirectory)
    fail("Output directory must not be a symlink");
  writeFileSync(path, JSON.stringify(artifact, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  console.log("Google Docs report prepared");
}
function readArtifact(path: string): Artifact {
  const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (
    !record(value) ||
    typeof value.sourcePath !== "string" ||
    !record(value.mcpArguments)
  )
    fail("Invalid publication artifact");
  const target = targetConfig();
  const source = readSource(value.sourcePath);
  const prepared = prepareGoogleDocReport(
    source.report,
    source.date,
    target.tab_id,
  );
  if (
    value.mcpArguments.document_id !== target.document_id ||
    Object.keys(value.mcpArguments).some(
      (key) => !["document_id", "operations"].includes(key),
    ) ||
    JSON.stringify(value.mcpArguments.operations) !==
      JSON.stringify(prepared.operations)
  )
    fail("Publication source or target changed");
  for (const key of Object.keys(prepared) as (keyof PreparedGoogleDocReport)[])
    if (JSON.stringify(value[key]) !== JSON.stringify(prepared[key]))
      fail("Stale or invalid publication artifact");
  return value as unknown as Artifact;
}
function inspectionNames(value: unknown, tabId: string): string[] {
  if (
    !record(value) ||
    value.inspected_tab_id !== tabId ||
    !record(value.statistics) ||
    !Array.isArray(value.elements) ||
    value.statistics.elements !== value.elements.length ||
    !value.elements.length ||
    !Number.isInteger(value.total_length) ||
    !Number.isInteger(value.statistics.named_ranges)
  )
    fail("Missing, wrong-tab, or incomplete inspection");
  const elements = value.elements as unknown[];
  let lastEnd = 0;
  let writable = false;
  for (const element of elements) {
    if (
      !record(element) ||
      typeof element.type !== "string" ||
      typeof element.start_index !== "number" ||
      typeof element.end_index !== "number" ||
      !Number.isInteger(element.start_index) ||
      !Number.isInteger(element.end_index) ||
      element.end_index <= element.start_index ||
      (element.start_index !== lastEnd &&
        !(lastEnd === 0 && element.start_index === 1))
    )
      fail("Incomplete inspection elements");
    if (element.type === "paragraph" && element.start_index === 1)
      writable = true;
    lastEnd = element.end_index;
  }
  if (!writable || lastEnd !== value.total_length)
    fail("Missing first writable body paragraph or truncated inspection");
  const ranges = value.named_ranges ?? {};
  if (
    !record(ranges) ||
    Object.keys(ranges).length !== value.statistics.named_ranges
  )
    fail("Missing or truncated named ranges");
  const names: string[] = [];
  for (const [name, entries] of Object.entries(ranges)) {
    if (!Array.isArray(entries) || !entries.length)
      fail("Invalid named range inspection");
    for (const entry of entries as unknown[]) {
      if (
        !record(entry) ||
        typeof entry.named_range_id !== "string" ||
        typeof entry.start_index !== "number" ||
        typeof entry.end_index !== "number" ||
        entry.end_index <= entry.start_index ||
        entry.start_index < 1 ||
        entry.end_index > lastEnd ||
        entry.segment_id ||
        (entry.tab_id != null && entry.tab_id !== tabId)
      )
        fail("Invalid named range inspection");
      names.push(name);
    }
  }
  return names;
}
function main(): void {
  try {
    const [command, first, second, third, ...extra] = process.argv.slice(2);
    if (!first || !second || extra.length)
      fail("Invalid preparation command arguments");
    if (command === "prepare" && !third) prepareFile(first, second);
    else if (command === "preflight" && third) {
      const artifact = readArtifact(first);
      const structure = JSON.parse(readFileSync(second, "utf8")) as unknown;
      const names = inspectionNames(structure, artifact.operations[0].tab_id);
      console.log(
        checkGoogleDocPublication(artifact, names, readFileSync(third, "utf8")),
      );
    } else if (command === "verify" && third) {
      const artifact = readArtifact(first);
      verifyGoogleDocPrepend(
        artifact.expectedMarkdown,
        readFileSync(second, "utf8"),
        readFileSync(third, "utf8"),
      );
      console.log("Google Docs prepend verified");
    } else fail("Invalid preparation command arguments");
  } catch (error) {
    // Filesystem/JSON errors may include private paths or source text. Never echo them.
    console.error(
      error instanceof PreparationError
        ? error.message
        : "Google Docs preparation failed: check private inputs",
    );
    process.exitCode = 1;
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) ===
    resolve(import.meta.dirname, "prepare-google-doc.ts")
)
  main();
