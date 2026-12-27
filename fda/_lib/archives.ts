import { rename } from "node:fs/promises";
import { cache, fetchBytes } from "./common";

type Validator = {
  url: string;
  version: string | null;
  digest: string;
  etag: string | null;
  modified: string | null;
};

function condition(saved: Validator): Record<string, string> | undefined {
  if (saved.etag && /^"[^"\s]+"$/.test(saved.etag)) return { "If-None-Match": saved.etag };
  if (saved.modified && Number.isFinite(Date.parse(saved.modified)))
    return { "If-Modified-Since": saved.modified };
}

// A null version scopes the conditional GET to the URL alone. Multipart
// exports check the position and row count separately from HTTP identity.
async function readValidator(path: string, url: string, version: string | null) {
  const file = Bun.file(path);
  if (!(await file.exists())) return;
  try {
    const { payload, checksum } = await file.json();
    if (Bun.SHA256.hash(payload, "hex") !== checksum) return;
    const saved: Validator = JSON.parse(payload);
    if (saved.url === url && (version === null || saved.version === version) &&
        /^[0-9a-f]{64}$/.test(saved.digest) && condition(saved))
      return saved;
  } catch {
    console.error("Ignoring unreadable archive validator", path);
  }
}

export async function checkArchive(
  name: string,
  url: string,
  version: string | null,
  validate?: (bytes: Uint8Array, digest: string) => Promise<void>,
): Promise<{ digest: string; bytes?: Uint8Array; previousVersion?: string }> {
  const path = cache + "/validators/" + name + ".json";
  const saved = await readValidator(path, url, version);
  const { response, bytes } = await fetchBytes(url, saved && condition(saved));
  if (!bytes) {
    if (!saved) throw new Error("Unexpected 304 for " + name);
    console.error("FDA archive skipped (304)", name);
    return { digest: saved.digest, previousVersion: saved.version ?? undefined };
  }
  const digest = Bun.SHA256.hash(bytes, "hex");
  await validate?.(bytes, digest);
  const validator = {
    url, version, digest,
    etag: response.headers.get("etag"),
    modified: response.headers.get("last-modified"),
  };
  if (condition(validator)) {
    const payload = JSON.stringify(validator);
    const tmp = path + "." + crypto.randomUUID();
    await Bun.write(tmp, JSON.stringify({ payload, checksum: Bun.SHA256.hash(payload, "hex") }));
    await rename(tmp, path);
  }
  console.error("FDA archive downloaded", name, bytes.length, "bytes");
  return { digest, bytes };
}
