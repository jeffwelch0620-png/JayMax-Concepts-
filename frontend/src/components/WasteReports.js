import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { cardCls, inpCls, btnAcc, btnGhost, EmptyState, Field, SectionLabel } from "./common";

// Waste reports (Jeff 2026-12-21): entries the Staff Companion sent, exactly as typed, waiting for a manager.
// Matching one to an Inventory item and a measured amount records waste through the same preview and save as
// the waste journal; closing one records nothing. backend/waste_intake.py checks every rule again.
const CLOSE = [["duplicate", "Logged twice"], ["already_recorded", "Already recorded in Inventory"], ["not_waste", "Not waste"], ["not_enough_detail", "Not enough detail to measure"]];
const CATEGORY = [["storage_spoilage", "Storage / spoilage"], ["service_discard", "Service discard"], ["other", "Other explained disposal"]];
const label = (list, value) => list.find(([v]) => v === value)?.[1] || value;
const plain = v => v === null || v === undefined || v === "" ? "" : Number(v).toLocaleString(undefined, { maximumFractionDigits: 6 });
const problem = (e, fallback) => {
  const d = e?.response?.data?.detail;
  return typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join("; ") : fallback;
};
// The store's own clock: the server sends the logged time already in the store's zone.
const clock = r => r.logged_at_local.slice(11, 16);
const when = r => `${r.business_date} ${new Date(`2000-01-01T${clock(r)}`).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
const made = x => x.performed_at ? new Date(String(x.performed_at).replace(" ", "T")).toLocaleDateString() : "";
const typed = r => [r.item, r.amount && `${plain(r.amount)}${r.unit ? ` ${r.unit}` : ""}`, r.reason, r.note].filter(Boolean).join(" · ");

// A time on the store's clock as an instant, with that moment's own offset (it changes on daylight-saving days).
export function storeInstant(day, time, zone) {
  const wall = new Date(`${day}T${time}:00Z`).getTime();
  const format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const offset = at => { const p = Object.fromEntries(format.formatToParts(at).map(x => [x.type, Number(x.value)])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - at; };
  return new Date(wall - offset(wall - offset(wall))).toISOString();
}

function Entry({ report: r, children }) {
  return (
    <article className={`${cardCls} p-4 mb-3`} data-testid={`waste-report-${r.id}`}>
      <p className="text-xs text-slate-500">{when(r)} · logged by {r.logged_by}</p>
      <p className="text-sm font-semibold text-slate-200 whitespace-pre-wrap break-words">{typed(r) || (r.photo_ref ? "Photo only" : "No details sent yet")}</p>
      {r.photo_ref && (r.photo_url
        ? <a className="text-sm underline text-slate-300" href={r.photo_url} target="_blank" rel="noopener noreferrer">Open photo in the Companion</a>
        : <p className="text-xs text-slate-500 break-all">Photo reference: {r.photo_ref}</p>)}
      {r.record_voided && <p className="text-xs text-jm-warn mt-1">It was recorded before, and that record was voided.</p>}
      {r.details_after_review && r.decision !== "reopened" && <p className="text-xs text-jm-warn mt-1">{r.state === "waiting" && r.decision === "closed"
        ? "It was closed for too little detail. The Companion has since sent more." : "The Companion sent more detail after this was reviewed."}</p>}
      {children}
    </article>
  );
}

function Match({ rid, report, onDone, onStale, onCancel }) {
  const [setup, setSetup] = useState(null);
  const [form, setForm] = useState({ kind: "raw", raw: "", product: "", profile: "", lot: "", quantity: "", category: "", time: clock(report), separate: false, note: "" });
  const [review, setReview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const attempt = useRef(null), alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    api.nativePrepObservationSetup(rid).then(d => alive.current && setSetup(d)).catch(e => alive.current && setError(problem(e, "Inventory items could not be loaded")));
    return () => { alive.current = false; };
  }, [rid]);
  const set = patch => { setForm(f => ({ ...f, ...patch })); setReview(null); setError(""); };
  if (!setup) return error ? <p role="alert" className="text-sm text-jm-bad mt-2">{error}</p> : <p className="text-sm text-slate-500 mt-2">Loading Inventory items…</p>;
  const raw = setup.rawItems.find(x => x.code === form.raw), product = setup.products.find(p => p.id === form.product);
  const profiles = setup.profiles.filter(u => u.product_version_id === form.product), profile = profiles.find(u => u.id === form.profile);
  const lots = setup.lots.filter(x => x.product_id === product?.product_id);
  const unit = form.kind === "raw" ? raw?.base_unit : profile?.source_unit;
  const body = () => ({
    source_kind: form.kind, raw_item_code: form.kind === "raw" ? form.raw : null, product_version_id: form.kind === "raw" ? null : form.product,
    profile_id: form.kind === "raw" ? null : form.profile, source_batch_id: form.kind === "raw" ? null : form.lot,
    quantity: form.quantity.trim(), source_unit: unit, factor: form.kind === "raw" ? "1" : profile.base_units_per_source_unit,
    measurement_basis: "measured", already_included_in_batch: false, category: form.category,
    // Unless the reviewer corrects the time, the moment it was logged is kept to the second.
    performed_at: form.time === clock(report) ? report.logged_at_local : storeInstant(report.business_date, form.time, report.timezone_name),
    business_date: report.business_date, timezone_name: setup.policy?.timezone_name || report.timezone_name, calendar_date_confirmed: true, note: form.note.trim(),
  });
  const preview = () => {
    if (!unit || (form.kind === "prepared" && !form.lot)) { setError("Choose the item, its unit and, for prepared food, the batch it came from."); return; }
    if (!(Number(form.quantity) > 0) || !form.category || !form.time || !form.note.trim()) { setError("Enter the measured amount, the kind of waste, the time and how you know the amount."); return; }
    if (!form.separate) { setError("Confirm this waste is not already counted in a prep batch's trim or loss."); return; }
    const payload = body();
    setBusy(true); setError("");
    api.previewNativePrepObservation(rid, "waste", payload)
      .then(r => { if (alive.current) { setReview({ ...r, payload }); attempt.current = null; } })
      .catch(e => alive.current && setError(problem(e, "The match could not be checked. Try again.")))
      .finally(() => alive.current && setBusy(false));
  };
  const save = () => {
    // A retry after a lost reply sends the same request with the same key, so it saves once.
    if (!attempt.current) attempt.current = { key: crypto.randomUUID(), body: { body: review.payload, expected_review_hash: review.reviewHash, reviewed: true, expected_revision: report.revision, expected_details: report.details } };
    setBusy(true); setError("");
    api.recordWasteReport(rid, report.id, attempt.current.body, attempt.current.key)
      .then(() => alive.current && onDone("Recorded as waste in Inventory."))
      .catch(e => {
        if (!alive.current) return;
        setError(problem(e, "No answer from the server. Save again; it will not be recorded twice."));
        if ([409, 422].includes(e?.response?.status)) { attempt.current = null; setReview(null); if (e.response.status === 409) onStale(problem(e)); }
      })
      .finally(() => alive.current && setBusy(false));
  };
  const locked = busy || !!attempt.current;
  return (
    <div className="mt-3 pt-3 border-t border-jm-line space-y-3" data-testid="waste-match">
      <fieldset disabled={locked} className="grid gap-3 sm:grid-cols-2">
        <Field label="What was thrown out"><select className={inpCls} value={form.kind} data-testid="match-kind" onChange={e => set({ kind: e.target.value, raw: "", product: "", profile: "", lot: "" })}>
          <option value="raw">Purchased item</option><option value="prepared">Prepared food</option></select></Field>
        {form.kind === "raw"
          ? <Field label="Item"><select className={inpCls} value={form.raw} data-testid="match-raw" onChange={e => set({ raw: e.target.value })}><option value="">Choose…</option>
              {setup.rawItems.map(x => <option key={x.code} value={x.code} disabled={!x.base_unit}>{x.name}{x.base_unit ? "" : " (unit not verified yet)"}</option>)}</select></Field>
          : <>
            <Field label="Item"><select className={inpCls} value={form.product} data-testid="match-product" onChange={e => set({ product: e.target.value, profile: "", lot: "" })}><option value="">Choose…</option>
              {setup.products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            <Field label="Measured in"><select className={inpCls} value={form.profile} data-testid="match-profile" onChange={e => set({ profile: e.target.value })}><option value="">Choose…</option>
              {profiles.map(u => <option key={u.id} value={u.id}>{u.source_unit}</option>)}</select></Field>
            <Field label="From batch"><select className={inpCls} value={form.lot} data-testid="match-lot" onChange={e => set({ lot: e.target.value })}><option value="">Choose…</option>
              {lots.map(x => <option key={x.id} value={x.id}>{x.sourceKind === "opening" ? "Opening count" : "Batch"} {made(x)} · {plain(x.remainingRecordedQuantity)} {x.base_unit} left</option>)}</select></Field>
          </>}
        <Field label={`Measured amount${unit ? ` (${unit})` : ""}`}><input className={inpCls} inputMode="decimal" value={form.quantity} data-testid="match-quantity" onChange={e => set({ quantity: e.target.value })} /></Field>
        <Field label="Kind of waste"><select className={inpCls} value={form.category} data-testid="match-category" onChange={e => set({ category: e.target.value })}><option value="">Choose…</option>
          {CATEGORY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label={`Time on ${report.business_date}`}><input type="time" className={inpCls} value={form.time} data-testid="match-time" onChange={e => set({ time: e.target.value })} /></Field>
        <Field label="How you know the amount"><input className={inpCls} maxLength={2000} value={form.note} data-testid="match-note" placeholder="e.g. weighed, or 1 full pan" onChange={e => set({ note: e.target.value })} /></Field>
        <label className="flex items-center gap-2 text-sm text-slate-300 sm:col-span-2"><input type="checkbox" checked={form.separate} data-testid="match-separate" onChange={e => set({ separate: e.target.checked })} />
          This is not already counted in a prep batch's trim or loss</label>
      </fieldset>
      {error && <p role="alert" className="text-sm text-jm-bad">{error}</p>}
      {review && <p className="text-sm text-slate-200" data-testid="match-review">This records {plain(review.review.baseQuantity)} {review.review.base_unit} of {(raw || product)?.name} as waste on {review.review.business_date}.
        {form.kind === "prepared" ? " It comes off that batch." : ""} Food cost does not change.</p>}
      <div className="flex gap-2 flex-wrap">
        {review ? <button className={btnAcc} disabled={busy} onClick={save} data-testid="match-save">{busy ? "Saving…" : attempt.current ? "Save again" : "Record this waste"}</button>
          : <button className={btnAcc} disabled={busy} onClick={preview} data-testid="match-preview">{busy ? "Checking…" : "Check the match"}</button>}
        <button className={btnGhost} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function Decide({ rid, report, reopen, onDone, onStale, onCancel }) {
  const [reason, setReason] = useState(""), [note, setNote] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const attempt = useRef(null), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const body = { decision: reopen ? "reopened" : "closed", close_reason: reopen ? null : reason, note: note.trim(), expected_revision: report.revision, expected_details: report.details };
  const save = () => {
    if (!body.note || (!reopen && !reason)) { setError(reopen ? "Say why it is being reopened." : "Choose a reason and add a short note."); return; }
    const signature = JSON.stringify(body);
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() };
    setBusy(true); setError("");
    api.decideWasteReport(rid, report.id, body, attempt.current.key)
      .then(() => alive.current && onDone(reopen ? "Back on the waiting list." : "Closed. Nothing was recorded in Inventory."))
      .catch(e => { if (alive.current) { setError(problem(e, "No answer from the server. Try again.")); if (e?.response?.status === 409) onStale(problem(e)); } })
      .finally(() => alive.current && setBusy(false));
  };
  return (
    <div className="mt-3 pt-3 border-t border-jm-line space-y-3" data-testid="waste-decide">
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        {!reopen && <Field label="Reason"><select className={inpCls} value={reason} data-testid="close-reason" onChange={e => setReason(e.target.value)}><option value="">Choose…</option>
          {CLOSE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>}
        <Field label="Note"><input className={inpCls} maxLength={2000} value={note} data-testid="decide-note" onChange={e => setNote(e.target.value)} /></Field>
      </fieldset>
      {error && <p role="alert" className="text-sm text-jm-bad">{error}</p>}
      <div className="flex gap-2">
        <button className={btnAcc} disabled={busy} onClick={save} data-testid="decide-save">{busy ? "Saving…" : reopen ? "Reopen" : "Close without recording"}</button>
        <button className={btnGhost} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function outcome(r) {
  if (r.state === "recorded") return `Recorded: ${plain(r.recorded?.quantity)} ${r.recorded?.unit || ""} of ${r.recorded?.name || "an item"} · ${label(CATEGORY, r.recorded?.category)}`;
  if (r.state === "closed") return `Closed without recording: ${label(CLOSE, r.close_reason)} · ${r.review_note}`;
  return "Waiting for review";
}

export function WasteReports({ rid }) {
  const [view, setView] = useState("waiting"), [day, setDay] = useState(todayISO());
  const [data, setData] = useState(null), [error, setError] = useState(""), [message, setMessage] = useState("");
  const [open, setOpen] = useState(null);   // { id, action }
  const latest = useRef(0);
  const load = () => {
    const mine = ++latest.current;   // a slow earlier reply never replaces a newer list
    return api.wasteReports(rid, view === "day" ? day : undefined)
      .then(d => { if (mine === latest.current) { setData(d); setError(""); } })
      .catch(e => { if (mine === latest.current) setError(problem(e, "Waste reports could not be loaded")); });
  };
  useEffect(() => {
    latest.current++;   // a reply still on its way for the earlier view is dropped, even when no date is picked
    setData(null); setOpen(null); setError("");
    if (view === "waiting" || day) load();
  }, [rid, view, day]); // eslint-disable-line react-hooks/exhaustive-deps
  const done = text => { setOpen(null); setMessage(text); load(); };
  // Someone else may have reviewed it: say why, then show the list as it is now.
  const stale = text => { setMessage(text); load(); };
  const show = (id, action) => { setMessage(""); setOpen({ id, action }); };
  return (
    <section aria-label="Waste reports" data-testid="waste-reports">
      <SectionLabel>Waste reports from the Companion</SectionLabel>
      <p className="text-xs text-slate-500 mb-3">Each entry is shown as staff typed it. Nothing changes in Inventory until you match it to an item and a measured amount.</p>
      <div className="flex gap-2 mb-4 flex-wrap items-center">
        <button className={view === "waiting" ? btnAcc : btnGhost} aria-pressed={view === "waiting"} onClick={() => { setMessage(""); setView("waiting"); }} data-testid="waste-view-waiting">Waiting{data ? ` (${data.waiting})` : ""}</button>
        <button className={view === "day" ? btnAcc : btnGhost} aria-pressed={view === "day"} onClick={() => { setMessage(""); setView("day"); }} data-testid="waste-view-day">Daily waste log</button>
        {view === "day" && <input type="date" aria-label="Waste log date" className={inpCls} value={day} onChange={e => { setMessage(""); setDay(e.target.value); }} />}
        <button className={btnGhost} onClick={load}>Refresh</button>
      </div>
      {error && <p role="alert" className="text-sm text-jm-bad mb-3">{error}</p>}
      {message && <p role="status" className="text-sm text-jm-ok mb-3">{message}</p>}
      {data && data.reports.length === 0 && <EmptyState good={view === "waiting"} text={view === "waiting" ? "No waste reports are waiting." : "No waste was logged in the Companion that day."} />}
      {data && data.reports.map(r => {
        const action = open?.id === r.id ? open.action : null;
        const props = { rid, report: r, onDone: done, onStale: stale, onCancel: () => setOpen(null) };
        return (
          <Entry key={r.id} report={r}>
            {view === "day" && <p className="text-sm text-slate-400 mt-1" data-testid="waste-outcome">{outcome(r)}</p>}
            {!action && r.state === "waiting" && <div className="flex gap-2 mt-3 flex-wrap">
              <button className={btnAcc} onClick={() => show(r.id, "match")} data-testid={`waste-match-${r.id}`}>Match and record</button>
              <button className={btnGhost} onClick={() => show(r.id, "close")} data-testid={`waste-close-${r.id}`}>Close without recording</button>
            </div>}
            {!action && r.state === "closed" && <button className={`${btnGhost} mt-3`} onClick={() => show(r.id, "reopen")} data-testid={`waste-reopen-${r.id}`}>Reopen</button>}
            {/* A changed report (someone else reviewed it, or details were added) starts its form again from the new version. */}
            {action === "match" && r.state === "waiting" && <Match key={`${r.revision}:${r.details}`} {...props} />}
            {action === "close" && r.state === "waiting" && <Decide key={`${r.revision}:${r.details}`} {...props} />}
            {action === "reopen" && r.state === "closed" && <Decide key={`${r.revision}:${r.details}`} reopen {...props} />}
          </Entry>
        );
      })}
      {view === "waiting" && data && data.waiting > data.reports.length && <p className="text-xs text-slate-500">Showing the oldest {data.reports.length}. The rest follow as these are reviewed.</p>}
    </section>
  );
}
