import { mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { build } from "../build";
import { cache, pending, ready, version } from "./archive";

await build("sec/companyfacts:latest", "source.cursor", "", async baseline => {
  await mkdir(dirname(cache), { recursive: true });
  const base = baseline && await Bun.file(cache).exists() ? baseline : undefined;
  const plan = { version: version(), base };
  await Bun.write(ready, JSON.stringify(plan));
  return plan;
}, async plan => {
  if (plan.base !== plan.version) await rename(pending, cache);
});
