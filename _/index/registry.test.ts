import { expect, spyOn, test } from "bun:test";
import { loadCatalogBatch } from "./registry";

test("a full final batch wraps even when the saved ID has disappeared", async () => {
  const ids = ["_/index", "example/a", "example/b", "example/d", "example/e"];
  const respond = async (input: Parameters<typeof fetch>[0]) => {
    const { pathname, searchParams } = new URL(String(input));
    if (pathname === "/") {
      const last = searchParams.get("last") ?? "";
      const remaining = ids.filter((id) => id > last);
      const page = remaining.slice(0, Number(searchParams.get("n")));
      const headers = new Headers();
      if (page.length < remaining.length) headers.set("Link", '</>; rel="next"');
      return Response.json({ corpus: page.map((id) => ({ id })) }, { headers });
    }
    if (pathname.endsWith("/tags")) return Response.json({ tags: ["latest"] });
    if (pathname.endsWith("/tags/latest")) return Response.json({ roots: {} });
    if (pathname.endsWith("/readme")) return new Response(null, { status: 404 });
    return Response.json({});
  };
  const mock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: globalThis.fetch.preconnect }),
  );
  try {
    const first = await loadCatalogBatch("", 2);
    expect(first.documents.map((doc) => doc.meta.corpus)).toEqual(["example/a", "example/b"]);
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
  const responses = new Map([
    ["/", { corpus: [{ id: "example/current" }, { id: "example/older" }] }],
    ["/example/current/tags", { tags: ["latest"] }],
    ["/example/older/tags", { tags: ["first"] }],
    ["/example/current", { description: "Public description" }],
    ["/example/older", { description: "Older description" }],
    ["/example/current/tags/latest", {
      roots: {},
      labels: { name: "Current", region: "CA", language: "fr" },
    }],
    ["/example/older/tags/first", { roots: {}, labels: { name: "Older" } }],
  ]);
  const respond = async (input: Parameters<typeof globalThis.fetch>[0]) => {
    const { pathname } = new URL(String(input));
    if (pathname === "/example/current/readme") return new Response("# Current");
    if (pathname === "/example/older/readme") return new Response(null, { status: 404 });
    if (!responses.has(pathname)) throw new Error(`Unexpected fixture request for ${pathname}`);
    return Response.json(responses.get(pathname));
  };
  const fakeFetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: globalThis.fetch.preconnect }),
  );

  try {
    const { documents: [current, older] } = await loadCatalogBatch("", 2);
    expect(current).toMatchObject({
      meta: {
        title: "Current",
        description: "Public description",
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
  } finally {
    fakeFetch.mockRestore();
  }
});
