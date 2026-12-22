import React, { useEffect, useMemo, useState } from "react";
import * as api from "../lib/api";
import { prepTrackLabel } from "../lib/prepTracks";
import { missedSetup } from "../lib/nightCount";
import { NightCountPart } from "./NightCount";

// Count, the next morning, an item last night's closer couldn't count (Jeff 2026-12-22: without a whole new
// count). It is the night count's own screen with only the missed items on it. The server adds their numbers
// to last night's count and leaves every other number, the time and the closer as they were.

const card = "bg-jm-surface border border-jm-line rounded-2xl p-5";
const alt = "min-h-[52px] rounded-xl px-4 text-base font-semibold bg-jm-surface text-jm-ink-strong border-2 border-jm-line-strong";
const detail = e => { const d = e?.response?.data?.detail; return typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join("; ") : e?.message || "Request failed"; };

export function CountMissed({ rid, eventId, maker, onClose, now }) {
  const [setup, setSetup] = useState(null), [error, setError] = useState(""), [saved, setSaved] = useState(false), [sent, setSent] = useState(false);
  const by = api.currentSession?.()?.user?.name || "the signed-in manager";
  useEffect(() => {
    let live = true; setSetup(null); setError("");
    Promise.resolve().then(() => api.nativePrepObservationSetup(rid)).then(d => live && setSetup(d)).catch(e => live && setError(detail(e)));
    return () => { live = false; };
  }, [rid, eventId]);
  const event = setup?.events?.find(e => e.id === eventId), view = useMemo(() => setup && event ? missedSetup(setup, event) : null, [setup, event]);
  const flow = event?.review_snapshot?.body?.track || null;
  const problem = error || (setup && !event ? "Someone changed last night's count since this page was read. Go back and refresh." : setup && !setup.zoneLayout ? "The count zones aren't set up yet."
    : view && !view.products.length ? "Nothing is left to count on last night's count." : "");
  return <div className="space-y-4" data-testid="count-missed">
    <div className={`${card} flex flex-wrap justify-between items-center gap-3`}><div><h2 className="font-display text-2xl font-bold text-jm-ink-strong">Count what was missed</h2>
        <p className="text-base">{flow ? `${prepTrackLabel(flow).replace(/ Prep$/, "")}. ` : ""}Count what is there now. It goes on last night's count, and nothing else on it changes.</p></div>
      <button type="button" className={alt} onClick={() => onClose(saved)}>Go back</button></div>
    {problem ? <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3">{problem}</p> : !view ? <p role="status">Loading what was missed…</p>
      : <NightCountPart key={eventId} rid={rid} setup={view} flow={flow} by={by} scope={null} active later now={now} nextLabel="Done" onNext={() => onClose(true)}
        onPreview={async b => { const p = await api.previewMissedCount(rid, eventId, missedBody(b)); setSent(p.requestAlreadySent === true); return p; }}
        onSave={async (b, k) => { const r = await api.saveMissedCount(rid, eventId, { missed: missedBody(b.body), expected_review_hash: b.expected_review_hash, reviewed: true }, k); if (r?.event?.id) setSaved(true); return r; }} />}
    {saved && (sent && maker ? <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3">The Bulk count already went to {maker} without this. Under Prep, Bulk, cancel that request and send it again. If {maker} already made it, tell them what you still need.</p>
      : flow !== "bulk" && <p role="status" className="rounded-xl bg-jm-accent-soft text-jm-ink-strong p-3">A prep list already made for today doesn't change by itself. Open Prep to redo it with this number.</p>)}
  </div>;
}

const missedBody = b => ({ counted_at: b.performed_at, lines: b.lines, note: b.note });
