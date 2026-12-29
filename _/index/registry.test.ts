import { expect, spyOn, test } from "bun:test";
import { loadCatalogBatch } from "./registry";

function snapshot(labels: Record<string, string> = {}) {
  const manifest = { schema: "https://runcorpus.com/v1/schema", roots: {}, labels };
  const digest = Bun.SHA256.hash(JSON.stringify(manifest), "hex");
  return { manifest, pointer: { digest, updated_at: 1 } };
}

test("a full final batch wraps even when the saved ID has disappeared", async () => {
  const ids = ["_/helloworld", "_/index", "example/a", "example/b", "example/d", "example/e"];
  const { manifest, pointer } = snapshot({ name: "Regional surveys", description: "Annual surveys of local employment." });
  const respond = async (input: Parameters<typeof fetch>[0]) => {
    const { pathname, searchParams } = new URL(String(input));
    if (pathname === "/v1/") {
      const last = searchParams.get("last") ?? "";
      const remaining = ids.filter((id) => id > last);
      const page = remaining.slice(0, Number(searchParams.get("n")));
      const headers = new Headers();
      if (page.length < remaining.length) headers.set("Link", '</v1/>; rel="next"');
      return Response.json({ corpus: page.map((id) => ({ id })) }, { headers });
    }
    if (pathname.endsWith("/tags")) return Response.json({ tags: ["latest"] });
    if (pathname.endsWith("/tags/latest")) return Response.json(pointer);
    if (pathname.endsWith(`/manifests/${pointer.digest}`)) return Response.json(manifest);
    if (pathname.endsWith("/readme")) return new Response("# Publisher README");
    return Response.json({});
  };
  const mock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: globalThis.fetch.preconnect }),
  );
  try {
    const first = await loadCatalogBatch("", 2);
    expect(first.documents.map((doc) => doc.meta.corpus)).toEqual(["example/a", "example/b"]);
    expect(first.documents[0]?.meta).toMatchObject({ title: "Regional surveys", description: "Annual surveys of local employment." });
    expect(first.nextCursor).toBe("example/b");
    ids.splice(ids.indexOf("example/b"), 1);
    const last = await loadCatalogBatch(first.nextCursor, 2);
    expect(last.documents.map((doc) => doc.meta.corpus)).toEqual(["example/d", "example/e"]);
    expect(last.nextCursor).toBe("");
    expect((await loadCatalogBatch("example/z", 2)).nextCursor).toBe("example/d");
  } finally {
    mock.mockRestore();
  }
});

test("catalog results include region and language from the selected manifest", async () => {
  const latest = snapshot({ name: "Current", region: "CA", language: "fr", description: "Published summary" });
  const first = snapshot({ name: "Older", description: "Older description" });
  let readme = "# Current";
  const responses = new Map<string, unknown>([
    ["/v1/", { corpus: [{ id: "example/current" }, { id: "example/older" }] }],
    ["/v1/example/current/tags", { tags: ["first", "latest"] }],
    ["/v1/example/older/tags", { tags: ["first"] }],
    ["/v1/example/current/tags/latest", latest.pointer],
    ["/v1/example/older/tags/first", first.pointer],
    [`/v1/example/current/manifests/${latest.pointer.digest}`, latest.manifest],
    [`/v1/example/older/manifests/${first.pointer.digest}`, first.manifest],
  ]);
  const respond = async (input: Parameters<typeof globalThis.fetch>[0]) => {
    const { pathname } = new URL(String(input));
    if (pathname === "/v1/example/current/readme") return new Response(readme);
    if (pathname === "/v1/example/older/readme") return new Response(null, { status: 404 });
    if (!responses.has(pathname)) throw new Error(`Unexpected fixture request for ${pathname}`);
    return Response.json(responses.get(pathname));
  };
  const fakeFetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: globalThis.fetch.preconnect }),
  );

  try {
    const { documents: [current, older] } = await loadCatalogBatch("", 2);
    expect(current).toMatchObject({
      url: "https://library.runcorpus.com/v1/example/current",
      meta: {
        title: "Current",
        description: "Published summary",
        corpus: "example/current",
        region: "CA",
        language: "fr",
      },
      body: { filetype: "md", data_type: "text/markdown", data: "# Current" },
    });
    expect(older?.meta).toEqual({
      title: "Older",
      description: "Older description",
      corpus: "example/older",
    });
    expect(older?.body).toBeUndefined();
    readme = "# Revised README";
    const refreshed = (await loadCatalogBatch("", 2)).documents[0];
    expect(refreshed?.meta).toEqual(current?.meta);
    expect(refreshed?.body?.data).toBe(readme);

    responses.set("/v1/example/current/tags", { tags: ["first", "second"] });
    await expect(loadCatalogBatch("", 2)).rejects.toThrow("No unambiguous default snapshot for example/current");
    responses.set("/v1/example/current/tags", { tags: ["first", "latest"] });
    const invalidLabels: Record<string, string>[] = [
      {},
      { name: "Current", description: " " },
      { name: "Current", description: "Current" },
      { name: "Current", description: "x".repeat(256) },
    ];
    for (const labels of invalidLabels) {
      const invalid = snapshot(labels);
      responses.set("/v1/example/current/tags/latest", invalid.pointer);
      responses.set(`/v1/example/current/manifests/${invalid.pointer.digest}`, invalid.manifest);
      await expect(loadCatalogBatch("", 2)).rejects.toThrow(/label .*example\/current/);
    }
    responses.set("/v1/example/current/tags/latest", latest.pointer);
    responses.set(`/v1/example/current/manifests/${latest.pointer.digest}`, first.manifest);
    await expect(loadCatalogBatch("", 2)).rejects.toThrow("Manifest digest mismatch");
  } finally {
    fakeFetch.mockRestore();
  }
});
