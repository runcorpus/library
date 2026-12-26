import { $ } from "bun";
import { build } from "../build";
import { count, path, prepare } from "./partition";

const tag = "sec/edgar:latest";
await build(tag, "source.next", String(count), async baseline => {
  const plan = await prepare(baseline);
  if (process.env.GITHUB_ACTIONS !== "true") return plan;

  if (plan.base) {
    console.error("Resuming EDGAR from cached source state", plan.base);
    return plan;
  }

  // A cache miss can recover the source partitions without replaying filings
  // only for the exact input and mapping version of the completed snapshot.
  const { items } = await $`corpus list --json`.json();
  const current = items.find((item: { ref: string }) => item.ref === tag);
  if (current?.labels["source.next"] !== String(count) || current.labels["source.snapshot"] !== plan.version)
    throw Error("No matching EDGAR baseline. Refusing a full import in GitHub Actions.");

  console.error("Restored EDGAR source state from identical SEC archives", plan.version);
  const resume = { version: plan.version, base: plan.version, parts: [] };
  await Bun.write(path("ready.json"), JSON.stringify(resume));
  return resume;
});
