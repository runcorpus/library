import { $ } from "bun";
import { basename } from "node:path";

const name = "fda/" + basename(process.cwd());
const ref = name + ":latest";
const root = "https://library.runcorpus.com/v1/" + name;
const digest = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
async function latest() {
  const response = await fetch(root + "/tags/latest", { redirect: "error" });
  if (
    response.status === 404 &&
    ["namespace_not_found", "not_found"].includes(((await response.json()) as { error: string }).error)
  )
    return null;
  if (!response.ok) throw new Error("Registry returned " + response.status);
  const { digest: sha } = (await response.json()) as { digest: unknown };
  if (typeof sha !== "string" || !digest(sha)) throw new Error("Invalid tag for " + ref);
  return sha;
}

// The first verified release is seeded locally. Never replace a missing
// baseline with an empty incremental build on a scheduled runner.
const base = await latest();
if (!base) {
  if (process.env.GITHUB_EVENT_NAME !== "schedule") throw new Error("Missing baseline for " + ref);
  console.log("Awaiting first publication of " + ref);
  process.exit(0);
}
await $`corpus add ${ref} --sha256 ${base}`;
// The original drugs snapshot has immutable metadata-only settings.
// A verified local rebuild seeds the index with searchable letter bodies.
if (name === "fda/drugs") {
  const { items } = await $`corpus list --json`.json();
  const current = items.find((item: { ref: string }) => item.ref === ref);
  if (current?.sha256 !== base) throw new Error("Missing local baseline for " + ref);
  if (!current.labels["source.crl.records"]) {
    console.log("Waiting for the first local FDA Drugs rebuild with response letters.");
    process.exit(0);
  }
}
// Keep the producer's archive diagnostics visible in Actions while parsing only stdout.
const build = await $`bun run build --json`.quiet().nothrow();
process.stderr.write(build.stderr);
if (build.exitCode !== 0) throw new Error("Build failed for " + ref + ": " + build.text());
const { done, aborted, sha256, progress } = build.json();
if (
  !done ||
  aborted ||
  !digest(sha256) ||
  !Number.isSafeInteger(progress?.accepted) ||
  progress.pending !== 0
)
  throw new Error("Incomplete build of " + ref);
const readme = await Bun.file("README.md").text();
async function sameReadme() {
  const res = await fetch(root + "/readme", { redirect: "error" });
  if (res.status === 404) return false;
  if (!res.ok) throw new Error("README returned " + res.status);
  return (await res.text()) === readme;
}
if (base === sha256 && (await sameReadme())) {
  console.log("No snapshot or README changes for " + ref);
  process.exit(0);
}
if (process.env.DRY_RUN === "true") {
  console.log({ ref, base, sha256, progress });
  process.exit(0);
}
if ((await latest()) !== base) throw new Error("Baseline changed during refresh");
await $`corpus auth login --github-oidc`;
await $`bun run push`;
for (let i = 0; i < 12; i++) {
  if (i) await Bun.sleep(10_000);
  if ((await latest()) !== sha256 || !(await sameReadme())) continue;
  const response = await fetch(root + "/manifests/" + sha256, { redirect: "error" });
  if (response.ok && Bun.SHA256.hash(await response.bytes(), "hex") === sha256) process.exit(0);
}
throw new Error("Could not verify published manifest and README for " + ref);
