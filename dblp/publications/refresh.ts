import { $ } from "bun";
import { latestRelease, read, releaseDate } from "./release";

const registry = "https://library.runcorpus.com/v1/dblp/publications/";
const digest = /^[a-f0-9]{64}$/;

async function latest() {
  const result = await $`curl -sS --retry 4 --retry-all-errors --connect-timeout 15 --max-time 60 -w "%{http_code}" ${registry + "tags/latest"}`.text();
  const status = result.slice(-3);
  const tag = JSON.parse(result.slice(0, -3));
  if (status === "404" && ["namespace_not_found", "not_found"].includes(tag.error)) return null;
  if (status !== "200" || !digest.test(tag.digest)) throw Error("Invalid DBLP latest tag");
  return tag.digest as string;
}

async function sourceDate(hash: string) {
  const manifest = await read(registry + "manifests/" + hash);
  if (Bun.SHA256.hash(manifest, "hex") !== hash) throw Error("DBLP manifest digest mismatch");
  return releaseDate(JSON.parse(manifest).labels["source.snapshot"]);
}

export function needsBuild(published: string, upstream: string) {
  if (releaseDate(upstream) < releaseDate(published)) throw Error("DBLP release listing went backwards");
  return upstream > published;
}

async function refresh() {
  const base = await latest();
  if (!base) {
    console.log("Waiting for the first public DBLP snapshot");
    return;
  }
  const published = await sourceDate(base);
  const upstream = await latestRelease();
  if (!needsBuild(published, upstream)) {
    console.log("DBLP is current at " + published);
    return;
  }

  if (process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_REF !== "refs/heads/main")
    throw Error("Only the main branch workflow can publish DBLP updates");
  console.log("Updating DBLP from " + published + " to " + upstream);
  const built = await $`bun run rebuild --json`.env({ ...process.env, DBLP_SNAPSHOT: upstream }).json();
  if (!built.done || built.aborted !== false || !digest.test(built.sha256) ||
      !Number.isSafeInteger(built.progress.accepted) || built.progress.accepted <= 0 ||
      built.progress.processed !== built.progress.accepted || built.progress.pending !== 0)
    throw Error("Incomplete DBLP build");
  if (await latest() !== base) throw Error("DBLP tag changed during the build");

  await $`corpus auth login --github-oidc`;
  await $`bun run push`;
  const expected = await Bun.file("README.md").text();
  if (await latest() !== built.sha256 || await sourceDate(built.sha256) !== upstream ||
      await read(registry + "readme") !== expected) throw Error("DBLP publication verification failed");
  console.log("Verified DBLP " + upstream + " at " + built.sha256);
}

if (import.meta.main) await refresh();
