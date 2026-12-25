import React, { useEffect, useRef, useState } from "react";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { cardCls, inpCls, btnAcc, btnGhost, btnDanger, Pill, EmptyState } from "./common";
import { RESTAURANTS } from "../lib/calc";
import * as api from "../lib/api";
import { POSITIONS, POSITION_GROUPS, manyStores, positionLabel, positionRole } from "../lib/positions";

const LOGIN_ROLES = [
  { id: "manager", label: "Manager" },
  { id: "staff", label: "Staff (prep only)" },
  { id: "readonly", label: "Read-only" },
  { id: "owner", label: "Owner (all stores)" },
];
const MIN_PW = 12;
// Too many wrong passwords (backend/login_limit.py). The lock ends by itself.
const isLocked = (u) => !!u.lockedUntil && new Date(u.lockedUntil) > new Date();

// Email/password accounts (app_users). Owner only. Separate from the PIN roster below:
// a login is for someone who signs in on their own device; the roster is for the shared PIN.
// A position (org chart role code) sets what the login may do and its access class.

function PositionSelect({ value, onChange, testId }) {
  return <select className={inpCls} data-testid={testId} value={value || ""} onChange={(e) => onChange(e.target.value || null)}>
    <option value="">No position (role only)</option>
    {POSITION_GROUPS.map((g) => <optgroup key={g} label={g}>{POSITIONS.filter((p) => p.group === g).map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}</optgroup>)}
  </select>;
}

// One store per login, picked from a list; the Prep Manager and read-only logins can hold several.
function StorePick({ many, value, onChange, testId, className = "" }) {
  return <div className={`flex flex-wrap gap-4 text-xs text-slate-300 ${className}`} role={many ? "group" : "radiogroup"} aria-label={many ? "Stores" : "Store"}>
    {RESTAURANTS.map((r) => <label key={r.id} className="flex items-center gap-1.5"><input type={many ? "checkbox" : "radio"} name={many ? undefined : testId} data-testid={`${testId}-${r.id}`} checked={many ? value.includes(r.id) : value.length === 1 && value[0] === r.id}
      onChange={() => onChange(!many ? [r.id] : value.includes(r.id) ? value.filter((x) => x !== r.id) : [...value, r.id])} /> {r.short}</label>)}
  </div>;
}
const storeError = (many, stores) => !stores.length ? (many ? "Pick at least one store" : "Pick a store") : !many && stores.length > 1 ? "Pick the one store this login works at" : "";

// Change an existing login's position and stores. Takes effect at that person's next sign-in.
function AccessEditor({ user, onSaved, onCancel }) {
  const [position, setPosition] = useState(user.position || null), [locations, setLocations] = useState(user.locations || []);
  const [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const owner = (position ? positionRole(position) : user.role) === "owner";
  const many = manyStores(position, user.role);
  async function save() {
    setErr("");
    const wrong = !owner && storeError(many, locations);
    if (wrong) { setErr(wrong); return; }
    setBusy(true);
    try { onSaved(await api.setLoginAccess(user.id, { position, locations })); }
    catch (e) { setErr(e?.response?.data?.detail || "Couldn't save the position"); }
    finally { setBusy(false); }
  }
  return <div className="w-full flex flex-wrap items-end gap-3 mt-2" data-testid={`login-access-${user.id}`}>
    <label className="flex flex-col gap-1 text-xs text-slate-400 font-semibold">Position<PositionSelect value={position} onChange={setPosition} testId={`login-position-${user.id}`} /></label>
    {!owner && <StorePick many={many} value={locations} onChange={setLocations} testId={`login-stores-${user.id}`} />}
    <button className={btnAcc} disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
    <button className={btnGhost} disabled={busy} onClick={onCancel}>Cancel</button>
    {err && <div className="text-red-400 text-xs w-full">{err}</div>}
    <div className="text-xs text-slate-500 w-full">Takes effect the next time this person signs in.</div>
  </div>;
}
export function LoginsPanel({ showToast }) {
  const me = api.currentSession()?.user;
  const [users, setUsers] = useState(null);
  const [form, setForm] = useState({ email: "", password: "", role: "manager", locations: [], position: null });
  const [editing, setEditing] = useState(null);
  const [unlocking, setUnlocking] = useState(null);
  const [resetting, setResetting] = useState(null), [resetPw, setResetPw] = useState(""), [removing, setRemoving] = useState(null), [resetSaving, setResetSaving] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  // Only the newest read counts, and a failed one keeps the list already shown.
  const reads = useRef(0);
  async function refresh() {
    const n = ++reads.current;
    try { const list = await api.listLogins(); if (n === reads.current) setUsers(list); }
    catch (e) { if (n === reads.current) { setErr(e?.response?.data?.detail || "Couldn't load logins"); setUsers((shown) => shown || []); } }
  }
  useEffect(() => { refresh(); }, []);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const formRole = form.position ? positionRole(form.position) : form.role;
  const formMany = manyStores(form.position, form.role);

  async function add() {
    setErr("");
    if (!form.email.trim().includes("@")) { setErr("Enter a valid email"); return; }
    if (form.password.length < MIN_PW) { setErr(`Password must be at least ${MIN_PW} characters`); return; }
    const wrong = formRole !== "owner" && storeError(formMany, form.locations);
    if (wrong) { setErr(wrong); return; }
    setBusy(true);
    try {
      await api.createLogin({ ...form, role: formRole, email: form.email.trim() });
      setForm({ email: "", password: "", role: "manager", locations: [], position: null });
      await refresh();
      showToast?.("Login created");
    } catch (e) { setErr(e?.response?.data?.detail || "Couldn't create login"); }
    finally { setBusy(false); }
  }

  // In-page, not window.prompt/confirm: embedded and installed browsers can block pop-ups, which made the buttons look dead.
  // One reset at a time: the form locks while it saves, so a late reply can't close another login's form.
  async function resetPassword(u) {
    if (resetSaving) return;
    if (resetPw.length < MIN_PW) { setErr(`Password must be at least ${MIN_PW} characters`); return; }
    setResetSaving(u.id);
    try { await api.resetLoginPassword(u.id, resetPw); setResetting(null); setResetPw(""); setErr(""); await refresh(); showToast?.("Password updated"); }
    catch (e) { setErr(e?.response?.data?.detail || "Couldn't update password"); }
    finally { setResetSaving(null); }
  }

  async function unlock(u) {
    if (unlocking) return;
    setUnlocking(u.id); setErr("");
    try { await api.unlockLogin(u.id); await refresh(); showToast?.(`${u.email} can sign in again`); }
    catch (e) { setErr(e?.response?.data?.detail || "Couldn't unlock this login"); }
    finally { setUnlocking(null); }
  }

  async function remove(u) {
    try { await api.deleteLogin(u.id); setRemoving(null); await refresh(); showToast?.("Login removed"); }
    catch (e) { setErr(e?.response?.data?.detail || "Couldn't remove login"); }
  }

  const storeName = (id) => RESTAURANTS.find((r) => r.id === id)?.short || id;

  return (
    <div className={`${cardCls} p-5 mb-8`} data-testid="logins-panel">
      <div className="font-display font-bold text-slate-100 mb-1">Email / Password Logins</div>
      <div className="text-xs text-slate-500 mb-4">For people who sign in with their own email. Owner only.</div>

      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))" }}>
        <label className="flex flex-col gap-1 text-xs text-slate-400 font-semibold">Email
          <input className={inpCls} data-testid="login-add-email" type="email" autoComplete="off" value={form.email} onChange={(e) => set("email", e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400 font-semibold">Password ({MIN_PW}+ chars)
          <input className={inpCls} data-testid="login-add-password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => set("password", e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400 font-semibold">Position
          <PositionSelect value={form.position} onChange={(v) => set("position", v)} testId="login-add-position" />
        </label>
        {!form.position && <label className="flex flex-col gap-1 text-xs text-slate-400 font-semibold">Role
          <select className={inpCls} data-testid="login-add-role" value={form.role} onChange={(e) => set("role", e.target.value)}>
            {LOGIN_ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
        </label>}
      </div>
      {formRole !== "owner" && <StorePick many={formMany} value={form.locations} onChange={(v) => set("locations", v)} testId="login-add-loc" className="mt-3" />}
      {err && <div className="text-red-400 text-xs mt-3" data-testid="login-error">{err}</div>}
      <div className="mt-4 flex justify-end">
        <button className={btnAcc} onClick={add} disabled={busy} data-testid="login-add-submit"><Plus size={14} /> {busy ? "Creating…" : "Create Login"}</button>
      </div>

      <div className="mt-5 flex justify-end"><button className={btnGhost} onClick={() => { setErr(""); refresh(); }} data-testid="login-refresh">Refresh</button></div>
      <div className="mt-2 flex flex-col gap-2" data-testid="login-list">
        {!users ? null : users.length === 0 ? <EmptyState text="No logins yet." /> : users.map((u) => (
          <div key={u.id} className="bg-jm-field border border-jm-line rounded-lg p-3 flex flex-wrap items-center gap-3" data-testid={`login-${u.id}`}>
            <KeyRound size={14} className="text-slate-500" />
            <div className="font-bold text-slate-100 text-sm flex-1 min-w-[160px] break-all">{u.email}</div>
            <Pill>{u.position ? positionLabel(u.position) : u.role}</Pill>
            <div className="text-xs text-slate-400">{u.role === "owner" ? "All stores" : u.locations.map(storeName).join(", ") || "No stores"}</div>
            {isLocked(u) && <>
              <Pill color="var(--jm-bad)" bg="var(--jm-bad-soft)">Locked until {new Date(u.lockedUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</Pill>
              <button className={btnAcc} disabled={!!unlocking} onClick={() => unlock(u)} data-testid={`login-unlock-${u.id}`}>{unlocking === u.id ? "Unlocking…" : "Unlock"}</button>
            </>}
            <button className={btnGhost} onClick={() => setEditing(editing === u.id ? null : u.id)} data-testid={`login-edit-${u.id}`}>Position &amp; stores</button>
            <button className={btnGhost} disabled={!!resetSaving} onClick={() => { setResetting(resetting === u.id ? null : u.id); setResetPw(""); }} data-testid={`login-reset-${u.id}`}>Reset password</button>
            <button className={btnDanger} onClick={() => setRemoving(removing === u.id ? null : u.id)} disabled={u.id === me?.id} title={u.id === me?.id ? "You can't remove yourself" : ""} data-testid={`login-delete-${u.id}`}><Trash2 size={12} /></button>
            {resetting === u.id && <div className="w-full flex flex-wrap gap-2 items-center" data-testid={`login-reset-form-${u.id}`}>
              <input className={inpCls} type="password" autoComplete="new-password" aria-label={`New password for ${u.email}`} placeholder={`New password (at least ${MIN_PW} characters)`} value={resetPw} disabled={!!resetSaving} onChange={(e) => setResetPw(e.target.value)} data-testid={`login-reset-input-${u.id}`} />
              <button className={btnAcc} disabled={!!resetSaving} onClick={() => resetPassword(u)} data-testid={`login-reset-save-${u.id}`}>{resetSaving ? "Saving…" : "Save password"}</button>
              <button className={btnGhost} disabled={!!resetSaving} onClick={() => { setResetting(null); setResetPw(""); }}>Cancel</button>
            </div>}
            {removing === u.id && <div className="w-full flex flex-wrap gap-2 items-center text-sm text-slate-300" data-testid={`login-delete-confirm-${u.id}`}>
              Remove {u.email}? They can no longer sign in.
              <button className={btnDanger} onClick={() => remove(u)} data-testid={`login-delete-yes-${u.id}`}>Remove</button>
              <button className={btnGhost} onClick={() => setRemoving(null)}>Keep</button>
            </div>}
            {editing === u.id && <AccessEditor user={u} onCancel={() => setEditing(null)} onSaved={async () => { setEditing(null); await refresh(); showToast?.("Position saved; it applies at their next sign-in"); }} />}
          </div>
        ))}
      </div>
    </div>
  );
}
