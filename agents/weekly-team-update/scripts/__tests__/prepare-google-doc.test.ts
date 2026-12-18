import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkGoogleDocPublication,
  prepareGoogleDocReport,
  verifyGoogleDocPrepend,
  type PreparedGoogleDocReport,
} from "../prepare-google-doc.js";

const date = "2026-12-17";
const tab = "t.fixture-second";
const before = "# Earlier entry\n\nRetained sentinel.\n";
function report(day = date): string {
  return `# Example team report

${day}

## Summary

### Example product

Delivered **bold**, *italic*, ~~obsolete~~ and \`inline code\`.

## Data Quality Notes

Source warning retained.

## Completed This Week

- [TEST-42](https://tickets.example.test/TEST-42)
  - PR: [Fix café 𝄞](https://code.example.test/pull/(42))
    - Nested detail

### Additional Contributions

- External contribution retained.

## In Progress

1. First task
2. Second task

## Blockers & Critical Issues

External dependency retained.

## Recommendations

| Ticket | Owner | Action | Link | Notes |
| --- | --- | --- | --- | --- |
| TEST-42 | Invented | **Review** | [café 𝄞](https://code.example.test/pull/(42)) | escaped \\| pipe |
| TEST-43 | | Follow up | [label \\[x\\]](https://code.example.test/next) | Final row |

Notes after the table.
`;
}

// Index-addressable model of the observed 2x3 Docs probe: 17 positions,
// with empty-cell insertions at 5,7,9 / 12,14,16 when inserted at index 1.
// U+FFFC models each structural position; JavaScript slicing uses UTF-16 units.
function apply(prepared: PreparedGoogleDocReport, retained: string) {
  let body = "\ufffc" + retained;
  let suffixStart = 1;
  let linkEnd = -1;
  let stylingTable = false;
  const links: { text: string; url: string }[] = [];
  const lists: { text: string; level: number; type: string }[] = [];
  const headings: { text: string; level: number }[] = [];
  for (const operation of prepared.operations) {
    expect(operation.tab_id).toBe(tab);
    if (operation.type === "insert_text" || operation.type === "insert_table") {
      if (operation.type === "insert_table") stylingTable = true;
      else if (operation.index === 1) stylingTable = false;
      const inserted =
        operation.type === "insert_text"
          ? operation.text
          : "\n\ufffc" +
            ("\ufffc" + "\ufffc\n".repeat(operation.columns)).repeat(
              operation.rows,
            ) +
            "\ufffc";
      expect(operation.index).toBeGreaterThanOrEqual(1);
      expect(operation.index).toBeLessThanOrEqual(suffixStart);
      body =
        body.slice(0, operation.index) + inserted + body.slice(operation.index);
      suffixStart += inserted.length;
      linkEnd = -1;
    } else {
      expect(operation.start_index).toBeGreaterThanOrEqual(1);
      expect(operation.end_index).toBeLessThanOrEqual(suffixStart);
      expect(operation.end_index).toBeGreaterThan(operation.start_index);
      const text = body.slice(operation.start_index, operation.end_index);
      if (
        stylingTable &&
        operation.start_index > 2 &&
        operation.type === "update_paragraph_style"
      )
        expect(operation.page_break_before).toBeUndefined();
      if (operation.type === "format_text" && operation.baseline_offset) {
        expect(["NONE", "SUPERSCRIPT", "SUBSCRIPT"]).toContain(
          operation.baseline_offset,
        );
      }
      if (operation.type === "format_text" && operation.link_url) {
        const previous = links.at(-1);
        if (
          previous?.url === operation.link_url &&
          linkEnd === operation.start_index
        )
          previous.text += text;
        else links.push({ text, url: operation.link_url });
        linkEnd = operation.end_index;
      }
      if (
        operation.type === "create_bullet_list" &&
        operation.list_type !== "NONE"
      ) {
        lists.push({
          text,
          level: operation.nesting_level ?? 0,
          type: operation.list_type,
        });
        for (const index of operation.paragraph_start_indices ?? []) {
          expect(
            index === operation.start_index || body[index - 1] === "\n",
          ).toBe(true);
        }
      }
      if (
        operation.type === "update_paragraph_style" &&
        operation.heading_level
      )
        headings.push({ text, level: operation.heading_level });
    }
  }
  expect(body.slice(suffixStart)).toBe(retained);
  expect(suffixStart).toBe(prepared.insertedLength + 1);
  return {
    content: body.slice(1),
    inserted: body.slice(1, suffixStart),
    links,
    lists,
    headings,
  };
}

const scratch: string[] = [];
afterEach(() => {
  for (const path of scratch.splice(0))
    rmSync(path, { recursive: true, force: true });
});
function cliFixture(
  config: unknown = {
    publishing: {
      google_docs: {
        document_id: "fixture-document",
        tab_id: tab,
        user_google_email: "publisher@fixture.test",
      },
    },
  },
) {
  const root = resolve(import.meta.dirname, "../../../..");
  const cache = join(root, "node_modules/.cache");
  mkdirSync(cache, { recursive: true });
  const directory = mkdtempSync(join(cache, "docs-regression-"));
  scratch.push(directory);
  const scripts = join(directory, "scripts");
  const data = join(directory, "data");
  const output = join(data, "output");
  mkdirSync(scripts);
  mkdirSync(output, { recursive: true });
  writeFileSync(join(directory, "package.json"), '{"type":"module"}');
  for (const name of ["prepare-google-doc.ts", "prepare-summary.ts"])
    copyFileSync(resolve(import.meta.dirname, "..", name), join(scripts, name));
  const configPath = join(data, "team-config.json");
  writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  const source = join(output, `weekly-update-${date}.md`);
  const payload = join(output, "publication.json");
  const structure = join(output, "structure.json");
  const current = join(output, "current.md");
  writeFileSync(source, report(), { mode: 0o600 });
  writeFileSync(current, before, { mode: 0o600 });
  const snapshot = (names: string[] = []) => ({
    inspected_tab_id: tab,
    total_length: 10000,
    statistics: { elements: 2, named_ranges: new Set(names).size },
    elements: [
      { type: "section_break", start_index: 0, end_index: 1 },
      { type: "paragraph", start_index: 1, end_index: 10000 },
    ],
    named_ranges: Object.fromEntries(
      [...new Set(names)].map((name) => [
        name,
        names
          .filter((entry) => entry === name)
          .map((_, i) => ({
            named_range_id: `range-${i}`,
            start_index: 1,
            end_index: 100,
            segment_id: null,
            tab_id: tab,
          })),
      ]),
    ),
  });
  writeFileSync(structure, JSON.stringify(snapshot()), { mode: 0o600 });
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ["--import", "tsx", join(scripts, "prepare-google-doc.ts"), ...args],
      { cwd: root, encoding: "utf8", timeout: 10000 },
    );
  return {
    run,
    source,
    payload,
    structure,
    current,
    output,
    configPath,
    snapshot,
  };
}

describe("native full-report compiler", () => {
  it("retains every section, native cell content, empty cells and the old suffix in order", () => {
    const prepared = prepareGoogleDocReport(report(), date, tab);
    const model = apply(prepared, before);
    let previous = -1;
    for (const text of [
      "Example team report",
      date,
      "Summary",
      "Delivered bold",
      "Data Quality Notes",
      "Completed This Week",
      "TEST-42",
      "Fix café 𝄞",
      "Nested detail",
      "Additional Contributions",
      "In Progress",
      "First task",
      "Second task",
      "Blockers & Critical Issues",
      "Recommendations",
      "Ticket",
      "escaped | pipe",
      "TEST-43",
      "Final row",
      "Notes after the table.",
    ]) {
      const index = model.inserted.indexOf(text, previous + 1);
      expect(index, text).toBeGreaterThan(previous);
      previous = index;
    }
    expect(model.inserted).not.toContain("| --- |");
    expect(
      prepared.operations.filter(
        (operation) => operation.type === "insert_table",
      ),
    ).toEqual([
      { type: "insert_table", tab_id: tab, index: 1, rows: 3, columns: 5 },
    ]);
    expect(model.links).toEqual(
      expect.arrayContaining([
        { text: "Fix café 𝄞", url: "https://code.example.test/pull/(42)" },
        { text: "café 𝄞", url: "https://code.example.test/pull/(42)" },
        { text: "label [x]", url: "https://code.example.test/next" },
      ]),
    );
    expect(model.lists).toEqual(
      expect.arrayContaining([
        { text: "PR: Fix café 𝄞\n", level: 1, type: "UNORDERED" },
        { text: "Nested detail\n", level: 2, type: "UNORDERED" },
        { text: "Second task\n", level: 0, type: "ORDERED" },
      ]),
    );
    expect(model.headings).toContainEqual({
      text: "Example team report\n",
      level: 1,
    });
    expect(prepared.operations.at(-1)).toEqual({
      type: "create_named_range",
      tab_id: tab,
      name: prepared.markerName,
      start_index: 1,
      end_index: prepared.insertedLength + 1,
    });
  });

  it("places sequential reports newest-first in both empty and nonempty destinations", () => {
    for (const suffix of ["\n", before]) {
      const first = apply(prepareGoogleDocReport(report(), date, tab), suffix);
      const newer = apply(
        prepareGoogleDocReport(report("2026-12-18"), "2026-12-18", tab),
        first.content,
      );
      expect(newer.content.indexOf("2026-12-18")).toBeLessThan(
        newer.content.indexOf(date),
      );
      expect(newer.content.slice(-first.content.length)).toBe(first.content);
    }
  });

  it("uses UTF-16 offsets after supplementary characters and preserves nested link emphasis", () => {
    const source = report()
      .replace(
        "Delivered **bold**",
        "𝄞 café [**bold** *link*](https://example.test/a_(b))",
      )
      .replace("escaped \\| pipe", "𝄞 [cell](https://example.test/cell)");
    const model = apply(prepareGoogleDocReport(source, date, tab), before);
    expect(model.links).toEqual(
      expect.arrayContaining([
        { text: "bold link", url: "https://example.test/a_(b)" },
        { text: "cell", url: "https://example.test/cell" },
      ]),
    );
  });

  it.each(["", "GOOGLE_DOCUMENT_TAB_ID", "t.fixture#heading=anchor"])(
    "rejects invalid tab setting %j",
    (invalidTab) => {
      expect(() =>
        prepareGoogleDocReport(report(), date, invalidTab),
      ).toThrow();
    },
  );

  it("hashes original UTF-8 bytes rather than normalized Markdown", () => {
    const source = report().replace(/\n/g, "\r\n");
    const prepared = prepareGoogleDocReport(source, date, tab);
    expect(prepared.reportHash).toBe(
      createHash("sha256").update(source).digest("hex"),
    );
    expect(prepared.reportHash).not.toBe(
      prepareGoogleDocReport(report(), date, tab).reportHash,
    );
    expect(prepared.expectedMarkdown).toBe(source);
    expect(prepared.markerName).toBe(
      `weekly-team-update:${date}:${prepared.reportHash}`,
    );
  });

  it("supports headings, quotes, code, separators and explicit line breaks", () => {
    const source =
      report() +
      "\n#### Fourth\n\n##### Fifth\n\n###### Sixth\n\n> Quoted text\n\n```text\n  keep  spaces\n\nlast line\n```\n\n---\n\nfirst<br/>second  \nthird\n";
    const model = apply(prepareGoogleDocReport(source, date, tab), before);
    expect(model.inserted).toContain("  keep  spaces\n\nlast line\n");
    expect(model.inserted).toContain("first\nsecond\nthird\n");
    expect(model.inserted).toContain("────────────────────");
    expect(model.headings.map(({ level }) => level)).toEqual(
      expect.arrayContaining([4, 5, 6]),
    );
  });

  it.each([
    ["empty source", "", date],
    ["invalid calendar date", report(), "2026-02-30"],
    ["missing date", report(), ""],
    ["endpoint mismatch", report(), "2026-12-18"],
    [
      "missing section",
      report().replace("## Recommendations", "## Other"),
      date,
    ],
    ["duplicate section", report() + "\n## Summary\n\nDuplicate", date],
    ["duplicate title", report() + "\n# Other title", date],
    [
      "pending Summary",
      report().replace("Delivered **bold**", "(summary pending)"),
      date,
    ],
    ["placeholder comment", report() + "\n<!-- pending -->", date],
    ["image", report() + "\n![image](https://example.test/a.png)", date],
    ["raw html", report() + "\n<div>unsafe</div>", date],
    ["task widget", report() + "\n- [ ] unchecked", date],
    [
      "unsupported link scheme",
      report() + "\n[link](ftp://example.test/a)",
      date,
    ],
    ["stripped control", report() + "\ncontrol\u0001", date],
    ["private-use character", report() + "\nprivate\ue000", date],
    ["lone surrogate", report() + "\nbroken\ud800", date],
    [
      "excess nesting",
      report() +
        "\n" +
        Array.from({ length: 10 }, (_, i) => "  ".repeat(i) + "- nested").join(
          "\n",
        ),
      date,
    ],
  ])("rejects %s before producing a payload", (_, source, day) => {
    expect(() => prepareGoogleDocReport(source, day, tab)).toThrow();
  });
});

describe("semantic readback and duplicate guards", () => {
  it("preserves existing checkbox states without allowing task widgets in new reports", () => {
    const retained =
      "# Existing checklist\n\n- [ ] Pending\n  - [x] Finished child\n- [x] Finished\n";
    const prepared = prepareGoogleDocReport(report(), date, tab);
    expect(checkGoogleDocPublication(prepared, [], retained)).toBe("ready");
    expect(
      verifyGoogleDocPrepend(report(), retained, report() + retained),
    ).toBeUndefined();
    expect(
      checkGoogleDocPublication(
        prepared,
        [prepared.markerName],
        report() + retained,
      ),
    ).toBe("already_published");
    for (const changed of [
      retained.replace("[ ] Pending", "[x] Pending"),
      retained.replace("[x] Finished child", "[ ] Finished child"),
      retained.replace("  - [x] Finished child", "- [x] Finished child"),
      retained.replace("- [x] Finished\n", ""),
      retained.replace("[ ] Pending", "Pending"),
    ]) {
      expect(() =>
        verifyGoogleDocPrepend(report(), retained, report() + changed),
      ).toThrow();
    }
    expect(() =>
      prepareGoogleDocReport(report() + retained, date, tab),
    ).toThrow();
    expect(() =>
      prepareGoogleDocReport(report() + "\n- [x] Completed task\n", date, tab),
    ).toThrow("task list");
  });
  it("accepts equivalent heading bold and list markers but retains code whitespace", () => {
    const equivalent = report()
      .replace("# Example team report", "# **Example team report**")
      .replace(/^- /gm, "* ")
      .replace("2. Second", "1. Second");
    expect(
      verifyGoogleDocPrepend(report(), before, equivalent + "\n" + before),
    ).toBeUndefined();
    expect(() =>
      verifyGoogleDocPrepend(
        report(),
        before,
        report().replace("inline code", "inline  code") + before,
      ),
    ).toThrow();
  });
  it.each([
    ["dropped section", report().replace("## In Progress", "") + before],
    [
      "changed URL",
      report().replace(
        "https://tickets.example.test/TEST-42",
        "https://wrong.example.test/42",
      ) + before,
    ],
    ["flattened nesting", report().replace("  - PR:", "- PR:") + before],
    [
      "missing table row",
      report()
        .split("\n")
        .filter((line) => !line.startsWith("| TEST-43"))
        .join("\n") + before,
    ],
    ["truncated table", report().replace("| Final row |", "|") + before],
    ["changed suffix", report() + before.replace("Retained", "Changed")],
    ["append instead of prepend", before + report()],
  ])("rejects %s", (_, after) => {
    expect(() => verifyGoogleDocPrepend(report(), before, after)).toThrow();
  });

  it("recognizes a single complete marked report at the top or below a newer report", () => {
    const prepared = prepareGoogleDocReport(report(), date, tab);
    expect(checkGoogleDocPublication(prepared, [], before)).toBe("ready");
    for (const prefix of ["", report("2026-12-18")])
      expect(
        checkGoogleDocPublication(
          prepared,
          [prepared.markerName],
          prefix + report() + before,
        ),
      ).toBe("already_published");
    for (const [names, current] of [
      [[], report() + before],
      [[prepared.markerName, prepared.markerName], report() + before],
      [[`weekly-team-update:${date}:${"0".repeat(64)}`], report() + before],
      [[prepared.markerName], before],
      [
        [prepared.markerName],
        report().replace("Final row", "Edited row") + before,
      ],
      [[prepared.markerName], report().replace("  - PR:", "- PR:") + before],
      [[prepared.markerName], report() + report() + before],
    ] as [string[], string][])
      expect(() =>
        checkGoogleDocPublication(prepared, names, current),
      ).toThrow();
  });
});

describe("private offline CLI", () => {
  it("prepares exclusive private artifacts and verifies unmodified source and target", () => {
    const f = cliFixture();
    const preparation = f.run("prepare", f.source, f.payload);
    expect(preparation.status, preparation.stderr).toBe(0);
    expect(statSync(f.payload).mode & 0o777).toBe(0o600);
    const artifact = JSON.parse(
      readFileSync(f.payload, "utf8"),
    ) as PreparedGoogleDocReport & {
      sourcePath: string;
      mcpArguments: { operations: unknown[] };
    };
    expect(artifact.sourcePath).toBe(f.source);
    expect(artifact.mcpArguments).toEqual({
      document_id: "fixture-document",
      operations: artifact.operations,
    });
    expect(f.run("prepare", f.source, f.payload).status).toBe(1);
    expect(
      f.run("preflight", f.payload, f.structure, f.current).stdout.trim(),
    ).toBe("ready");
    writeFileSync(f.current, before + "\n- [ ] Retained task\n");
    expect(
      f.run("preflight", f.payload, f.structure, f.current).stdout.trim(),
    ).toBe("ready");
    writeFileSync(f.current, before);
    const after = join(f.output, "after.md");
    writeFileSync(after, report() + before);
    expect(f.run("verify", f.payload, f.current, after).stdout.trim()).toBe(
      "Google Docs prepend verified",
    );
    writeFileSync(after, before + report());
    expect(f.run("verify", f.payload, f.current, after).status).toBe(1);
    writeFileSync(f.source, report() + "\n");
    expect(f.run("preflight", f.payload, f.structure, f.current).status).toBe(
      1,
    );
    writeFileSync(f.source, report());
    writeFileSync(
      f.configPath,
      JSON.stringify({
        publishing: {
          google_docs: {
            document_id: "different-document",
            tab_id: tab,
            user_google_email: "publisher@fixture.test",
          },
        },
      }),
    );
    expect(f.run("preflight", f.payload, f.structure, f.current).status).toBe(
      1,
    );
  }, 30000);

  it("enforces duplicate and inspection-completeness guards from actual structure fields", () => {
    const f = cliFixture();
    expect(f.run("prepare", f.source, f.payload).status).toBe(0);
    const prepared = prepareGoogleDocReport(report(), date, tab);
    writeFileSync(
      f.structure,
      JSON.stringify(f.snapshot([prepared.markerName])),
    );
    for (const prefix of ["", report("2026-12-18")]) {
      writeFileSync(f.current, prefix + report() + before);
      expect(
        f.run("preflight", f.payload, f.structure, f.current).stdout.trim(),
      ).toBe("already_published");
    }
    const truncated = f.snapshot();
    truncated.elements.pop();
    for (const snapshot of [
      { ...f.snapshot(), inspected_tab_id: "t.wrong" },
      truncated,
      { ...f.snapshot(), total_length: 10001 },
      { ...f.snapshot(), statistics: { elements: 2, named_ranges: 1 } },
      f.snapshot([prepared.markerName, prepared.markerName]),
      f.snapshot([`weekly-team-update:${date}:${"0".repeat(64)}`]),
      f.snapshot(),
    ]) {
      writeFileSync(f.structure, JSON.stringify(snapshot));
      expect(f.run("preflight", f.payload, f.structure, f.current).status).toBe(
        1,
      );
    }
  }, 30000);

  it("rejects missing configuration, source, invalid filename and unsafe artifact paths without leaking input", () => {
    const f = cliFixture({});
    const missing = f.run("prepare", f.source, f.payload);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("Missing Google Docs settings");
    expect(missing.stderr).not.toContain(f.source);
    expect(
      f.run("prepare", join(f.output, "absent.md"), f.payload).status,
    ).toBe(1);
    const invalid = join(f.output, "weekly-update-2026-02-30.md");
    writeFileSync(invalid, report());
    expect(f.run("prepare", invalid, f.payload).status).toBe(1);
    const configured = cliFixture();
    expect(
      configured.run(
        "prepare",
        configured.source,
        join(configured.output, "../outside.json"),
      ).status,
    ).toBe(1);
    expect(
      configured.run(
        "prepare",
        configured.source,
        join(configured.output, "artifact.txt"),
      ).status,
    ).toBe(1);
  });
});
