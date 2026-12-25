import React, { useState } from "react";
import { ArrowLeft, KeyRound, Mail } from "lucide-react";
import { authLogin } from "../lib/api";
import { chooseOldScreens, newScreensBuilt, newScreensOn } from "../lib/newScreens";

export function Login({ onLogin, onOpenStaff, notice }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [newLook, setNewLook] = useState(newScreensOn);
  // Someone sent here to use their own account, or signed out by the server, goes straight to the email form.
  const [byEmail, setByEmail] = useState(!!notice || !onOpenStaff);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;   // each press is one of the few tries the server allows
    setError(""); setBusy(true);
    try {
      const result = await authLogin(email, password);
      onLogin(result);
    } catch (err) {
      setError(err?.response?.data?.detail || "Unable to sign in");
    } finally { setBusy(false); }
  };
  const switchLook = () => { chooseOldScreens(newLook); setNewLook(!newLook); };
  // The new sign-in (Jeff 2026-12-21: "two buttons, one Email, the other PIN. Large and easy to press").
  if (newLook) {
    const field = "w-full min-h-[60px] rounded-xl bg-jm-field border-2 border-jm-line-strong text-jm-ink-strong text-lg px-4";
    const choice = "w-full min-h-[112px] rounded-2xl px-6 flex items-center gap-5 text-left bg-jm-accent text-jm-on-accent active:scale-[0.99] transition";
    return (
      <main className="min-h-screen bg-jm-bg flex items-center justify-center p-6" data-jm-theme="light" data-jm-store="owner" data-testid="sign-in">
        <div className="w-full max-w-md space-y-4">
          <h1 className="font-display text-3xl font-bold text-jm-ink-strong text-center mb-6">Sign in to JayMax</h1>
          {notice && !error && <p className="text-base rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-4" role="status" data-testid="login-notice">{notice}</p>}
          {!byEmail ? <>
            <button type="button" className={choice} onClick={() => setByEmail(true)} data-testid="sign-in-email">
              <Mail size={36} aria-hidden="true" /><span><b className="block font-display text-3xl leading-tight">Email</b><span className="text-base">Managers and owners</span></span></button>
            <button type="button" className={choice} onClick={onOpenStaff} data-testid="open-staff-pin-sign-in">
              <KeyRound size={36} aria-hidden="true" /><span><b className="block font-display text-3xl leading-tight">PIN</b><span className="text-base">Store staff</span></span></button>
          </> : <form onSubmit={submit} className="rounded-2xl border border-jm-line bg-jm-surface p-6 space-y-4">
            <label className="block text-base font-semibold text-jm-ink">Email
              <input className={`${field} mt-1`} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" autoFocus /></label>
            <label className="block text-base font-semibold text-jm-ink">Password
              <input className={`${field} mt-1`} type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></label>
            {error && <p className="text-base rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-4" role="alert">{error}</p>}
            <button className="w-full min-h-[64px] rounded-xl bg-jm-accent text-jm-on-accent text-xl font-bold" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
            {onOpenStaff && <button type="button" className="w-full min-h-[56px] rounded-xl border-2 border-jm-line-strong bg-jm-surface text-jm-ink-strong text-lg font-semibold flex items-center justify-center gap-2"
              onClick={() => { setError(""); setPassword(""); setByEmail(false); }} data-testid="sign-in-back"><ArrowLeft size={20} aria-hidden="true" />Back</button>}
          </form>}
          <button type="button" className="w-full min-h-[48px] text-base text-jm-ink-2 underline" onClick={switchLook} data-testid="login-switch-look">Use the old screen</button>
        </div>
      </main>
    );
  }
  return (
    <main className="min-h-screen bg-jm-bg text-slate-100 flex items-center justify-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-jm-line bg-jm-surface p-6 space-y-4">
        <div>
          <h1 className="font-display text-2xl font-bold">Sign in to JayMax</h1>
          <p className="text-sm text-slate-400 mt-1">Use your collaboration account.</p>
        </div>
        <input className="w-full rounded-lg bg-jm-bg border border-jm-line-strong p-3" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" autoComplete="email" />
        <input className="w-full rounded-lg bg-jm-bg border border-jm-line-strong p-3" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" autoComplete="current-password" />
        {notice && !error && <p className="text-sm text-amber-300" data-testid="login-notice">{notice}</p>}
        {error && <p className="text-sm text-red-300">{error}</p>}
        <button className="w-full rounded-lg bg-orange-500 text-slate-950 font-bold p-3" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        {onOpenStaff && (
          // A real button for staff on the store tablet (Jeff 2026-12-21), not small grey text.
          <button type="button" onClick={onOpenStaff} data-testid="open-staff-pin-sign-in"
            className="w-full min-h-[44px] rounded-lg border-2 border-orange-500 text-orange-300 font-bold p-3 flex items-center justify-center gap-2 hover:bg-orange-500 hover:text-slate-950 transition">
            <KeyRound size={16} aria-hidden="true" />Staff sign-in with PIN
          </button>
        )}
        {newScreensBuilt && <button type="button" className="w-full min-h-[44px] text-sm text-slate-400 underline" onClick={switchLook} data-testid="login-switch-look">Use the new screen</button>}
      </form>
    </main>
  );
}
