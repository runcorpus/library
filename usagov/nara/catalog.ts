import { decodeHTML } from "entities";
import { contents, members, rows } from "./source";

type DateParts = { year?: number; month?: number; day?: number; dateQualifier?: string };
type Heading = { naId: number; heading: string; authorityType: string };
type Ancestor = {
  naId: number;
  levelOfDescription: string;
  title: string;
  recordGroupNumber?: number;
  collectionIdentifier?: string;
  creators?: Heading[];
};
type Restriction = { status?: string; note?: string; specificAccessRestrictions?: unknown[]; specificUseRestrictions?: unknown[] };
export type Description = Ancestor & {
  recordType: "description";
  ancestors?: Ancestor[];
  accessRestriction?: Restriction;
  useRestriction?: Restriction;
  otherTitles?: string[];
  subtitle?: string;
  scopeAndContentNote?: string;
  functionAndUse?: string;
  arrangement?: string;
  generalNotes?: string[];
  dateNote?: string;
  coverageStartDate?: DateParts;
  coverageEndDate?: DateParts;
  inclusiveStartDate?: DateParts;
  inclusiveEndDate?: DateParts;
  productionDates?: DateParts[];
  localIdentifier?: string;
  variantControlNumbers?: { type: string; number: string }[];
  generalRecordsTypes?: string[];
  subjects?: Heading[];
  contributors?: Heading[];
  findingAids?: { note?: string; source?: string; url?: string }[];
  onlineResources?: { description?: string; url?: string }[];
  digitalObjects?: { objectId: string; objectUrl: string }[];
  seriesCount?: number;
};

export type Transcript = {
  contributionType: string;
  contribution: string;
  source: string;
  aiMachineGenerated: boolean;
  target: { naId: number; objectId: string; pageNum?: number };
};

export function plain(value?: string) {
  if (!value) return "";
  let text = value;
  if (text.includes("&")) text = decodeHTML(decodeHTML(text));
  return text.replace(/<\/?[a-z][a-z0-9]*(?:\s[^<>]*)?\s*\/?>/gi, " ")
    .replace(/\[\[|\]\]|\{\{|\}\}/g, "")
    .replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
}

// Exclude sensitive identifiers even when they occur in otherwise public
// titles, notes or contributions. Never index contributor or contact data.
export function sensitive(text: string) {
  return (text.includes("@") && /[\w.+-]+@[\w.-]+\.\w{2,}/.test(text)) ||
    /\b\d{3}[- ]\d{2}[- ]\d{4}\b|\b(?:ssn|social security(?: number)?|passport (?:no|number)|medicare number|bank account)\s*[:#. -]*\d{4,}\b|\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/i.test(text);
}

function unrestricted(value: Restriction | undefined, top: boolean) {
  if (!value) return top;
  return value.status === "Unrestricted" && !value.specificAccessRestrictions?.length &&
    !value.specificUseRestrictions?.length && !plain(value.note);
}

export function exclusion(r: Description) {
  // NARA labels this group "TEST RECORD GROUP" in the export.
  if (r.naId === 348342320 || r.ancestors?.some(p => p.naId === 348342320)) return "test";
  const top = r.levelOfDescription === "recordGroup" || r.levelOfDescription === "collection";
  if (!unrestricted(r.accessRestriction, top)) return "access";
  if (!unrestricted(r.useRestriction, top)) return "use";
}

function date(value?: DateParts) {
  if (!value?.year) return "";
  const number = [value.year, value.month, value.day].filter(Boolean)
    .map(v => String(v).padStart(2, "0")).join("-");
  return [plain(value.dateQualifier), number].filter(Boolean).join(" ");
}

export function dates(r: Description) {
  const span = (start?: DateParts, end?: DateParts) => {
    const from = date(start), to = date(end);
    if (from && to) return from === to ? from : from + " – " + to;
    return from ? "from " + from : to ? "through " + to : undefined;
  };
  const production = r.productionDates?.map(date).filter(Boolean);
  return {
    coverage: span(r.coverageStartDate, r.coverageEndDate),
    inclusive: span(r.inclusiveStartDate, r.inclusiveEndDate),
    production: production?.length ? production : undefined,
  };
}

export type Variants = Map<number, string[]>;

export async function authorities() {
  const variants: Variants = new Map();
  const counts: Record<string, number> = {};
  function add(id: number, heading: string, names: string[]) {
    const terms = names.map(plain).filter(name => name && name !== heading && !sensitive(name));
    if (terms.length) variants.set(id, [...new Set([...(variants.get(id) ?? []), ...terms])]);
  }
  for await (const { raw, path } of contents("authorities", await members("authorities"))) {
    for (const { record: r } of rows(raw, path)) {
      if (r.recordType !== "authority" || !Number.isSafeInteger(r.naId)) throw new Error(`Bad authority in ${path}`);
      counts[r.authorityType] = (counts[r.authorityType] ?? 0) + 1;
      add(r.naId, r.heading, [...(r.useFor ?? []),
        ...(r.variantPersonNames ?? []).map((p: Heading) => p.heading)]);
      // Organization names have their own NAIDs. Do not mix names for
      // different periods of an agency's history.
      for (const name of r.organizationNames ?? []) {
        add(name.naId, name.heading, name.variantOrganizationNames ?? []);
      }
    }
  }
  console.error(JSON.stringify({ authorities: counts, withVariants: variants.size }));
  return variants;
}

export function headings(entries: Heading[] = [], variants: Variants) {
  const terms = new Map<number, string>();
  const aliases = new Set<string>();
  for (const { naId, heading } of entries) {
    const name = plain(heading);
    if (!name) continue;
    terms.set(naId, name);
    for (const alias of variants.get(naId) ?? []) if (alias !== name) aliases.add(alias);
  }
  return { names: [...terms.values()], ids: [...terms.keys()], aliases: [...aliases] };
}

function link(raw?: string) {
  if (!raw || !/^https?:\/\//i.test(raw.trim())) return;
  let url: URL;
  try { url = new URL(raw); } catch { return; }
  if (url.username || url.password) return;
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_|fbclid|gclid|mc_[ce]id|ref_src)/i.test(key)) url.searchParams.delete(key);
    if (/token|key|auth|signature|credential|x-amz-/i.test(key)) return;
  }
  if (!sensitive(url.href)) return url.href;
}

export function links(r: Description, url: string) {
  const aids = new Set<string>();
  for (const a of r.findingAids ?? []) {
    for (const value of [a.url, a.source, a.note]) {
      for (const match of value?.match(/https?:\/\/[^\s<>"']+/gi) ?? []) {
        const href = link(match.replace(/[.,;]+$/, ""));
        if (href) aids.add(href);
      }
    }
  }
  for (const item of r.onlineResources ?? []) {
    const href = link(item.url);
    if (href && /finding aid|inventory|index|register|guide/i.test(item.description ?? "")) aids.add(href);
  }
  const objects = r.digitalObjects;
  // A single file unit can represent thousands of images. The page viewer
  // links the complete sequence without embedding a second object inventory.
  return {
    findingAids: aids.size ? [...aids] : undefined,
    objectCount: objects?.length || undefined,
    objectViewer: objects?.length ? url + "?objectPage=1" : undefined,
    firstObjectId: objects?.[0].objectId,
  };
}

export function transcriptions(r: Description, contributions: Transcript[] = []) {
  if (!contributions.length) return [];
  const ids = new Set(r.digitalObjects?.map(o => o.objectId));
  const text: string[] = [];
  for (const t of contributions) {
    if (t.contributionType !== "transcription" || t.aiMachineGenerated !== false ||
        !["communityMember", "naraStaff"].includes(t.source) ||
        t.target?.naId !== r.naId || !ids.has(t.target.objectId)) continue;
    const content = plain(t.contribution);
    if (content && !sensitive(content)) text.push(`Transcription (object ${t.target.objectId})\n${content}`);
  }
  return text;
}
