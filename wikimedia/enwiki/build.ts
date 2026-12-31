import { readPlan } from "./plan";

const tag = "wikimedia/enwiki:latest";
const args = Bun.argv.slice(2);
const plan = process.env.WIKI_CHANGE_PLAN;
const searchOnlyBase = plan && (await readPlan(plan)).searchOnlyBase;

if (!searchOnlyBase) {
  await Bun.$`corpus build --resume -t ${tag} ${args}`;
} else {
  // Until the first stored-body release, inherit the published configuration.
  // Applying the new Corpusfile to an old snapshot cannot backfill unchanged pages.
  const { build_id, sha256, config } = await Bun.$`corpus build start --resume ${tag} --json`.json();
  try {
    if (sha256 !== searchOnlyBase || config.body !== false) {
      throw new Error("Search-only plan does not match the published Wikipedia snapshot");
    }
    await Bun.$`corpus build stream --build ${build_id} bun stream.ts 1>&2`;
  } catch (error) {
    await Bun.$`corpus build stop --build ${build_id} --abort 1>&2`;
    throw error;
  }
  await Bun.$`corpus build stop --build ${build_id} -t ${tag} ${args}`;
}
