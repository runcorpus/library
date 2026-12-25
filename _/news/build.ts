import { parseArgs } from "node:util";
import { pollIntoStore, resolveStoreDir } from "./feed/poll";
import { isWindowName, windows } from "./stream";

const { values } = parseArgs({
  options: {
    tag: { type: "string", multiple: true },
    store: { type: "string" },
    now: { type: "string" },
    "no-poll": { type: "boolean" },
    rebuild: { type: "boolean" },
  },
});

const tags = new Set(values.tag ?? Object.keys(windows));
for (const tag of tags) {
  if (!isWindowName(tag)) throw new Error(`Unknown news window: ${tag}`);
}
const now = values.now ? new Date(values.now) : new Date();
const asOf = now.toISOString();
const store = resolveStoreDir(values.store);
if (!values["no-poll"]) console.error(await pollIntoStore(store, undefined, now));

const resume = values.rebuild ? [] : ["--resume"];
for (const tag of tags) {
  await Bun.$`corpus build ${resume} -t _/news:${tag}`.env({
    ...process.env,
    NEWS_STORE_DIR: store,
    NEWS_WINDOW: tag,
    NEWS_AS_OF: asOf,
  });
  if (tag === "thisweek") await Bun.$`corpus tag _/news:thisweek _/news:latest`;
}
