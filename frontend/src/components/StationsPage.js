import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { canMovePeople, canSetStations } from "../lib/positions";
import { clock, short } from "../lib/prepList";
import { canonicalStoreId } from "../lib/purchaseContract";
import { errorText } from "../lib/useSave";
import { alt, box, card } from "./BulkPrepSheetNew";
import { SHORTAGE_REASONS } from "./ShortageReport";

// Stations (Jeff 2026-12-22, step 3 of the new screens): who is where, and what ran short. Tap a name, then where they
// go. The same records as the station board (StationBoard.js): every stint is kept with its start and end.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const dayText = iso => new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });

export function StationsPage({ rid, user }) {
  const day = todayISO(), store = canonicalStoreId(rid), moves = canMovePeople(user), edits = canSetStations(user);
  const [board, setBoard] = useState(null), [error, setError] = useState(""), [busy, setBusy] = useState(false), [epoch, setEpoch] = useState(0), [picked, setPicked] = useState(null), [said, setSaid] = useState(""), reads = useRef(0), live = useRef(true), panel = useRef(null);
  const right = b => { if (b?.store_id !== store || b.business_date !== day) throw new Error("That answer was for another store or day. Refresh."); return b; };
  useEffect(() => { if (picked) panel.current?.scrollIntoView?.({ block: "center" }); }, [picked]);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    // A move bumps reads, so a board that was still loading when it started can't cover the newer one.
    const n = ++reads.current;
    api.stationBoard(rid, day).then(b => { if (live.current && n === reads.current) setBoard(right(b)); }).catch(e => live.current && n === reads.current && setError(`Couldn't read the stations: ${errorText(e)}. Anything shown below may be out of date.`));
  }, [rid, day, epoch]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { setError(""); setSaid(""); setEpoch(n => n + 1); };
  // A move that landed without an answer shows on the board read next, and the server refuses the same move twice.
  async function change(send, text) {
    setBusy(true); setError(""); setSaid(""); reads.current += 1;
    try { const r = await send(); if (!live.current) return; if (r?.board) setBoard(right(r.board)); else setEpoch(n => n + 1); setPicked(null); setSaid(text); }
    catch (e) { if (live.current) { setError(e?.response ? errorText(e) : "No answer came back. Check whether it was saved before you try again."); setEpoch(n => n + 1); } }
    finally { if (live.current) setBusy(false); }
  }
  const move = (p, st, reason = "moved") => change(() => api.moveStation(rid, day, { staff_member_id: p.id, station_code: st?.code || null, reason }, crypto.randomUUID()), st ? `${p.name} is on ${st.name}.` : reason === "shift_end" ? `${p.name}'s shift is ended.` : `${p.name} is off station.`);
  // Still on from another day: that shift ends, and today's starts on the same station.
  const stay = (p, st) => change(async () => { await api.moveStation(rid, day, { staff_member_id: p.id, station_code: null, reason: "shift_end" }, crypto.randomUUID()); return api.moveStation(rid, day, { staff_member_id: p.id, station_code: st.code, reason: "moved" }, crypto.randomUUID()); }, `${p.name} is on ${st.name} today.`);
  const setDefault = (item, code) => change(() => api.setProductStation(rid, item.product_id, { station_code: code || null, note: "Set on the Stations page" }, crypto.randomUUID()), `${item.name}: saved.`);
  const head = <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Stations</h1><p className="text-base text-jm-ink-2">{dayText(day)}. Who is where, and what ran short.</p></div><button type="button" className={alt} disabled={busy} onClick={refresh}>Refresh</button></div>;
  if (!board) return <div className="space-y-4" data-testid="stations-page">{head}{error ? <p role="alert" className={bad}>{error}</p> : <p role="status">Loading the stations…</p>}</div>;
  const stations = board.stations.filter(s => s.active), on = Object.fromEntries(board.open.map(s => [s.staff_member_id, s])), off = board.roster.filter(m => m.active && !on[m.id]), closed = board.open.filter(s => !stations.some(x => x.code === s.station_code));
  const who = picked && board.roster.find(m => m.id === picked), at = who && on[who.id], loose = board.products.filter(p => !p.station_code).length;
  const person = (m, stint) => <button type="button" key={m.id} className={`${alt} w-full text-left ${picked === m.id ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} aria-pressed={picked === m.id} disabled={busy || !moves} onClick={() => { setPicked(picked === m.id ? null : m.id); setError(""); }}>
    <span className="block">{m.name}</span>{stint && <span className={`block text-base font-normal ${stint.business_date === day ? "text-jm-ink-2" : "text-jm-warn font-semibold"}`}>{stint.business_date === day ? `Since ${clock(stint.started_at)}` : `Still on from ${dayText(stint.business_date)}`}{m.active === false ? ", no longer on staff" : ""}</span>}</button>;
  const chosen = who && <section ref={panel} className={`${card} p-5 space-y-3 border-2 !border-jm-accent`} aria-label={`Move ${who.name}`} data-testid="move-panel"><h2 className={h2}>Where is {who.name}?</h2>
    {who.active !== false && <div className="grid gap-2 grid-cols-2 md:grid-cols-4">{stations.map(st => <button type="button" key={st.code} className={alt} disabled={busy || (at?.station_code === st.code && at.business_date === day)} onClick={() => at?.station_code === st.code ? stay(who, st) : move(who, st)}>{st.name}{at?.station_code === st.code && at.business_date !== day ? ", today too" : ""}</button>)}</div>}
    <div className="flex flex-wrap gap-2">{at && <><button type="button" className={alt} disabled={busy} onClick={() => move(who, null, "off_station")}>Off station</button><button type="button" className={alt} disabled={busy} onClick={() => move(who, null, "shift_end")}>End shift</button></>}<button type="button" className={alt} disabled={busy} onClick={() => setPicked(null)}>Close</button></div></section>;
  return <div className="space-y-4" data-testid="stations-page">{head}
    {error && <p role="alert" className={bad}>{error}</p>}{said && <p role="status" className="text-base font-semibold text-jm-ok">{said}</p>}
    {!!board.shortages?.length && <section className={card + " p-5"} aria-label="Ran short today"><h2 className={h2}>Ran short today</h2>{board.shortages.map(r => <div key={r.id} className="border-t border-jm-line mt-2 pt-2 text-base"><b className="block text-lg text-jm-ink-strong">{r.task_snapshot?.name || "An item"}{r.short_quantity ? `: ${short(r.short_quantity)} ${r.task_snapshot?.source_unit || ""} short` : ""}</b>
      {SHORTAGE_REASONS.find(x => x.id === r.reason)?.label || "Other"}{r.note ? `. ${r.note}` : ""} <span className="text-jm-ink-2">{r.staff_name}, {clock(r.reported_at)}</span></div>)}
      <p className="text-base text-jm-ink-2 mt-3">These are notes from cooks. They don't change a count or a list.</p></section>}
    {!moves && <p className="text-base text-jm-ink-2">A BOH shift leader or a kitchen manager moves people between stations.</p>}
    {chosen}
    <section className={card + " p-5"} aria-label="Who is where"><h2 className={h2}>Who is where</h2>{moves && <p className="text-base text-jm-ink-2">Tap a name to move them.</p>}
      {!stations.length && <p className="text-base mt-2">No stations are set up here yet.</p>}
      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3 mt-3">{stations.map(st => { const people = board.open.filter(s => s.station_code === st.code); return <div key={st.code} className="rounded-xl bg-jm-surface-2 p-3 space-y-2" data-testid={`station-${st.code}`}><b className="block text-lg text-jm-ink-strong">{st.name}</b>
        {people.map(s => person(board.roster.find(m => m.id === s.staff_member_id) || { id: s.staff_member_id, name: s.staff_name }, s))}{!people.length && <p className="text-base text-jm-ink-2">Nobody. Its work stays with the shift leader.</p>}</div>; })}
        {!!closed.length && <div className="rounded-xl bg-jm-surface-2 p-3 space-y-2"><b className="block text-lg text-jm-ink-strong">On a station that's switched off</b>{closed.map(s => person(board.roster.find(m => m.id === s.staff_member_id) || { id: s.staff_member_id, name: s.staff_name }, s))}</div>}</div>
      <h3 className="text-lg font-bold text-jm-ink-strong mt-5">Not on a station</h3>{off.length ? <div className="grid gap-2 grid-cols-2 md:grid-cols-4 mt-2">{off.map(m => person(m))}</div> : <p className="text-base">Everyone is on one.</p>}</section>
    <details className={card + " p-5"}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Which station makes each item{loose ? `: ${loose} not set` : ""}</summary><p className="text-base text-jm-ink-2">Work nobody is named on goes to whoever is on that station.{edits ? "" : " A kitchen manager changes these."}</p>
      {board.products.map(p => <label key={p.product_id} className="border-t border-jm-line mt-2 pt-2 flex flex-wrap justify-between items-center gap-3 text-base font-semibold text-jm-ink-strong">{p.name}<select aria-label={`Station that makes ${p.name}`} className={`${box} min-h-[52px] font-normal`} disabled={busy || !edits} value={p.station_code || ""} onChange={e => setDefault(p, e.target.value)}><option value="">Not set</option>{stations.map(st => <option key={st.code} value={st.code}>{st.name}</option>)}{p.station_code && !stations.some(s => s.code === p.station_code) && <option value={p.station_code}>Switched off</option>}</select></label>)}</details>
    {!!board.history.length && <details className={card + " p-5"}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Station time today</summary>{board.history.map(h => <p key={h.stint_id} className="border-t border-jm-line mt-2 pt-2 text-base"><b className="text-jm-ink-strong">{h.staff_name}</b>: {h.station_name}, {clock(h.started_at)} to {h.ended_at ? clock(h.ended_at) : "now"}</p>)}</details>}
  </div>;
}
