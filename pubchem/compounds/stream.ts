import { decodeHTMLStrict } from "entities";
import { compounds, prepare, releases, type Compound, type Release } from "./source";

const mapping = "compounds-v2";
const url = (cid: number) => `https://pubchem.ncbi.nlm.nih.gov/compound/${cid}`;
const control = /[\u0000-\u001f\u007f-\u009f]/g;
const markup = /<\/?[a-z][^>]*>|&(?:[a-z]+|#\d+|#x[0-9a-f]+);|\[\[[^\]\n]{1,120}\]\]|\{\{[^}\n]{1,120}\}\}/i;
const placeholder = /^(?:CID\s*\d+|n\/a|na|none|null|undefined|untitled|todo|tbd|placeholder|[-.]+|[a-z]{0,4}[-_]?\d+|[a-f\d]{32,64}|[a-f\d]{8}-[a-f\d-]{27})$/i;

function plain(value = "") {
  if (value.includes("&")) value = decodeHTMLStrict(value);
  return value.replace(/<\/?(?:sub|sup|i|b|em|strong|br|span|p|div|a|font|img|script|style)\b[^>]*>/gi, " ")
    .replace(control, " ").replace(/\s+/g, " ").trim();
}

function comparable(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[\u2026.!?'"\x60()[\]{}:;,/\\|_–—-]+/g, " ")
    .replace(/\s+/g, " ").trim();
}

function candidate(value: string) {
  if (!value || placeholder.test(value) || markup.test(value)) return "";
  if (value.length <= 255) return value;
  const points = Array.from(value);
  if (points.length <= 255) return value;
  const cut = points.slice(0, 255).lastIndexOf(" ");
  return cut >= 100 ? points.slice(0, cut).join("") + "…" : "";
}

function decimal(value?: string) {
  if (!value) return undefined;
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) throw Error(`Invalid PubChem property: ${value}`);
  return value;
}

export function document(c: Compound) {
  const cid = c.cid;
  const name = plain(c.Title?.[1]);
  const iupac = plain(c.IUPAC?.[1]);
  const formula = c.Mass?.[1] || undefined;
  const monoisotopic_mass_da = decimal(c.Mass?.[2]);
  const exact_mass_da = decimal(c.Mass?.[3]);
  const inchi = c["InChI-Key"]?.[1] || undefined;
  const inchikey = c["InChI-Key"]?.[2] || undefined;
  const smiles = c.SMILES?.[1] || undefined;
  const heavy_atoms = c.XLogP?.[1] ? Number(c.XLogP[1]) : undefined;
  const predicted_xlogp = decimal(c.XLogP?.[2]);
  if (heavy_atoms !== undefined && (!Number.isSafeInteger(heavy_atoms) || heavy_atoms < 0))
    throw Error(`Invalid heavy atom count for CID ${cid}`);

  const synonyms = [...new Set(c.synonyms.map(plain).filter(Boolean))];
  const shortFormula = formula && formula.length <= 100 && !markup.test(formula) ? formula : "";
  const fallback = shortFormula ? `Compound with formula ${shortFormula} (CID ${cid})`
    : inchikey ? `Compound with InChIKey ${inchikey}` : "";
  const preferred = candidate(name) || candidate(iupac) || synonyms.find(s => candidate(s) === s) || fallback;
  // Analyzed text loses charge signs and isotope distinctions. Keep all
  // formulas searchable, but feature the uncharged, unlabeled form in
  // descriptions. Numeric masses stay in their own fields so CID lookups
  // don't match the integer part of a mass.
  const special = /[+-]/.test(shortFormula) ? "Ion"
    : smiles?.includes(".") ? "Multicomponent structure"
    : /\[\d/.test(smiles ?? "") ? "Isotope-labeled structure" : "";
  // Some ions and mixtures inherit the unqualified name of a component.
  const title = special && /^[a-z]{1,120}$/i.test(preferred)
    ? `${preferred} (${special.toLowerCase()})` : preferred;
  const alternate = !special && /^[a-z]+$/i.test(title) && synonyms[0]?.toLowerCase() === title.toLowerCase()
    ? synonyms.slice(1, 4).find(s => /^[a-z]{4,40}$/i.test(s) && s.toLowerCase() !== title.toLowerCase())
    : undefined;
  const facts = [`PubChem CID ${cid}`, special && inchikey ? special : shortFormula,
    alternate && `also called ${alternate}`, inchikey && `InChIKey ${inchikey}`].filter(Boolean);
  const description = facts.join(" · ");
  if (facts.length < 2 || !comparable(title) || comparable(title) === comparable(description) ||
      placeholder.test(title) || [title, description].some(v => markup.test(v) || Array.from(v).length > 255))
    throw Error(`Invalid or insufficient facts for CID ${cid}`);

  return { url: url(cid), meta: {
    title, description, cid, formula, inchikey, inchi, smiles,
    name: name && name !== title && name !== iupac && !/^CID\s*\d+$/i.test(name) ? name : undefined,
    iupac: iupac || undefined, synonyms: synonyms.length ? synonyms : undefined,
    monoisotopic_mass_da, exact_mass_da, heavy_atoms, predicted_xlogp,
  } };
}

type Context = { sha256: string; labels: Record<string, string> };
const fingerprint = (pin: Release) => Bun.SHA256.hash(JSON.stringify(pin), "hex");

export async function stream({ sha256, labels }: Context, pins = releases, load = prepare,
  write = async (s: string) => { await Bun.stdout.write(s); }, interval?: number) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw Error("Invalid base digest");
  const pin = pins.at(-1)!;
  const base = sha256 === "0".repeat(64) ? undefined : pins.find(p => p.date === labels["source.snapshot"]);
  const complete = labels["source.complete"] === "true";
  const start = Number(labels["source.count"]);
  if (sha256 !== "0".repeat(64) && (!base || labels["source.mapping"] !== mapping ||
      labels["source.inventory"] !== fingerprint(base) || !Number.isSafeInteger(start) ||
      start < 1 || start > base.count || complete !== (start === base.count) ||
      (!complete && (labels["source.complete"] !== "false" || base !== pin)) || base.date > pin.date))
    throw Error("Incompatible PubChem base or incomplete prior release");
  if (base === pin && complete) return;

  const previous = base && base !== pin ? compounds(await load(base, false), base.count) : undefined;
  const dir = await load(pin, true);
  const step = interval ?? Math.max(5_000_000, Math.ceil(pin.count / 6));
  const inventory = fingerprint(pin);
  let count = 0, last = 0, native = 0, shortened = 0, changed = 0, deleted = 0;
  let output = "";
  const send = async () => { await write(output); output = ""; };
  const emit = (op: unknown) => { output += JSON.stringify(op) + "\n"; };
  function checkpoint(done: boolean) {
    emit({ op: "label", labels: {
      "source.snapshot": pin.date, "source.inventory": inventory, "source.mapping": mapping,
      "source.count": String(count), "source.cursor": String(last), "source.complete": String(done),
    } });
    if (!done) emit({ op: "flush" });
  }
  try {
    let old = (await previous?.next())?.value;
    for await (const c of compounds(dir, pin.count)) {
      count++;
      last = c.cid;
      const doc = document(c);
      if (doc.meta.title === plain(c.Title?.[1])) native++;
      if (doc.meta.title.endsWith("…")) shortened++;
      if (base === pin && count <= start) {
        if (count === start && String(last) !== labels["source.cursor"]) throw Error("CID cursor mismatch");
        continue;
      }
      while (old && old.cid < last) {
        emit({ op: "delete", url: url(old.cid) });
        deleted++;
        if (output.length >= 512_000) await send();
        old = (await previous!.next()).value;
      }
      const matched = old?.cid === last;
      if (!matched || JSON.stringify(document(old!)) !== JSON.stringify(doc)) {
        emit(doc);
        changed++;
      }
      if (matched) old = (await previous!.next()).value;
      if (!previous && count % step === 0 && count < pin.count) checkpoint(false);
      if (output.length >= 512_000 || count % step === 0) await send();
    }
    while (old) {
      emit({ op: "delete", url: url(old.cid) });
      deleted++;
      if (output.length >= 512_000) await send();
      old = (await previous!.next()).value;
    }
    checkpoint(true);
    await send();
    console.error(JSON.stringify({ count, changed, deleted, title: { native, derived: count - native,
      shortened, missing: 0 }, description: { native: 0, derived: count, missing: 0 } }));
  } finally {
    await previous?.return(undefined);
  }
}

if (import.meta.main) await stream(JSON.parse(await Bun.stdin.text()));
