import React, { useEffect, useRef, useState } from "react";
import { storeMark } from "../theme/storeMark";
import { Lock } from "lucide-react";
import { RESTAURANTS } from "../lib/calc";
import { offeredStores } from "../lib/tabletStore";
import * as api from "../lib/api";
import { inpCls, btnAcc, btnGhost, cardCls } from "./common";

const PIN = /^[0-9]{4,5}$/;
const bigBox = "min-h-[64px] !text-xl";
const detail = (e, fallback) => {
  const d = e?.response?.data?.detail;
  return typeof d === "string" ? d : d?.message || fallback;
};

// Employee sign-in: own name and PIN (Jeff 2026-10-30). The name is typed, with matches from 2
// letters on, so the store's roster is never listed. A first PIN from an owner is replaced here.
// large: the new screens' big buttons and boxes (Jeff 2026-12-21: "Large and easy to press like all others").
export function StaffSignIn({ rid, setRid, onSignedIn, large = false, stores = RESTAURANTS }) {
  const offered = offeredStores(stores);
  const remembered = api.rememberedStaff(rid);
  const [member, setMember] = useState(remembered ? { id: remembered.id, name: remembered.name } : null);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState([]);
  const [looked, setLooked] = useState("");   // the typed text the shown matches answer, so "no match" never shows early
  const [active, setActive] = useState(-1);   // the highlighted name in the dropdown (arrow keys)
  const [open, setOpen] = useState(true);     // Escape hides the dropdown without forgetting the matches
  const [pin, setPin] = useState("");
  const [newPin, setNewPin] = useState(null);   // set once the server asks for the employee's own PIN
  const [confirmPin, setConfirmPin] = useState("");
  const [remember, setRemember] = useState(!!remembered);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [lookupErr, setLookupErr] = useState("");   // the name lookup was refused (too many in a minute)
  const lookups = useRef(0);
  const attempts = useRef(0), pinBox = useRef(null);   // a store change, "Not you?" or leaving abandons a pending sign-in
  useEffect(() => () => { attempts.current += 1; }, []);

  useEffect(() => {
    attempts.current += 1; setBusy(false);   // a pending sign-in for the old store is abandoned
    const r = api.rememberedStaff(rid);
    setMember(r ? { id: r.id, name: r.name } : null); setRemember(!!r);
    setQuery(""); setMatches([]); setPin(""); setNewPin(null); setConfirmPin(""); setErr("");
  }, [rid]);

  useEffect(() => {
    const sequence = ++lookups.current;
    setActive(-1); setOpen(true);
    if (!rid || member || query.trim().length < 2) { setMatches([]); setLooked(""); setLookupErr(""); return undefined; }
    const typed = query.trim();
    const timer = setTimeout(() => {
      api.staffSignInNames(rid, typed)
        .then(names => { if (sequence === lookups.current) { setMatches(names); setLooked(typed); setActive(-1); setLookupErr(""); } })
        .catch(e => {
          if (sequence !== lookups.current) return;
          setMatches([]); setLooked("");
          setLookupErr([429, 503].includes(e?.response?.status) ? detail(e, "Names can't be looked up right now. Wait a minute and try again.") : "");
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [rid, member, query]);

  function pick(m) { setMember(m); setMatches([]); setLooked(""); setActive(-1); setTimeout(() => pinBox.current?.focus(), 0); }
  // The name box is a dropdown (Jeff 2026-12-21): matching names at this store open under it as they type,
  // from 2 letters on (the store's roster is still never listed); arrows move, Enter picks, Escape closes.
  function nameKeys(e) {
    if (!matches.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) { setOpen(true); setActive(e.key === "ArrowDown" ? 0 : matches.length - 1); return; }
      setActive(i => e.key === "ArrowDown" ? (i + 1) % matches.length : (i <= 0 ? matches.length : i) - 1);
    }
    else if (e.key === "Enter" && open && (active >= 0 || matches.length === 1)) {
      const m = matches[active >= 0 ? active : 0];   // a highlight left from earlier results never picks nothing
      if (m) { e.preventDefault(); pick(m); }
    }
    else if (e.key === "Escape") { setOpen(false); setActive(-1); }
  }

  function notMe() {
    attempts.current += 1; setBusy(false);
    api.rememberStaff(rid, null);
    setMember(null); setRemember(false); setQuery(""); setPin(""); setNewPin(null); setConfirmPin(""); setErr("");
  }

  async function signIn() {
    if (busy) return;
    setErr("");
    if (!rid) { setErr("Pick your restaurant first"); return; }
    if (!member) { setErr("Type your name and pick it from the list"); return; }
    if (!PIN.test(pin)) { setErr("Your PIN is 4 or 5 digits"); return; }
    if (newPin !== null) {
      if (!PIN.test(newPin)) { setErr("Choose a new PIN of 4 or 5 digits"); return; }
      if (newPin !== confirmPin) { setErr("The two new PINs don't match"); return; }
    }
    setBusy(true);
    const attempt = ++attempts.current;
    try {
      const session = await api.staffSignIn(rid, { staff_member_id: member.id, pin, ...(newPin !== null ? { new_pin: newPin } : {}) });
      if (attempt !== attempts.current) return;   // abandoned: never keep or use this session
      api.keepStaffSession(session);
      api.rememberStaff(rid, remember ? member : null);
      setPin(""); setNewPin(null); setConfirmPin("");
      onSignedIn(session);
    } catch (e) {
      if (attempt !== attempts.current) return;
      const status = e?.response?.status;
      if (status === 409 && e?.response?.data?.detail?.code === "pin_change_required") { setNewPin(""); setErr(""); return; }
      setPin("");
      setErr(detail(e, status === 401 ? "Name or PIN not recognised" : "Couldn't sign in. Try again."));
    } finally { if (attempt === attempts.current) setBusy(false); }
  }

  const enter = (e) => { if (e.key === "Enter") signIn(); };
  return (
    <div className={`${cardCls} p-6`} data-testid="staff-sign-in">
      <div className="flex items-center gap-2 mb-4"><Lock size={16} style={{ color: "var(--jm-brand)" }} /><span className={`font-display font-bold text-slate-100 ${large ? "text-2xl" : ""}`}>Sign in with your name and PIN</span></div>
      {offered.length === 1 && rid === offered[0].id ? <p className={`mb-4 font-bold text-slate-100 ${large ? "text-xl" : ""}`} data-testid="staff-only-store">{offered[0].short}</p>
      : <div className={large ? "grid grid-cols-3 gap-2 mb-4" : "flex gap-2 mb-4 flex-wrap"}>
        {offered.map((r) => (
          <button key={r.id} onClick={() => setRid(r.id)} data-testid={`staff-store-${r.id}`}
            aria-pressed={rid === r.id}
            className={`${large ? "rounded-xl min-h-[72px] px-2 text-lg border-2" : "rounded-full px-4 py-2 text-sm border"} font-bold transition ${rid === r.id ? "text-jm-on-accent" : `bg-jm-surface ${large ? "text-jm-ink-strong border-jm-line-strong" : "text-slate-400 border-jm-line"}`}`}
            style={rid === r.id ? { background: storeMark(r.id), borderColor: storeMark(r.id) } : {}}>
            {r.short}
          </button>
        ))}
      </div>}
      {member ? (
        <div className="flex items-center gap-3 mb-3" data-testid="staff-sign-in-name">
          <span className={`font-bold text-slate-100 ${large ? "text-xl" : ""}`}>{member.name}</span>
          <button className={`${btnGhost} ${large ? "min-h-[56px] !text-base" : ""}`} onClick={notMe} data-testid="staff-not-me">Not you?</button>
        </div>
      ) : (
        <div className="mb-3 relative">
          <input className={`${inpCls} w-full ${large ? bigBox : ""}`} aria-label="Your name" placeholder="Start typing your name" autoComplete="off"
            role="combobox" aria-autocomplete="list" aria-expanded={open && matches.length > 0} aria-controls="staff-name-options"
            aria-activedescendant={open && active >= 0 && matches[active] ? `staff-name-option-${matches[active].id}` : undefined}
            value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={nameKeys} disabled={!rid} data-testid="staff-name-entry" />
          {open && matches.length > 0 && <ul id="staff-name-options" role="listbox" aria-label="Matching names"
            className="absolute left-0 right-0 top-full mt-1 z-10 rounded-lg border border-jm-line-strong bg-jm-surface shadow-lg overflow-hidden" data-testid="staff-name-matches">
            {matches.map((m, i) => (
              <li key={m.id} id={`staff-name-option-${m.id}`} role="option" aria-selected={i === active}
                className={`${large ? "min-h-[60px] text-lg flex items-center" : "min-h-[44px]"} px-3 py-3 font-bold text-slate-100 cursor-pointer ${i === active ? "bg-jm-bg" : ""}`}
                onMouseDown={(e) => e.preventDefault()} onClick={() => pick(m)} data-testid={`staff-name-${m.id}`}>{m.name}</li>
            ))}
          </ul>}
          {rid && query.trim().length === 1 && <p className="text-xs text-slate-400 mt-1" data-testid="staff-name-hint">Keep typing: names show from 2 letters.</p>}
          {rid && !matches.length && looked && looked === query.trim() && <p className="text-xs text-amber-300 mt-1" role="status" data-testid="staff-name-none">No one at this store matches. Check the spelling or the store, or ask your manager.</p>}
        </div>
      )}
      {/* The PIN box appears once a name is picked, with the cursor in it, so nothing moves under a tap (step E). */}
      {member && <input type="password" inputMode="numeric" autoComplete="off" aria-label={newPin === null ? "Your PIN" : "PIN you were given"}
        className={`${inpCls} w-full text-center text-xl tracking-[0.4em] mb-3 ${large ? bigBox : ""}`} placeholder="••••" maxLength={5} ref={pinBox}
        value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} onKeyDown={newPin === null ? enter : undefined} data-testid="staff-pin-entry" />}
      {newPin !== null && <div className="flex flex-col gap-2 mb-3" data-testid="staff-new-pin">
        <p className="text-sm text-slate-300">Choose your own PIN (4 or 5 digits). It can match your Toast clock-in code.</p>
        <input type="password" inputMode="numeric" autoComplete="off" aria-label="New PIN" className={`${inpCls} text-center text-xl tracking-[0.4em] ${large ? bigBox : ""}`}
          maxLength={5} value={newPin} onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))} data-testid="staff-new-pin-entry" />
        <input type="password" inputMode="numeric" autoComplete="off" aria-label="New PIN again" className={`${inpCls} text-center text-xl tracking-[0.4em] ${large ? bigBox : ""}`}
          maxLength={5} value={confirmPin} onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ""))} onKeyDown={enter} data-testid="staff-new-pin-confirm" />
      </div>}
      <label className={`flex items-center gap-2 text-slate-400 mb-4 ${large ? "text-base min-h-[48px]" : "text-sm"}`}>
        <input type="checkbox" className={large ? "w-6 h-6" : undefined} checked={remember} onChange={(e) => setRemember(e.target.checked)} data-testid="staff-remember-me" />
        Remember my name on this device
      </label>
      <button className={`${btnAcc} w-full justify-center ${large ? "min-h-[72px] !text-xl" : ""}`} onClick={signIn} disabled={busy} data-testid="staff-sign-in-button">{busy ? "Signing in…" : "Sign in"}</button>
      {(err || lookupErr) && <div className={`text-red-400 mt-3 ${large ? "text-base font-semibold" : "text-xs"}`} role="alert" data-testid="staff-error">{err || lookupErr}</div>}
    </div>
  );
}
