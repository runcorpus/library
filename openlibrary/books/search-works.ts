import { $ } from "bun";

// bun run search:works "Don Quijote"
// Take the best matching record per verified work. An edition can match a
// translated title or ISBN that its work lacks. Keep that hit as evidence.
type Hit = {
  url: string;
  score: number;
  meta: { kind: string; work_urls?: string[] };
};

const query = Bun.argv.slice(2).join(" ").trim();
if (!query) throw Error("Provide a title, author or other search term");
const result: { hits: Hit[]; warnings: unknown[] } =
  await $`corpus search openlibrary/books:latest -q ${query} -k 100 --json`.json();

const works = new Map<string, Hit>();
for (const hit of result.hits) {
  // Never infer a link from similar titles or unresolved catalog IDs.
  const urls = hit.meta.kind === "work" ? [hit.url] : hit.meta.work_urls ?? [];
  for (const url of urls) {
    if (!works.has(url)) works.set(url, hit);
    if (works.size === 10) break;
  }
  if (works.size === 10) break;
}
console.log(JSON.stringify({
  works: Array.from(works, ([url, match]) => ({ url, match })),
  warnings: result.warnings,
}));
