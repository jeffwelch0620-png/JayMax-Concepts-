import React, { useCallback, useEffect, useState } from "react";
import { Users, Plus, Trash2 } from "lucide-react";
import { PageTitle, cardCls, inpCls, btnAcc, btnGhost, btnDanger, Pill, EmptyState } from "./common";
import * as api from "../lib/api";
import { LoginsPanel } from "./LoginsPanel";
import { StaffSignInPanel } from "./StaffSignInPanel";

const ROLES = [
  { id: "cook", label: "Cook" },
  { id: "night_manager", label: "Night manager (nightly count)" },
  { id: "prep_tablet", label: "Prep tablet" },
  { id: "owner_admin", label: "Owner / Admin" },
];

// Named staff roster tied to the shared PIN portal (StaffSheet): after entering the
// restaurant's PIN, staff claim a name from this list for task attribution.
// Roster roles confer no authentication or management authority. Managers and
// owners use a personal collaboration login through LoginsPanel/Login.
export function StaffTab({ rid, showToast, showLogins = true }) {
  const edits = api.currentSession()?.user?.role === "owner";   // positions.py edit_staff_list; a manager reads the list
  const [members, setMembers] = useState(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState("cook");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const refresh = useCallback(async () => {
    if (!rid) return;
    try { setMembers(await api.listStaffMembers(rid)); } catch { setMembers([]); }
  }, [rid]);
  useEffect(() => { refresh(); }, [refresh]);

  async function add() {
    setErr("");
    if (!name.trim()) { setErr("Enter a name"); return; }
    setBusy(true);
    try {
      await api.createStaffMember(rid, { name: name.trim(), role });
      setName("");
      await refresh();
      showToast?.("Staff member added");
    } catch (e) { setErr(e?.response?.data?.detail || "Couldn't add staff member"); }
    finally { setBusy(false); }
  }

  async function changeRole(m, newRole) {
    await api.updateStaffMember(rid, m.id, { name: m.name, role: newRole, active: m.active });
    await refresh();
  }

  async function toggleActive(m) {
    await api.updateStaffMember(rid, m.id, { name: m.name, role: m.role, active: !m.active });
    await refresh();
  }

  async function remove(m) {
    await api.deleteStaffMember(rid, m.id);
    await refresh();
  }

  return (
    <div className="fade-slide-in" data-testid="staff-tab">
      <PageTitle>Staff</PageTitle>
      {showLogins && edits && <LoginsPanel showToast={showToast} />}
      {api.isPostgres && <StaffSignInPanel rid={rid} showToast={showToast} rosterKey={members} />}
      <div className="font-display font-bold text-slate-100 mb-1">{api.staffPersonalLoginEnabled ? "Roster" : "PIN Roster"}</div>
      <div className="text-xs text-slate-500 -mt-2 mb-5">
        {api.staffPersonalLoginEnabled
          ? "Everyone who signs in to the employee screens. Deactivating someone or changing their role ends their sign-in. A night manager also opens this store's nightly count walkthrough; a prep tablet opens on Bulk prep where Bulk is made here, otherwise on Daily prep. Roster roles do not grant manager or owner access."
          : "Anyone who enters the shared PIN can claim a name from this list for Prep/Counts/Tasks. Roster roles do not grant manager or owner access. Use a personal email/password login for management."}
      </div>

      {!edits && <p className="text-sm text-slate-400 mb-4" data-testid="staff-list-read-only">An owner adds people and changes this list.</p>}
      {edits && <div className={`${cardCls} p-5 mb-6`} data-testid="add-staff-panel">
        <div className="font-display font-bold text-slate-100 mb-3">Add Staff Member</div>
        <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))" }}>
          <label className="flex flex-col gap-1 text-xs text-slate-400 font-semibold">Name
            <input className={inpCls} data-testid="staff-add-name" placeholder="e.g. Maria" value={name}
              onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-400 font-semibold">Role
            <select className={inpCls} data-testid="staff-add-role" value={role} onChange={(e) => setRole(e.target.value)}>
              {ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </label>
        </div>
        {err && <div className="text-red-400 text-xs mt-3">{err}</div>}
        <div className="mt-4 flex justify-end">
          <button className={btnAcc} onClick={add} disabled={busy} data-testid="staff-add-submit"><Plus size={14} /> {busy ? "Adding…" : "Add Staff Member"}</button>
        </div>
      </div>}

      <div>
        <div className="text-[11px] uppercase tracking-[0.08em] text-slate-500 font-bold mb-2">Roster</div>
        {!members || members.length === 0 ? (
          <EmptyState text="No staff members yet." />
        ) : (
          <div className="flex flex-col gap-2" data-testid="staff-member-list">
            {members.map((m) => (
              <div key={m.id} className={`${cardCls} p-3 flex items-center justify-between gap-3`} style={m.active ? {} : { opacity: 0.55 }} data-testid={`staff-member-${m.id}`}>
                <div className="flex items-center gap-2 flex-1">
                  <Users size={15} className="text-slate-500" />
                  <div className="font-bold text-slate-100 text-sm">{m.name}</div>
                  {!m.active && <Pill color="var(--jm-mid)" bg="var(--jm-mid-soft)">Inactive</Pill>}
                </div>
                {!edits ? <Pill>{ROLES.find((r) => r.id === m.role)?.label || m.role}</Pill> : <>
                <select className={inpCls} style={{ width: 160 }} data-testid={`staff-member-role-${m.id}`}
                  value={m.role} onChange={(e) => changeRole(m, e.target.value)}>
                  {ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                </select>
                <button className={btnGhost} onClick={() => toggleActive(m)} data-testid={`staff-member-toggle-${m.id}`}>
                  {m.active ? "Deactivate" : "Reactivate"}
                </button>
                <button className={btnDanger} onClick={() => remove(m)} data-testid={`staff-member-delete-${m.id}`}><Trash2 size={12} /></button></>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
