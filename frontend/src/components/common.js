import React from "react";

export const cardCls = "bg-jm-surface border border-jm-line rounded-xl";
export const inpCls = "bg-jm-field border border-jm-line-strong rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-[var(--jm-accent)] placeholder:text-slate-600 transition-colors";
export const btnAcc = "inline-flex items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-sm font-semibold bg-jm-accent text-jm-on-accent hover:brightness-110 active:scale-[0.98] transition disabled:opacity-40 disabled:cursor-not-allowed";
export const btnGhost = "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold bg-jm-surface-3 text-slate-300 border border-jm-line-strong hover:border-[var(--jm-accent)] hover:text-white active:scale-[0.98] transition disabled:opacity-40 disabled:cursor-not-allowed";
export const btnDanger = "inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-red-500/10 text-red-400 border border-red-500/30 hover:bg-red-500/20 transition disabled:opacity-40";

export function Field({ label, children, className = "" }) {
  return (
    <label className={`flex flex-col gap-1 text-xs text-slate-400 font-semibold ${className}`}>
      {label}{children}
    </label>
  );
}

export function SectionLabel({ children, className = "" }) {
  return (
    <div className={`text-[11px] uppercase tracking-[0.08em] text-slate-500 font-bold mb-2 ${className}`}>{children}</div>
  );
}

export function EmptyState({ text, good }) {
  return (
    <div className={`text-center py-14 px-5 rounded-xl border border-dashed text-sm ${good ? "text-emerald-400 border-emerald-500/40 bg-emerald-500/5" : "text-slate-500 border-jm-line-strong bg-jm-surface"}`}>
      {text}
    </div>
  );
}

const TONES = {
  normal: { border: "var(--jm-line)", color: "var(--jm-ink-strong)" },
  warn: { border: "var(--jm-warn)", color: "var(--jm-warn)" },
  good: { border: "var(--jm-ok)", color: "var(--jm-ok)" },
  bad: { border: "var(--jm-bad)", color: "var(--jm-bad)" },
};
export function MetricCard({ label, value, sub, tone = "normal", testId }) {
  const t = TONES[tone] || TONES.normal;
  return (
    <div data-testid={testId} data-tone={tone} className={`${cardCls} p-4 border-t-2`} style={{ borderTopColor: t.border }}>
      <div className="text-[10.5px] uppercase tracking-[0.06em] font-bold text-slate-500">{label}</div>
      <div className="text-[22px] font-extrabold mt-1 num" style={{ color: t.color }}>{value}</div>
      {sub && <div className="text-[11.5px] text-slate-500 mt-0.5">{sub}</div>}
    </div>
  );
}

export function PageTitle({ children, right }) {
  return (
    <div className="flex items-end justify-between gap-3 flex-wrap pb-3 mb-5 border-b border-jm-line">
      <div className="flex items-center gap-3">
        <span className="w-1.5 h-6 rounded-full" style={{ background: "var(--jm-accent)" }} />
        <h2 className="font-display text-xl font-bold text-slate-100 tracking-tight">{children}</h2>
      </div>
      {right}
    </div>
  );
}

export function Banner({ title, right }) {
  return (
    <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-2.5 rounded-lg mb-2 border-l-4 bg-jm-surface-2 border border-jm-line" style={{ borderLeftColor: "var(--jm-accent)" }}>
      <div className="font-display text-sm font-bold text-slate-100">{title}</div>
      <div className="flex items-center gap-2">{right}</div>
    </div>
  );
}

export function Pill({ children, color = "var(--jm-mid)", bg = "var(--jm-mid-soft)", testId }) {
  return (
    <span data-testid={testId} className="text-[11px] px-2 py-0.5 rounded-full font-bold inline-block" style={{ color, background: bg }}>
      {children}
    </span>
  );
}
