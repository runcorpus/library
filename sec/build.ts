import { $ } from "bun";
import { join } from "node:path";
import { directory } from "./shared";

type Snapshot = { ref: string; sha256: string; labels: Record<string, string> };
type Plan = { version: string; base?: string };

// A cached source snapshot is usable only with the exact completed Corpus
// snapshot it produced. A missing or stale cache starts a fresh build.
export async function build(tag: string, checkpoint: string, end: string,
  prepare: (baseline?: string) => Promise<Plan>, commit?: (plan: Plan) => Promise<void>) {
  async function latest(): Promise<Snapshot | undefined> {
    const { items } = await $`corpus list --json`.json();
    return items.find((item: Snapshot) => item.ref === tag);
  }

  const baseline = await latest();
  const cached = Bun.file(join(directory, "state", "digest"));
  const complete = baseline?.labels[checkpoint] === end &&
    await cached.exists() && await cached.text() === baseline.sha256;
  const plan = await prepare(complete ? baseline.labels["source.snapshot"] : undefined);
  let resume = !!plan.base;
  for (let attempt = 1; ; attempt++) {
    const flags = resume ? ["--resume"] : [];
    const result = await $`corpus build ${flags} -t ${tag} --json`.quiet().nothrow();
    await Bun.stderr.write(result.stderr);
    if (result.exitCode === 0) {
      const built = result.json();
      const current = await latest();
      const unchanged = plan.base && built.progress.accepted === 0 && built.sha256 === baseline?.sha256;
      const expected = unchanged ? plan.base : plan.version;
      if (!built.done || built.aborted || (!plan.base && !built.progress.accepted) ||
          !current || current.sha256 !== built.sha256 || current.labels["source.snapshot"] !== expected ||
          current.labels[checkpoint] !== end) throw Error("Incomplete snapshot for " + tag);
      await commit?.(plan);
      await Bun.write(cached, current.sha256);
      console.log(JSON.stringify(built));
      return;
    }
    if (attempt >= 4 || !result.stderr.includes("remote operation deadline exceeded"))
      throw Error("Build failed for " + tag);
    // Retry the same prepared input, including any durable import checkpoints.
    resume = true;
  }
}
