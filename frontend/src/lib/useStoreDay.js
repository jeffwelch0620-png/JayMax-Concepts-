import { useEffect, useState } from "react";
import { canonicalStoreId } from "./purchaseContract";
import { BULK_MADE_AT, prepTracks } from "./prepTracks";
import { needsAction, partFailed, partName } from "./needsAction";
import { previousDay } from "../components/NightCountStatus";

export const detail = e => { const d = e?.response?.data?.detail; return typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join("; ") : e?.message || "Request failed"; };
const weekBefore = iso => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 7); return d.toISOString().slice(0, 10); };

// One store's day, for its dashboard and for its card on the Ownership dashboard: last night's count, Bulk on its
// way and today's prep, and what in them needs a manager. A read that failed is named, never taken as all well.
export function useStoreDay(rid, day, readApi) {
  const [epoch, setEpoch] = useState(0), [view, setView] = useState({});
  const store = canonicalStoreId(rid), maker = BULK_MADE_AT[rid], tracks = prepTracks(rid).map(t => t.id), key = `${rid}|${day}|${epoch}`;
  useEffect(() => {
    let live = true;
    const put = (name, value) => live && setView(v => ({ ...(v.key === key ? v : { key }), [name]: value }));
    // Each read is checked to be this store's and this day's before it shows.
    const read = (name, go, mine) => Promise.resolve().then(go).then(data => { if (!mine(data)) throw new Error("That answer was for another store or day."); put(name, { data }); }).catch(e => put(name, { error: detail(e) }));
    setView({ key });
    read("night", () => readApi.nightCountStatus(rid, previousDay(day)), d => d?.store_id === store && Array.isArray(d.flows));
    if (maker) read("supply", () => readApi.bulkSupply(rid, weekBefore(day)), d => d?.store_id === store && Array.isArray(d.requests));
    tracks.forEach(t => read(`prep:${t}`, () => readApi.prepProgress(rid, day, t), d => d?.store_id === store && d.prep_date === day && d.track === t));
    return () => { live = false; };
  }, [key, readApi]); // eslint-disable-line react-hooks/exhaustive-deps

  const now = view.key === key ? view : {}, parts = { night: "last night's count", ...(maker ? { supply: "Bulk deliveries" } : {}), ...Object.fromEntries(tracks.map(t => [`prep:${t}`, `${partName(t)} prep`])) };
  const problem = k => now[k]?.error || (k.startsWith("prep:") ? partFailed(now[k]?.data) : null);
  const progress = Object.fromEntries(tracks.filter(t => now[`prep:${t}`]?.data).map(t => [t, now[`prep:${t}`].data]));
  return { store, maker, tracks, now, parts, problem, failed: Object.keys(parts).filter(problem), waiting: Object.keys(parts).filter(k => !now[k]),
    epoch, actions: needsAction({ night: now.night?.data, supply: now.supply?.data, progress }), refresh: () => setEpoch(n => n + 1) };
}
