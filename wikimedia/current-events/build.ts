import { parseArgs } from "node:util";
import { reconcile, refreshArchive } from "./archive";

const { values } = parseArgs({ options: { "dry-run": { type: "boolean" } } });
if (values["dry-run"]) {
  const archive = await refreshArchive();
  const { documents } = await reconcile([], archive.days);
  console.log(JSON.stringify({ days: archive.days.length, documents: documents.length, archive: archive.id }));
} else {
  await Bun.$`corpus beta build --resume -t wikimedia/current-events:latest`;
}
