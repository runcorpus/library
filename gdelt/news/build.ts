import { parseArgs } from "node:util";
import { fetchLatestGkgTimestamp, toDocument } from "./gdelt";
import { DAY_SLICES, prepareWindow } from "./slices";

const { values } = parseArgs({
  options: {
    "dry-run": { type: "boolean" },
    slices: { type: "string" },
    hours: { type: "string" },
    concurrency: { type: "string" },
  },
});

if (values["dry-run"]) {
  const slices = Number(values.slices ?? (values.hours ? Number(values.hours) * 4 : DAY_SLICES));
  const concurrency = Number(values.concurrency ?? 4);
  const end = process.env.GDELT_END || await fetchLatestGkgTimestamp();
  const { items, downloaded } = await prepareWindow(end, undefined, { count: slices, concurrency });
  console.log(JSON.stringify({
    end, slices, downloaded, documents: items.length, sampleDocuments: items.slice(0, 3).map(item => toDocument(item)),
  }, null, 2));
} else {
  if (values.slices || values.hours || values.concurrency) throw new Error("Use --dry-run for custom slice options");
  await Bun.$`corpus build --resume -t gdelt/news:today`;
}
