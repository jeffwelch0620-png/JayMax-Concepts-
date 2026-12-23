import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { canUnlockStaff } from "../lib/positions";
import { errorText, refused, useSave } from "../lib/useSave";
import { alt, box, card, go } from "./BulkPrepSheetNew";

// Staff and PINs (Jeff 2026-12-22, step 4 of the new screens): one row per person with their role, PIN and unlock.
// Before, everyone was listed twice: once to sign in and once on the roster. Owners change people and issue PINs; a
// manager sees the list and unlocks someone. The server checks PINs and unlocks by position (positions.py issue_pins,
// unlock_pins); for the list itself it asks only for a manager login, so who may change people is this page's rule.
export const STAFF_ROLES = [{ id: "cook", label: "Cook" }, { id: "night_manager", label: "Night manager", does: "also opens the nightly count" },
  { id: "prep_tablet", label: "Prep tablet", does: "opens on the Bulk or Daily prep sheet" }, { id: "owner_admin", label: "Owner or admin", does: "a name on lists only; it opens nothing extra" }];
const roleName = id => STAFF_ROLES.find(r => r.id === id)?.label || id;
const h2 = "font-display text-2xl font-bold text-jm-ink-strong", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base";
const when = iso => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null, hour = iso => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const sameName = (a, b) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();
const isLocked = s => !!s?.locked_until && new Date(s.locked_until) > new Date();
export function pinText(m, s) {
  if (!m.active || !s) return null;
  if (isLocked(s)) return { text: `Locked until ${hour(s.locked_until)}`, tone: "bg-jm-bad-soft text-jm-bad" };
  if (!s.has_pin) return { text: "No PIN yet", tone: "bg-jm-warn-soft text-jm-warn" };
  return s.temporary_pin ? { text: "First PIN given, not used yet", tone: "bg-jm-warn-soft text-jm-warn" } : { text: "PIN set", tone: "bg-jm-ok-soft text-jm-ok" };
}

export function StaffPage({ rid, user }) {
  const edits = user?.role === "owner", unlocks = canUnlockStaff(user);
  const [people, setPeople] = useState(null), [signIn, setSignIn] = useState(null), [error, setError] = useState(""), [said, setSaid] = useState(""), [open, setOpen] = useState(null), [form, setForm] = useState({}), [adding, setAdding] = useState(null), [busy, setBusy] = useState(false), [sure, setSure] = useState(null), [stale, setStale] = useState(false), [about, setAbout] = useState(null), [, tick] = useState(0);
  const reads = useRef(0), live = useRef(true), save = useSave(`staff:${rid}`);   // no draft store: a PIN is never kept after this page closes
  const working = busy || !!save.busy;
  async function load(keep = false) {
    const n = ++reads.current; if (!keep) setError("");
    try {
      const [list, roster] = await Promise.all([api.listStaffMembers(rid), api.isPostgres ? api.staffSignInRoster(rid).catch(e => { if (e?.response?.status === 503) return null; throw e; }) : null]);
      if (!live.current || n !== reads.current) return null;
      if (!Array.isArray(list)) throw new Error("The staff list wasn't complete. Refresh.");
      setPeople(list); setStale(false); setSignIn(roster ? { on: !!roster.switched_on, by: Object.fromEntries((roster.staff || []).map(s => [s.staff_member_id, s])) } : null);
      return list;
    } catch (e) { if (live.current && n === reads.current) setError(`Couldn't read the staff list: ${errorText(e)}. Anything shown below may be out of date.`); return null; }
  }
  useEffect(() => { live.current = true; load(); return () => { live.current = false; reads.current += 1; }; }, [rid]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => tick(n => n + 1), 20000); return () => clearInterval(t); }, []);   // a lock runs out by itself
  const show = m => { const next = open === m.id ? null : m.id; setOpen(next); setForm(next ? { name: m.name, role: m.role, pin: "", was: m } : {}); setSure(null); setSaid(""); setError(""); save.clear(); };
  // A change to a person carries no key, so unless the server said no, the list is read again and says what's saved.
  async function change(who, send, text, landed) {
    setAbout(who); setBusy(true); setError(""); setSaid(""); save.clear(); let done = false;
    try { await send(); done = true; } catch (e) {
      if (!live.current) return false;
      const no = refused(e) || e.stop, list = no ? null : await load(true); done = !!list && landed(list); if (!no && !list) setStale(true);
      if (!done && live.current) setError(no ? /retained history|assignment history/.test(errorText(e)) ? "They have history here, so they stay on this list." : errorText(e) : list ? "That wasn't saved. Try again." : "No answer came back. Refresh to see whether it was saved before you try again.");
    }
    if (!live.current) return false;
    if (done) { setSaid(text); setSure(null); await load(true); }
    if (live.current) setBusy(false);
    return done;
  }
  // The server takes the whole person, so the list is read first: what someone else changed meanwhile isn't put back.
  // was: the person as they stood when the change was started. Answers with the person as saved, or null.
  const put = async (m, next, text, was = m) => { let sent = null; const done = await change(m.id, async () => {
    const now = (await api.listStaffMembers(rid)).find(x => x.id === m.id), stop = t => { throw Object.assign(new Error(t), { stop: true }); }; if (!now) stop(`${m.name} isn't on the list any more. Refresh.`);
    if (Object.keys(next).some(k => now[k] !== was[k] && now[k] !== next[k])) stop(`Someone else changed ${now.name} meanwhile. Refresh and look again.`);
    sent = { name: now.name, role: now.role, active: now.active, ...next }; return api.updateStaffMember(rid, m.id, sent);
  }, text, list => list.some(x => x.id === m.id && Object.entries(next).every(([k, v]) => x[k] === v))); return done ? sent : null; };
  async function add() {
    setAbout("new");
    const name = adding.name.trim(), there = people.find(p => sameName(p.name, name));
    if (!name) { setError("Type their name."); return; }
    if (there) { setError(there.active ? `${there.name} is already on this list.` : `${there.name} is under "Not working here now". Bring them back there.`); return; }
    const before = new Set(people.map(p => p.id));
    if (await change("new", () => api.createStaffMember(rid, { name, role: adding.role }), `${name} is added.${signIn ? " Give them a PIN next." : ""}`, list => list.some(p => !before.has(p.id) && sameName(p.name, name)))) setAdding(null);
  }
  async function pin(m) {
    setAbout(m.id);
    if (!/^\d{4,5}$/.test(form.pin)) { setError("A PIN is 4 or 5 digits."); return; }
    setError(""); setSaid(""); const digits = form.pin, had = signIn.by[m.id]?.has_pin;
    // what: a different PIN is a different request; the same one again repeats the first.
    const r = await save.run(`pin:${m.id}`, () => ({ pin: digits }), a => api.issueStaffPin(rid, m.id, a.pin, a.key), () => true, digits);
    if (r === null || !live.current) return;
    setForm(f => ({ ...f, pin: "" })); setSaid(`${m.name}'s ${had ? "new PIN" : "first PIN"} is set. Tell them in person; they pick their own the first time they sign in.`); load(true);
  }
  async function unlock(m) {
    setAbout(m.id); setError(""); setSaid("");
    // what: which lock this is. A later lock is another request, or the server would answer with the first one.
    const r = await save.run(`unlock:${m.id}`, () => ({}), a => api.unlockStaffSignIn(rid, m.id, a.key), () => true, signIn.by[m.id].locked_until);
    if (r === null || !live.current) return;
    setSaid(`${m.name} can sign in again.`); load(true);
  }
  const head = <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className="font-display text-3xl font-bold text-jm-ink-strong">Staff and PINs</h1><p className="text-base text-jm-ink-2">{edits ? `Press Change to give someone another role${signIn ? " or a PIN" : ""}.` : unlocks ? "You can unlock someone after too many wrong PINs. An owner adds people and gives out PINs." : "An owner adds people and gives out PINs. A manager unlocks someone."}</p></div>
    <div className="flex gap-2"><button type="button" className={alt} disabled={working} onClick={() => { setAbout(null); setSaid(""); save.clear(); setOpen(null); setForm({}); load(); }}>Refresh</button>{edits && people && <button type="button" className={go} disabled={working || !!adding} onClick={() => { setAdding({ name: "", role: "cook" }); setAbout("new"); setSaid(""); setError(""); }}>Add a person</button>}</div></div>;
  if (!people) return <div className="space-y-4" data-testid="staff-page">{head}{error ? <p role="alert" className={bad}>{error}</p> : <p role="status">Loading the staff list…</p>}</div>;
  const on = people.filter(p => p.active), off = people.filter(p => !p.active), trouble = error || save.error?.text, words = <>{trouble && <p role="alert" className={bad}>{trouble}</p>}{said && <p role="status" className="text-base font-semibold text-jm-ok">{said}</p>}</>, inRow = m => about === m.id && (trouble || said);
  const roles = value => STAFF_ROLES.some(r => r.id === value) ? STAFF_ROLES : [...STAFF_ROLES, { id: value, label: value }];
  const row = m => { const s = signIn?.by[m.id], state = pinText(m, s), mine = open === m.id; return <div key={m.id} className="border-t border-jm-line mt-3 pt-3" data-testid={`person-${m.id}`}>
    <div className="flex flex-wrap justify-between items-center gap-3">
      <div className="min-w-0"><b className="block text-lg text-jm-ink-strong">{m.name}</b><span className="text-base text-jm-ink-2">{roleName(m.role)}{s ? s.last_signed_in_at ? `. Last signed in ${when(s.last_signed_in_at)}` : ". Never signed in" : ""}{s?.signed_in ? ". Signed in now" : ""}</span></div>
      <div className="flex flex-wrap items-center gap-2">{state && <span className={`rounded-lg px-3 py-1 text-base font-semibold ${state.tone}`}>{state.text}</span>}
        {isLocked(s) && unlocks && <button type="button" className={go} disabled={working} aria-label={`Unlock ${m.name}`} onClick={() => unlock(m)}>Unlock</button>}
        {edits && m.active && <button type="button" className={alt} aria-expanded={mine} aria-label={`${mine ? "Close" : "Change"} ${m.name}`} disabled={working} onClick={() => show(m)}>{mine ? "Close" : "Change"}</button>}
        {edits && !m.active && (sure === m.id ? <><button type="button" className={alt} disabled={working} aria-label={`Yes, delete ${m.name}`} onClick={() => change(m.id, () => api.deleteStaffMember(rid, m.id), `${m.name} is deleted.`, list => !list.some(p => p.id === m.id))}>Yes, delete</button><button type="button" className={alt} disabled={working} aria-label={`Keep ${m.name}`} onClick={() => setSure(null)}>Keep</button></>
          : <><button type="button" className={alt} disabled={working} aria-label={`Bring back ${m.name}`} onClick={() => put(m, { active: true }, `${m.name} is back on the list.`)}>Bring back</button><button type="button" className={alt} disabled={working} aria-label={`Delete ${m.name}`} onClick={() => { setSure(m.id); setSaid(""); setError(""); }}>Delete</button></>)}</div></div>
    {inRow(m) && <div className="mt-3">{words}</div>}
    {mine && <div className="rounded-xl bg-jm-surface-2 p-4 mt-3 space-y-4">
      <div className="grid gap-3 md:grid-cols-2"><label className="text-base font-semibold text-jm-ink-strong">Name<input aria-label={`Name for ${m.name}`} className={`${box} w-full min-h-[52px] mt-1 font-normal`} maxLength={80} value={form.name} disabled={working} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></label>
        <label className="text-base font-semibold text-jm-ink-strong">Role<select aria-label={`Role for ${m.name}`} className={`${box} w-full min-h-[52px] mt-1 font-normal`} value={form.role} disabled={working} onChange={e => setForm(f => ({ ...f, role: e.target.value }))}>{roles(form.role).map(r => <option key={r.id} value={r.id}>{r.label}{r.does ? `: ${r.does}` : ""}</option>)}</select></label></div>
      {form.role !== form.was.role && signIn && <p className="text-base text-jm-warn font-semibold">Changing the role signs them out. They sign in again with the same PIN.</p>}
      <button type="button" className={go} disabled={working || !form.name.trim() || (form.name.trim() === form.was.name && form.role === form.was.role)} onClick={async () => { const twin = people.find(p => p.id !== m.id && sameName(p.name, form.name)); if (twin) { setAbout(m.id); setSaid(""); setError(`${twin.name} is already on this list.`); return; } const now = await put(m, { ...(form.name.trim() !== form.was.name ? { name: form.name.trim() } : {}), ...(form.role !== form.was.role ? { role: form.role } : {}) }, `${form.name.trim()} is saved.`, form.was); if (now) setForm(f => ({ ...f, name: now.name, role: now.role, was: { ...m, ...now } })); }}>Save name and role</button>
      {signIn && <div className="border-t border-jm-line pt-4"><label className="text-base font-semibold text-jm-ink-strong">{s?.has_pin ? "Give a new PIN" : "Give a first PIN"}<input aria-label={`New PIN for ${m.name}`} inputMode="numeric" autoComplete="off" maxLength={5} className={`${box} block w-40 min-h-[52px] mt-1 font-normal text-center text-lg`} value={form.pin} disabled={working} onChange={e => setForm(f => ({ ...f, pin: e.target.value.replace(/\D/g, "") }))} /></label>
        <p className="text-base text-jm-ink-2 my-2">4 or 5 digits. {s?.has_pin ? "Their old PIN stops working. " : ""}They pick their own the first time they sign in.</p>
        <button type="button" className={alt} disabled={working || form.pin.length < 4} onClick={() => pin(m)}>{s?.has_pin ? "Replace the PIN" : "Set the PIN"}</button></div>}
      <div className="border-t border-jm-line pt-4 flex flex-wrap items-center gap-3"><button type="button" className={alt} disabled={working} onClick={async () => { if (await put(m, { active: false }, `${m.name} can't sign in here now. What they did is kept.`)) setOpen(null); }}>Doesn't work here now</button><span className="text-base text-jm-ink-2">Signs them out. Everything they recorded is kept.</span></div></div>}</div>; };
  return <div className="space-y-4" data-testid="staff-page">{head}
    {!people.some(inRow) && !(about === "new" && adding) && words}
    {signIn && !signIn.on && <p className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base">Signing in by name isn't switched on yet, so staff still use the store PIN. Give everyone a PIN first.</p>}
    {adding && <section className={`${card} p-5 space-y-3 border-2 !border-jm-accent`} aria-label="Add a person"><h2 className={h2}>Add a person</h2><div className="grid gap-3 md:grid-cols-2"><label className="text-base font-semibold text-jm-ink-strong">Name<input aria-label="New person's name" className={`${box} w-full min-h-[52px] mt-1 font-normal`} maxLength={80} value={adding.name} disabled={working} onChange={e => setAdding(a => ({ ...a, name: e.target.value }))} /></label>
      <label className="text-base font-semibold text-jm-ink-strong">Role<select aria-label="New person's role" className={`${box} w-full min-h-[52px] mt-1 font-normal`} value={adding.role} disabled={working} onChange={e => setAdding(a => ({ ...a, role: e.target.value }))}>{STAFF_ROLES.map(r => <option key={r.id} value={r.id}>{r.label}{r.does ? `: ${r.does}` : ""}</option>)}</select></label></div>
      {about === "new" && words}<div className="flex gap-2"><button type="button" className={go} disabled={working || stale || !adding.name.trim()} onClick={add}>Add them</button><button type="button" className={alt} disabled={working} onClick={() => { setAdding(null); setError(""); }}>Cancel</button></div></section>}
    <section className={card + " p-5"} aria-label="Working here"><h2 className={h2}>Working here: {on.length}</h2>{on.length ? on.map(row) : <p className="text-base mt-2">Nobody is on the list yet.</p>}</section>
    {!!off.length && <details className={card + " p-5"}><summary className="text-lg font-bold text-jm-ink-strong cursor-pointer min-h-[44px]">Not working here now: {off.length}</summary>{off.map(row)}</details>}
  </div>;
}
