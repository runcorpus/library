import { currentRelease, download, plain, readTitle, titles, verifyPrior, writeAtomic, type Section } from "./source";
import releases from "./releases.json";

const emit = (record: unknown) => Bun.stdout.write(JSON.stringify(record) + "\n");
const pins: Record<string, string> = releases;

function preview(text: string) {
  text = plain(text);
  const chars = Array.from(text);
  if (chars.length <= 255) return text;
  const end = chars.lastIndexOf(" ", 254);
  return chars.slice(0, end > 0 ? end : 254).join("") + "…";
}

// The House jump index uses the first number for grouped notices and ASCII hyphens.
function sectionUrl(title: number, { identifier }: Section) {
  const path = identifier.split(/[ .]/, 1)[0].replaceAll("–", "-");
  if (!new RegExp(`^/us/usc/t${title}/s[0-9A-Za-z-]+$`).test(path)) {
    throw new Error(`Unexpected section in Title ${title}: ${identifier}`);
  }
  return `https://uscode.house.gov${path}/`;
}

function document(url: string, titleNumber: number, entries: Section[]) {
  const first = entries[0];
  const single = entries.length === 1;
  const status = single ? first.status : undefined;
  const headings = entries.map(({ number, heading, status }) => {
    const symbol = /[, ]/.test(number) ? "§§" : "§";
    const label = status && !heading.startsWith("[") ? heading.replace(/\]$/, "") : heading;
    return `${titleNumber} U.S.C. ${symbol} ${number} — ${label}`;
  });
  const heading = [...new Set(headings)].join(" · ");
  const hierarchy = [...new Set(entries.map(s => s.hierarchy))].join(" · ");
  // Keep dates and Public Law numbers in repeal notices out of the citation index.
  const title = preview(status === "repealed" ? heading.replace(/ — Repealed\. .+$/, " — Repealed") : heading);
  const description = preview(hierarchy);
  if (!title || !description || title.toLowerCase() === description.toLowerCase()) {
    throw new Error(`Missing or duplicate title or description at ${url}`);
  }

  const meta: Record<string, string> = { title, description, citation: `${titleNumber} USC ${first.number}` };
  if (status) meta.status = status;
  if (description !== hierarchy) meta.hierarchy = hierarchy;
  if (title !== heading) meta[status === "repealed" ? "notice" : "heading"] = heading;

  // Preserve each provision at a shared address in source order.
  const data = single ? first.text : entries
    .map((section, i) => [headings[i], section.text].filter(Boolean).join("\n"))
    .join("\n\n");
  if (!data || (single && data === first.heading)) return { url, meta };
  return { url, meta, body: { filetype: "txt", data_type: "text/plain", data } };
}

// Only deletions need the previous URLs. Corpus skips unchanged documents.
async function inventory(snapshot?: string) {
  const existing = new Map(titles.map(title => [title, new Set<string>()]));
  if (!snapshot) return existing;
  let cursor = "";
  do {
    const args = cursor ? ["--cursor", cursor] : [];
    const page = await Bun.$`corpus scan ${snapshot} --limit 4096 --json ${args}`.json();
    for (const { url } of page.items) {
      const title = Number(url.match(/^https:\/\/uscode\.house\.gov\/us\/usc\/t(\d+)\/s/)?.[1]);
      const urls = existing.get(title);
      if (!urls || urls.has(url)) throw new Error(`Unexpected or duplicate URL: ${url}`);
      urls.add(url);
    }
    cursor = page.cursor;
  } while (cursor);
  return existing;
}

async function build() {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Invalid STREAM context");
  const snapshot = sha256 === "0".repeat(64) ? undefined : sha256;
  const pending = snapshot && labels["source.pending"];
  // Before the first publication only scheduled runs wait for a newer release.
  const initial = process.env.USC_WAIT_FOR_NEW === "1" ? `usc/1@${Object.keys(pins).at(-1)}` : undefined;
  const previous = snapshot ? pending || labels["source.snapshot"] : initial;
  if (snapshot && !previous) throw new Error("Missing USC baseline");

  const id = await currentRelease();
  const target = `usc/1@${id}`;
  let start = 0;
  let expected = pins[id];
  if (previous === target) {
    if (!pending) return;
    start = titles.indexOf(Number(labels["source.cursor"])) + 1;
    expected = labels["source.pending_sha256"] ?? expected;
    if (!start || !expected) throw new Error("Invalid USC checkpoint");
  } else if (previous) {
    // A newer release can change titles that were already checkpointed.
    await verifyPrior(previous);
  }

  const source = await download(id, expected);
  const urls = await inventory(snapshot);
  for (const title of titles.slice(start)) {
    const sections = await readTitle(title, source);
    const groups = Map.groupBy(sections, section => sectionUrl(title, section));
    const deleted = urls.get(title)!.difference(groups);
    for (const url of deleted) await emit({ op: "delete", url });
    for (const [url, entries] of groups) await emit(document(url, title, entries));

    const counts = { native: 0, derived: groups.size, missing: 0 };
    console.error(JSON.stringify({
      title, sections: sections.length, documents: groups.size, deleted: deleted.size,
      metadata: { title: counts, description: counts },
    }));
    if (title !== titles.at(-1)) {
      await emit({ op: "label", labels: {
        "source.pending": target, "source.pending_sha256": source.sha256, "source.cursor": String(title),
      } });
      await emit({ op: "flush" });
    }
  }

  if (!pins[id]) {
    await writeAtomic("releases.json", JSON.stringify({ ...pins, [id]: source.sha256 }, null, 2) + "\n");
  }
  await emit({ op: "label", labels: {
    "source.snapshot": target, "source.archive_sha256": source.sha256,
    "source.pending": "", "source.pending_sha256": "", "source.cursor": "",
  } });
}

await build();
