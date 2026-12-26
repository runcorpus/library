import { rename } from "node:fs/promises";
import { cache } from "./common";

// Only the metadata-only openFDA device exports use inventories. The
// snapshot pins the exact bytes, so a stale CI cache cannot cause deletes.
const directory = cache + "/catalog";

export function fingerprint(meta: unknown) {
  // Scan results and producer objects need not have the same key order.
  const text = JSON.stringify(meta, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value,
  );
  return Bun.SHA256.hash(text, "hex");
}

export async function readInventory(key: string, prefix: string, digest: string, count: number) {
  const file = Bun.file(directory + "/" + key + ".json");
  if (!digest || !(await file.exists())) return;
  const bytes = await file.bytes();
  if (Bun.SHA256.hash(bytes, "hex") !== digest) return;
  const entries = new Map<string, string>();
  for (const [url, hash] of JSON.parse(new TextDecoder().decode(bytes))) {
    if (!url.startsWith(prefix) || !/^[0-9a-f]{64}$/.test(hash) || entries.has(url))
      throw new Error("Invalid inventory entry for " + key);
    entries.set(url, hash);
  }
  if (entries.size !== count) throw new Error("Incomplete inventory for " + key);
  return entries;
}

export async function saveInventory(key: string, entries: Map<string, string>, expected?: string) {
  const text = JSON.stringify([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  const digest = Bun.SHA256.hash(text, "hex");
  if (expected && digest !== expected) throw new Error("Inventory mismatch for " + key);
  const path = directory + "/" + key + ".json";
  const tmp = path + "." + crypto.randomUUID();
  await Bun.write(tmp, text);
  await rename(tmp, path);
  return digest;
}
