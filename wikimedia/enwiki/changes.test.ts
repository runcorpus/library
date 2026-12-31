import { expect, test } from "bun:test";
import { catchUp } from "./changes";

const cutoff = "2026-12-01T00:00:00Z";
const firstHour = "2026-12-01T01:00:00Z";
const end = "2026-12-01T02:00:00Z";
const edit = (title: string, timestamp = "2026-12-01T00:30:00Z") => ({ ns: 0, title, timestamp });
const probe = {
  curtimestamp: "2026-12-01T02:02:00Z",
  query: { recentchanges: [edit("Oldest", "2026-11-02T00:00:00Z")] },
};

test("catch-up reads each changed title once and uses its current state after moves and deletions", async () => {
  const late = "2026-12-01T01:30:00Z";
  const fetched: string[] = [];
  const ops = await Array.fromAsync(catchUp(cutoff, cutoff, async p => {
    if (p.curtimestamp) return probe;
    if (p.list === "recentchanges") {
      if (p.rccontinue) return { query: { recentchanges: [edit("Tea", late), edit("Coffee", late)] } };
      return { query: { recentchanges: [edit("Tea")] }, continue: { rccontinue: "next" } };
    }
    if (p.letype === "move") return { query: { logevents: [
      { ...edit("Old name"), params: { target_ns: 0, target_title: "Tea" } },
      { ...edit("Draft:Cocoa"), ns: 118, params: { target_ns: 0, target_title: "Cocoa" } },
      { actionhidden: true, suppressed: true, timestamp: firstHour },
      { actionhidden: true, timestamp: late },
    ] } };
    if (p.letype === "delete") return { query: { logevents: [edit("Gone"), edit("Restored")] } };

    const pages = p.titles.split("|").map(title => {
      fetched.push(title);
      if (title === "Gone") return { ns: 0, title, missing: true };
      if (title === "Old name") return { ns: 0, title, redirect: true };
      const content = `{{Short description|Updated entry}}\nSome [[text]] about ${title}.`;
      return { ns: 0, title, revisions: [{ slots: { main: { content } } }] };
    });
    return { query: { pages } };
  }));

  expect(fetched.sort()).toEqual(["Cocoa", "Coffee", "Gone", "Old name", "Restored", "Tea"]);
  const articles = ops.flatMap(op => "meta" in op ? [op] : []);
  expect(articles.map(doc => doc.meta.title).sort()).toEqual(["Cocoa", "Coffee", "Restored", "Tea"]);
  for (const { meta, body } of articles) {
    expect(meta.description).toBe("Updated entry");
    expect(body.data).toBe(`Some text about ${meta.title}.`);
  }
  expect(ops).toContainEqual({ op: "delete", url: "https://en.wikipedia.org/wiki/Gone" });
  expect(ops).toContainEqual({ op: "delete", url: "https://en.wikipedia.org/wiki/Old_name" });
  expect(ops).toContainEqual({ op: "label", labels: {
    "source.updated_through": firstHour, "source.last_suppressed_move": firstHour,
  } });
  expect(ops.at(-1)).toEqual({ op: "label", labels: {
    "source.updated_through": end, "source.last_suppressed_move": late,
  } });
});

test("missing revision data stops the update at the last complete hour", async () => {
  const run = catchUp(cutoff, cutoff, async p => {
    if (p.curtimestamp) return probe;
    if (p.letype) return { query: { logevents: [] } };
    if (p.list) return { query: { recentchanges: [edit("Tea", "2026-12-01T01:30:00Z")] } };
    return { query: { pages: [{ title: "Tea", ns: 0 }] } };
  });
  expect((await run.next()).value).toEqual({ op: "label", labels: { "source.updated_through": firstHour } });
  expect((await run.next()).value).toEqual({ op: "flush" });
  await expect(run.next()).rejects.toThrow("Missing revision");
});

test("expired history stops catch-up before the cursor advances", async () => {
  const expired = "2026-11-01T00:00:00Z";
  await expect(catchUp(expired, expired, async () => probe).next()).rejects.toThrow("newer dump");
});

test("a bounded update advances from the saved cursor and stops at the replication cutoff", async () => {
  const request = async (p: Record<string, string>) => {
    if (p.curtimestamp) return probe;
    if (p.letype) return { query: { logevents: [] } };
    return { query: { recentchanges: [] } };
  };
  const through = "2026-12-01T01:45:00Z";
  expect(await Array.fromAsync(catchUp(cutoff, firstHour, request, 45))).toEqual([
    { op: "label", labels: { "source.updated_through": through } },
  ]);
  expect(await Array.fromAsync(catchUp(cutoff, through, request, 45))).toEqual([
    { op: "label", labels: { "source.updated_through": end } },
  ]);
});

test("partially hidden moves and hidden deletions stop the window", async () => {
  for (const type of ["move", "delete"]) {
    const run = catchUp(cutoff, cutoff, async p => {
      if (p.curtimestamp) return probe;
      if (!p.letype) return { query: { recentchanges: [] } };
      const hidden = { ...edit(type === "move" ? "Old name" : ""), actionhidden: true };
      return { query: { logevents: p.letype === type ? [hidden] : [] } };
    });
    await expect(run.next()).rejects.toThrow("Hidden Wikipedia");
  }
});
