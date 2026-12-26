import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { RESTAURANTS, fmtMoney, todayISO } from "../lib/calc";
import { canonicalStoreId } from "../lib/purchaseContract";
import { partName, prepDone } from "../lib/needsAction";
import { detail, useStoreDay } from "../lib/useStoreDay";
import { storeMark } from "../theme/storeMark";
import { storeName } from "./BulkSupply";
import { SalesLine } from "./StoreSales";
import { useNewButtonsText } from "./NewToastButtons";

// The Ownership dashboard (Jeff 2026-12-22): where Jeff, Jay and Rudd land. What waits for an owner, then each
// store's day beside the others. Each figure is one a store page already shows; a read that failed says so.
const card = "bg-jm-surface border border-jm-line rounded-2xl p-5";
const h2 = "font-display text-2xl font-bold text-jm-ink-strong";
const go = "min-h-[52px] rounded-xl px-5 text-base font-bold bg-jm-accent text-jm-on-accent";
const alt = "min-h-[52px] rounded-xl px-4 text-base font-semibold bg-jm-surface text-jm-ink-strong border-2 border-jm-line-strong";

function Line({ label, children, warn }) {
  return <div className="border-t border-jm-line py-2 flex justify-between gap-3 text-base"><span className="text-jm-ink-2">{label}</span><span className={`text-right ${warn ? "text-jm-warn font-semibold" : "text-jm-ink-strong"}`}>{children}</span></div>;
}

const dayText = iso => new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });

function nightText(flows) {
  const due = flows.filter(f => f.items_in_scope !== 0 || f.status === "submitted"), done = due.filter(f => f.status === "submitted");
  const missed = done.reduce((n, f) => n + (f.count?.not_counted?.length || 0), 0);
  if (!due.length) return ["Nothing to count", false];
  if (!done.length) return ["Not counted", true];
  if (done.length < due.length) return [`${done.length} of ${due.length} parts counted`, true];
  const odd = new Set(done.flatMap(f => (f.count?.checks || []).map(c => c.product_id || c.name))).size, say = [missed && `${missed} ${missed === 1 ? "item" : "items"} missed`, odd && `${odd} ${odd === 1 ? "number" : "numbers"} to check`].filter(Boolean);
  return [["Counted", ...say].join(", "), !!say.length];
}

// Four whole weeks of food bought against sales, and which week they end on: weeks left out for a missing invoice would
// otherwise pass for current. A store the food cost page doesn't cover has no line.
const weeks = n => `${n} ${n === 1 ? "week" : "weeks"}`;
function FoodCostLine({ food, store }) {
  const mine = food.data?.stores?.find(x => x.store_id === canonicalStoreId(store.id)), a = mine?.average, down = !!food.error || mine?.reason === "link";
  if (food.data && !mine) return null;
  const said = a && [`${a.food_percent}%`, a.weeks < 4 && `only ${weeks(a.weeks)} in`, `to ${new Date(`${a.end}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`, a.skipped > 0 && `${weeks(a.skipped)} left out`].filter(Boolean).join(", ");
  return <Line label="Food cost, last 4 whole weeks" warn={down || a?.weeks < 4 || a?.skipped > 0}>{down ? "Couldn't read" : !food.data ? "Loading…" : !mine.available ? "Not available" : said || "No whole week in yet"}</Line>;
}

function StoreCard({ store, day, round, analytics, summary, food, onOpen, onReport }) {
  const s = useStoreDay(store.id, day, api), { now, actions, failed, waiting, refresh } = s;
  useEffect(() => { if (round) refresh(); }, [round]); // eslint-disable-line react-hooks/exhaustive-deps
  const [night, nightLate] = now.night?.data ? nightText(now.night.data.flows) : [now.night ? "Couldn't read" : "Loading…", !!now.night];
  const bulk = (now.supply?.data?.requests || []).filter(r => r.store_id === s.store && r.status !== "cancelled").sort((a, b) => (b.status === "sent") - (a.status === "sent") || b.run_date.localeCompare(a.run_date))[0];   // one still to check in comes first
  const read = analytics.data?.stores?.find(x => x.store_id === canonicalStoreId(store.id)), money = summary.data?.stores?.find(x => x.id === store.id);
  const newButtons = useNewButtonsText(store.id, round);
  const head = waiting.length ? "Checking…" : actions.length ? `${actions.length} ${actions.length === 1 ? "thing needs" : "things need"} a manager` : failed.length ? "Not everything could be checked" : "Nothing needs a manager";
  return <section className={card} style={{ borderTop: `5px solid ${storeMark(store.id)}` }} aria-label={store.short} data-testid={`store-card-${store.id}`}>
    <h2 className={h2}>{store.short}</h2>
    <p role="status" className={`text-base font-semibold mb-3 ${actions.length || failed.length ? "text-jm-warn" : waiting.length ? "text-jm-ink-2" : "text-jm-ok"}`} data-testid={`store-head-${store.id}`}>{head}</p>
    {api.analyticsEnabled && <div className="mb-3"><p className="text-base text-jm-ink-2">Sales, last 7 days</p>
      {analytics.error || (analytics.data && !read) ? <p role="alert" className="text-base text-jm-warn">Couldn't read sales.</p> : !analytics.data ? <p>Loading…</p> : <SalesLine sales={read.sales} />}</div>}
    {newButtons && <Line label="New Toast buttons" warn>{newButtons}</Line>}
    <Line label="Last night's count" warn={nightLate}>{night}</Line>
    {s.tracks.map(t => { const p = now[`prep:${t}`], d = prepDone(p?.data), bad = p && s.problem(`prep:${t}`);
      return <Line key={t} label={`${partName(t)} prep today`} warn={!!bad}>{!p ? "Loading…" : bad ? "Couldn't read" : d ? `${d.done} of ${d.total} done` : t === "bulk" && p.data?.bulk_run?.run_day === false ? "No run today" : "No list yet"}</Line>; })}
    {s.maker && <Line label={`Bulk from ${storeName(s.maker)}`} warn={!!now.supply?.error || bulk?.status === "sent"}>{!now.supply ? "Loading…" : now.supply.error ? "Couldn't read" : !bulk ? "None this week"
      : `${{ requested: "Being made", sent: "Sent, not checked in", accepted: "Checked in" }[bulk.status] || bulk.status}, ${dayText(bulk.run_date)}`}</Line>}
    {read?.waste?.available && <Line label="Waste, last 7 days">{read.waste.entries} {Number(read.waste.entries) === 1 ? "record" : "records"}</Line>}
    {api.foodCostEnabled && <FoodCostLine food={food} store={store} />}
    <Line label="Food received, 30 days" warn={!!summary.error}>{summary.error ? "Couldn't read" : !summary.data ? "Loading…" : money?.spend30 == null ? "Not available" : fmtMoney(money.spend30)}</Line>
    {!!actions.length && <ul className="border-t border-jm-line pt-2 mt-1 text-base list-disc pl-5" data-testid={`store-actions-${store.id}`}>{actions.slice(0, 3).map(a => <li key={a.id}>{a.title}</li>)}{actions.length > 3 && <li>and {actions.length - 3} more</li>}</ul>}
    <button type="button" className={`${go} w-full mt-3`} onClick={() => onOpen(store.id)} data-testid={`open-location-${store.id}`}>Open {store.short}</button>
    {onReport && <button type="button" className={`${alt} w-full mt-2`} onClick={() => onReport(store.id)} data-testid={`open-report-${store.id}`} aria-label={`${store.short} daily report`}>Yesterday's report</button>}
  </section>;
}

export function OwnershipHome({ onOpenLocation, onOpenOrder, onOpenReport }) {
  const [round, setRound] = useState(0), [orders, setOrders] = useState({}), [summary, setSummary] = useState({}), [analytics, setAnalytics] = useState({}), [food, setFood] = useState({});
  const day = todayISO();
  useEffect(() => {
    let live = true;
    const read = (go, set, good) => { set({}); Promise.resolve().then(go).then(data => { if (!good(data)) throw new Error("The answer wasn't complete."); if (live) set({ data }); }).catch(e => live && set({ error: detail(e) })); };
    read(api.ownerOrders, setOrders, Array.isArray);
    read(api.ownerSummary, setSummary, d => Array.isArray(d?.stores) && (!api.nativePurchasesEnabled || d.inventoryBasis === "native_received_purchases_and_explicit_counts"));
    if (api.analyticsEnabled) read(api.analyticsSummary, setAnalytics, d => Array.isArray(d?.stores));
    if (api.foodCostEnabled) read(api.foodCostSummary, setFood, d => Array.isArray(d?.stores));
    return () => { live = false; };
  }, [round]);
  const waiting = orders.data || [];
  return <div className="space-y-4" data-testid="ownership-home">
    <div className="flex flex-wrap justify-between items-end gap-3"><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Ownership dashboard</h1>
      <button type="button" className={alt} onClick={() => setRound(n => n + 1)} data-testid="owner-refresh">Refresh</button></div>
    <section className={card} aria-label="Waiting for you"><h2 className={h2}>Waiting for you</h2>
      {orders.error ? <p role="alert" className="text-base text-jm-warn mt-2">Couldn't read the orders waiting for approval: {orders.error}</p>
        : !orders.data ? <p role="status">Loading…</p> : !waiting.length ? <p className="text-base mt-2">No orders are waiting for approval.</p>
          : waiting.map(po => <div key={po.id} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3" data-testid={`owner-po-${po.id}`}>
            <span className="text-base"><b className="block text-lg text-jm-ink-strong">{po.restaurantName}: {po.vendor} order</b>{po.lines?.length || 0} {po.lines?.length === 1 ? "line" : "lines"}, {po.total == null ? "a price is missing, so no total" : fmtMoney(po.total)}</span>
            <button type="button" className={go} onClick={() => onOpenOrder(po.restaurantId, po.id)}>Review order</button></div>)}</section>
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 items-start">
      {RESTAURANTS.map(store => <StoreCard key={store.id} store={store} day={day} round={round} analytics={analytics} summary={summary} food={food} onOpen={onOpenLocation} onReport={onOpenReport} />)}</div>
  </div>;
}
