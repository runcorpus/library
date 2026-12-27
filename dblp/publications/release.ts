import { $ } from "bun";

export const initial = "2026-12-01";
export const initialHash = "39a7fe2ee1cd2fe55923f4ec185d22a75df78000d2037fe07684799ec0dc4edf";
export const dtd = "dblp-2023-06-28.dtd";
const origin = "https://drops.dagstuhl.de";
const doi = "10.4230/dblp.xml";

export function releaseDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) throw Error("Invalid DBLP release date");
  return date;
}

export async function read(url: string) {
  return $`curl -fsS --retry 4 --retry-all-errors --connect-timeout 15 --max-time 60 ${url}`.text();
}

export async function latestRelease() {
  const listing = await read(origin + "/entities/collection/" + doi).catch(() => null);
  const dates: string[] = [];
  if (listing !== null) {
    for (const match of listing.matchAll(/data-permanent-id="artifact\/10\.4230\/dblp\.xml\.(\d{4}-\d{2}-\d{2})"/g))
      dates.push(match[1]);
  } else {
    // DataCite can identify releases during a DROPS outage. Only the
    // publisher's verified artifact can supply the actual records.
    console.warn("DBLP listing unavailable, checking registered release DOIs");
    // The XML and RDF releases share a collection. Check recent registrations
    // and use the date in the XML DOI, independent of the catalog's total count.
    const query = new URLSearchParams({
      query: 'relatedIdentifiers.relatedIdentifier:"' + doi + '"',
      sort: "-created",
      "page[size]": "24",
      "fields[dois]": "doi",
    });
    const { data } = JSON.parse(await read("https://api.datacite.org/dois?" + query));
    if (!Array.isArray(data)) throw Error("Invalid DBLP DOI listing");
    for (const { id } of data) {
      const match = /^10\.4230\/dblp\.xml\.(\d{4}-\d{2}-\d{2})$/.exec(id);
      if (match) dates.push(match[1]);
    }
  }
  if (!dates.length) throw Error("No dated DBLP XML release found");
  return releaseDate(dates.sort().at(-1)!);
}

export function fileURL(name: string) {
  return origin + "/storage/artifacts/dblp/xml/" + name.slice(5, 9) + "/" + name;
}

// Verify that the dated artifact still uses the reviewed DTD and metadata licence.
export async function checksum(date: string) {
  const page = await read(origin + "/entities/artifact/" + doi + "." + releaseDate(date));
  const archive = "dblp-" + date + ".xml.gz";
  const url = fileURL(archive);
  if (!page.includes('href="' + url + '"') || !page.includes('href="' + url + '.md5"') ||
      !page.includes("https://doi.org/10.4230/dblp.xml.dtd.2023-06-28") ||
      !page.includes('content="https://creativecommons.org/publicdomain/zero/1.0/legalcode"'))
    throw Error("Unexpected DBLP release metadata for " + date);
  const [hash, name] = (await read(url + ".md5")).trim().split(/\s+/);
  if (!/^[a-f0-9]{32}$/.test(hash) || name !== archive) throw Error("Invalid DBLP archive checksum");
  return hash;
}
