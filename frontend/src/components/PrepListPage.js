import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { todayISO } from "../lib/calc";
import { canonicalStoreId } from "../lib/purchaseContract";
import { useRetainedDraft } from "../lib/saveIntegrity";
import { staffPrepTracks } from "../lib/prepTracks";
import { partName } from "../lib/needsAction";
import { canChangePar } from "../lib/positions";
import { CHANGE_REASONS, activePlans, asDate, batchAmount, clock, groupTasks, heldPlans, isAmount, madeBatch, needsGroup, preparedLines, releasedRows, requestOf, sameInputs, short, startInputs, taskAmount, taskMath, taskProblem, waitingReport, withWork } from "../lib/prepList";
import { errorText, useSave } from "../lib/useSave";
import { Stepper, alt, box, card, go } from "./BulkPrepSheetNew";
import { validProductionState } from "./StaffPrepProduction";

// Today's list (Jeff 2026-12-22): one page to make the prep list, release it to the kitchen, give items to people and
// record what was made. The amounts are the server's (backend/prep_day_tasks.py, prep_execution.py): the page asks for
// them, shows them, and saves exactly the list on screen, or is refused when anything behind it changed.
const h2 = "font-display text-2xl font-bold text-jm-ink-strong";
const note = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const row = "border-t border-jm-line py-3 flex flex-wrap justify-between items-center gap-3";
const pick = on => `${alt} ${on ? "!bg-jm-accent !text-jm-on-accent" : ""}`;
const me = () => { const u = api.currentSession?.()?.user; return u?.name || "the signed-in manager"; };
// What cooks sent in for this list that no manager has decided on yet.
async function cookReports(rid, day, track) {
  if (!api.staffPrepProductionEnabled) return [];
  const s = await api.staffProductionReviewSetup(rid, day, track);
  if (!validProductionState(s, rid, day, track)) throw new Error("Couldn't check what cooks reported. Try again.");
  return s.submissions.map(waitingReport).filter(Boolean);
}
const workKey = (rid, day, track) => `prep-list:${rid}:${day}:${track}`;
export const listTracks = rid => staffPrepTracks(rid).filter(t => t.id !== "bulk");   // Bulk has its own page

export function PrepListPage({ rid, initialContext, drafts, onOpen }) {
  const tracks = listTracks(rid), entry = initialContext?.rid === rid ? initialContext : null;
  const [day, setDay] = useState(entry?.day || todayISO()), [track, setTrack] = useState(tracks.some(t => t.id === entry?.track) ? entry.track : tracks[0].id), [epoch, setEpoch] = useState(0), [busy, setBusy] = useState(false);
  return <div className="space-y-4" data-testid="prep-list-page">
    <div className="flex flex-wrap justify-between items-end gap-3"><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Prep list</h1>
      <div className="flex flex-wrap gap-2"><input type="date" aria-label="Prep day" className={`${box} min-h-[52px]`} value={day} disabled={busy} onChange={e => e.target.value && setDay(e.target.value)} />
        <button type="button" className={alt} disabled={busy} onClick={() => setEpoch(n => n + 1)}>Refresh</button></div></div>
    {tracks.length > 1 && <div className="flex flex-wrap gap-2" role="group" aria-label="Which list">{tracks.map(t => <button key={t.id} type="button" className={pick(track === t.id)} aria-pressed={track === t.id} disabled={busy} onClick={() => setTrack(t.id)}>{partName(t.id)}</button>)}</div>}
    <DayList key={`${rid}:${day}:${track}:${epoch}`} rid={rid} day={day} track={track} drafts={drafts} onBusy={setBusy} onOpen={onOpen} />
  </div>;
}

function DayList({ rid, day, track, drafts, onBusy, onOpen }) {
  const store = canonicalStoreId(rid), [data, setData] = useState(null), [error, setError] = useState(""), [missed, setMissed] = useState(false), reads = useRef(0), alive = useRef(true);
  async function load() {
    const n = ++reads.current;
    try {
      const people = api.staffPrepTasksEnabled ? api.staffPrepTaskSetup(rid, day, track) : api.prepExecution(rid, day, track).then(execution => ({ execution, members: [], assignments: [], alone: true }));
      const sent = cookReports(rid, day, track).catch(() => null);
      const [draft, given, production, reports] = await Promise.all([api.prepDayDraft(rid, day, track), people, api.nativePrepBatchSetup(rid).catch(() => null), sent]);
      if (!alive.current || n !== reads.current) return null;
      if (draft?.store_id !== store || draft.prep_date !== day || draft.track !== track || !Array.isArray(draft.counts) || !Array.isArray(draft.planning?.plans)
        || given?.execution?.store_id !== store || given.execution.prep_date !== day || given.execution.track !== track || !Array.isArray(given.execution.tasks)) throw new Error("That answer was for another store or day.");
      if (given.execution.status === "released" && drafts?.has(workKey(rid, day, track))) {
        // The kept changes went out with the list, or someone released it without them: then say so, once.
        const out = draft.current?.review_snapshot?.inputs, plans = activePlans(draft.planning, track), work = drafts.get(workKey(rid, day, track));
        setMissed(!!out && !sameInputs(out, withWork(out, work, plans))); drafts.delete(workKey(rid, day, track));
      }
      const next = { draft, given, production, reports }; setData(next); setError(""); return next;
    } catch (e) { if (alive.current && n === reads.current) setError(errorText(e)); return null; }
  }
  useEffect(() => { alive.current = true; load(); return () => { alive.current = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return error ? <p role="alert" className={bad}>Couldn't read this list: {error}</p> : <p role="status">Loading the list…</p>;
  const shared = { rid, day, track, data, drafts, load, onBusy, onOpen };
  return <>{error && <p role="alert" className={note}>Couldn't read the list again, so this may be out of date: {error}</p>}
    {missed && data.given.execution.status === "released" && <p role="alert" className={note}>Someone released this list without your changes. If they still matter, take the list back and change it.</p>}
    {data.given.execution.status === "released" ? <Released {...shared} /> : <MakeList {...shared} />}</>;
}

function Change({ task, change, disabled, onSave, onClose }) {
  const start = change?.kind === "fixed_quantity" ? change.quantity : task.planned_quantity ?? "0", [amount, setAmount] = useState(() => short(start)), [why, setWhy] = useState(change?.reason || "");
  const step = Number(task.batch_yield) > 0 ? Number(short(task.batch_yield)) : 1;
  return <div className="w-full rounded-xl bg-jm-surface-2 p-3 space-y-3" aria-label={`Change ${task.name}`}>
    <div className="flex flex-wrap items-center gap-3"><Stepper value={amount} by={step} name={`${task.name} to make`} disabled={disabled} onChange={setAmount} /><span className="text-base">{task.source_unit}</span></div>
    <div role="group" aria-label={`Why change ${task.name}`} className="flex flex-wrap gap-2">{CHANGE_REASONS.map(r => <button key={r} type="button" className={pick(why === r)} aria-pressed={why === r} onClick={() => setWhy(r)}>{r}</button>)}</div>
    <label className="block text-base font-semibold text-jm-ink">Or say why<input aria-label={`Reason for ${task.name}`} className={`${box} w-full min-h-[52px] mt-1 font-normal`} maxLength={500} value={why} onChange={e => setWhy(e.target.value)} /></label>
    <div className="flex flex-wrap gap-2"><button type="button" className={go} disabled={disabled || !why.trim() || !isAmount(amount)} onClick={() => onSave({ kind: "fixed_quantity", quantity: amount === short(start) ? String(start) : String(amount).trim(), reason: why.trim() })}>Use this amount</button>
      {task.included && <button type="button" className={alt} disabled={disabled || !why.trim()} onClick={() => onSave({ kind: "omit", quantity: null, reason: why.trim() })}>Skip it today</button>}
      {change && <button type="button" className={alt} disabled={disabled} onClick={() => onSave(null)}>Back to the suggested amount</button>}
      <button type="button" className={alt} onClick={onClose}>Close</button></div>
  </div>;
}

function MakeList({ rid, day, track, data, drafts, load, onBusy, onOpen }) {
  const { draft } = data, plans = activePlans(draft.planning, track), saved = draft.current;
  const [work, setWork, clearWork] = useRetainedDraft(workKey(rid, day, track), null, drafts);
  const inputs = withWork(startInputs(draft, track, me()), work, plans);
  const [preview, setPreview] = useState(null), [error, setError] = useState(""), [open, setOpen] = useState(null), [notice, setNotice] = useState(""), seq = useRef(0), save = useSave(`list:${rid}:${day}:${track}`);
  const [stale, setStale] = useState(null), [round, setRound] = useState(0);   // stale: a saved list the server wouldn't release as it is, so it is worked out and saved again
  const kept = !!saved && !saved.source_changed && stale !== saved.id && sameInputs(saved.review_snapshot.inputs, inputs), may = canChangePar(api.currentSession?.()?.user);
  // The list was saved by someone else after these changes were started: the manager says which one counts.
  const same = !!saved && sameInputs(saved.review_snapshot.inputs, inputs), moved = !!work && !same && work.base !== (saved?.id || null);
  const edit = next => { setNotice(""); setWork({ base: !work || same ? saved?.id || null : work.base, day_group: next.day_group || work?.day_group || null, changes: { ...(same ? {} : work?.changes), ...next.changes } }); }, wanted = JSON.stringify(requestOf(inputs)), version = saved?.revision || 0;
  useEffect(() => { onBusy(!!save.busy); return () => onBusy(false); }, [save.busy, onBusy]);
  async function ask() {
    const n = ++seq.current; setPreview(null); setError("");
    if (kept || !inputs.day_group || !plans.length) return;   // a saved list that nothing changed is shown as it was saved
    try {
      const p = await api.previewPrepDayDraft(rid, day, JSON.parse(wanted), version);
      if (n !== seq.current) return;
      if (!/^[a-f0-9]{64}$/.test(p?.reviewHash) || p.review?.prep_date !== day || p.review.track !== track || !Array.isArray(p.review.tasks)) throw new Error("The amounts weren't confirmed. Refresh to try again.");
      setPreview({ ...p, asked: wanted });
    } catch (e) { if (n === seq.current) setError(errorText(e)); }
  }
  useEffect(() => { ask(); return () => { seq.current += 1; }; }, [wanted, version, kept, round]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (work && same && !save.busy) clearWork(work); }, [work, same, save.busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = kept ? { review: saved.review_snapshot } : preview?.asked === wanted ? preview : null, tasks = ready?.review.tasks || [], groups = groupTasks(tasks), planOf = t => inputs.overrides.find(o => o.planning_version_id === t.planning_version_id);
  const held = error ? heldPlans(plans, inputs, day) : [], names = Object.fromEntries((draft.planning.products || []).map(p => [p.product_id, p.name])), opened = tasks.find(t => t.planning_version_id === open);
  const count = draft.counts.find(c => c.latest), done = groups.make.length;
  async function saveList() {
    const r = await save.run("save", async () => ({ body: { draft: JSON.parse(wanted), expected_review_hash: ready.reviewHash, reviewed: true }, version }),
      a => api.savePrepDayDraft(rid, day, a.body, a.version, a.key), (x, a) => x?.request_key === a.key && x.draft?.review_hash === a.body.expected_review_hash && !!x.current_draft?.id, JSON.stringify([wanted, version]));
    if (r && r.current_draft.id !== r.draft.id) { if (save.isLive()) setNotice(work ? "" : "Someone saved a newer list. Check it before you release it."); return null; }
    return r?.draft || null;
  }
  const again = async () => { if (save.isLive() && await load() && save.isLive()) setRound(n => n + 1); };   // refused: something behind the list changed, so show it fresh
  async function press(release) {
    setNotice("");
    let current = kept ? saved : await saveList();
    if (!current) { await again(); return; }
    if (release) {
      const ok = await save.run("release", async () => {
        const command = { action: "release", draft_version_id: current.id, reason: `Released by ${me()}`, task_id: null, batch_event_id: null }, now = await api.prepExecution(rid, day, track);
        const p = await api.previewPrepExecution(rid, day, track, command, now.revision);
        if (p?.review?.command?.draft_version_id !== current.id || p.review.draft_review_hash !== current.review_hash) throw new Error("The list changed since it was saved. Look at it again.");
        return { body: { command, expected_review_hash: p.reviewHash, reviewed: true }, version: now.revision };
      }, a => api.savePrepExecution(rid, day, track, a.body, a.version, a.key), (x, a) => x?.request_key === a.key && x.event?.action === "release", current.id);
      if (!ok) { if (save.status() === 409 && save.isLive()) setStale(current.id); if (save.isLive()) setNotice("The list is saved, but the kitchen can't see it yet."); await again(); return; }
    }
    clearWork(work);
    if (save.isLive()) { if (!release) setNotice("Saved. The kitchen can't see it until you release it."); await load(); }
  }
  const line = (t, action = "Change") => <div key={t.planning_version_id} className={row} data-testid="list-line"><span className="text-base max-w-[620px]"><b className="block text-lg text-jm-ink-strong">{t.name}</b>{taskProblem(t) || taskMath(t)}</span>
    <span className="flex items-center gap-3">{t.included && Number(t.planned_quantity) > 0 && <b className="text-2xl text-jm-ink-strong whitespace-nowrap">{taskAmount(t)}</b>}
      {may && <button type="button" className={alt} aria-label={`${action} ${t.name}`} aria-expanded={open === t.planning_version_id} disabled={!!save.busy} onClick={() => setOpen(open === t.planning_version_id ? null : t.planning_version_id)}>{action}</button>}</span>
    {open === t.planning_version_id && <Change task={t} change={planOf(t)} disabled={!!save.busy} onClose={() => setOpen(null)} onSave={c => { setOpen(null); edit({ changes: { [t.planning_version_id]: c } }); }} />}</div>;
  if (!plans.length) return <section className={card + " p-5"}><p className="text-base">Nothing is set up for this list yet. Prep items and their pars are added in Items and pars.</p></section>;
  return <>
    {notice && <p role="status" className={note}>{notice}</p>}
    {moved && <div role="alert" className={`${note} flex flex-wrap justify-between items-center gap-3`}><span>Someone saved this list after you started your changes. Below is their list with your changes on top.</span>
      <span className="flex flex-wrap gap-2"><button type="button" className={alt} disabled={!!save.busy} onClick={() => clearWork(work)}>Use the saved list</button><button type="button" className={alt} disabled={!!save.busy} onClick={() => setWork({ ...work, base: saved?.id || null })}>Keep my changes</button></span></div>}
    {count ? <p className="text-base text-jm-ink-2">Worked out from last night's count{clock(count.performed_at) ? `, saved at ${clock(count.performed_at)}` : ""}.</p>
      : <div role="alert" className={`${note} flex flex-wrap justify-between items-center gap-3`}><span>Nobody counted the night before, so to-par amounts can't be worked out.</span>{onOpen && <button type="button" className={alt} onClick={() => onOpen({ track, day, sub: "count" })}>Open the count</button>}</div>}
    {needsGroup(plans) && <div role="group" aria-label="Which pars" className="flex flex-wrap items-center gap-2"><b className="text-base mr-1">Use the pars for a</b>
      {[["weekday", "Weekday"], ["weekend", "Weekend"]].map(([id, label]) => <button key={id} type="button" className={pick(inputs.day_group === id)} aria-pressed={inputs.day_group === id} disabled={!!save.busy} onClick={() => edit({ day_group: id })}>{label}</button>)}</div>}
    {error && <div role="alert" className={`${bad} flex flex-wrap justify-between items-center gap-3`}><span>{error}</span><span className="flex flex-wrap gap-2"><button type="button" className={alt} onClick={ask}>Try again</button>
      {work ? <button type="button" className={alt} onClick={() => { setNotice(""); clearWork(work); }}>Undo my changes</button> : !!inputs.overrides.length && <button type="button" className={alt} onClick={() => edit({ changes: Object.fromEntries(inputs.overrides.map(o => [o.planning_version_id, null])) })}>Use the suggested amounts</button>}</span></div>}
    {!!held.length && <section className={card + " p-5"} aria-label="Setup needs a look"><h2 className={h2}>Setup needs a look</h2><p className="text-base">The list can't be worked out while one of these is on it. An owner fixes them in Items and pars.</p>
      {held.map(p => <div key={p.id} className={row}><b className="text-lg text-jm-ink-strong">{names[p.product_id] || "An item"}</b>{may && <button type="button" className={alt} aria-label={`Leave ${names[p.product_id] || "this item"} off today`} onClick={() => edit({ changes: { [p.id]: { kind: "omit", quantity: null, reason: "Its setup needs a review" } } })}>Leave it off today</button>}</div>)}</section>}
    {save.error && <p role="alert" className={bad}>{save.error.text}</p>}
    {!inputs.day_group ? <p className="text-base">Pick weekday or weekend to see the amounts.</p> : !ready ? !error && <p role="status">Working out the amounts…</p> : <>
      {!!groups.problems.length && <section className={card + " p-5"} aria-label="Needs an amount"><h2 className={h2}>Needs an amount</h2>{groups.problems.map(t => line(t, "Set it"))}</section>}
      <section className={card + " p-5"} aria-label="To make"><h2 className={h2}>To make: {done} {done === 1 ? "item" : "items"}</h2>{groups.make.map(t => line(t))}{!done && <p className="text-base mt-2">Nothing to make.</p>}</section>
      {!!groups.enough.length && <details className={card + " p-5"}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Enough on hand: {groups.enough.length}</summary>{groups.enough.map(t => line(t, "Make some"))}</details>}
      {!!groups.off.length && <details className={card + " p-5"}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Not on this list: {groups.off.length}</summary>{groups.off.map(t => line(t, planOf(t) ? "Change" : "Add"))}</details>}
      <div className="flex flex-wrap gap-3"><button type="button" className={go} disabled={!!save.busy || moved || !!opened || !!groups.problems.length} onClick={() => press(true)}>{save.busy ? "Saving…" : save.waiting("release") ? "Release it again" : "Release to the kitchen"}</button>
        <button type="button" className={alt} disabled={!!save.busy || moved || !!opened || kept} onClick={() => press(false)}>{kept ? "Saved, not released" : "Save for later"}</button></div>
      {opened && <p className="text-base text-jm-ink-2">{opened.name} is open above. Use the amount or close it first.</p>}
      {!!groups.problems.length && <p className="text-base text-jm-ink-2">{may ? `Set the ${groups.problems.length === 1 ? "amount" : "amounts"} above before you release the list.` : "The General Manager, the Prep Manager or an owner sets the missing amounts before the list is released."}</p>}
    </>}
  </>;
}

const OVER = "Someone finished or changed this item since. Look at it before you record more.";
const TOLD = "A cook just reported this one. Accept it or send it back first, so it isn't counted twice.";
const STATE = { open: ["Not started", "text-jm-ink-2"], started: ["Part made", "text-jm-warn"], done: ["Done", "text-jm-ok"], changed: ["Changed, needs a look", "text-jm-warn"] };

function Released({ rid, day, track, data, drafts, load, onBusy, onOpen }) {
  const { given, production, reports } = data, execution = given.execution, rows = releasedRows(execution, given.assignments, production?.events, reports || []), save = useSave(`made:${rid}:${day}:${track}`, drafts);
  const [open, setOpen] = useState(null), [asking, setAsking] = useState(false), [said, setSaid] = useState("");
  useEffect(() => { onBusy(!!save.busy); return () => onBusy(false); }, [save.busy, onBusy]);
  // A record whose answer was lost, but which the server has: it shows as recorded, so it isn't sent again.
  const landed = r => { const a = save.waiting(`make:${r.id}`); return !!a && (production?.events || []).some(e => e.request_key === a.key); };
  useEffect(() => { rows.filter(landed).forEach(r => { save.forget(`make:${r.id}`); setOpen(o => o === r.id ? null : o); }); }, [production]); // eslint-disable-line react-hooks/exhaustive-deps
  const finished = rows.filter(r => r.state === "done").length, staff = given.members.filter(m => m.active);
  // One step on the released list: read again, checked by the server, then saved.
  const step = (id, command) => save.run(id, async () => {
    const now = await api.prepExecution(rid, day, track), full = { draft_version_id: now.draft_version_id, reason: `${me()} on the prep list`, task_id: null, batch_event_id: null, ...command };
    const p = await api.previewPrepExecution(rid, day, track, full, now.revision);
    if (!p?.reviewHash || p.review?.command?.action !== full.action) throw new Error("That step wasn't confirmed. Try again.");
    return { body: { command: full, expected_review_hash: p.reviewHash, reviewed: true }, version: now.revision };
  }, a => api.savePrepExecution(rid, day, track, a.body, a.version, a.key), (x, a) => x?.request_key === a.key && x.event?.action === a.body.command.action, JSON.stringify([command, execution.revision]));
  const after = async (r, text) => { if (!save.isLive()) return; if (r) { setOpen(null); setAsking(false); setSaid(text); } await load(); };
  async function give(r, id) {
    setSaid("");
    if (id === "again") return;
    const current = r.assignment?.current, ok = await save.run(`give:${r.id}`, async () => {
      const assignment = { task_id: r.id, staff_member_id: id || null, expected_revision: current?.revision || 0, note: `Set by ${me()} on the prep list` }, p = await api.previewStaffPrepAssignment(rid, day, track, assignment);
      if (p?.review?.assignment?.task_id !== r.id || (p.review.member?.id || null) !== assignment.staff_member_id) throw new Error("That person wasn't confirmed. Try again.");
      return { body: { assignment, expected_review_hash: p.reviewHash, reviewed: true } };
    }, a => api.saveStaffPrepAssignment(rid, day, track, a.body, a.key), (x, a) => x?.assignment?.request_key === a.key, JSON.stringify([id, current?.revision || 0]));
    await after(ok, ok ? `${r.name}: ${staff.find(m => m.id === id)?.name || "nobody"}.` : "");
  }
  // What was made is recorded once, put on this list, and then finished if the manager says so.
  async function link(r, batch, finish) {
    if (finish && !r.links) return step(`link:${r.id}`, { action: "complete", task_id: r.id, batch_event_id: batch });
    const on = await step(`link:${r.id}`, { action: "link", task_id: r.id, batch_event_id: batch, link_event_id: null, task_complete: null });
    return on && finish ? finishItem(r) : on;
  }
  const finishItem = r => step(`finish:${r.id}`, { action: "finish", task_id: r.id, link_event_id: null, task_complete: null });
  const fresh = async r => { const [setup, execution, sent] = await Promise.all([api.nativePrepBatchSetup(rid), api.prepExecution(rid, day, track), cookReports(rid, day, track)]); return { setup, now: releasedRows(execution, [], setup.events, sent).find(x => x.id === r.id) }; };
  async function record(r, entry, finish) {
    setSaid("");
    const saved = await save.run(`make:${r.id}`, async () => {
      const { setup, now } = await fresh(r);
      if (!now || ["done", "changed"].includes(now.state)) throw new Error(OVER);
      if (now.reports.length) throw new Error(TOLD);
      if (now.loose.length) throw new Error("Something was just recorded for this item. Look at it before you record more.");
      const batch = madeBatch({ setup, row: r, day, made: entry.made, who: me(), note: entry.note, lots: entry.lots }), p = await api.previewNativePrepBatch(rid, batch);
      return { body: { batch, expected_review_hash: p.reviewHash, reviewed: true }, made: entry.made, links: r.links };
    }, async a => {
      // The server can't tell a late repeat from a new batch, so before one goes again the item must still be as it was.
      if (a.tried) {
        const { setup, now } = await fresh(r), landed = setup.events.some(e => e.request_key === a.key);
        if (!landed && (!now || ["done", "changed"].includes(now.state))) throw new Error(OVER);
        if (!landed && now.reports.length) throw new Error(TOLD);
        if (!landed && (now.links !== a.links || now.loose.length)) throw new Error("More was recorded for this item since. If that covers it, don't send this one.");
      }
      a.tried = true; return api.saveNativePrepBatch(rid, a.body, a.key);
    }, x => !!x?.event?.id);
    if (!saved) { await after(null); return; }
    if (save.isLive()) setOpen(null);   // the batch is recorded, so the form can't send a second one
    await after(await link(r, saved.event.id, finish), finish ? `${r.name} is done.` : `${r.name}: ${short(entry.made)} ${r.unit} recorded.`);
  }
  // Lets go of a record that never reached the server, so another amount can be entered.
  async function drop(r) {
    setSaid("");
    const gone = await save.run(`drop:${r.id}`, async () => { const setup = await api.nativePrepBatchSetup(rid), a = save.waiting(`make:${r.id}`); if (a && !setup.events.some(e => e.request_key === a.key)) save.forget(`make:${r.id}`); return {}; }, async () => true, () => true, "drop");
    await after(gone, "");
  }
  const reconcile = (r, c, complete) => step(`fix:${r.id}`, { action: "reconcile", task_id: r.id, batch_event_id: c.effective_batch.id, link_event_id: c.execution_id, task_complete: complete });
  const failed = id => save.error?.id?.endsWith(`:${id}`) && <p role="alert" className={`${bad} w-full`}>{save.error.text}</p>, locked = !!save.busy;
  return <>
    <div className={`${card} p-5 flex flex-wrap justify-between items-center gap-3`}><span><b className="block text-lg text-jm-ink-strong">Released{clock(execution.release?.recorded_at) ? ` at ${clock(execution.release.recorded_at)}` : ""}. {finished} of {rows.length} done.</b>
      <span className="text-base text-jm-ink-2">The kitchen sees this list. Pick a name to give an item to someone.</span></span>
      <span className="flex flex-wrap gap-2">{onOpen && <button type="button" className={alt} onClick={() => onOpen({ track, day, sub: "accept" })}>Open approvals</button>}
        {!execution.completions.length && <button type="button" className={alt} disabled={locked} aria-expanded={asking} onClick={() => setAsking(!asking)}>Change the list</button>}</span>
      {asking && <div className="w-full rounded-xl bg-jm-surface-2 p-3 space-y-3"><p className="text-base">The kitchen stops seeing the list until you release it again. If you change an amount, you'll pick the people again too.</p>
        <button type="button" className={go} disabled={locked} onClick={async () => { const r = await step("reopen", { action: "reopen" }); await after(r, ""); }}>{save.busy === "reopen" ? "Taking it back…" : "Take the list back"}</button></div>}
      {save.error?.id === "reopen" && <p role="alert" className={`${bad} w-full`}>{save.error.text}</p>}</div>
    {said && <p role="status" className="text-base font-semibold text-jm-ok">{said}</p>}
    {reports === null && <p role="alert" className={note}>Couldn't check whether a cook already reported an item. Refresh to record what was made; until then it stays off, so nothing is counted twice.</p>}
    {!production && <p role="alert" className={note}>Couldn't read what's already recorded for this day. Refresh before you record an item, so nothing is recorded twice.</p>}
    <section className={card + " p-5"} aria-label="On the list"><h2 className={h2}>On the list</h2>{!rows.length && <p className="text-base mt-2">Nothing to make on this list.</p>}
      {rows.map(r => { const [label, tone] = STATE[r.state], stuck = landed(r) ? null : save.waiting(`make:${r.id}`), told = r.reports.length > 0, member = r.assignment?.current_member; return <div key={r.id} className={row} data-testid="released-line" data-state={r.state}>
        <span className="text-base"><b className="block text-lg text-jm-ink-strong">{r.name}</b>{short(r.planned)} {r.unit} planned{r.made > 0 ? `, ${short(r.made)} made` : ""}. <b className={tone}>{label}</b></span>
        <span className="flex flex-wrap items-center gap-2">
          {!given.alone && !["done", "changed"].includes(r.state) && <select aria-label={`Who makes ${r.name}`} className={`${box} min-h-[52px]`} value={!member?.active ? "" : r.assignment.roster_changed ? "again" : member.id} disabled={locked} onChange={e => give(r, e.target.value)}>{member?.active && r.assignment.roster_changed && <option value="again">{member.name}, changed</option>}<option value="">Nobody yet</option>{staff.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select>}
          {given.alone || !["done", "changed"].includes(r.state) ? null : member && <span className="text-base text-jm-ink-2">{member.name}</span>}
          {["open", "started"].includes(r.state) && production && reports && !r.loose.length && !told && <button type="button" className={alt} aria-label={`Record ${r.name}`} aria-expanded={open === r.id} disabled={locked} onClick={() => setOpen(open === r.id ? null : r.id)}>{stuck ? "Save it again" : r.state === "started" ? "Record more" : "Record it"}</button>}
          {r.state === "started" && !told && <button type="button" className={alt} aria-label={`Finish ${r.name}`} disabled={locked} onClick={async () => after(await finishItem(r), `${r.name} is done.`)}>It's finished</button>}</span>
        {r.assignment?.roster_changed && r.state !== "done" && <p className={`${note} w-full`}>{member?.name || "The person on this item"} changed on the staff list. Pick a name again.</p>}
        {told && r.state !== "done" && <div className={`${note} w-full flex flex-wrap justify-between items-center gap-3`}><span>A cook reported this one. Accept it or send it back first, so it isn't counted twice.</span>{onOpen && <button type="button" className={alt} onClick={() => onOpen({ track, day, sub: "accept" })}>Open approvals</button>}</div>}
        {["open", "started"].includes(r.state) && r.loose.map(e => <div key={e.id} className={`${note} w-full flex flex-wrap justify-between items-center gap-3`}><span>{batchAmount(e, r) || "An amount"} is recorded for today but isn't on this list yet.</span>
          <span className="flex flex-wrap gap-2"><button type="button" className={alt} disabled={locked} onClick={async () => after(await link(r, e.id, true), `${r.name} is done.`)}>Add it, finished</button><button type="button" className={alt} disabled={locked} onClick={async () => after(await link(r, e.id, false), `${r.name}: added.`)}>Add it, more to come</button></span></div>)}
        {r.changed.map(c => { const gone = c.effective_batch.kind === "void"; return <div key={c.execution_id} className={`${note} w-full flex flex-wrap justify-between items-center gap-3`}><span>{gone ? "What was recorded was taken back." : `What was recorded was corrected to ${batchAmount(c.effective_batch, r) || "another amount"}.`}</span>
          <span className="flex flex-wrap gap-2">{!gone && r.changed.length === 1 && <button type="button" className={alt} disabled={locked} onClick={async () => after(await reconcile(r, c, true), `${r.name} is done.`)}>That's right, finished</button>}
            <button type="button" className={alt} disabled={locked} onClick={async () => after(await reconcile(r, c, false), `${r.name} is open again.`)}>{gone ? "Open it again" : "That's right, more to make"}</button></span></div>; })}
        {open === r.id && ["open", "started"].includes(r.state) && reports && !r.loose.length && !told && <Made key={`${r.id}:${stuck?.key || ""}`} r={r} setup={production} stuck={stuck} busy={locked} onSave={(entry, finish) => record(r, entry, finish)} onDrop={() => drop(r)} onClose={() => setOpen(null)} />}
        {failed(r.id)}</div>; })}</section>
  </>;
}

function Made({ r, setup, stuck, busy, onSave, onDrop, onClose }) {
  const start = stuck?.made || r.left, [made, setMade] = useState(short(start)), [text, setText] = useState(""), [lots, setLots] = useState({});
  const lotsOf = l => (setup.lots || []).filter(v => v.product_id === l.source_snapshot?.recipe?.product_id && !(Number(v.remainingRecordedQuantity) <= 0));
  const recipe = (setup.recipes || []).find(x => x.id === r.task.recipe_version_id), uses = preparedLines(recipe), step = Number(r.task.task_snapshot.batch_yield) > 0 ? Number(short(r.task.task_snapshot.batch_yield)) : 1;
  const ok = isAmount(made) && Number(made) > 0 && uses.every(l => lots[l.id]), save = finish => onSave({ made: made === short(start) ? start : String(made).trim(), note: text, lots }, finish);
  return <div className="w-full rounded-xl bg-jm-surface-2 p-3 space-y-3" aria-label={`What was made: ${r.name}`}>
    <div className="flex flex-wrap items-center gap-3"><b className="text-base">How much was made?</b><Stepper value={made} by={step} name={`${r.name} made`} disabled={busy || !!stuck} onChange={setMade} /><span className="text-base">{r.unit}</span></div>
    {!stuck && uses.map(l => <label key={l.id} className="block text-base font-semibold text-jm-ink">Which batch of {l.source_snapshot?.recipe?.name || "the prepared ingredient"} was used?
      <select className={`${box} block w-full min-h-[52px] mt-1 font-normal`} value={lots[l.id] || ""} onChange={e => setLots(x => ({ ...x, [l.id]: e.target.value }))}><option value="">Choose a batch</option>{lotsOf(l).map(v => <option key={v.id} value={v.id}>Made {asDate(v.performed_at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}{v.remainingRecordedQuantity != null ? `, ${short(v.remainingRecordedQuantity)} ${v.base_unit} left` : ""}</option>)}</select>
      {!lotsOf(l).length && <span className="block font-normal mt-1">None is recorded with any left. Record that item first.</span>}</label>)}
    {!stuck && <label className="block text-base font-semibold text-jm-ink">Note (optional)<input aria-label={`Note for ${r.name}`} className={`${box} w-full min-h-[52px] mt-1 font-normal`} maxLength={500} value={text} onChange={e => setText(e.target.value)} /></label>}
    <p className="text-base text-jm-ink-2">{stuck ? "This amount was sent, but no answer came back. Send it again, or let it go and enter another." : "Ingredients are counted from the recipe."}</p>
    <div className="flex flex-wrap gap-2"><button type="button" className={go} disabled={busy || (!stuck && !ok)} onClick={() => save(true)}>{busy ? "Saving…" : "Save, it's finished"}</button>
      <button type="button" className={alt} disabled={busy || (!stuck && !ok)} onClick={() => save(false)}>Save, more to come</button>{stuck && <button type="button" className={alt} disabled={busy} onClick={onDrop}>Don't send it</button>}<button type="button" className={alt} disabled={busy} onClick={onClose}>Close</button></div>
  </div>;
}
