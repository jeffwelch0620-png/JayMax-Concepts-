import { useEffect, useState } from "react";
import { canonicalStoreId } from "./purchaseContract";
import { BULK_MADE_AT, prepTracks } from "./prepTracks";
import { needsAction, partFailed, partName } from "./needsAction";
import { previousDay } from "../components/NightCountStatus";

export const detail = e => { const d = e?.response?.data?.detail; return typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join("; ") : e?.message || "Request failed"; };
const before = (iso, days) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0, 10); };

// One store's day, for its dashboard and for its card on the Ownership dashboard: last night's count, Bulk on its
// way and today's prep, and what in them needs a manager. A read that failed is named, never taken as all well.
// night: the count to read, the one from the night before unless the page asks for another. kitchen: also read the Bulk a
// store makes for another one, which only its own pages show. bulkSince: read Bulk from this date on, along with all that
// belongs to the day itself, however old its run (the Daily report); otherwise the week before the day.
export function useStoreDay(rid, day, readApi, { night = previousDay(day), kitchen = false, bulkSince = null } = {}) {
  const [epoch, setEpoch] = useState(0), [view, setView] = useState({});
  const store = canonicalStoreId(rid), maker = BULK_MADE_AT[rid], tracks = prepTracks(rid).map(t => t.id), supplies = !!maker || (kitchen && Object.values(BULK_MADE_AT).includes(rid)), key = `${rid}|${day}|${night}|${epoch}`;
  useEffect(() => {
    let live = true;
    const put = (name, value) => live && setView(v => ({ ...(v.key === key ? v : { key }), [name]: value }));
    // Each read is checked to be this store's and this day's before it shows.
    const read = (name, go, mine) => Promise.resolve().then(go).then(data => { if (!mine(data)) throw new Error("That answer was for another store or day."); put(name, { data }); }).catch(e => put(name, { error: detail(e) }));
    setView({ key });
    read("night", () => readApi.nightCountStatus(rid, night), d => d?.store_id === store && (night === previousDay(day) || d.night === night) && Array.isArray(d.flows));
    if (supplies) read("supply", () => bulkSince ? readApi.bulkSupply(rid, bulkSince, day) : readApi.bulkSupply(rid, before(day, 7)), d => d?.store_id === store && (!bulkSince || d.day === day) && Array.isArray(d.requests));
    tracks.forEach(t => read(`prep:${t}`, () => readApi.prepProgress(rid, day, t), d => d?.store_id === store && d.prep_date === day && d.track === t));
    return () => { live = false; };
  }, [key, readApi]); // eslint-disable-line react-hooks/exhaustive-deps

  const now = view.key === key ? view : {}, parts = { night: night === previousDay(day) ? "last night's count" : "the count", ...(supplies ? { supply: "Bulk deliveries" } : {}), ...Object.fromEntries(tracks.map(t => [`prep:${t}`, `${partName(t)} prep`])) };
  const problem = k => now[k]?.error || (k.startsWith("prep:") ? partFailed(now[k]?.data) : null);
  const progress = Object.fromEntries(tracks.filter(t => now[`prep:${t}`]?.data).map(t => [t, now[`prep:${t}`].data]));
  return { store, maker, tracks, now, parts, problem, failed: Object.keys(parts).filter(problem), waiting: Object.keys(parts).filter(k => !now[k]),
    epoch, actions: needsAction({ night: now.night?.data, supply: now.supply?.data, progress }), refresh: () => setEpoch(n => n + 1) };
}
