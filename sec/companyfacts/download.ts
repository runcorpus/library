import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { directory, download } from "../shared";

await mkdir(directory, { recursive: true });
for (const path of ["xbrl/companyfacts.zip", "bulkdata/submissions.zip"])
  await download("daily-index/" + path, join(directory, path.split("/")[1]));
