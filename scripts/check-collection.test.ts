import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCollection, codePointLength } from "./check-collection";

const tempDirs: string[] = [];

function makeCollection(org: string, name: string): string {
  const root = mkdtempSync(join(tmpdir(), "check-collection-test-"));
  tempDirs.push(root);
  const dir = join(root, org, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("check-collection", () => {
  test("passes on a clean INGEST collection with valid frontmatter, Corpusfile, and README", () => {
    const dir = makeCollection("example", "clean");
    mkdirSync(join(dir, "pages"), { recursive: true });
    writeFileSync(
      join(dir, "Corpusfile"),
      [
        "META store=true",
        "BODY store=true",
        "LEXICAL body=true meta=title,description positions=none",
        'LABEL name="Clean Example" description="Search clean synthetic records."',
        "# Example document",
        "# {",
        '#   "url": "https://example.invalid/one",',
        '#   "meta": {',
        '#     "title": "<A, V>-Spear",',
        '#     "description": "Concise summary explaining what the first record covers."',
        "#   },",
        '#   "body": { "filetype": "md", "data_type": "text/markdown", "data": "Body text." }',
        "# }",
        "INGEST pages/*.md",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "README.md"),
      "# Clean Example\n\nThis collection covers clean synthetic documents for testing.\n",
    );
    writeFileSync(
      join(dir, "pages", "one.md"),
      [
        "---",
        'url: "https://example.invalid/one"',
        'title: "<A, V>-Spear"',
        'description: "Concise summary explaining what the first record covers."',
        "---",
        "Body text.",
        "",
      ].join("\n"),
    );

    const res = checkCollection({ collectionDir: dir });
    expect(res.issues).toEqual([]);
    expect(res.recordSummary?.documentCount).toBe(1);
    expect(res.recordSummary?.uniqueUrls).toBe(1);
  });

  test("catches metadata quality bugs, tracking params, duplicates, Unicode >255 code points, and stdout pollution", () => {
    const dir = makeCollection("example", "messy");
    writeFileSync(
      join(dir, "Corpusfile"),
      [
        "META store=true",
        "BODY store=false",
        'LABEL name="Messy Example" description="Messy stream fixture."',
        "# Example document",
        "# {",
        '#   "url": "https://example.invalid/a",',
        '#   "meta": { "title": "A", "description": "Summary of A" }',
        "# }",
        "STREAM bun stream.ts",
        "",
      ].join("\n"),
    );
    writeFileSync(join(dir, "README.md"), "# Messy Example\n\nCovers messy records.\n");

    const emoji255 = "😀".repeat(255);
    const emoji256 = "😀".repeat(256);
    expect(codePointLength(emoji255)).toBe(255);
    expect(emoji255.length).toBe(510); // UTF-16 code units exceed 255, but code points are valid!

    const ndjson = [
      "debug log leaked to stdout",
      JSON.stringify({ url: "https://example.invalid/ok-emoji", meta: { title: emoji255, description: "Valid 255 code point title." } }),
      JSON.stringify({ url: "https://example.invalid/too-long", meta: { title: "Long desc", description: emoji256 } }),
      JSON.stringify({ url: "https://example.invalid/dup", meta: { title: "Repeated Title!", description: "repeated title" } }),
      JSON.stringify({ url: "https://example.invalid/dup", meta: { title: '<a href="/record">Second</a>', description: "Has <b>HTML</b> &amp; [[wikitext]]." } }),
      JSON.stringify({ url: "https://example.invalid/tracked?id=1&utm_source=rss", meta: { title: "Tracked", description: "" } }),
      JSON.stringify({ op: "flush" }),
    ].join("\n");

    const res = checkCollection({ collectionDir: dir, ndjsonText: ndjson });
    const errors = res.issues.filter((i) => i.severity === "error").map((i) => i.message);
    expect(errors.some((m) => m.includes("Invalid JSON on stdout"))).toBe(true);
    expect(errors.some((m) => m.includes("meta.description exceeds 255 Unicode code points (256)"))).toBe(true);
    expect(errors.some((m) => m.includes("meta.description repeats meta.title"))).toBe(true);
    expect(errors.some((m) => m.includes('Duplicate document URL "https://example.invalid/dup"'))).toBe(true);
    expect(errors.filter((m) => m.includes("unstripped HTML/wikitext markup"))).toHaveLength(2);
    expect(errors.some((m) => m.includes("unstripped tracking parameter(s) [utm_source]"))).toBe(true);
    expect(errors.some((m) => m.includes("Missing or blank meta.description"))).toBe(true);
    // The 255-emoji title (510 UTF-16 units) must NOT trigger a length error:
    expect(errors.some((m) => m.includes("meta.title exceeds 255"))).toBe(false);
    expect(res.recordSummary?.documentCount).toBe(5);
  });

  test("catches README discovery violations while exempting _/index and _/helloworld", () => {
    const dir = makeCollection("acme", "reports");
    writeFileSync(
      join(dir, "Corpusfile"),
      'LABEL name="Acme Reports" description="Acme."\nINGEST pages/*.md\n',
    );
    writeFileSync(
      join(dir, "README.md"),
      [
        "# Acme Reports",
        "",
        "Search acme/reports from https://github.com/runcorpus/library/tree/main/acme/reports.",
        "",
        "## Metadata",
        "",
        "| Field | Description |",
        "| --- | --- |",
        "| title | Record title |",
        "",
        "Run `corpus build -t acme/reports:latest` to rebuild.",
        "",
      ].join("\n"),
    );

    const res = checkCollection({ collectionDir: dir, ndjsonText: "" });
    const readmeErrors = res.issues
      .filter((i) => i.scope === "readme" && i.severity === "error")
      .map((i) => i.message);
    expect(readmeErrors.some((m) => m.includes("own repository directory"))).toBe(true);
    expect(readmeErrors.some((m) => m.includes("Markdown tables"))).toBe(true);
    expect(readmeErrors.some((m) => m.includes("violates discovery style"))).toBe(true);
    expect(readmeErrors.some((m) => m.includes("CLI build/push/search commands"))).toBe(true);

    // Exempt collection _/helloworld allows CLI/repo walkthrough prose
    const exemptRes = checkCollection({ collectionDir: dir, collectionId: "_/helloworld", ndjsonText: "" });
    expect(exemptRes.issues.filter((i) => i.scope === "readme")).toEqual([]);
  });

  test("warns on separate download scripts or non-resuming STREAM producers and stays quiet for streaming resumable ones", () => {
    const bad = makeCollection("acme", "download-first");
    writeFileSync(
      join(bad, "Corpusfile"),
      [
        'LABEL name="Download First" description="Example."',
        "# Example document",
        '# {"url":"https://example.invalid/1","meta":{"title":"One","description":"First item."}}',
        "STREAM bun stream.ts",
        "",
      ].join("\n"),
    );
    writeFileSync(join(bad, "README.md"), "# Download First\n\nSummary.\n");
    writeFileSync(join(bad, "download.ts"), "export {};\n");
    writeFileSync(join(bad, "stream.ts"), 'console.log("{}");\n');

    const badRes = checkCollection({ collectionDir: bad, ndjsonText: "" });
    const streamWarnings = badRes.issues.filter((i) => i.scope === "stream" && i.severity === "warning");
    expect(streamWarnings.some((i) => i.message.includes("separate download script"))).toBe(true);
    expect(streamWarnings.some((i) => i.message.includes("read stdin resume context"))).toBe(true);

    const good = makeCollection("acme", "streaming");
    writeFileSync(
      join(good, "Corpusfile"),
      [
        'LABEL name="Streaming Feed" description="Example."',
        "# Example document",
        '# {"url":"https://example.invalid/1","meta":{"title":"One","description":"First item."}}',
        "STREAM bun stream.ts",
        "",
      ].join("\n"),
    );
    writeFileSync(join(good, "README.md"), "# Streaming Feed\n\nSummary.\n");
    writeFileSync(join(good, "stream.ts"), "const ctx = JSON.parse(await Bun.stdin.text()); console.error(ctx.sha256);\n");

    const goodRes = checkCollection({ collectionDir: good, ndjsonText: "" });
    expect(goodRes.issues.filter((i) => i.scope === "stream")).toEqual([]);
  });
});
