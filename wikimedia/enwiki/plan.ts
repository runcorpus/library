import { join } from "node:path";
import { applyWindow, discover } from "./changes";
import { completedBaseline } from "./source";

// Print a single plan path for the build, or nothing when the cursor is current.
if (import.meta.main) {
  const [dir, limit] = Bun.argv.slice(2);
  const minutes = Number(limit);
  if (!dir || !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 2400) {
    throw new Error("Expected a plan directory and 1–2400 minutes");
  }
  const { labels } = await Bun.stdin.json();
  const baseline = completedBaseline(labels, labels["source.snapshot"]);
  const from = labels["source.updated_through"] ?? baseline;
  const windows = await discover(baseline, from, undefined, minutes);
  const through = windows.at(-1)?.through;
  if (through) {
    const titles = windows.flatMap(window => window.titles);
    const data = JSON.stringify({ baseline, from, through, titles });
    const digest = Bun.SHA256.hash(data, "hex");
    const path = join(dir, `${from}-${digest}.json`);
    await Bun.write(path, data);
    console.error(`Planned ${from} to ${through}: ${titles.length} distinct titles`);
    console.log(path);
  }
}

export async function* applyPlan(path: string, baseline: string, cursor: string) {
  const data = await Bun.file(path).text();
  if (!path.endsWith(`-${Bun.SHA256.hash(data, "hex")}.json`)) throw new Error("Damaged Wikipedia plan");
  const window = JSON.parse(data);
  if (window.baseline !== baseline || window.from !== cursor) {
    throw new Error("Wikipedia plan does not match the saved cursor");
  }
  yield* applyWindow(window);
}
