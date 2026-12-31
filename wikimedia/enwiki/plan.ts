import { join } from "node:path";
import { applyWindow, discover, reconcile } from "./changes";
import { monthlyInventory } from "./inventory";
import { completedBaseline } from "./source";

// Print a single plan path for the build, or nothing when the cursor is current.
if (import.meta.main) {
  const [dir, limit, base] = Bun.argv.slice(2);
  const minutes = Number(limit);
  if (!dir || !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 2880) {
    throw new Error("Expected a plan directory and 1–2880 minutes");
  }
  const { labels, roots } = await Bun.stdin.json();
  const storeBody = roots.body != null;
  const baseline = completedBaseline(labels, labels["source.snapshot"], storeBody);
  if (!storeBody && !/^[a-f0-9]{64}$/.test(base)) {
    throw new Error("Search-only updates require a pinned Wikipedia digest");
  }
  const from = labels["source.updated_through"] ?? baseline;
  if (process.env.WIKI_RECONCILE === "true") {
    const previous = labels["source.reconciled_snapshot"] ?? labels["source.snapshot"];
    const inventory = await monthlyInventory(dir, base, previous, from);
    if (inventory) await save({ baseline, from, base, ...inventory });
  } else {
    const windows = await discover(baseline, from, undefined, minutes);
    const through = windows.at(-1)?.through;
    if (through) {
      const titles = windows.flatMap(window => window.titles);
      const lastSuppressedMove = windows.findLast(window => window.lastSuppressedMove)?.lastSuppressedMove;
      console.error(`Planned ${from} to ${through}: ${titles.length} distinct titles`);
      await save({ baseline, from, through, titles, lastSuppressedMove });
    }
  }

  async function save(plan: object) {
    const data = JSON.stringify(storeBody ? plan : { ...plan, searchOnlyBase: base });
    const digest = Bun.SHA256.hash(data, "hex");
    const path = join(dir, `${from}-${digest}.json`);
    await Bun.write(path, data);
    console.log(path);
  }
}

export async function readPlan(path: string) {
  const data = await Bun.file(path).text();
  if (!path.endsWith(`-${Bun.SHA256.hash(data, "hex")}.json`)) throw new Error("Damaged Wikipedia plan");
  return JSON.parse(data);
}

export async function* applyPlan(path: string, baseline: string, cursor: string, sha256: string, storeBody = true) {
  const window = await readPlan(path);
  if (window.searchOnlyBase !== (storeBody ? undefined : sha256)) {
    throw new Error("Wikipedia plan does not match the snapshot's body storage");
  }
  if (window.baseline !== baseline || window.from !== cursor) {
    throw new Error("Wikipedia plan does not match the saved cursor");
  }
  if (window.snapshot) {
    if (window.base !== sha256) throw new Error("Wikipedia inventory does not match the saved corpus");
    yield* reconcile(window.titles);
    yield { op: "label", labels: { "source.reconciled_snapshot": window.snapshot } };
  } else {
    yield* applyWindow(window);
  }
}
