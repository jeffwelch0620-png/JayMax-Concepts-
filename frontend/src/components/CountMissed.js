import React, { useEffect, useMemo, useState } from "react";
import * as api from "../lib/api";
import { partName } from "../lib/needsAction";
import { NightCountWalk } from "./NightCount";

// Count, the next morning, an item last night's closer couldn't count (Jeff 2026-12-22: without a whole new
// count). It is the night count's own screen with only the missed items on it. The server adds their numbers
// to last night's count and leaves everything else on it as it was (backend/prep_missed_counts.py).

const card = "bg-jm-surface border border-jm-line rounded-2xl p-5";
const alt = "min-h-[52px] rounded-xl px-4 text-base font-semibold bg-jm-surface text-jm-ink-strong border-2 border-jm-line-strong";
const warn = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3";
const detail = e => { const d = e?.response?.data?.detail; return typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join("; ") : e?.message || "Request failed"; };
const missedBody = b => ({ counted_at: b.performed_at, lines: b.lines, note: b.note, ...(b.answers ? { answers: b.answers } : {}) });

export function CountMissed({ rid, eventId, maker, onClose, now }) {
  const [data, setData] = useState(null), [error, setError] = useState(""), [saved, setSaved] = useState(false), [bulk, setBulk] = useState(null);
  const by = api.currentSession?.()?.user?.name || "the signed-in manager";
  useEffect(() => {
    let live = true; setData(null); setError("");
    Promise.resolve().then(() => api.missedCount(rid, eventId)).then(d => { if (d?.event_id !== eventId) throw new Error("That answer was for another count. Go back and refresh."); if (live) setData(d); }).catch(e => live && setError(detail(e)));
    return () => { live = false; };
  }, [rid, eventId]);
  const flows = useMemo(() => [data?.track || null], [data]);
  const problem = error || (data && data.products.length && !data.zoneLayout ? "The count zones aren't set up yet." : data && !data.products.length ? "Nothing that was missed can be added to last night's count." : "");
  return <div className="space-y-4" data-testid="count-missed">
    <div className={`${card} flex flex-wrap justify-between items-center gap-3`}><div><h2 className="font-display text-2xl font-bold text-jm-ink-strong">Count what was missed</h2>
        <p className="text-base">{data?.track ? `${partName(data.track)}. ` : ""}Count what is there now. It goes on last night's count, and nothing else on it changes.</p></div>
      <button type="button" className={alt} onClick={() => onClose(saved)}>Go back</button></div>
    {!saved && (data?.items || []).filter(i => i.blocked).map(i => <p key={i.product_id} role="status" className={warn}>{i.name}: {i.blocked}. {i.check_in_first ? "Check it in first, then open this again." : "Count it tonight."}</p>)}
    {!saved && (data?.items || []).filter(i => i.note && !i.blocked).map(i => <p key={i.product_id} role="status" className={warn}>{i.name}: {i.note}</p>)}
    {problem ? <p role="alert" className={warn}>{problem}</p> : !data ? <p role="status">Loading what was missed…</p>
      : <NightCountWalk key={eventId} rid={rid} setup={data} flows={flows} by={by} scope={null} later now={now} nextLabel="Done" onNext={() => onClose(true)}
        onPreview={async b => { const p = await api.previewMissedCount(rid, eventId, missedBody(b)); setBulk(p.bulkRequest || null); return p; }}
        onSave={async (b, k) => { const r = await api.saveMissedCount(rid, eventId, { missed: missedBody(b.body), expected_review_hash: b.expected_review_hash, reviewed: true }, k); if (r?.event?.id) setSaved(true); return r; }} />}
    {saved && bulk && <p role="alert" className={warn}>The Bulk count already went to {maker || "the Bulk kitchen"} without this. If you need some made, send a spot request for it: Prep, Bulk, Spot request.</p>}
    {saved && data.track !== "bulk" && <p role="status" className="rounded-xl bg-jm-accent-soft text-jm-ink-strong p-3">A prep list already made for today doesn't change by itself. Open Prep to redo it with this number.</p>}
  </div>;
}
