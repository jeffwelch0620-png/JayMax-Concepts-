import React, { useState } from "react";
import * as api from "../lib/api";
import { canonicalStoreId } from "../lib/purchaseContract";
import { useSave } from "../lib/useSave";
import { batchesText, pieces, plain } from "./BulkPrepSheet";
import { storeName } from "./BulkSupply";

// Prep amounts from Toast sales, step 1 (Jeff 2026-12-24): what sales say each item needs, beside what the pars say.
// To look at only: the amounts to make on the sheet stay on the pars. The math is the server's (backend/bulk_forecast.py).
const card = "bg-jm-surface border border-jm-line rounded-2xl p-4", go = "min-h-[60px] rounded-xl px-5 text-lg font-bold bg-jm-accent text-jm-on-accent disabled:opacity-40", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const when = (iso, more) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...more });
const weekday = iso => when(iso, { weekday: "long" }), short = iso => when(iso, { month: "short", day: "numeric" });

// Why a day isn't simply the store's own average; null when it is.
export function dayText(d) {
  if (d.status === "check" && d.difference == null) return `${weekday(d.date)}: there's a forecast, but no average for that day. Check it.`;
  if (d.status === "closed") return `${weekday(d.date)}: closed, so nothing is added for it.`;
  const who = d.status === "typed" ? "The forecast entered in Planning" : "Toast", gap = `${Math.abs(d.difference)}% ${d.difference > 0 ? "above" : "below"} your average`, moved = Math.round((Number(d.factor) - 1) * 100);
  if (d.status === "toast" || d.status === "typed") return `${weekday(d.date)}: ${who} is ${gap}, so amounts go ${moved > 0 ? "up" : "down"} ${Math.abs(moved)}%, halfway between the two.`;
  if (d.status === "check") return `${weekday(d.date)}: the forecast is ${gap}. That looks like a typing mistake, so it isn't used. Check it.`;
  return null;
}

const amount = (l, n) => n == null ? null : pieces(l) ? `${plain(Math.ceil(Number(n)))} ${l.source_unit === "each" ? "pieces" : l.source_unit}` : batchesText(plain(n));

// Why there's no suggested amount.
const missing = (i, l, section) => i.issue || l?.issue || (!l && (section.count || section.request) ? "Not on this run's sheet" : i.short == null ? "Count it first" : "No batch size set");

export function SalesForecast({ section }) {
  const f = section.forecast;
  if (!f) return null;
  const notes = f.days.map(dayText).filter(Boolean), line = i => section.lines.find(l => l.product_id === i.product_id), blank = i => ({ store_id: section.store_id, name: i.name, source_unit: i.unit });
  return <section className={card} aria-label={`What sales say for ${storeName(section.store_id)}`}>
    <h4 className="font-display text-xl font-bold text-jm-ink-strong">What sales say for {storeName(section.store_id)}</h4>
    <p className="text-base text-jm-ink-2">To compare only. The amounts to make below still come from the pars. Average sales through {short(f.sales_through)}, for {weekday(f.days[0].date)} to {weekday(f.days[f.days.length - 1].date)}.</p>
    {f.issue && <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 mt-2">{f.issue}</p>}
    {notes.map(n => <p key={n} className="text-base font-semibold text-jm-ink-strong mt-2">{n}</p>)}
    <div className="overflow-x-auto mt-3"><table className="w-full text-left text-base"><thead><tr className="text-jm-ink-2">{["Item", "Need from sales", "Suggested", "Pars say"].map(h => <th key={h} scope="col" className="py-2 pr-3">{h}</th>)}</tr></thead>
      <tbody>{f.items.map(i => { const found = line(i), l = found || blank(i), says = pieces(l) ? i.short : i.make, par = pieces(l) ? l.need_quantity : l.batches;
        return <tr key={i.product_id} className="border-t border-jm-line text-jm-ink-strong"><th scope="row" className="py-2 pr-3">{i.name}</th><td className="py-2 pr-3">{plain(i.need)} {i.unit}{i.cover_days && i.cover_days < f.days.length ? `, ${i.cover_days} days only` : ""}</td>
          <td className="py-2 pr-3 font-bold">{(!i.issue && amount(l, says)) || missing(i, found, section)}</td><td className="py-2">{amount(l, par) || "—"}</td></tr>; })}</tbody></table></div>
  </section>;
}

// The file of amounts worked out from Toast sales. The server checks it and says what it couldn't match.
export function LoadForecast({ rid, drafts }) {
  const { run, busy, error, clear } = useSave(`bulk-forecast:${rid}`, drafts), [file, setFile] = useState(null), [problem, setProblem] = useState(""), [done, setDone] = useState(null);
  async function pick(e) {
    const chosen = e.target.files?.[0]; clear(); setDone(null); setFile(null); setProblem("");
    if (!chosen) return;
    try {
      const body = JSON.parse(await chosen.text());
      if (!Array.isArray(body?.items) || !body.items.length || !/^\d{4}-\d\d-\d\d$/.test(body.sales_through)) throw new Error();
      setFile({ name: chosen.name, body });
    } catch { setProblem("That isn't a file of amounts from sales. Pick the one made from the Toast sales."); }
  }
  async function load() {
    const r = await run("load", () => ({ body: file.body }), a => api.loadBulkForecast(rid, a.body, a.key), (r, a) => r?.request_key === a.key && Array.isArray(r.loaded) && Array.isArray(r.skipped), JSON.stringify(file.body));
    if (r) { setDone(r); setFile(null); }
  }
  return <div>
    <p className="text-base text-jm-ink-2">Shows what sales say beside the pars on {storeName(canonicalStoreId(rid))} Bulk. It changes no par, count or prep.</p>
    <label className="block text-base font-semibold text-jm-ink-strong mt-3">File of amounts from sales<input type="file" accept=".json,application/json" aria-label="File of amounts from sales" className="block mt-1 text-base font-normal" disabled={!!busy} onChange={pick} /></label>
    {file && <div className="mt-3 flex flex-wrap items-center gap-3"><span className="text-base">{file.body.items.length} items, sales through {short(file.body.sales_through)}, {Object.keys(file.body.toast || {}).length} days of Toast's forecast.</span>
      <button type="button" className={go} disabled={!!busy} onClick={load}>{busy ? "Loading…" : "Load these amounts"}</button></div>}
    {(problem || error) && <p role="alert" className={`${bad} mt-3`}>{problem || error.text}</p>}
    {done && <p role="status" className="text-base font-semibold text-jm-ok mt-3">Loaded {done.loaded.length} {done.loaded.length === 1 ? "item" : "items"}.{done.skipped.length ? ` Not loaded: ${done.skipped.map(s => `${s.name} ${s.why}`).join("; ")}.` : ""}</p>}
  </div>;
}
