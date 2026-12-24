import { rename } from "node:fs/promises";

// Title 53 is reserved. Separate appendix volumes are outside the section series.
export const titles = [17, ...Array.from({ length: 52 }, (_, i) => i + 1).filter(n => n !== 17), 54];
const house = "https://uscode.house.gov";

async function get(path: string) {
  const response = await fetch(house + path, { redirect: "error" });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response;
}

export async function currentRelease() {
  const html = await (await get("/download.html")).text();
  const id = html.match(/xml_uscAll@(\d+-\d+(?:not\d+)?)\.zip/)?.[1];
  if (!id) throw new Error("Missing House release point");
  return id;
}

// A stale listing must never roll a newer snapshot back to an older release.
export async function verifyPrior(snapshot: string) {
  const id = /^usc\/1@(\d+-\d+(?:not\d+)?)$/.exec(snapshot)?.[1];
  const history = await (await get("/priorreleasepoints.html")).text();
  if (!id || !history.includes(`href="download/${id}.html"`)) {
    throw new Error(`Cannot confirm ${snapshot} in House release history. Check currency before rebuilding.`);
  }
}

export async function writeAtomic(path: string, data: string | Uint8Array) {
  const tmp = `.corpus/${crypto.randomUUID()}.part`;
  await Bun.write(tmp, data);
  await rename(tmp, path);
}

// Only trust cached bytes against a known pin. One complete ZIP also captures
// changes absent from the House's changed-title list, such as 28 USC 534.
export async function download(release: string, expected?: string) {
  const archive = `.corpus/${release}.zip`;
  const file = Bun.file(archive);
  const cached = expected && await file.exists();
  const path = `/download/releasepoints/us/pl/${release.replace("-", "/")}/xml_uscAll@${release}.zip`;
  const input = cached ? file : await get(path);
  const bytes = await input.bytes();
  const sha256 = Bun.SHA256.hash(bytes, "hex");
  if (expected && sha256 !== expected) throw new Error(`Unexpected checksum for ${archive}`);
  if (!cached) await writeAtomic(archive, bytes);
  return { zip: new Bun.Archive(bytes, { format: "zip" }), release, sha256 };
}

export type Section = {
  identifier: string;
  number: string;
  heading: string;
  hierarchy: string;
  status?: string;
  text: string;
};

const levels = new Set(["title", "subtitle", "division", "subdivision", "chapter", "subchapter", "part", "subpart", "level"]);
const excluded = new Set(["toc", "note", "notes", "sourceCredit"]);
const blocks = new Set(["section", "subsection", "paragraph", "subparagraph", "clause", "subclause",
  "item", "subitem", "subsubitem", "level", "p", "continuation", "proviso", "table", "tr"]);
type Child = Bun.XML.Node["children"][number];

export function plain(text: string) {
  return text.replace(/\s+/gu, " ").trim();
}

function include(child: Child): child is Bun.XML.Node {
  return typeof child !== "string" && "name" in child &&
    !excluded.has(child.name) && child.attributes.class !== "footnoteRef";
}

// Keep inline references in place. Only the outer section's number and
// heading belong in metadata. Quoted sections retain both in the body.
function textOf(node: Bun.XML.Node, sectionRoot = false): string {
  let text = "";
  for (const child of node.children) {
    if (typeof child === "string") {
      text += child;
      continue;
    }
    if (!include(child)) continue;
    const { name } = child;
    if (sectionRoot && (name === "num" || name === "heading")) continue;
    const content = textOf(child);
    if (name === "td" || name === "th") {
      text += (text.trim() ? " | " : "") + plain(content);
    } else if (blocks.has(name)) {
      text += "\n" + content + "\n";
    } else if (name === "heading" || name === "content" || name === "chapeau") {
      text += " " + content;
    } else {
      text += content;
    }
  }
  return text;
}

export async function readTitle(title: number, { zip, release }: { zip: Bun.Archive; release: string }) {
  const entry = `usc${String(title).padStart(2, "0")}.xml`;
  const xml = (await zip.files(entry)).get(entry);
  if (!xml) throw new Error(`Missing ${entry} for ${release}`);
  const root = Bun.XML.parse(xml, { compact: false });
  const sections: Section[] = [];
  let publication = "";

  function visit(node: Bun.XML.Node, hierarchy: string) {
    if (node.name === "docPublicationName") publication = textOf(node);
    const children = node.children.filter(include);
    const num = children.find(child => child.name === "num");
    const label = children.find(child => child.name === "heading");
    const heading = label ? textOf(label) : "";

    if (node.name === "section") {
      const { identifier, status } = node.attributes;
      const number = num?.attributes.value;
      if (!identifier || !number || !heading.trim()) {
        throw new Error(`Missing citation or heading in Title ${title}: ${identifier}`);
      }
      const text = textOf(node, true).split("\n").map(plain).filter(Boolean).join("\n");
      sections.push({ identifier, number, status, heading: plain(heading), hierarchy, text });
      return;
    }

    if (levels.has(node.name)) {
      const level = plain((num ? textOf(num) : "") + heading);
      if (level) hierarchy = hierarchy ? `${hierarchy} / ${level}` : level;
    }
    for (const child of children) visit(child, hierarchy);
  }

  visit(root, "");
  if (publication !== `Online@${release}` || !sections.length) {
    throw new Error(`Invalid or incomplete ${entry} for ${release}`);
  }
  return sections;
}
