import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { canonicalStoreId } from "../lib/purchaseContract";
import { prepTrackLabel } from "../lib/prepTracks";
import { cardCls } from "./common";

// Last night's count (Jeff 2026-12-21), first on the Managers page: for the selected prep day, which prep flows were
// counted the night before, by whom and when (backend/night_count_status.py). Read only. A whole-store walkthrough
// covers every flow. A count is recorded as counted: there is no manager acceptance step for it.

export const previousDay = iso => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
const when = at => {
  const d = new Date(String(at || "").replace(" ", "T").replace(/(\.\d{3})\d+/, "$1"));
  return Number.isNaN(d.getTime()) ? String(at || "") : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};
const detail = e => typeof e?.response?.data?.detail === "string" ? e.response.data.detail : "Last night's count could not be read. Refresh.";

export function NightCountStatus({ rid, day, generation = 0, readApi = api }) {
  const enabled = typeof readApi.nightCountStatus === "function";
  const night = previousDay(day);
  const [view, setView] = useState(null);
  const key = JSON.stringify([rid, night, generation, enabled]);
  useEffect(() => {
    let active = true;
    if (!enabled) { setView(null); return; }
    setView({ key, state: "loading" });
    Promise.resolve().then(() => readApi.nightCountStatus(rid, night)).then(data => {
      if (data?.store_id !== canonicalStoreId(rid) || data.night !== night || !Array.isArray(data.flows)) throw new Error("mismatch");
      if (active) setView({ key, state: "ready", data });
    }).catch(e => { if (active) setView({ key, state: "error", message: e?.message === "mismatch" ? "Last night's count was not confirmed for this store and night. Refresh." : detail(e) }); });
    return () => { active = false; };
    // key holds the store, night, refresh generation and whether the read is available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, readApi]);
  // A late answer for an earlier selection is never shown: only the view for the current key is.
  const current = view?.key === key ? view : null;
  return <section className={`${cardCls} p-5`} aria-label="Last night's count" data-testid="night-count-status">
    <h2 className="font-bold">Last night's count · {night}</h2>
    <p className="text-sm text-slate-400">Read only. Each prep flow's latest count for the night before {day}. A whole-store walkthrough covers every flow. A count is recorded as counted: there is no manager acceptance step for it.</p>
    {!enabled ? <p role="status">Last night's count is not available here.</p>
      : !current || current.state === "loading" ? <p role="status">Loading last night's count…</p>
      : current.state === "error" ? <p role="alert">{current.message}</p>
      : <ul className="mt-2">{current.data.flows.map(f => <li key={f.track} className="border-t border-jm-line pt-2 mt-2" aria-label={`Count ${prepTrackLabel(f.track)}`}>
        <p><strong>{prepTrackLabel(f.track)}</strong> · {f.status === "submitted" && f.count
          ? `Submitted by ${f.count.counted_by} at ${when(f.count.performed_at)}` : "Not submitted"}</p>
        {f.status === "submitted" && f.count && <p className="text-sm">{[f.count.whole_store ? "Whole-store walkthrough" : "Flow count",
          `${f.count.lines} line${f.count.lines === 1 ? "" : "s"} counted`, f.count.corrected ? "corrected after it was saved" : null].filter(Boolean).join(" · ")}</p>}
        {f.items_in_scope != null && <p className="text-sm text-slate-400">{f.items_in_scope} item{f.items_in_scope === 1 ? "" : "s"} planned on this flow</p>}
      </li>)}</ul>}
  </section>;
}
