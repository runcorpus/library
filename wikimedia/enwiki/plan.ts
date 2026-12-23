import { join } from "node:path";
import { applyWindow, discover } from "./changes";
import { completedBaseline } from "./source";

// Discover once across the backlog. Each smaller build uses only the titles
// first touched in its interval, even if the same page changed again later.
if (import.meta.main) {
  const [dir, limit] = Bun.argv.slice(2);
  const minutes = Number(limit);
  if (!dir || !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440) {
    throw new Error("Expected a plan directory and 1–1440 minutes");
  }
  const { labels } = await Bun.stdin.json();
  const baseline = completedBaseline(labels, labels["source.snapshot"]);
  const windows = await discover(baseline, labels["source.updated_through"] ?? baseline, undefined, minutes);
  // Separate builds avoid holding a registry session for an entire day of edits.
  for (let i = 0; i < windows.length; i += 3) {
    const part = windows.slice(i, i + 3);
    const from = part[0].from;
    const through = part.at(-1)!.through;
    const titles = part.flatMap(window => window.titles);
    const data = JSON.stringify({ baseline, from, through, titles });
    const digest = Bun.SHA256.hash(data, "hex");
    await Bun.write(join(dir, `${from}-${digest}.json`), data);
    console.error(`Planned ${from} to ${through}: ${titles.length} distinct titles`);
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
