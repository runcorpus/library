import { directory, inventory, partitions, prepare } from "./archive";
import { cache, through } from "./inventory";

import corrections from "./corrections.json";

type Action = {
  award: string; url?: string; tx: string; id: string; date: string; modification: string;
  type: string; agency: string; funding: string; amount: number | null; face?: number | null; subsidy?: number | null;
  purpose: string; detail: string; product: string;
};

const emit = (row: unknown) => Bun.stdout.write(JSON.stringify(row) + "\n");
const plain = (s: string) => s.replace(/<\/?[A-Za-z][^>]*>/g, " ").replace(/[\s\p{Cc}]+/gu, " ").trim();
const stats = () => ({ native: 0, derived: 0, missing: 0, shortened: 0 });
const title = stats(), description = stats();
let withheld = 0;

// Procurement narratives sometimes quote business identifiers even when
// the separate recipient columns are absent. Omit the whole affected field.
function narrative(input: string) {
  const text = plain(input);
  if (/\b(?:d[.\s-]*u[.\s-]*n[.\s-]*s(?=\d|\b)\d*|d\s*&\s*b|dun\s*(?:&|and)\s*bradstreet)\b|\b\d{2}-\d{3}-\d{4}\b/i.test(text)) {
    withheld++;
    return "";
  }
  return text;
}

function preview(text: string, counts: ReturnType<typeof stats>, native: boolean) {
  const chars = Array.from(plain(text));
  if (chars.length > 255) {
    const prefix = chars.slice(0, 254).join("");
    text = (chars[254] === " " ? prefix : prefix.replace(/\s+\S*$/u, "")).trimEnd() + "…";
    counts.shortened++;
  } else text = chars.join("");
  if (!text) {
    counts.missing++;
    throw Error("Empty award preview");
  }
  counts[native ? "native" : "derived"]++;
  return text;
}

function dollars(cents: number | bigint) {
  const digits = String(cents < 0 ? -cents : cents).padStart(3, "0");
  return (cents < 0 ? "-" : "") + digits.slice(0, -2) + "." + digits.slice(-2);
}

export function document(rows: Action[]) {
  const first = rows[0], last = rows.at(-1)!;
  const aggregate = first.award.startsWith("ASST_AGG_");
  const type = aggregate ? "Aggregate assistance" : plain(last.type) || (last.award.startsWith("ASST_") ? "Financial assistance" : "Federal contract");
  const agency = plain(last.agency) || plain(first.agency);
  const id = aggregate ? first.award : plain(last.id) || first.award;
  const name = preview([type + " " + id, agency].filter(Boolean).join(" · "), title, false);
  const net = rows.some(r=>r.amount===null) ? null : dollars(rows.reduce((sum,row)=>sum+BigInt(row.amount??0),0n));
  const base = aggregate ? "" : narrative(last.purpose);
  const details = rows.map(r => narrative(r.detail));
  const purpose = !aggregate && [base, details[0], details.at(-1)!, narrative(last.product)].find(p =>
    /\p{L}{2}/u.test(p) && !/^[-_.a-z0-9]*\d[-_.a-z0-9]*$/i.test(p)
    && !/^(?:n[./ ]?a|none|unknown|not applicable|not available|null|tbd|no description|redacted|unspecified)$/i.test(p)
    && p.toLowerCase() !== name.toLowerCase() && p !== last.id && p !== last.award);
  const period = first.date === last.date ? `on ${first.date}` : `from ${first.date} to ${last.date}`;
  const fallback = `${rows.length} reported ${rows.length === 1 ? "action" : "actions"} ${period}.${net === null ? "" : " Net obligation of USD "+net+"."}`;
  const summary = preview(purpose || fallback, description, !!purpose);
  if (summary.toLowerCase() === name.toLowerCase()) throw Error("Duplicate preview for " + first.award);
  const history = rows.map((r, index) => {
    const detail = details[index];
    return [r.date, r.modification && "Modification " + r.modification, r.amount===null ? "Obligation unreported" : "USD " + dollars(r.amount),
      r.face!=null && "Loan face value USD "+dollars(r.face), r.subsidy!=null && "Subsidy USD "+dollars(r.subsidy),
      detail !== summary && detail].filter(Boolean).join(" · ");
  });
  if (aggregate) {
    const programs = new Set(rows.map(r => narrative(r.product)).filter(Boolean));
    const types = new Set(rows.map(r => plain(r.type)).filter(Boolean));
    history.unshift(...types, ...programs);
  }
  if (base && base !== summary && !details.includes(base)) history.unshift(base);
  return {
    url: first.url ?? "https://www.usaspending.gov/award/" + first.award + "/",
    meta: {
      title: name, description: summary, award_id: id, award_type: type,
      awarding_agency: agency || undefined, funding_agencies: [...new Set(rows.map(r => plain(r.funding)).filter(Boolean))],
      first_action: first.date, last_action: last.date, actions: rows.length, net_obligation_usd: net,
    },
    body: { filetype: "txt", data_type: "text/plain", data: history.join("\n") },
  };
}

// Some corrections move an action across fiscal years between export dates.
// Match the action date and signed cents verified against Treasury's
// /api/v2/transactions/ on 2026-12-26. Fail closed on new conflicts.
export function reconcile(a: Action, b: Action) {
  const expected = corrections[a.tx as keyof typeof corrections];
  const matches = (r: Action) => expected && r.date === expected[0] && r.amount === expected[1];
  if (matches(a) === matches(b)) throw Error("Unresolved transaction "+a.tx+" on "+a.award);
  return matches(a) ? [a,b] : [b,a];
}

// Frame sorted rows on LF only. A pipe read may split a UTF-8 code point
// or a JSON string anywhere, including immediately before a newline.
async function* sortedRows(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let tail = "";
  for await (const bytes of stream) {
    const text = tail + decoder.decode(bytes, { stream: true });
    let start = 0;
    for (;;) {
      const end = text.indexOf("\n", start);
      if (end < 0) break;
      const line = text.slice(start, end);
      const key = line.indexOf("\t");
      const tx = line.indexOf("\t", key + 1);
      const row: Action = JSON.parse(line.slice(tx + 1));
      if (key < 0 || tx < 0 || row.award !== line.slice(0,key) || row.tx !== line.slice(key+1,tx)) {
        throw Error("Invalid sort key");
      }
      yield row;
      start = end + 1;
    }
    tail = text.slice(start);
  }
  if (tail + decoder.decode()) throw Error("Truncated sort output");
}

// External sort bounds memory even for large historical partitions.
// Each transaction belongs to exactly one award and one bucket.
async function partition(paths: string[], expected: number) {
  const sorter = Bun.spawn(["bash","-o","pipefail","-c",
    'gzip -dc -- "$@" | LC_ALL=C sort -S 2G --parallel=2 -T "$0"',cache,...paths],
    { stdout:"pipe",stderr:"inherit" });
  let batch:Action[]=[], count=0, documents=0, net=0n, removed=0n, duplicates=0;
  let output="";
  async function save() {
    batch.sort((a,b)=>a.date.localeCompare(b.date)||a.modification.localeCompare(b.modification)||a.tx.localeCompare(b.tx));
    output+=JSON.stringify(document(batch))+"\n";
    if (output.length>=256*1024) { await Bun.stdout.write(output); output=""; }
    documents++;
    batch=[];
  }
  try {
    for await (const row of sortedRows(sorter.stdout)) {
      if (batch.length && batch[0].award!==row.award) await save();
      if (batch.at(-1)?.tx===row.tx) {
        const [keep, discard] = reconcile(batch.pop()!, row);
        batch.push(keep);
        duplicates++;
        removed+=BigInt(discard.amount??0);
      } else batch.push(row);
      net+=BigInt(row.amount??0);
      count++;
    }
    if (await sorter.exited!==0 || count!==expected) throw Error("Incomplete partition "+count+"/"+expected);
    if (batch.length) await save();
    if (output) await Bun.stdout.write(output);
    return {documents,net:net-removed,removed,duplicates};
  } finally {
    if (sorter.exitCode===null) sorter.kill();
  }
}

async function build() {
  const {sha256,labels}=JSON.parse(await Bun.stdin.text());
  const sources=await inventory();
  const info: {counts:number[]; cents:string}[]=[];
  for (const source of sources) {
    await prepare(source);
    info.push(await Bun.file(directory(source)+"/info.json").json());
  }
  const digest=Bun.SHA256.hash(JSON.stringify({through,partitions,info,corrections}),"hex");
  let actions=Number(labels?.["source.actions"]??0), duplicates=Number(labels?.["source.corrections"]??0);
  let removed=BigInt(labels?.["source.removed_cents"]??0);
  const fresh=sha256==="0".repeat(64);
  if (!fresh && labels["source.sha256"]!==digest) throw Error("Source changed. Rebuild from empty.");
  const start=fresh?0:Number(labels["source.next"]);
  if (!Number.isInteger(start)||start<0||start>partitions) throw Error("Invalid checkpoint");
  let count=fresh?0:Number(labels["source.documents"]);
  let net=fresh?0n:BigInt(labels["source.cents"]);
  for(let i=start;i<partitions;i++){
    const paths=sources.filter((_,j)=>info[j].counts[i]).map(s=>directory(s)+"/"+i+".gz");
    const expected=info.reduce((sum,s)=>sum+s.counts[i],0);
    const result=await partition(paths,expected);
    count+=result.documents;
    net+=result.net;
    actions+=expected-result.duplicates;
    duplicates+=result.duplicates;
    removed+=result.removed;
    const complete=i+1===partitions;
    if (complete && net+removed!==info.reduce((sum,s)=>sum+BigInt(s.cents),0n)) throw Error("Obligation mismatch");
    console.error(JSON.stringify({partition:i,count,expected,duplicates,title,description,withheld,net:String(net)}));
    await emit({op:"label",labels:{"source.next":String(i+1),"source.sha256":digest,
      "source.corrections":String(duplicates),"source.removed_cents":String(removed),
      "source.actions":String(actions),"source.documents":String(count),"source.cents":String(net),"source.through":through,
      "source.complete":String(complete)}});
    // End a staged session at a durable boundary for off-machine backups.
    if (process.env.SPENDING_BACKUP === "1" && (i+1)%8===0) return;
    if (!complete) await emit({op:"flush"});
  }
}

if (import.meta.main) await build();
