import { mkdir, rename, rm } from "node:fs/promises";
import { appendFileSync } from "node:fs";
import { cache, request, through, type Source } from "./inventory";

export const partitions = 64;
export const key = (s: Source) => s.year + "-" + s.kind;
export const directory = (s: Source) => cache + "/" + key(s);
export const inventory = async (): Promise<Source[]> => {
  const list: Source[] = await Bun.file(cache + "/inventory.json").json();
  const expected = new Set<string>();
  for (let y=2001; y<=2027; y++) {
    for (const k of y<2007 || y===2027 ? ["both"] : ["contracts","assistance"]) expected.add(y+"-"+k);
  }
  for (const s of list) if (!expected.delete(key(s))) throw Error("Unexpected source "+key(s));
  if (expected.size) throw Error("Missing "+[...expected].join(", "));
  return list;
};

async function download(source: Source) {
  const path = directory(source) + ".zip";
  if (!await Bun.file(path).exists()) {
    if (source.status) {
      for (;;) {
        const job = await request(source.status);
        if (job.status === "finished") break;
        if (!["ready","running"].includes(job.status)) throw Error(JSON.stringify(job));
        await Bun.sleep(30000);
      }
    }
    const result = await Bun.spawn(["curl","--http1.1","-fsSL","--retry","3","--retry-all-errors","--retry-delay","60","-o",path+".part", source.url], {stderr:"inherit"}).exited;
    if (result !== 0) throw Error("Download failed: "+source.url);
    await rename(path+".part",path);
  }
  return path;
}

// A quoted CSV field can contain line breaks and escaped quotes. Retain the
// unfinished record across chunks. Never split quoted text at a newline.
async function* rows(path: string, file: string) {
  const zip = Bun.spawn(["unzip", "-p", path, file], { stdout: "pipe", stderr: "inherit" });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const token = /(?:^|(?<=,))(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/y;
  let line = "";
  let quoted = false;
  try {
    for await (const bytes of zip.stdout) {
      const text = decoder.decode(bytes, { stream: true });
      let start = 0;
      for (const match of text.matchAll(/["\n]/g)) {
        if (match[0] === '"') quoted = !quoted;
        else if (!quoted) {
          line += text.slice(start, match.index + 1);
          start = match.index + 1;
          yield parse(line);
          line = "";
        }
      }
      line += text.slice(start);
    }
    line += decoder.decode();
    if (quoted) throw Error("Unclosed quote in " + file);
    if (line) yield parse(line + "\n");
    if (await zip.exited !== 0) throw Error("Failed to extract " + file);
  } finally {
    if (zip.exitCode === null) zip.kill();
  }

  function parse(record: string) {
    const fields: string[] = [];
    token.lastIndex = 0;
    while (token.lastIndex < record.length) {
      const m = token.exec(record);
      if (!m) throw Error("Malformed CSV in " + file);
      fields.push(m[2] ?? m[1].replaceAll('""', '"'));
    }
    return fields;
  }
}

export function cents(value: string) {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!m) throw Error("Invalid obligation: " + value);
  const amount = Number(m[1] + m[2] + (m[3] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(amount)) throw Error("Unsafe amount: " + value);
  return amount;
}

const assistance: Record<string,string> = {
  "02":"Block grant","03":"Formula grant","04":"Project grant","05":"Cooperative agreement",
  "06":"Direct payment for specified use","07":"Direct loan","08":"Guaranteed or insured loan",
  "09":"Insurance","10":"Direct payment","11":"Other assistance",
};

// Write only the award and agency fields used by the index. Never stage
// recipient business fields or agency-reported cumulative award totals.
export async function prepare(source: Source) {
  const dest = directory(source);
  if (await Bun.file(dest+"/info.json").exists()) {
    const saved = await Bun.file(dest+"/info.json").json();
    if (saved.url !== source.url) throw Error("Stale source cache for "+key(source));
    return;
  }
  const path = await download(source);
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
  const sha256 = hash.digest("hex");
  const files = (await Bun.$`unzip -Z1 ${path}`.text()).trim().split("\n");
  const temp = dest+".partial";
  await rm(temp,{recursive:true,force:true});
  await mkdir(temp,{recursive:true});
  const buffers = Array.from({length:partitions},()=>""), counts = buffers.map(()=>0);
  function flush(n:number) {
    if (buffers[n]) appendFileSync(temp+"/"+n+".gz", Bun.gzipSync(buffers[n],{level:1}));
    buffers[n]="";
  }
  let excluded = 0, included = 0, net = 0n;
  const seen = new Set<string>();
  for (const file of files) {
    if (!/^[\w.-]+\.csv$/.test(file)) throw Error("Unexpected ZIP entry "+file);
    const contract = file.includes("_Contracts_");
    if (!contract && !file.includes("_Assistance_")) throw Error("Unknown series "+file);
    const series = contract ? "contracts" : "assistance";
    if (source.kind !== "both" && source.kind !== series) throw Error("Wrong series "+file);
    seen.add(series);
    const prefix = contract ? "contract" : "assistance";
    const fields = [prefix+"_transaction_unique_key",prefix+"_award_unique_key","action_date",
      "modification_number","federal_action_obligation","awarding_agency_name","funding_agency_name",
      "prime_award_base_transaction_description","transaction_description","usaspending_permalink",
      ...(contract ? ["award_id_piid","award_type","product_or_service_code_description","award_or_idv_flag"]
      : ["award_id_fain","assistance_type_description","cfda_title","assistance_type_code","award_id_uri","face_value_of_loan","original_loan_subsidy_cost"])];
    let indexes: number[] | undefined, width = 0;
    for await (const row of rows(path,file)) {
      if (!indexes) {
        width=row.length;
        indexes=fields.map(f=>row.indexOf(f));
        if (indexes.includes(-1)) throw Error(file+" missing "+fields.filter((_,i)=>indexes![i]<0));
        continue;
      }
      if (row.length!==width) throw Error("CSV width mismatch "+file+" at "+(included+excluded));
      const [tx,award,date,modification,amount,agency,funding,purpose,detail,url,id,type,product,code,uri,face,subsidy] = indexes.map(i=>row[i]);
      if (contract && code==="IDV" && award.startsWith("CONT_IDV_")) { excluded++; continue; }
      if (!tx || !award.startsWith(contract?"CONT_AWD_":"ASST_") ||
          decodeURIComponent(url)!=="https://www.usaspending.gov/award/"+award+"/" ||
          !/^\d{4}-\d\d-\d\d$/.test(date) || date<(source.year-1)+"-10-01" ||
          date>source.year+"-09-30" || date>through || /[\t\n\r]/.test(award+tx)) {
        throw Error("Unexpected award, URL or action date "+JSON.stringify({tx,award,date,url}));
      }
      const value = amount ? cents(amount) : null;
      net+=BigInt(value??0);
      const loan = !contract && (code==="07" || code==="08");
      const record = {award,url,tx,date,modification,amount:value,agency,funding,purpose,detail,
        id:id||uri||"", type:type||(contract?"Federal contract":assistance[code]||"Financial assistance"),product,
        ...(loan && {face:face?cents(face):null,subsidy:subsidy?cents(subsidy):null})};
      const n=Bun.hash.crc32(award)%partitions;
      buffers[n]+=award+"\t"+tx+"\t"+JSON.stringify(record)+"\n";
      if (buffers[n].length>=512*1024) flush(n);
      counts[n]++;
      included++;
    }
    console.error(JSON.stringify({file,included,excluded}));
  }
  if (!included || seen.size!==(source.kind==="both"?2:1)) throw Error("Incomplete source "+key(source));
  buffers.forEach((_,i)=>flush(i));
  const info = {...source,sha256,included,excluded,counts,cents:String(net)};
  await Bun.write(temp+"/info.json", JSON.stringify(info));
  await rename(temp,dest);
  console.error("Prepared "+key(source)+" "+sha256);
}

if(import.meta.main) {
  const source=(await inventory()).find(s=>key(s)===process.argv[2]);
  if (!source) throw Error("Provide an inventory key");
  await prepare(source);
}
