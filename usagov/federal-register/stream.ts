import { article, changes, editions, first, issueMetadata, priorUrls, urlFor, type Revisions } from "./source";

type Node = Bun.XML.Node;
const plain = (text: string) => text.replace(/\s+/gu, " ").replace(/ +([,.;:)])/gu, "$1").trim();
const children = (node: Node) => node.children.filter((c): c is Node => typeof c !== "string" && "name" in c);
const child = (node: Node, name: string) => children(node).find(c => c.name === name);
const omitted = new Set(["PRTPAGE", "GPH", "BILCOD", "FRDOC", "FILED", "EDITOR"]);
const headers = new Set(["AGENCY", "SUBAGY", "CFR", "DEPDOC", "RIN", "SUBJECT"]);
const inline = new Set(["AC", "E", "H", "SU", "FTREF", "FR"]);

// Keep inline formatting together and retain paragraph, row and column boundaries.
function render(node: Node): string {
  let text = "";
  for (const c of node.children) {
    if (typeof c === "string") {
      text += c.replace(/\s+/gu, " ");
    } else if ("name" in c && !omitted.has(c.name) && !(node.name === "PREAMB" && headers.has(c.name))) {
      const value = render(c);
      if (c.name === "ENT" || c.name === "CHED") text += (text.trim() ? " | " : "") + plain(value);
      else if (inline.has(c.name)) text += value;
      else text += "\n" + value + "\n";
    }
  }
  return text;
}

const value = (node?: Node) => node ? plain(render(node)) : "";
const field = (node: Node, name: string) => value(child(node, name));
function values(node: Node, ...names: string[]) {
  return [...new Set(children(node).filter(c => names.includes(c.name)).map(value).filter(Boolean))];
}

function shorten(text: string) {
  const chars = Array.from(text);
  if (chars.length <= 255) return text;
  const end = chars.lastIndexOf(" ", 254);
  return chars.slice(0, end > 0 ? end : 254).join("") + "…";
}

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function counts() {
  return { native: 0, derived: 0, shortened: 0, missing: 0 };
}
type Counts = ReturnType<typeof counts>;
const types: Record<string, string> = {
  RULE: "Rule", PRORULE: "Proposed rule", NOTICE: "Notice", EXECORD: "Executive order",
  PRMEMO: "Presidential memorandum", PROCLA: "Proclamation", PRNOTICE: "Presidential notice",
  DETERM: "Presidential determination", PRORDER: "Presidential order", CORRECT: "Correction",
};

type RecordSource = { number: string; id: string; node?: Node; item?: Node };
type Metadata = { title: Counts; description: Counts };

async function document(day: string, { number, id, node, item }: RecordSource, metadata: Metadata) {
  const url = urlFor(day, id);
  const pre = node && child(node, "PREAMB");
  const ext = item && child(item, "extension");
  const kind = node?.name ?? (ext && field(ext, "granuleClass"));
  const type = kind === "PRESDOCU" ? "Presidential document" : types[kind ?? ""] ?? "Federal Register document";
  const agencies = pre ? values(pre, "AGENCY", "SUBAGY")
    : ext ? values(ext, "agency") : ["Executive Office of the President"];
  const heading = item && child(item, "titleInfo");
  const original = pre ? values(pre, "SUBJECT").join(" — ")
    : node ? field(node, "HD") : heading ? field(heading, "title") : "";
  const subject = original || (ext && field(ext, "tocDoc").replace(/,\s*$/, "")) || "";
  const summary = pre && child(pre, "SUM");
  const native = summary ? values(summary, "P", "FP").join(" ") : ext ? field(ext, "summary") : "";
  const data = (node ? render(node) : await article(url, number)).split("\n").map(plain).filter(Boolean).join("\n");
  const publisher = agencies.at(-1);
  const action = pre && child(pre, "ACT");
  const label = action ? field(action, "P") : ext && field(ext, "action");
  const scan = !data && pre && child(pre, "GPH");
  const derived = [publisher, label && label.length <= 120 ? label : type, number].filter(Boolean).join(" — ");
  const fullTitle = subject || derived;
  const title = shorten(fullTitle);
  const titleWords = " " + words(fullTitle) + " ";
  const supplement = node && child(node, "SUPLINF");
  const meeting = pre && values(pre, "PREAMHD").find(s => /^(changes in the meeting|time and date):/i.test(s));
  const candidates = [
    native, pre ? field(pre, "P") : node && field(node, "FP"),
    meeting, label, supplement && field(supplement, "P"), pre && field(pre, "DATES"),
    data.split("\n").find(s => s.length > 45 && /[a-z]/.test(s)),
  ];
  // GovInfo HTML can wrap the heading over several lines. A single line
  // can look like introductory text, even when it only repeats the title.
  const detail = candidates.find(s => {
    if (!s || (s !== native && s.length <= 25)) return false;
    const text = words(shorten(s));
    return text && !titleWords.includes(" " + text + " ");
  });
  const fallback = scan ? `Scanned ${type.toLowerCase()} published on ${day}. The original edition contains the page images.`
    : `${type} published${publisher ? " by " + publisher : ""} on ${day}.`;
  const description = shorten(detail || fallback);
  if (!title || !description || title.toLowerCase() === description.toLowerCase() || (!data && !scan)) {
    throw new Error("Missing or duplicate Federal Register metadata or empty body at " + url);
  }
  metadata.title[original ? "native" : "derived"]++;
  metadata.description[detail && detail === native ? "native" : "derived"]++;
  if (title !== fullTitle) metadata.title.shortened++;
  if (description !== (detail || fallback)) metadata.description.shortened++;

  const meta: Record<string, string | string[]> = { title, description, number, date: day, type };
  if (agencies.length) meta.agencies = agencies;
  if (subject && subject !== title) meta.heading = subject;
  if (pre) {
    for (const [tag, key] of [["CFR", "cfr"], ["DEPDOC", "docket"], ["RIN", "rin"]]) {
      const entries = values(pre, tag);
      if (entries.length) meta[key] = entries;
    }
  }
  const corrects = number.match(/^C\d+-(\d{4}-\d+)$/)?.[1];
  if (corrects) meta.corrects = corrects;
  return { url, meta, body: data ? { filetype: "txt", data_type: "text/plain", data } : undefined };
}

// Some early editions repeat a CORRECT block's preamble and text for each
// correction. Each FRDOC terminates one publication, even in a shared block.
function records(root: Node) {
  const entries = new Map<string, Node[]>();
  const contents = new Set<string>();
  let incomplete = false;
  function visit(node: Node) {
    if (node.name === "CNTNTS") {
      function readIndex(n: Node) {
        if (n.name === "FRDOCBP" || n.name === "FRDOC") contents.add(value(n).replace(/-{2,}/g, "-"));
        else children(n).forEach(readIndex);
      }
      return readIndex(node);
    }
    if (node.name === "FRDOC") incomplete = true;
    if (!types[node.name]) return children(node).forEach(visit);
    const parts = children(node);
    let start = 0;
    for (const [i, part] of parts.entries()) {
      if (part.name !== "FRDOC") continue;
      const number = value(part).match(/FR\s*Doc\.?\s*([A-Z\d]+(?:-[A-Z\d]+)+)\b/i)?.[1];
      const record = node.name === "CORRECT" ? { ...node, children: parts.slice(start, i) } : node;
      if (!number || (start && node.name !== "CORRECT") ||
          (["RULE", "PRORULE", "NOTICE", "CORRECT"].includes(node.name) && !child(record, "PREAMB"))) {
        incomplete = true;
      } else {
        const pre = child(record, "PREAMB");
        if (pre && !field(pre, "SUBJECT") && !field(pre, "AGENCY")) incomplete = true;
        if (!entries.has(number)) entries.set(number, []);
        entries.get(number)!.push(record);
      }
      start = i + 1;
    }
    if (!start || parts.slice(start).some(p => p.name === "PREAMB")) incomplete = true;
  }
  visit(root);
  // Older contents pages sometimes omit late filings. Check conflicts against
  // the package catalog instead of inventing numbers or discarding a record.
  incomplete ||= !entries.size || !contents.isSubsetOf(entries) || [...entries.values()].some(v => v.length > 1);
  return { entries, incomplete };
}

// GovInfo assigns distinct HTML access IDs even when the printed numbers
// collide. For an unmatched publication read the actual linked HTML text.
async function reconcile(day: string, entries: Map<string, Node[]>, previous?: Set<string>) {
  const mods = Bun.XML.parse(await issueMetadata(day), { compact: false });
  const info = child(mods, "originInfo");
  if (!info || field(info, "dateIssued") !== day) throw new Error("Wrong GovInfo metadata for " + day);
  const items: RecordSource[] = [];
  const ids = new Set<string>();
  const published = new Set<string>();
  for (const item of children(mods).filter(n => n.name === "relatedItem")) {
    const ext = child(item, "extension");
    const kind = ext && field(ext, "granuleClass");
    if (!ext || !kind) throw new Error("Incomplete GovInfo catalog entry for " + day);
    if (kind === "CONTENTS" || kind === "AIDS") continue;
    const number = field(ext, "frDocNumber");
    const id = field(ext, "accessId");
    if (!number || !id || ids.has(id)) throw new Error(`Unresolved GovInfo entry ${day} ${id}`);
    ids.add(id);
    published.add(number);
    const matches = entries.get(number) ?? [];
    const sameType = matches.filter(n => n.name === kind);
    const node = matches.length === 1 && id === number ? matches[0] :
      matches.length > 1 && sameType.length === 1 ? sameType[0] : undefined;
    items.push({ number, id, node, item });
  }
  if (!items.length) throw new Error("Empty GovInfo package for " + day);
  const xmlOnly = [...entries.keys()].filter(n => !published.has(n));
  // An older issue may print a number under the wrong date. A previously
  // published URL still present in the XML needs review before deletion.
  for (const number of xmlOnly) {
    if (previous?.has(urlFor(day, number)) && !ids.has(number)) {
      throw new Error(`GovInfo catalog omits existing XML document ${day} ${number}`);
    }
  }
  console.error(JSON.stringify({ day, published: items.length, xmlOnly,
    html: items.filter(i => !i.node).map(i => i.id) }));
  return items;
}

export async function parseIssue(day: string, bytes: Uint8Array, previous?: Set<string>) {
  const root = Bun.XML.parse(bytes, { compact: false });
  const issue = Number(field(root, "NO").replace(/^No\.\s*/i, ""));
  const printed = field(root, "DATE").match(/[a-z]+ \d{1,2}, \d{4}/i)?.[0];
  if (root.name !== "FEDREG" || !Number.isInteger(issue) || issue < 1 ||
      !printed || Date.parse(printed + " GMT") !== Date.parse(day)) {
    throw new Error("Invalid Federal Register issue for " + day);
  }
  const { entries, incomplete } = records(root);
  const articles = incomplete ? await reconcile(day, entries, previous)
    : Array.from(entries, ([number, [node]]) => ({ number, id: number, node }));
  const metadata = { title: counts(), description: counts() };
  const documents = [];
  for (const record of articles) documents.push(await document(day, record, metadata));
  return { issue, documents, metadata };
}

const emit = (record: unknown) => Bun.stdout.write(JSON.stringify(record) + "\n");
const profile = "fr/2";

// Keep the full revision map within the manifest label budget. The map
// survives a move to a fresh runner, including historical corrections.
function encode(saved: Revisions) {
  return Buffer.from(Bun.gzipSync(JSON.stringify(saved))).toString("base64");
}

function baseline(sha256: string, labels: Record<string, string>): Revisions {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Invalid STREAM context");
  if (sha256 === "0".repeat(64)) return {};
  if (labels["source.profile"] !== profile || !labels["source.from"] || !labels["source.issues"]) {
    throw new Error("Missing or incompatible Federal Register inventory. Start a fresh build.");
  }
  const bytes = Bun.gunzipSync(Buffer.from(labels["source.issues"], "base64"));
  const saved: Revisions = JSON.parse(new TextDecoder().decode(bytes));
  if (!Object.keys(saved).length || Object.keys(saved).sort().at(-1) !== labels["source.snapshot"] ||
      Object.values(saved).some(([stamp, issue]) => !Number.isInteger(stamp) || !Number.isInteger(issue) || issue < 1)) {
    throw new Error("Invalid Federal Register inventory");
  }
  return saved;
}

async function build() {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  const saved = baseline(sha256, labels);
  const todo = await changes(saved);
  const old = await priorUrls(sha256, new Set(todo.map(([day]) => day).filter(day => saved[day])));
  let latest = Object.keys(saved).sort().at(-1) ?? "";
  for await (const { day, revision, bytes } of editions(todo)) {
    const deleted = old.get(day) ?? new Set<string>();
    const { issue, documents, metadata } = await parseIssue(day, bytes, deleted).catch(error => {
      throw new Error(`Cannot import ${day}: ${error.message}`, { cause: error });
    });
    // The XML archive has gaps and occasionally repeats print issue numbers.
    // Report these separately. The publisher's dated file list defines coverage.
    if (latest && day > latest) {
      const expected = day.slice(0, 4) === latest.slice(0, 4) ? saved[latest][1] + 1 : 1;
      if (issue !== expected) console.error(JSON.stringify({ day, issue, expected, previous: latest }));
    }
    if (day > latest) latest = day;
    saved[day] = [revision, issue];
    for (const doc of documents) {
      deleted.delete(doc.url);
      await emit(doc);
    }
    for (const url of deleted) await emit({ op: "delete", url });
    console.error(JSON.stringify({
      day, issue, sha256: Bun.SHA256.hash(bytes, "hex"), documents: documents.length, deleted: deleted.size, metadata,
    }));
    await emit({ op: "label", labels: {
      "source.profile": profile, "source.from": first, "source.snapshot": latest, "source.issues": encode(saved),
    } });
    if (day !== todo.at(-1)![0]) await emit({ op: "flush" });
  }
}

if (import.meta.main) await build();
