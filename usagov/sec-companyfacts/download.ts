import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";

const directory = process.env.SEC_ARCHIVES || ".corpus";
await mkdir(directory, { recursive: true });
const base = "https://www.sec.gov/Archives/edgar/daily-index/";
for (const path of ["xbrl/companyfacts.zip", "bulkdata/submissions.zip"]) {
  const file = join(directory, path.split("/")[1]);
  const tmp = file + ".part";
  await $`curl -fsS --retry 4 --retry-all-errors --connect-timeout 30 --max-time 1200 -A "Corpus Sys hello@runcorpus.com" -o ${tmp} ${base + path}`;
  await rename(tmp, file);
}
