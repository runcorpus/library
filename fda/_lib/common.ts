import { resolve } from "node:path";

export const cache = resolve(process.env.FDA_CACHE || ".corpus/fda");
export async function fetchBytes(url: string, headers?: Record<string, string>) {
  for (let i = 0; ; i++) {
    let delay = 5000 * 2 ** i;
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(300_000) });
      if (response.status === 304 && headers) return { response, bytes: undefined };
      if (response.status !== 200) {
        await response.body?.cancel();
        const retry = response.headers.get("retry-after");
        if (retry && (response.status === 429 || response.status === 503)) {
          const wait = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
          if (Number.isFinite(wait)) delay = Math.max(delay, wait);
        }
        throw new Error(url + " returned " + response.status);
      }
      return { response, bytes: await response.bytes() };
    } catch (e) {
      if (i === 3 || delay > 900_000) throw e;
      console.error("Retrying", url, "in", Math.ceil(delay / 1000), "seconds");
      await Bun.sleep(delay);
    }
  }
}

export async function download(url: string) {
  const { bytes } = await fetchBytes(url);
  if (!bytes) throw new Error("Missing response body for " + url);
  return bytes;
}

export async function context() {
  const { sha256, labels } = JSON.parse(await Bun.stdin.text());
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Invalid base snapshot");
  return { base: /^0+$/.test(sha256) ? "" : (sha256 as string), labels: labels as Record<string, string> };
}

export function plain(value: string) {
  return value
    .replace(/<[^<>]*>/g, " ")
    .replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|gt|lt|nbsp);/gi, (_, entity: string) =>
      entity.startsWith("#")
        ? String.fromCodePoint(
            entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)),
          )
        : ({ amp: "&", quot: '"', apos: "'", gt: ">", lt: "<", nbsp: " " } as Record<string, string>)[
            entity.toLowerCase()
          ],
    )
    .replace(/\s+/g, " ")
    .trim();
}

const shortened = { title: 0, description: 0 };
let documents = 0;
export function preview(title: string, description: string) {
  function fit(field: keyof typeof shortened, value: string) {
    const text = plain(value);
    if (!text) throw new Error("Missing " + field);
    if (text.length <= 255 || Array.from(text).length <= 255) return text;
    shortened[field]++;
    const prefix = Array.from(text).slice(0, 254).join("");
    return (prefix.replace(/\s+\S*$/, "").trimEnd() || prefix) + "…";
  }
  const result = { title: fit("title", title), description: fit("description", description) };
  if (result.title === result.description) throw new Error("Repeated preview " + title);
  documents++;
  return result;
}

export function report() {
  console.error(
    JSON.stringify({
      documents,
      derivedTitles: documents,
      derivedDescriptions: documents,
      shortened,
      missing: 0,
    }),
  );
}
export async function emit(record: unknown) {
  await Bun.stdout.write(JSON.stringify(record) + "\n");
}
