import React, { useState } from "react";
import { KeyRound } from "lucide-react";
import { authLogin } from "../lib/api";

export function Login({ onLogin, onOpenStaff, notice }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const submit = async (e) => {
    e.preventDefault();
    setError("");
    try {
      const result = await authLogin(email, password);
      onLogin(result);
    } catch (err) {
      setError(err?.response?.data?.detail || "Unable to sign in");
    }
  };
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
        <button className="w-full rounded-lg bg-orange-500 text-slate-950 font-bold p-3" type="submit">Sign in</button>
        {onOpenStaff && (
          // A real button for staff on the store tablet (Jeff 2026-12-21), not small grey text.
          <button type="button" onClick={onOpenStaff} data-testid="open-staff-pin-sign-in"
            className="w-full min-h-[44px] rounded-lg border-2 border-orange-500 text-orange-300 font-bold p-3 flex items-center justify-center gap-2 hover:bg-orange-500 hover:text-slate-950 transition">
            <KeyRound size={16} aria-hidden="true" />Staff sign-in with PIN
          </button>
        )}
      </form>
    </main>
  );
}
