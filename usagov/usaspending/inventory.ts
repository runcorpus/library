import { mkdir, rename } from "node:fs/promises";

export const cache = process.env.SPENDING_CACHE || ".corpus/usaspending";
export const through = "2026-12-25";
export type Source = { year: number; kind: "contracts" | "assistance" | "both"; url: string; status?: string };
const api = "https://api.usaspending.gov/api/v2/";
const codes = ["A","B","C","D","02","03","04","05","06","07","08","09","10","11","-1",
  ...Array.from({length:10}, (_,i) => "F" + String(i+1).padStart(3,"0"))];

export async function request(path: string, body?: unknown) {
  const res = await fetch(path, body ? {method:"POST", headers:{"Content-Type":"application/json"},body:JSON.stringify(body)} : {});
  if (!res.ok) throw Error(path + " " + res.status + " " + (await res.text()).slice(0,500));
  return await res.json() as any;
}

export async function custom(year: number, kind: Source["kind"]): Promise<Source> {
  const prime_award_types = kind === "both" ? codes : kind === "contracts" ? codes.slice(0,4) : codes.slice(4);
  const data = await request(api + "bulk_download/awards/", { filters: {
    prime_award_types, date_type: "action_date",
    date_range: { start_date: (year-1)+"-10-01", end_date: year === 2027 ? through : year+"-09-30" },
  }, file_format:"csv" });
  if (!data.status_url || !data.file_url) throw Error("Missing export for "+year);
  return {year,kind,url:data.file_url,status:data.status_url};
}

async function inventory() {
  await mkdir(cache, {recursive:true});
  const path = cache + "/inventory.json";
  const sources: Source[] = await Bun.file(path).exists() ? await Bun.file(path).json() : [];
  for (const year of [2001,2002,2003,2004,2005,2006,2027,...Array.from({length:20},(_,i)=>2007+i)]) {
    const kinds: Source["kind"][] = year < 2007 || year === 2027 ? ["both"] : ["contracts","assistance"];
    for (const kind of kinds) {
      if (sources.some(s => s.year === year && s.kind === kind)) continue;
      let source: Source;
      if (kind === "both") source = await custom(year,kind);
      else {
        const result = await request(api+"bulk_download/list_monthly_files/",{agency:"all",fiscal_year:year,type:kind});
        const file = result.monthly_files.find((f: any)=> f.fiscal_year === year && f.type === kind && f.file_name.includes("_Full_"));
        if (!file) throw Error("No annual archive for "+year+" "+kind);
        source = {year,kind,url:file.url};
      }
      console.error(source.url);
      sources.push(source);
      await Bun.write(path+".tmp", JSON.stringify(sources,null,2));
      await rename(path+".tmp",path);
      await Bun.sleep(500);
    }
  }
}

if (import.meta.main) await inventory();
