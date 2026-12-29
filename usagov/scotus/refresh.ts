import { $ } from "bun";
import { appendFile } from "node:fs/promises";

const collection = "usagov/scotus";
const tag = collection + ":latest";
const registry = "https://library.runcorpus.com";
const root = registry + "/v1/" + collection;
const digest = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);

async function read(path: string) {
  const res = await fetch(root + path, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!res.ok && !(path === "/readme" && res.status === 404)) {
    throw new Error(path + " returned HTTP " + res.status);
  }
  return res;
}

async function latest() {
  const { digest: sha } = await (await read("/tags/latest")).json() as { digest?: unknown };
  if (!digest(sha)) throw new Error("Invalid SCOTUS tag");
  return sha;
}

function checkSource(labels: Record<string, string>) {
  const files = Number(labels["source.files"]);
  const versions = JSON.parse(labels["source.versions"] || "{}");
  if (!digest(labels["source.snapshot"]) || !Number.isSafeInteger(files) || files < 1 ||
      !labels["source.checked"] || !/^[0-9a-f]{24}$/.test(versions?.bound) ||
      labels["source.pending"] || labels["source.cursor"] || labels["source.initial"]) {
    throw new Error("Missing or incomplete SCOTUS inventory");
  }
}

async function verifyManifest(sha: string) {
  const bytes = await (await read("/manifests/" + sha)).bytes();
  if (Bun.SHA256.hash(bytes, "hex") !== sha) throw new Error("Manifest digest mismatch");
  const { labels, roots } = JSON.parse(new TextDecoder().decode(bytes));
  checkSource(labels);
  if (!roots.body || !roots.meta || !roots.lexical || !roots.url) throw new Error("Incomplete indexes");
}

const readme = await Bun.file("README.md").bytes();
if (readme.length > 1024 * 1024 || !new TextDecoder("utf-8", { fatal: true }).decode(readme).trim()) {
  throw new Error("Invalid SCOTUS README");
}
async function matchesReadme() {
  const res = await read("/readme");
  return res.ok && Buffer.from(readme).equals(await res.bytes());
}

const base = await latest();
await verifyManifest(base);
const added = await $`corpus add ${tag} --sha256 ${base} --registry ${registry} --json`.json();
if (!added.done || added.sha256 !== base) throw new Error("Could not attach the pinned SCOTUS release");
console.log("Resuming", tag, base);

const build = Bun.spawn(["bun", "run", "build", "--json"], {
  env: { ...process.env, SCOTUS_BASE: base },
  stdout: "pipe", stderr: "inherit",
});
const [code, output] = await Promise.all([build.exited, new Response(build.stdout).text()]);
if (code) throw new Error("SCOTUS build failed: " + output);
const { done, aborted, sha256, progress, bodies_omitted } = JSON.parse(output);
if (!done || aborted !== false || !digest(sha256) || bodies_omitted ||
    !Number.isSafeInteger(progress?.accepted) || progress.pending !== 0) {
  throw new Error("Incomplete SCOTUS refresh");
}
console.log("Built", sha256, "accepted", progress.accepted);

const [card] = await $`bun run check:corpus ${collection} --card --json`.cwd("../..").json();
if (card.verdict !== "READY" || card.snapshot.sha256 !== sha256 ||
    !card.samples.some((row: { source: string }) => row.source === "live_scan")) {
  console.error(card.check.issues, card.hygieneFlags, card.snapshot.status);
  throw new Error("SCOTUS snapshot failed collection review");
}
checkSource(card.snapshot.sourceLabels);
console.log("Corpus Card", card.verdict, card.snapshot.sourceLabels["source.files"], "source files");

// A dry run also verifies the public baseline from an independent reader.
let expected = base;
const changed = sha256 !== base || !(await matchesReadme());
if (await latest() !== base) throw new Error("The public SCOTUS baseline changed during the build");
if (!changed) {
  console.log("Snapshot and README are current");
} else if (process.env.DRY_RUN !== "false") {
  console.log("Dry run, leaving the public tag unchanged");
} else {
  await $`corpus auth login --github-oidc --registry ${registry}`;
  if (await latest() !== base) throw new Error("The public SCOTUS baseline changed before push");
  await $`corpus push ${sha256} ${tag} --registry ${registry} --readme README.md`;
  for (let attempt = 1; ; attempt++) {
    try {
      if (await latest() === sha256 && await matchesReadme()) {
        await verifyManifest(sha256);
        break;
      }
    } catch (error) {
      console.warn(error);
    }
    if (attempt === 10) throw new Error("Could not verify the published SCOTUS tag, manifest and README");
    await Bun.sleep(10_000);
  }
  expected = sha256;
}
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "expected=" + expected + "\n");
