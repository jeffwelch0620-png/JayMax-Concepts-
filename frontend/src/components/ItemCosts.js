import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { amountOf, costText, money, shortDay } from "../lib/costText";
import { errorText } from "../lib/useSave";
import { alt, box, card } from "./BulkPrepSheetNew";
import { CostedList } from "./MenuCosts";

// What each item costs (Jeff 2026-12-21: "Period average if it is weighted"): dollars paid over units bought, from the
// invoices on the record. Every supplier product under an item counts toward its one cost (backend/item_costs.py).
// The same item costs then go through the approved recipes to each prep item and menu button (backend/menu_costs.py).
const h1 = "font-display text-3xl font-bold text-jm-ink-strong", soft = "text-base text-jm-ink-2", warn = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base";
const VENDORS = { pfg: "PFG", us_foods: "US Foods", sysco: "Sysco" };
const WHY = { not_bought: "Not bought in these dates", no_charge: "Nothing was paid for it in these dates", returned: "What came in went back", none_came: "It was billed, but none of it came in", no_unit: "Never matched to an invoice yet" };
export const PERIODS = [["28", "Last 4 weeks"], ["91", "Last 13 weeks"], ["364", "Last 52 weeks"], ["dates", "Pick the dates"]];
const back = (iso, days) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0, 10); };

const VIEWS = [["items", "Items"], ["preps", "Prep items"], ["buttons", "Menu items"]];
const SAID = {
  items: ["What each item costs", "Dollars paid divided by units bought, across every supplier product under the item. Big buys count for more than small ones. Taxes and fees aren't in it.", "items", "This store has no purchased items yet."],
  preps: ["What each prep item costs", "Everything its approved recipe takes, at the item costs, divided by what the recipe gives that can be used. Trim makes the usable amount cost more.", "prep items", "This store has no prep items yet."],
  buttons: ["What each menu item costs", "One sold, from the portions set up for its Toast button: prep items at prep cost, and items used straight from the case at item cost. It counts as a cost once somebody says that is everything on it. Add-ons and sizes are their own lines.", "menu items", "No Toast button has portions yet. They're set up under Reports, Sales and prep, Menu portions."],
};

export const missingWhy = item => `${WHY[item.why] || "No cost"}${item.last ? `. Last paid ${costText(item.last.cost, item.unit)} on ${shortDay(item.last.day)}` : ""}`;

function Item({ item }) {
  const many = item.products.length > 1;
  return <li className="border-t border-jm-line py-3" data-testid={`item-cost-${item.code}`}>
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-1"><b className="text-lg text-jm-ink-strong">{item.name}</b>
      {item.cost === null ? <span className="text-base text-jm-warn font-semibold">No cost</span> : <b className="text-lg text-jm-ink-strong">{costText(item.cost, item.unit)}</b>}</div>
    <p className={soft}>{item.cost === null ? `${missingWhy(item)}.` : `${money(item.amount)} paid for ${amountOf(item.quantity, item.unit)}.${item.last ? ` Last paid ${costText(item.last.cost, item.unit)} on ${shortDay(item.last.day)}.` : ""}`}</p>
    {!!item.products.length && <details className="text-base"><summary className="cursor-pointer min-h-[44px] flex items-center font-semibold text-jm-ink-strong">{many ? `${item.products.length} products under it` : "The product under it"}</summary>
      <ul>{item.products.map((p, i) => <li key={i} className="border-t border-jm-line py-2 flex flex-wrap justify-between gap-3"><span className="min-w-0">{p.description || "No name on the invoice"}<span className={`${soft} block`}>{[VENDORS[p.vendor_id] || p.vendor_id, p.sku, p.pack].filter(Boolean).join(", ")}</span></span>
        <span className="text-right"><b className="text-jm-ink-strong">{p.cost === null ? "No cost" : costText(p.cost, item.unit)}</b><span className={`${soft} block`}>{money(p.amount)} for {amountOf(p.quantity, item.unit)}</span></span></li>)}</ul></details>}
  </li>;
}

export function ItemCosts({ rid }) {
  const [period, setPeriod] = useState("91"), [from, setFrom] = useState(""), [to, setTo] = useState(""), [data, setData] = useState(null), [error, setError] = useState(""), [find, setFind] = useState(""), [show, setShow] = useState("all"), [view, setView] = useState("items"), [epoch, setEpoch] = useState(0);
  const chosen = period === "dates", ready = !chosen || (from && to), costed = view !== "items";
  useEffect(() => {
    if (!ready) return undefined;
    let live = true; setData(null); setError("");
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const read = costed ? api.menuCosts : api.itemCosts;
    Promise.resolve().then(() => chosen ? read(rid, from, to) : read(rid, back(today, Number(period) - 1), today))
      .then(d => { if (d?.available !== false && !Array.isArray(costed ? d?.preps : d?.items)) throw new Error("The answer wasn't complete."); if (live) setData(d); }).catch(e => live && setError(errorText(e)));
    return () => { live = false; };
  }, [rid, period, from, to, chosen, ready, costed, epoch]);
  const [title, how, things, none] = SAID[view], all = data?.[view] || [];
  const q = find.trim().toLowerCase(), within = i => [i.name, ...(i.products || []).map(p => `${p.description || ""} ${p.sku || ""}`), ...(i.lines || []).map(l => l.name)].some(t => t.toLowerCase().includes(q));
  const items = all.filter(i => (show === "all" || (i.cost === null) === (show === "missing")) && (!q || within(i))), known = all.filter(i => i.cost !== null).length;
  return <section className={`${card} p-5 mb-5 space-y-3`} aria-label={title} data-testid="item-costs">
    <div className="flex flex-wrap gap-2" role="group" aria-label="What to cost">{VIEWS.map(([v, l]) => <button key={v} type="button" aria-pressed={view === v} className={view === v ? "min-h-[52px] rounded-xl px-5 text-base font-bold bg-jm-accent text-jm-on-accent" : alt} onClick={() => setView(v)}>{l}</button>)}</div>
    <div><h1 className={h1}>{title}</h1><p className={soft}>{how}</p></div>
    <div className="flex flex-wrap gap-3 items-end">
      <label className="text-base font-semibold text-jm-ink-strong">Bought in<select aria-label="Dates for the cost" className={`${box} block min-h-[52px] mt-1 font-normal`} value={period} onChange={e => setPeriod(e.target.value)}>{PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      {chosen && [["First day", from, setFrom], ["Last day", to, setTo]].map(([l, v, set]) => <label key={l} className="text-base font-semibold text-jm-ink-strong">{l}<input type="date" aria-label={l} className={`${box} block min-h-[52px] mt-1 font-normal`} value={v} onChange={e => set(e.target.value)} /></label>)}
      <label className="text-base font-semibold text-jm-ink-strong">Show<select aria-label="Which items to show" className={`${box} block min-h-[52px] mt-1 font-normal`} value={show} onChange={e => setShow(e.target.value)}><option value="all">Everything</option><option value="known">Has a {view === "buttons" ? "full " : ""}cost</option><option value="missing">Has no {view === "buttons" ? "full " : ""}cost</option></select></label>
      <label className="text-base font-semibold text-jm-ink-strong flex-1 min-w-[200px]">Find one<input aria-label="Find an item cost" className={`${box} block w-full min-h-[52px] mt-1 font-normal`} value={find} onChange={e => setFind(e.target.value)} /></label></div>
    {!ready ? <p className={soft}>Pick the first and last day.</p>
      : error ? <div role="alert" className="rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base flex flex-wrap justify-between items-center gap-3"><span>Couldn't read the costs: {error}</span><button type="button" className={alt} onClick={() => setEpoch(n => n + 1)}>Try again</button></div>
        : !data ? <p role="status" className="text-base">Loading…</p> : data.available === false ? <p className={soft}>Costs aren't set up on this server yet.</p> : view === "buttons" && !data.buttons ? <p className={soft}>Menu portions aren't set up on this server yet.</p> : <>
          <p className="text-base text-jm-ink-strong"><b>{known} of {all.length}</b> {things} have a {view === "buttons" ? "full " : ""}cost, with food bought {shortDay(data.start)} to {shortDay(data.end)}. Whatever has no {view === "buttons" ? "full " : ""}cost says why, and is never counted as free.</p>
          {data.waiting_invoices > 0 && <p className={warn} data-testid="waiting-invoices">{data.waiting_invoices} {data.waiting_invoices === 1 ? "invoice" : "invoices"} from these dates, or with no date, {data.waiting_invoices === 1 ? "isn't" : "aren't"} on the record yet, so {data.waiting_invoices === 1 ? "its" : "their"} prices aren't in here.</p>}
          {!items.length ? <p className={soft}>{all.length ? "Nothing matches." : none}</p> : costed ? <CostedList rows={items} view={view} /> : <ul>{items.map(i => <Item key={i.code} item={i} />)}</ul>}</>}
  </section>;
}
