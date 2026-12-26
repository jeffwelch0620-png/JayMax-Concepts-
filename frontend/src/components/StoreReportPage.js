import React, { useState } from "react";
import * as api from "../lib/api";
import { RESTAURANTS } from "../lib/calc";
import { partName } from "../lib/needsAction";
import { bulkMoves, countRows, dayAt, heldMoves, missedItems, noRequest, nothingDone, openFlags, prepPart, storeToday, timeAt } from "../lib/storeReport";
import { useStoreDay } from "../lib/useStoreDay";
import { alt, card } from "./BulkPrepSheetNew";
import { previousDay } from "./NightCountStatus";
import { dayText } from "./OrderCycle";

// The Daily report (Jeff 2026-12-25: "some manager reports and manager screens ... just reading from data already there"):
// how one store's day went, for the General Manager and above. It opens on yesterday, the last day with a closing count.
// The Store dashboard says what to do now; this says what happened, item by item, and changes nothing. It makes the
// dashboard's own reads, so the server's store and login checks are the same ones (lib/storeReport.js puts them in words).
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", soft = "text-base text-jm-ink-2", warn = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", row = "border-t border-jm-line mt-3 pt-3", pad = `${card} p-5`;
const nextDay = iso => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
const n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`, short = iso => dayText(iso).replace(/^\w+, /, "");
// A time on the report's own day is a time; on another day it says which.
const when = (at, day) => { const on = dayAt(at); return !on ? "at a time that wasn't saved" : on === day ? timeAt(at) : `${short(on)}, ${timeAt(at)}`; };

function Tile({ label, value, good }) {
  return <div className={`${card} p-4`} data-testid="report-tile"><p className={soft}>{label}</p><p className={`font-display text-2xl font-bold ${good === false ? "text-jm-warn" : good ? "text-jm-ok" : "text-jm-ink-strong"}`}>{value}</p></div>;
}

// A list of items with the same few amounts under each: columns on a wide page, a line of words on a phone.
function Items({ rows, columns, label }) {
  return <div role="table" aria-label={label} className="mt-2">
    <div role="row" className="hidden sm:grid gap-3 text-base text-jm-ink-2 pt-2" style={{ gridTemplateColumns: `2fr repeat(${columns.length}, 1fr)` }}><span role="columnheader">Item</span>{columns.map(c => <span role="columnheader" key={c.name}>{c.name}</span>)}</div>
    {rows.map(r => <div role="row" key={r.id} data-testid="report-item" className="border-t border-jm-line py-2 text-base sm:grid gap-3" style={{ gridTemplateColumns: `2fr repeat(${columns.length}, 1fr)` }}>
      <span role="cell" className="block"><b className="text-lg text-jm-ink-strong">{r.name}</b>{r.note && <span className="block text-jm-ink-2">{r.note}</span>}</span>
      {columns.map(c => { const v = c.of(r); return <span role="cell" key={c.name} className="mr-4 sm:mr-0 inline-block sm:block"><span className="sm:hidden text-jm-ink-2">{c.name}: </span><span className={v?.warn ? "text-jm-warn font-semibold" : v?.good ? "text-jm-ok font-semibold" : "text-jm-ink-strong"}>{v?.text ?? v ?? "None"}</span></span>; })}</div>)}</div>;
}

function Count({ s, day, over, older, link }) {
  const problem = s.problem("night"), rows = s.now.night?.data ? countRows(s.now.night.data, over) : [];
  return <section className={pad} aria-label="Closing count" data-testid="report-count"><h2 className={h2}>Closing count</h2>
    {!s.now.night ? <p role="status">Loading…</p> : problem ? <p className={soft}>Couldn't be read.</p> : !rows.length ? <p className="text-base mt-2">{over ? "Nothing was planned for the count that night." : "Nothing is planned for the count here."}</p>
      : rows.map(r => <div key={r.track} className={`${row} flex justify-between gap-3 text-base`} data-testid={`report-count-${r.track}`}><span><b className="block text-lg text-jm-ink-strong">{r.name}</b>
        {r.saved ? `${r.by}, ${when(r.at, day)}. ${r.whole ? `${r.lines} counted in the whole store.` : `${r.lines}${!older && r.planned != null && r.planned >= r.lines ? ` of ${r.planned}` : ""} counted.`}${r.corrected && !r.later.length ? " Corrected after it was saved." : ""}` : over ? "Nobody saved this part." : "Not in yet."}
        {r.missed.map(m => <span key={m.id} className="block">{m.name} {m.why}.</span>)}{!!r.later.length && <span className="block">Counted the next morning: {r.later.join(", ")}.</span>}</span>
        <b className={r.saved && !r.missed.length ? "text-jm-ok" : !r.saved && !over ? "text-jm-ink-2" : "text-jm-warn"}>{!r.saved ? over ? "Not counted" : "Not in yet" : r.missed.length ? `${r.missed.length} missing` : "Counted"}</b></div>)}
    {link("stock", "See the latest numbers")}</section>;
}

const madeText = (met, wanted, unknown) => !unknown ? `${met} of ${wanted} made` : met ? `${met} of ${wanted} made, ${unknown} not confirmed` : "Not confirmed";
const STATE = { met: "good", look: "warn", waiting: "warn", loose: "warn", short: "warn", none: "warn", unknown: "warn" };
function Prep({ parts, s, over, older }) {
  return <section className={pad} aria-label="Prep made against need" data-testid="report-prep"><h2 className={h2}>Prep, made against need</h2>
    {parts.map(({ track, name, part }) => <div key={track} className={row} data-testid={`report-prep-${track}`}>
      <div className="flex justify-between gap-3"><h3 className="text-lg font-bold text-jm-ink-strong">{name}</h3>{part && !!part.wanted && <b className={part.met === part.wanted ? "text-jm-ok" : over || part.unknown.length ? "text-jm-warn" : "text-jm-ink-2"}>{madeText(part.met, part.wanted, part.unknown.length)}</b>}</div>
      {!part ? <p role={s.problem(`prep:${track}`) ? undefined : "status"} className={soft}>{s.problem(`prep:${track}`) ? "Couldn't be read." : "Loading…"}</p> : <>
        {part.why && <p className={soft}>{part.why}</p>}{part.unsure && <p className={soft}>{part.unsure}</p>}{part.held && <p className={soft}>This list {over ? "was never" : "isn't"} released to the kitchen.</p>}
        {!!part.rows.length && <Items label={`${name} prep`} rows={part.rows.map(r => ({ ...r, note: r.comments.join(" ") }))} columns={[{ name: "Needed", of: r => r.need || (r.state === "look" ? "Not worked out" : "None on record") }, { name: "Made", of: r => r.changed ? "Changed since" : r.state === "unknown" ? "Not confirmed" : r.made || "None saved" },
          { name: "Result", of: r => ({ text: r.words, [STATE[r.state] === "good" ? "good" : r.closed || !["none", "short"].includes(r.state) ? "warn" : "plain"]: true }) }]} />}
        {older && part.onRun && !part.blocked && <p className={`${soft} mt-1`}>Needs are worked out from today's pars and recipes, so they can differ from that day's sheet.</p>}
        {!!part.none && <p className={`${soft} mt-1`}>{n(part.none, "other item")} needed nothing.</p>}
        {!!part.loose.length && <div className="mt-2 text-base"><p className="font-bold text-jm-ink-strong">{part.wanted ? "Also made, with no need on record" : "Made, with no need on record"}</p>{part.loose.map(o => <p key={o.id} className="border-t border-jm-line py-1.5">{o.name}: {o.made || "amount not saved"}{o.comments.length ? `. ${o.comments.join(" ")}` : ""}</p>)}</div>}</>}</div>)}</section>;
}

const STATUS = { requested: "Not signed off", sent: "Sent, not checked in", accepted: "Checked in" };
function Bulk({ s, day, today, kitchen, why, link }) {
  const problem = s.problem("supply"), data = s.now.supply?.data, moves = data ? bulkMoves(data, s.store, day) : [], held = data ? heldMoves(data, day, today) : null;
  return <section className={pad} aria-label="Bulk sent and received" data-testid="report-bulk"><h2 className={h2}>{kitchen ? "Bulk sent to other stores" : "Bulk received"}</h2>
    {!s.now.supply ? <p role="status">Loading…</p> : problem ? <p className={soft}>Couldn't be read.</p> : <>
      {!moves.length && <p className="text-base mt-2">{kitchen ? "None was asked for or sent this day." : why || "None was due or came in this day."}</p>}
      {moves.map(m => <div key={m.id} className={row} data-testid="report-bulk-move"><div className="flex justify-between gap-3"><h3 className="text-lg font-bold text-jm-ink-strong">{m.side === "in" ? `From ${m.other}` : `To ${m.other}`}</h3><b className={m.status === "accepted" ? "text-jm-ok" : "text-jm-warn"}>{STATUS[m.status] || m.status}</b></div>
        <p className={soft}>{m.spot ? "A spot prep" : "The run"} for {dayText(m.run)}.{m.sentAt ? ` Signed off ${when(m.sentAt, day)}.` : ""}{m.gotAt ? ` Checked in ${when(m.gotAt, day)}.` : ""}{m.side === "out" ? ` This is ${m.other} stock, so it's in none of this store's numbers.` : ""}</p>
        <Items label={`Bulk ${m.side === "in" ? "from" : "to"} ${m.other}`} rows={m.lines.map(l => ({ ...l, note: [l.short && `Made ${l.short} short.`, l.lost && `${l.lost} sent and not received.`].filter(Boolean).join(" ") }))}
          columns={[{ name: "Asked for", of: l => l.asked || "Not asked for" }, { name: "Sent", of: l => l.sent ?? "Not signed off" }, { name: "Received", of: l => l.got ? { text: l.got, warn: !!l.lost, good: !l.lost } : "Not checked in" }, ...(m.side === "in" && m.lines.some(l => l.there) ? [{ name: `Kept at ${m.other}`, of: l => l.there || "None" }] : [])]} /></div>)}
      {!kitchen && !!held?.rows.length && <div className={row}><h3 className="text-lg font-bold text-jm-ink-strong">From what was still at the Bulk kitchen</h3>{held.rows.map(h => <p key={h.id} className="text-base">{h.name}: {h.amount} {h.out ? "thrown out" : "received"}.</p>)}</div>}
      {!kitchen && held && !held.known && <p className={`${soft} mt-2`}>Pickups from what the Bulk kitchen was holding only go back a week, so any from this day aren't shown.</p>}</>}
    {link("bulk", "Open Bulk")}</section>;
}

export function StoreReportPage({ rid, onOpen, pages = [] }) {
  const today = storeToday(), last = previousDay(today), [day, setDay] = useState(last), over = day < today, s = useStoreDay(rid, day, api, { night: day, kitchen: true, bulkSince: today });
  const { now, store, maker, tracks, failed, waiting } = s, kitchen = !maker && !!s.parts.supply, name = RESTAURANTS.find(r => r.id === rid)?.short || "Store";
  const progress = Object.fromEntries(tracks.filter(t => now[`prep:${t}`]?.data).map(t => [t, now[`prep:${t}`].data])), facts = { night: now.night?.data, supply: now.supply?.data, progress, store, day, today };
  // A store whose Bulk is made elsewhere preps none: its part of the run is under Bulk received, unless it made some itself.
  const parts = tracks.map(t => ({ track: t, name: partName(t), part: progress[t] ? prepPart(t, progress[t], over) : null })).filter(p => !(p.track === "bulk" && maker && (!p.part || (!p.part.rows.length && !p.part.loose.length))));
  const ready = !waiting.length, empty = ready && !failed.length && over && nothingDone(facts), flags = openFlags({ ...facts, over, recent: day >= last, quiet: empty });
  const counts = countRows(facts.night, over), saved = counts.filter(r => r.saved).length, missing = missedItems(counts), all = parts.filter(p => p.part), wanted = all.reduce((t, p) => t + p.part.wanted, 0), met = all.reduce((t, p) => t + p.part.met, 0), loose = all.reduce((t, p) => t + p.part.loose.length, 0), unknown = all.reduce((t, p) => t + p.part.unknown.length, 0), unsure = !!unknown || all.some(p => p.part.unsure);
  const moves = facts.supply ? bulkMoves(facts.supply, store, day) : [], open = moves.filter(m => m.status !== "accepted").length, bad = (...keys) => keys.some(k => k in s.parts && s.problem(k)), busy = (...keys) => keys.some(k => k in s.parts && !now[k]);
  // With no delivery on record, only the run itself says whether one was due.
  const bulkKeys = ["supply", ...(maker && !moves.length ? ["prep:bulk"] : [])];
  const prepKeys = parts.map(p => `prep:${p.track}`), link = (id, label) => pages.includes(id) && <button type="button" className={`${alt} mt-4`} onClick={() => onOpen(id)}>{label}</button>;
  const pick = d => d && d <= today && setDay(d);
  return <div className="space-y-4" data-testid="store-report">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">{name} daily report</h1><p className="text-lg text-jm-ink" data-testid="report-day">{dayText(day)}{over ? "" : ", so far"}</p></div>
      <div className="flex flex-wrap gap-2"><button type="button" className={alt} onClick={() => pick(previousDay(day))}>Day before</button><input type="date" aria-label="Day" max={today} className="min-h-[52px] rounded-xl border border-jm-line-strong bg-jm-field text-jm-ink-strong text-base px-3" value={day} onChange={e => pick(e.target.value)} />
        <button type="button" className={alt} disabled={day >= today} onClick={() => pick(nextDay(day))}>Day after</button><button type="button" className={alt} onClick={s.refresh}>Refresh</button></div></div>
    {failed.map(k => <p key={k} role="alert" className={warn}>Couldn't read {s.parts[k]}: {s.problem(k)}</p>)}
    {empty && <p role="status" className={warn} data-testid="report-empty">No count, prep or Bulk work is saved for this day. If {name} was closed, that's right. If it was open, nobody saved any.</p>}
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <Tile label="Closing count" value={busy("night") ? "Loading…" : bad("night") ? "Not read" : !counts.length ? "None planned" : !saved ? over ? "Not counted" : "Not in yet" : saved < counts.length ? `${saved} of ${counts.length} parts` : missing ? `${n(missing, "item")} missed` : "All counted"} good={busy("night") || (!over && !saved && !bad("night")) || (!bad("night") && !counts.length) ? undefined : !bad("night") && saved === counts.length && !missing} />
      <Tile label="Prep made" value={busy(...prepKeys) ? "Loading…" : bad(...prepKeys) ? "Not all read" : wanted ? unsure ? met ? `${met} of ${wanted}, not all confirmed` : "Not confirmed" : `${met} of ${wanted}` : loose ? n(loose, "item") : "None on record"} good={busy(...prepKeys) || (!wanted && !bad(...prepKeys)) || (!over && !unsure && met < wanted) ? undefined : !bad(...prepKeys) && !unsure && met === wanted} />
      {s.parts.supply && <Tile label={kitchen ? "Bulk sent out" : "Bulk received"} value={busy(...bulkKeys) ? "Loading…" : bad(...bulkKeys) ? "Not read" : !moves.length ? "None this day" : open ? kitchen && moves.every(m => m.sentAt) ? moves.some(m => m.moved) ? "Sent" : "None sent" : `${n(open, "delivery", "deliveries")} open` : "Checked in"} good={busy(...bulkKeys) || (!moves.length && !bad(...bulkKeys)) ? undefined : !bad(...bulkKeys) && (!open || (kitchen && moves.every(m => m.sentAt) && moves.some(m => m.moved)))} />}
      <Tile label="Worth a look" value={!ready ? "Checking…" : failed.length ? `${flags.length}, not all read` : flags.length ? n(flags.length, "thing") : empty ? "See above" : "Nothing"} good={!ready ? undefined : !flags.length && !failed.length && !empty} /></div>
    <section className={pad} aria-label="Worth a look" data-testid="report-flags"><h2 className={h2}>Worth a look</h2>
      {flags.map(f => <div key={f.id} className={row} data-testid="report-flag"><b className="block text-lg text-jm-ink-strong">{f.title}</b><span className="text-base">{f.detail}</span></div>)}
      {!flags.length && <p className="text-base mt-2">{!ready ? "Checking…" : failed.length ? "Nothing in what could be read. Refresh to check the rest." : empty ? "Nothing to check, because nothing is saved." : over ? "Nothing stands out in what was recorded." : "Nothing yet."}</p>}
      {link("managerOverview", "Open the store dashboard")}</section>
    <Count s={s} day={day} over={over} older={day < last} link={link} />
    {!!parts.length && <Prep parts={parts} s={s} over={over} older={day < last} />}
    {s.parts.supply && <Bulk s={s} day={day} today={today} kitchen={kitchen} why={!maker ? null : s.problem("prep:bulk") ? "Couldn't tell whether any was asked for, because Bulk prep couldn't be read." : !now["prep:bulk"] ? "Loading…" : noRequest(facts, over)} link={link} />}
    {(pages.includes("foodCost") || pages.includes("analytics")) && <section className={pad} aria-label="Other reports"><h2 className={h2}>Other reports</h2><p className={soft}>Food cost and sales have their own pages.</p><div className="flex flex-wrap gap-2">{link("foodCost", "Weekly food cost")}{link("analytics", "Sales and prep")}</div></section>}
  </div>;
}
