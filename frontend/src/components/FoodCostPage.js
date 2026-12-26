import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { noSalesReason } from "../lib/noSales";
import { canonicalStoreId } from "../lib/purchaseContract";
import { errorText } from "../lib/useSave";
import { alt, card, go } from "./BulkPrepSheetNew";
import { money } from "./GroupAnalytics";
import { dayText } from "./OrderCycle";
import { dollars } from "./OrderPlanPage";

// Weekly food cost (Jeff 2026-12-25): food bought as a share of sales, for the General Manager and above. A read only;
// backend/food_cost.py works out every number and says what is missing. A week with something missing gets dollars and
// no percent here, so late invoices never look like good food cost.
const h1 = "font-display text-3xl font-bold text-jm-ink-strong", h2 = "font-display text-2xl font-bold text-jm-ink-strong", soft = "text-base text-jm-ink-2", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base", warn = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base";
const KINDS = [["food", "Food"], ["drinks", "Drinks"], ["supplies", "Supplies"], ["fees", "Fees and tax"]], WHY = { store: "This store's supplier invoices don't come into this app yet.", invoices: "Invoices aren't set up here yet." }, SHOWN = 10;
const short = d => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }), span = w => `${short(w.week_start || w.start)} to ${short(w.week_end || w.end)}`;
const some = v => Math.abs(Number(v || 0)) >= 0.5, size = v => money(Math.abs(Number(v))), and = list => list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`, n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const whole = (d, rid) => d?.store_id === canonicalStoreId(rid) && (d.available === false || (Array.isArray(d.weeks) && d.weeks.length > 0 && d.weeks.every(w => w.week_start && w.missing && w.notes)));

export function gaps(w) {
  const m = w.missing;
  return [...m.deliveries.map(d => `${d.name} usually delivers on ${d.usual} days or more. ${d.days ? `Invoices for ${d.days} are in.` : "No invoices are in."}`),
    ...(m.sales_days.length === 7 ? ["No Toast sales are in for this week."] : m.sales_days.length ? [`No Toast sales for ${and(m.sales_days.map(dayText))}.`] : m.no_sales ? ["Toast shows no sales for this week."] : []),
    ...m.unread.map(d => `${d.name} invoice ${d.number} has a line with no amount.`), 
    ...m.short.map(d => `${d.name} invoice ${d.number} says ${dollars(Math.abs(Number(d.difference)))} ${Number(d.difference) > 0 ? "more" : "less"} than its lines add up to. ${Number(d.difference) > 0 ? "A line may be missing." : "Check its lines."}`),
    ...m.twice.map(d => `${d.name} invoice ${d.number} ${d.posted ? "is on the record twice. Only one of them can be right." : "was brought in twice. Put it on the record at the store that bought it, and the other one stops counting."}`)];
}
function notes(w) {
  const k = w.notes;
  return [...k.held.map(d => `${d.name} invoice ${d.number} ${Number(d.difference) ? `is off by ${dollars(Math.abs(Number(d.difference)))}` : "couldn't be checked against its total"}. It counts as its lines read.`),
    ...k.discounts.map(d => `${d.name} invoice ${d.number} has ${dollars(d.amount)} off the whole invoice, which isn't taken off here.`),
    k.review_days.length && `Toast marked ${n(k.review_days.length, "day")} for a check. ${k.review_days.length === 1 ? "Its" : "Their"} sales still count.`,
    some(w.moved) && (Number(w.moved) < 0 ? `${size(w.moved)} of stock went to another store, so it's taken off.` : `${size(w.moved)} of stock came from another store, so it's added.`)].filter(Boolean);
}
// True of nearly every week, so they wait until one is opened.
const aside = w => [...w.notes.elsewhere.filter(d => some(d.food)).map(d => `${size(d.food)} of this food was delivered to ${d.name}. It counts here because this store bought it.`),
  some(w.fees) && `${size(w.fees)} of supplier fees and tax isn't in these numbers.`].filter(Boolean);
export function compared(a) {
  if (!a.before) return "";
  const by = Math.round((Number(a.food_percent) - Number(a.before.food_percent)) * 10) / 10;
  return by ? `${Math.abs(by).toFixed(1)} points ${by < 0 ? "lower" : "higher"} than the 4 weeks before (${a.before.food_percent}%)` : `The same as the 4 weeks before (${a.before.food_percent}%)`;
}

function Average({ a }) {
  if (!a) return <section className={`${card} p-5`} aria-label="Food cost"><h2 className={h2}>No whole week is in yet</h2><p className={soft}>A week gets a percent once both suppliers' invoices and all seven days of sales are in.</p></section>;
  return <section className={`${card} p-5`} aria-label="Food cost" data-testid="food-cost-average"><h2 className={h2}>{a.weeks === 1 ? "Last whole week" : `Last ${a.weeks} whole weeks`}</h2><p className={soft}>{span(a)}</p>
    <p className="font-display text-6xl font-bold text-jm-ink-strong mt-2">{a.food_percent}%</p><p className="text-lg text-jm-ink">{money(a.food)} of food ÷ {money(a.sales)} of sales</p>
    {a.before && <p className="text-base font-semibold text-jm-ink-strong mt-2">{compared(a)}</p>}
    {a.weeks < 4 && <p className={`${warn} mt-3`}>Only {n(a.weeks, "whole week")} {a.weeks === 1 ? "is" : "are"} in. One big truck can move a week by several points, so wait for four.</p>}
    {a.skipped > 0 && <p className="text-base text-jm-warn font-semibold mt-2">{n(a.skipped, "week")} with something missing {a.skipped === 1 ? "is" : "are"} left out.</p>}
    <p className="border-t border-jm-line mt-4 pt-3 flex justify-between gap-3 text-base"><span className="text-jm-ink-2">With drinks and supplies</span><b className="text-jm-ink-strong">{a.bought_percent}%</b></p></section>;
}

function Bought({ rid, start }) {
  const [data, setData] = useState(null), [error, setError] = useState(""), [all, setAll] = useState({});
  useEffect(() => { let live = true; Promise.resolve().then(() => api.foodCostWeek(rid, start)).then(d => { if (d?.week_start !== start || !Array.isArray(d.lines) || !Array.isArray(d.invoices)) throw new Error("The answer wasn't complete."); if (live) setData(d); }).catch(e => live && setError(errorText(e))); return () => { live = false; }; }, [rid, start]);
  if (error) return <p role="alert" className={`${bad} mt-3`}>Couldn't read this week: {error}</p>;
  if (!data) return <p role="status" className="text-base mt-3">Loading…</p>;
  if (!data.invoices.length) return <p className="text-base mt-3">No invoices are in for this week.</p>;
  const rows = "flex justify-between gap-3 text-base border-t border-jm-line py-1.5";
  return <div className="mt-3 space-y-4">{KINDS.map(([kind, title]) => { const mine = data.lines.filter(l => l.kind === kind), shown = all[kind] ? mine : mine.slice(0, SHOWN);
      return !mine.length ? null : <div key={kind}><p className="flex justify-between gap-3 text-lg font-bold text-jm-ink-strong"><span>{title}</span><span>{money(mine.reduce((t, l) => t + Number(l.amount), 0))}</span></p>
        {shown.map(l => <p key={`${l.vendor}|${l.name}`} className={rows}><span className="min-w-0 text-jm-ink">{l.name} <span className="text-jm-ink-2">{l.vendor}</span></span><span className="text-jm-ink-strong">{money(l.amount)}</span></p>)}
        {shown.length < mine.length && <button type="button" className={`${alt} mt-2`} onClick={() => setAll(o => ({ ...o, [kind]: true }))}>Show {mine.length - shown.length} more</button>}</div>; })}
    <div><p className="text-lg font-bold text-jm-ink-strong">{n(data.invoices.length, "invoice")}</p>{data.invoices.map((d, i) => <p key={i} className={rows}><span className="min-w-0 text-jm-ink">{d.vendor} {d.number}{d.type === "credit" ? ", credit" : ""} <span className="text-jm-ink-2">{d.date ? short(d.date) : ""}</span></span><span className="text-jm-ink-strong">{money(d.amount)}</span></p>)}</div></div>;
}

function Week({ rid, w, average, top, onInvoices }) {
  const [open, setOpen] = useState(false), out = gaps(w), said = notes(w), running = w.state === "running", at = v => `${Math.min(100, Math.max(0, Number(v) / top * 100))}%`;
  return <div className="border-t border-jm-line mt-4 pt-4" data-testid={`week-${w.week_start}`}>
    <div className="flex flex-wrap justify-between items-baseline gap-x-3"><b className="text-lg text-jm-ink-strong">{span(w)}</b>{w.food_percent != null ? <b className="text-2xl text-jm-ink-strong">{w.food_percent}%</b> : <b className={`text-base ${running ? "text-jm-ink-2" : "text-jm-warn"}`}>{running ? "Still going" : "Something is missing"}</b>}</div>
    {w.food_percent != null && <div className="relative h-4 my-2 rounded bg-jm-surface-2" aria-hidden="true"><div className="h-4 rounded-r bg-jm-accent" style={{ width: at(w.food_percent) }} />{average && <div className="absolute -top-1 h-6 w-0.5 bg-jm-ink-strong" style={{ left: at(average) }} />}</div>}
    <p className={soft}>{running ? `${money(w.food)} of food so far, ${money(w.sales)} of sales` : w.food_percent != null ? `${money(w.food)} of food ÷ ${money(w.sales)} of sales` : `${money(w.food)} of food is in, ${money(w.sales)} of sales`}</p>
    {!running && !!out.length && <div className={`${warn} mt-2`}>{out.map(t => <p key={t}>{t}</p>)}{onInvoices && !!w.missing.deliveries.length && <button type="button" className={`${alt} mt-2`} onClick={onInvoices}>Bring in an invoice</button>}</div>}
    {said.map(t => <p key={t} className={`${soft} mt-1`}>{t}</p>)}
    {w.invoices > 0 && <button type="button" className="min-h-[44px] text-base font-semibold text-jm-info underline" aria-expanded={open} aria-label={`What was bought the week of ${short(w.week_start)}`} onClick={() => setOpen(!open)}>{open ? "Hide what was bought" : "What was bought"}</button>}
    {open && aside(w).map(t => <p key={t} className={`${soft} mt-1`}>{t}</p>)}
    {open && <Bought rid={rid} start={w.week_start} />}
  </div>;
}

export function FoodCostPage({ rid, onOpen, canOpenInvoices }) {
  const [data, setData] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0), reads = useRef(0);
  useEffect(() => {
    const mine = ++reads.current; setData(null); setError("");
    Promise.resolve().then(() => api.foodCost(rid)).then(d => { if (!whole(d, rid)) throw new Error("The answer wasn't complete."); if (mine === reads.current) setData(d); }).catch(e => { if (mine === reads.current) setError(`Couldn't read food cost: ${errorText(e)}`); });
    return () => { reads.current += 1; };
  }, [rid, epoch]);
  const again = () => setEpoch(x => x + 1), invoices = canOpenInvoices ? () => onOpen("invoices") : null;
  const from = data?.weeks ? data.weeks.findIndex(w => w.invoices > 0) : -1, weeks = from < 0 ? [] : data.weeks.slice(from).reverse(), top = Math.max(50, ...weeks.map(w => Number(w.food_percent || 0)));
  return <div className="space-y-4" data-testid="food-cost-page">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className={h1}>Weekly food cost</h1><p className={soft}>Food bought as a share of sales. Weeks run Monday to Sunday.</p></div><button type="button" className={alt} onClick={again}>Refresh</button></div>
    {error ? <div role="alert" className={`${bad} flex flex-wrap justify-between items-center gap-3`}><span>{error}</span><button type="button" className={alt} onClick={again}>Try again</button></div>
      : !data ? <p role="status" className="text-base">Loading…</p>
        : !data.available ? <p role="status" className="text-base">{WHY[data.reason] || noSalesReason(data) || "Sales aren't set up for this store yet."}</p>
          : !weeks.length ? <section className={`${card} p-5 space-y-3`} aria-label="Food cost"><p className="text-lg text-jm-ink-strong font-semibold">No supplier invoices are in for this store yet.</p><p className={soft}>Once both suppliers' invoices are in for a whole week, its food cost shows here.</p>{invoices && <button type="button" className={go} onClick={invoices}>Bring in an invoice</button>}</section>
            : <><Average a={data.average} />
              <section className={`${card} p-5`} aria-label="Week by week" data-testid="food-cost-weeks"><h2 className={h2}>Week by week</h2><p className={soft}>One big truck can make a week read high and the next one low, so go by the average above.{data.average ? " The dark line is that average." : ""}</p>
                {weeks.map(w => <Week key={w.week_start} rid={rid} w={w} average={data.average?.food_percent} top={top} onInvoices={invoices} />)}</section></>}
    {data?.available && data.undated > 0 && <p className={warn}>{data.undated === 1 ? "1 invoice has no date, so it isn't in any week." : `${data.undated} invoices have no date, so they aren't in any week.`}</p>}
    {data?.available && <details className={`${card} p-5`}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">How this is figured</summary><ul className="list-disc pl-5 text-base text-jm-ink space-y-1">
      <li>Food on the week's PFG and US Foods invoices, by invoice date, divided by Toast net sales. Credits come off.</li><li>Drinks, fountain syrup, paper goods, cleaning supplies, fees and tax aren't food.</li>
      <li>An invoice counts as soon as it's brought in. It doesn't have to be on the record first.</li><li>A week with something missing gets no percent and is left out of the average.</li>
      <li>This is what was bought, not what was used. Food cost from counts, with stock at the start and the end, is its own report.</li></ul></details>}
  </div>;
}
