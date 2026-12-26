import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { noSalesReason } from "../lib/noSales";
import { asDate } from "../lib/prepList";
import { canonicalStoreId } from "../lib/purchaseContract";
import { errorText, useSave } from "../lib/useSave";
import { alt, box, card, go } from "./BulkPrepSheetNew";
import { dayText } from "./OrderCycle";

// Dough Bot (Jeff 2026-12-25): dough balls needed by size and day at Rudd's and Papa's, what to mix today for which
// day, and the math. Provisional: it changes no par, prep list or stock. Owners and the Ops Lead only while Jeff tests
// it. Every number is the server's (backend/dough_plan.py); this page only shows it and takes the settings and counts.
const h1 = "font-display text-3xl font-bold text-jm-ink-strong", h2 = "font-display text-2xl font-bold text-jm-ink-strong", soft = "text-base text-jm-ink-2", strong = "text-lg font-bold text-jm-ink-strong";
const bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base", warn = "rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base", field = `${box} block min-h-[52px] w-full mt-1 font-normal`;
const cell = "py-2 pr-4 whitespace-nowrap", head = "py-2 pr-4 text-left font-semibold text-jm-ink-2";
const SIZES = ["small", "large"], NAME = { small: "Small", large: "Large" }, WEEK = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const at = (d, more) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...more });
const weekday = d => at(d, { weekday: "long" }), short = d => at(d, { weekday: "short", month: "short", day: "numeric" }), date = d => at(d, { month: "short", day: "numeric" });
const and = list => list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`, some = v => Number(v) > 0, isAmount = v => /^\d+(\.\d+)?$/.test(String(v).trim());

// Each setting in words. whole: a count, saved as a number; the rest keep the digits typed.
const FIELDS = [
  ["buffer_percent", "Buffer for the next open day", "% of an average day"], ["ahead_percent", "Buffer for the day after next", "% of an average day"],
  ["min_rest_hours", "Rest before use", "hours", true], ["best_until_hours", "At its best until", "hours", true], ["toss_hours", "Toss after", "hours", true],
  ["small_oz", "Small ball", "oz"], ["large_oz", "Large ball", "oz"], ["batch_oz", "One batch weighs", "oz"], ["small_per_tray", "Small balls on a tray", "balls", true], ["large_per_tray", "Large balls on a tray", "balls", true]];
const LABEL = { closed_weekdays: "Closed days", ...Object.fromEntries(FIELDS.map(([id, label]) => [id, label])) };
const names = ids => and(ids.map(id => LABEL[id].toLowerCase()));

// What was typed and not saved yet is kept while another page is open: drafts is the App's store.
function useKept(drafts, key, empty) {
  const [value, setValue] = useState(() => drafts?.get(key) ?? empty);
  return [value, next => { if (drafts) { if (next === empty) drafts.delete(key); else drafts.set(key, next); } setValue(next); }];
}

const whole = (d, rid) => d?.store_id === canonicalStoreId(rid) && (d.reason === "on_hold" || (d.settings?.values && d.count && Array.isArray(d.lot_days) && (d.available === false || (Array.isArray(d.week) && d.missing && d.sales))));
const Alert = ({ text }) => text ? <p role="alert" className={bad}>{text}</p> : null;

// One size's sum, the way a person would do it by hand. Balls are whole, so a part of one rounds up.
export function sums(size, m) {
  return m.checks.map(c => { const total = Math.round((Number(c.level) - Number(c.ready) + Number(c.short_before)) * 10) / 10; return { key: `${size}:${c.why}`, decided: m.decided_by === c.why, mix: c.mix,
    text: `${weekday(c.day)} needs ${c.level}. ${some(c.ready) ? `${c.ready} on hand will still be good then` : "Nothing on hand will be left for it"}${some(c.short_before) ? `, and the days before it run ${c.short_before} short` : ""}.`,
    math: `${c.level} − ${c.ready}${some(c.short_before) ? ` + ${c.short_before}` : ""} = ${total === c.mix ? c.mix : total < 0 ? `${total}, so none` : `about ${total}, so ${c.mix}`}` }; });
}

// What someone needs to know about today's dough whether or not anything can be mixed.
function DoughNow({ row, plan }) {
  const resting = SIZES.filter(s => some(row.resting[s]));
  return <>{!!resting.length && <p className="text-base text-jm-ink">Still resting, not ready today: {and(resting.map(s => `${row.resting[s]} ${s}`))}.</p>}
    {SIZES.filter(s => some(row.short_today[s])).map(s => <p key={s} className={warn}>{NAME[s]}: {row.on_hand[s]} ready and about {row.expected[s]} to sell, so today may run {row.short_today[s]} short. Dough mixed now won't be rested in time.</p>)}
    <TooOld plan={plan} /></>;
}
const TooOld = ({ plan }) => SIZES.filter(s => some(plan.too_old_now[s])).map(s => <p key={s} className={warn}>{plan.too_old_now[s]} {s} balls are past the toss time. They aren't counted on.</p>);

function MixToday({ d, onSettings }) {
  const title = <h2 className={h2}>What to mix {d.day === d.today ? "today" : `on ${dayText(d.day)}`}</h2>, row = d.plan?.days[0];
  if (!d.plan) return <section className={`${card} p-5 space-y-3`} aria-label="What to mix">{title}<p className={warn}>Not set yet: {names(d.missing.plan)}. The plan shows once these are in.</p><button type="button" className={go} onClick={onSettings}>Open the settings</button></section>;
  if (row?.day !== d.day) return <section className={`${card} p-5 space-y-3`} aria-label="What to mix">{title}<p className="text-lg text-jm-ink">Closed.{row ? ` The next mixing day is ${dayText(row.day)}.` : ""}</p><TooOld plan={d.plan} /></section>;
  const mix = row.mix, waits = mix?.no_sales, basis = d.stale ? "" : d.count.lots ? "Worked out from this morning's count." : `Nobody has counted this morning, so this assumes ${d.sales.open_days ? "the usual dough from ordinary weeks" : "nothing"} is on hand. Count below to make it exact.`;
  const first = !d.stale && !!d.plan.count_first.length && <p className={warn}>{and(d.plan.count_first.map(dayText))} {d.plan.count_first.length === 1 ? "has its own number or is closed" : "have their own numbers or are closed"}. Dough already mixed with that in mind isn't in these numbers, so count the dough before you mix.</p>;
  if (!mix || waits) return <section className={`${card} p-5 space-y-3`} aria-label="What to mix">{title}{first}<p className={warn}>{waits ? `There are no sales to go by for ${and(waits.map(dayText))}. Type what you expect to sell, both sizes, under Days that are different.` : "Dough mixed now wouldn't be rested, or would be too old, on every open day it could be for, so mix nothing."}</p>
    <DoughNow row={row} plan={d.plan} />{waits && <button type="button" className={go} onClick={onSettings}>Open the settings</button>}</section>;
  const trays = SIZES.filter(s => row.trays?.[s] != null).map(s => `${row.trays[s]} ${s}`);
  return <section className={`${card} p-5 space-y-3`} aria-label="What to mix" data-testid="mix-today">{title}{first}
    <p className="text-lg text-jm-ink">{mix.for === mix.next ? `For ${dayText(mix.for)}.` : `Mostly for ${dayText(mix.for)}, and enough that ${weekday(mix.next)} is covered.`}{mix.only.length ? ` ${and(mix.only.map(weekday))} counts on it too, because dough mixed later won't be ready in time.` : ""}</p>
    <div className="flex flex-wrap gap-8">{SIZES.map(s => <p key={s} data-testid={`mix-${s}`}><span className="font-display text-6xl font-bold text-jm-ink-strong">{mix.sizes[s].mix}</span> <span className="text-lg text-jm-ink">{s} balls</span></p>)}</div>
    <p className="text-base text-jm-ink">{row.batches != null ? `About ${row.batches} batches by weight.` : `Batches need: ${names(d.missing.batches)}.`} {trays.length ? `Trays: ${and(trays)}.` : ""}{d.missing.trays.length ? ` Trays need: ${names(d.missing.trays)}.` : ""}</p>
    <p className={soft}>{basis}</p>
    <DoughNow row={row} plan={d.plan} />
    <div data-testid="mix-math"><h3 className={strong}>The math</h3>
      {mix.for !== mix.next && d.settings.values.ahead_percent != null && <p className={soft}>{weekday(mix.for)} is sized here with the {Number(d.settings.values.ahead_percent)}% buffer, because dough can still be added the day before. {weekday(mix.next)} gets the full {Number(d.settings.values.buffer_percent)}%.</p>}{SIZES.map(s => <div key={s} className="border-t border-jm-line mt-2 pt-2"><b className="text-base text-jm-ink-strong">{NAME[s]}: {row.on_hand[s]} on hand this morning, about {row.expected[s]} sell today</b>
      {sums(s, mix.sizes[s]).map(x => <p key={x.key} className={`text-base ${x.decided ? "text-jm-ink-strong font-semibold" : "text-jm-ink-2"}`}>{x.text} <span className="whitespace-nowrap">{x.math}</span>{x.decided && mix.sizes[s].checks.length > 1 ? " (this one decides)" : ""}</p>)}</div>)}</div>
  </section>;
}

function Count({ d, rid, drafts, onSaved }) {
  const { run, busy, error, clear } = useSave(`dough-count:${rid}:${d.day}`, drafts), saved = Object.fromEntries((d.count.lots || []).map(l => [l.mixed_on, l]));
  const [typed, setTyped] = useKept(drafts, `dough-count:${rid}:${d.day}`, null), base = typed?.base ?? d.count.revision, value = (day, s) => typed?.[`${day}:${s}`] ?? (saved[day] ? String(saved[day][s]) : ""), days = d.lot_days, ready = days.every(day => SIZES.every(s => /^\d{1,4}$/.test(value(day, s).trim())));
  async function save() {
    const body = { expected_revision: base, day: d.day, lots: days.map(day => ({ mixed_on: day, small: Number(value(day, "small")), large: Number(value(day, "large")) })) };
    if (await run("count", () => ({ body }), a => api.saveDoughCount(rid, a.body, a.key), (r, a) => r?.revision === a.body.expected_revision + 1, JSON.stringify(body))) { setTyped(null); onSaved(); }
  }
  if (!days.length) return null;
  return <section className={`${card} p-5 space-y-3`} aria-label="Count the dough"><h2 className={h2}>Count the dough before opening</h2>
    <p className={soft}>Balls on hand by the day they were mixed. Type 0 where there are none. This count is only for Dough Bot; the nightly count doesn't change.</p>
    <div className="overflow-x-auto"><table className="text-base"><thead><tr><th scope="col" className={head}>Mixed on</th>{SIZES.map(s => <th key={s} scope="col" className={head}>{NAME[s]}</th>)}</tr></thead>
      <tbody>{days.map(day => <tr key={day} className="border-t border-jm-line"><th scope="row" className={`${cell} text-left text-jm-ink-strong`}>{dayText(day)}</th>{SIZES.map(s => <td key={s} className={cell}><input aria-label={`${NAME[s]} mixed ${short(day)}`} inputMode="numeric" className={`${box} w-24 min-h-[52px]`} value={value(day, s)} disabled={!!busy || !d.can_save} onChange={e => { clear(); setTyped({ base, ...typed, [`${day}:${s}`]: e.target.value }); }} /></td>)}</tr>)}</tbody></table></div>
    <Alert text={error?.text} />
    {base !== d.count.revision && !busy && <p className={warn}>This count was saved again since you started. Undo what you typed to see what's saved now.</p>}
    {d.can_save ? <div className="flex flex-wrap gap-3"><button type="button" className={go} disabled={!!busy || !ready} onClick={save}>{busy ? "Saving…" : d.count.lots ? "Save the count again" : "Save the count"}</button>{typed && <button type="button" className={alt} disabled={!!busy} onClick={() => { setTyped(null); clear(); }}>Undo what I typed</button>}</div> : <p className={warn}>Counts can be saved once Dough Bot's tables are added to this server.</p>}
  </section>;
}

function WeekAhead({ d }) {
  const mixes = Object.fromEntries((d.plan?.days || []).map(r => [r.day, r])), pars = !d.missing.par.length;
  const thin = (d.plan?.days || []).filter(r => r.day !== d.day).flatMap(r => SIZES.filter(s => some(r.short_today[s])).map(s => `${short(r.day)}, ${r.short_today[s]} ${s}`));
  return <section className={`${card} p-5`} aria-label="The week ahead" data-testid="week-ahead"><h2 className={h2}>The week ahead</h2>
    <p className={soft}>{pars ? "Needed is rested balls ready when the store opens." : `Only what usually sells shows until these are set: ${names(d.missing.par)}.`}{d.plan ? " Mix numbers after today assume each day sells as expected." : ""}</p>
    {!!thin.length && <p className={`${warn} mt-3`}>Dough may run short: {thin.join("; ")}.</p>}
    <div className="overflow-x-auto mt-3"><table className="w-full text-base"><thead><tr>{["Day", ...(pars ? ["Needed, small", "Needed, large"] : ["Usually sells, small", "Usually sells, large"]), ...(d.plan ? ["Mix, small", "Mix, large", "Mostly for"] : [])].map(t => <th key={t} scope="col" className={head}>{t}</th>)}</tr></thead>
      <tbody>{d.week.map(w => { const mix = mixes[w.day]?.mix; return <tr key={w.day} className="border-t border-jm-line text-jm-ink-strong" data-testid={`week-${w.day}`}><th scope="row" className={`${cell} text-left`}>{short(w.day)}{w.uncertain ? <span className="block text-jm-warn">Uncertain</span> : ""}</th>
        {!w.open ? <td className={`${cell} text-jm-ink-2`} colSpan={d.plan ? 5 : 2}>Closed</td> : <>{SIZES.map(s => <td key={s} className={`${cell} font-bold`}>{(pars ? w.sizes[s]?.balls : w.sizes[s]?.expected) ?? "No sales to go by"}</td>)}
          {d.plan && (mix && !mix.no_sales ? <>{SIZES.map(s => <td key={s} className={cell}>{mix.sizes[s].mix}</td>)}<td className={cell}>{weekday(mix.for)}</td></> : <td className={`${cell} text-jm-ink-2`} colSpan={3}>{mix ? `Waits for a number for ${and(mix.no_sales.map(short))}` : "Nothing to mix"}</td>)}</>}</tr>; })}</tbody></table></div>
    {pars && <details className="mt-3"><summary className="min-h-[44px] text-lg font-bold text-jm-ink-strong cursor-pointer">How each day's number comes out</summary>
      <p className={soft}>The average of the last 4 same weekdays, plus the buffer, but never above the busiest day of the last 8 weeks. A number typed for a day isn't held to that.</p>
      <div className="overflow-x-auto"><table className="text-base"><thead><tr>{["Day", "Size", "Last 4", "Average", "Buffer", "Together", "Busiest day", "Needed"].map(t => <th key={t} scope="col" className={head}>{t}</th>)}</tr></thead>
        <tbody>{d.week.filter(w => w.open).flatMap(w => SIZES.filter(s => w.sizes[s]).map(s => { const m = w.sizes[s]; return <tr key={`${w.day}:${s}`} className="border-t border-jm-line text-jm-ink"><th scope="row" className={`${cell} text-left`}>{short(w.day)}</th><td className={cell}>{NAME[s]}</td>
          <td className={cell}>{m.typed ? "Typed in" : m.same.map(([, n]) => n).join(", ")}{!m.typed && m.same.length < 4 ? ` (only ${m.same.length})` : ""}</td><td className={cell}>{m.expected}</td><td className={cell}>{Number(m.percent)}% of {m.average_day} = {m.buffer}</td><td className={cell}>{m.before_cap}</td><td className={cell}>{m.busiest_day ? `${m.busiest} on ${date(m.busiest_day)}${m.capped ? ", so held to it" : ""}` : "No sales yet"}</td><td className={`${cell} font-bold text-jm-ink-strong`}>{m.balls}</td></tr>; }))}</tbody></table></div></details>}
  </section>;
}

const formOf = v => ({ ...Object.fromEntries(FIELDS.map(([id]) => [id, v[id] == null ? "" : String(isAmount(v[id]) ? Number(v[id]) : v[id])])), closed_weekdays: v.closed_weekdays, approved: v.approved, days: v.days.map(x => ({ ...x, small: x.small ?? "", large: x.large ?? "" })) });
// What is sent. A box left empty is a value nobody has set, never zero.
export function bodyOf(form) {
  const wrong = FIELDS.filter(([id, , , count]) => form[id].trim() && !(count ? /^\d+$/ : /^\d+(\.\d+)?$/).test(form[id].trim())).map(([, label]) => label);
  if (wrong.length) return { problem: `Use a plain number for ${and(wrong)}.` };
  const none = FIELDS.filter(([id]) => !id.endsWith("_percent") && form[id].trim() && !Number(form[id])).map(([, label]) => label);
  if (none.length) return { problem: `${and(none)} can't be 0. Leave a box empty when nobody has set it.` };
  if (form.days.some(x => !x.date)) return { problem: "Pick the date for each day that is different." };
  if (form.days.some(x => !x.closed && [x.small, x.large].some(n => String(n).trim() && !/^\d+$/.test(String(n).trim())))) return { problem: "Use whole numbers for what a day will sell." };
  const n = v => String(v).trim() === "" ? null : Number(v), values = Object.fromEntries(FIELDS.map(([id, , , count]) => [id, form[id].trim() === "" ? null : count ? Number(form[id]) : form[id].trim()]));
  return { body: { ...values, closed_weekdays: form.closed_weekdays, approved: form.approved.filter(id => (id === "closed_weekdays" ? form.closed_weekdays : values[id]) != null),
    days: form.days.map(x => ({ date: x.date, closed: !!x.closed, small: x.closed ? null : n(x.small), large: x.closed ? null : n(x.large), note: x.note || "" })) } };
}

function Settings({ d, rid, drafts, onSaved, open, setOpen }) {
  const { run, busy, error, clear } = useSave(`dough-settings:${rid}`, drafts), [draft, setDraft] = useKept(drafts, `dough-settings:${rid}`, null), [problem, setProblem] = useState(""), form = draft || { ...formOf(d.settings.values), base: d.settings.revision }, off = !!busy || !d.can_save;
  const set = next => { clear(); setProblem(""); setDraft({ ...form, ...next }); }, day = (i, next) => set({ days: form.days.map((x, k) => k === i ? { ...x, ...next } : x) });
  // A new value is provisional until someone approves that value, so changing one takes its approval off.
  const change = (id, value) => set({ [id]: value, approved: form.approved.filter(x => x !== id) }), approve = id => set({ approved: form.approved.includes(id) ? form.approved.filter(x => x !== id) : [...form.approved, id] });
  async function save() {
    const made = bodyOf(form); if (made.problem) { setProblem(made.problem); return; }
    const body = { expected_revision: form.base, settings: made.body };   // the settings these changes were made to, so nobody else's are written over
    if (await run("settings", () => ({ body }), a => api.saveDoughSettings(rid, a.body, a.key), (r, a) => r?.revision === a.body.expected_revision + 1, JSON.stringify(body))) { setDraft(null); onSaved(); }
  }
  const state = (id, value) => { const has = id === "closed_weekdays" ? value != null : !!value.trim(), yes = form.approved.includes(id);
    return has ? <label className={`flex items-center gap-2 min-h-[44px] text-base font-semibold ${yes ? "text-jm-ok" : "text-jm-warn"}`}><input type="checkbox" className="w-5 h-5" aria-label={`${LABEL[id]} approved`} checked={yes} disabled={off} onChange={() => approve(id)} />{yes ? "Approved" : "Provisional"}</label> : <span className="flex items-center min-h-[44px] text-base font-semibold text-jm-bad">Missing</span>; };
  const closed = form.closed_weekdays || [];
  return <section className={`${card} p-5`} aria-label="Dough settings"><button type="button" className="w-full text-left min-h-[44px]" aria-expanded={open} onClick={() => setOpen(!open)}><span className={h2}>Settings for this store</span><span className={`block ${soft}`}>{open ? "Hide" : "Show"}{d.settings.recorded_at ? `. Last saved ${asDate(d.settings.recorded_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ". Nothing is set yet"}</span></button>
    {open && <div className="mt-3 space-y-5">{!d.can_save && <p className={warn}>Settings can be saved once Dough Bot's tables are added to this server.</p>}
      <fieldset disabled={off}><legend className={strong}>Closed days</legend><div className="flex flex-wrap gap-2 mt-2">{WEEK.map((name, i) => <button key={name} type="button" aria-pressed={closed.includes(i)} className={`${alt} ${closed.includes(i) ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} onClick={() => { const left = closed.filter(x => x !== i); change("closed_weekdays", closed.includes(i) ? (left.length ? left : null) : [...closed, i].sort()); }}>{name}</button>)}
        <button type="button" aria-pressed={form.closed_weekdays != null && !closed.length} className={`${alt} ${form.closed_weekdays != null && !closed.length ? "!border-jm-accent !bg-jm-accent-soft" : ""}`} onClick={() => change("closed_weekdays", form.closed_weekdays != null && !closed.length ? null : [])}>Open every day</button></div>{state("closed_weekdays", form.closed_weekdays)}</fieldset>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{FIELDS.map(([id, label, unit]) => <div key={id}><label className="text-base font-semibold text-jm-ink-strong">{label} <span className="font-normal text-jm-ink-2">({unit})</span><input aria-label={label} inputMode="decimal" className={field} value={form[id]} disabled={off} onChange={e => change(id, e.target.value)} /></label>{state(id, form[id])}</div>)}</div>
      <div><h3 className={strong}>Days that are different</h3><p className={soft}>A holiday, a big order or odd hours. Mark the day closed, or type the balls you expect to sell in place of the average. Left empty, the average stands.</p>
        {form.days.map((x, i) => <div key={i} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap items-end gap-3"><label className="text-base font-semibold text-jm-ink-strong">Date<input type="date" aria-label={`Date of day ${i + 1}`} className={field} value={x.date} disabled={off} onChange={e => day(i, { date: e.target.value })} /></label>
          <label className="flex items-center gap-2 min-h-[52px] text-base font-semibold text-jm-ink-strong"><input type="checkbox" className="w-5 h-5" aria-label={`Day ${i + 1} closed`} checked={!!x.closed} disabled={off} onChange={() => day(i, { closed: !x.closed })} />Closed</label>
          {!x.closed && SIZES.map(s => <label key={s} className="text-base font-semibold text-jm-ink-strong">{NAME[s]}<input aria-label={`${NAME[s]} expected on day ${i + 1}`} inputMode="numeric" className={`${box} block w-24 min-h-[52px] mt-1 font-normal`} value={x[s]} disabled={off} onChange={e => day(i, { [s]: e.target.value })} /></label>)}
          <button type="button" className={alt} disabled={off} aria-label={`Take off day ${i + 1}`} onClick={() => set({ days: form.days.filter((_, k) => k !== i) })}>Take off</button></div>)}
        <button type="button" className={`${alt} mt-3`} disabled={off || form.days.length >= 60} onClick={() => set({ days: [...form.days, { date: "", closed: false, small: "", large: "", note: "" }] })}>Add a day</button></div>
      <Alert text={problem || error?.text} />
      {form.base !== d.settings.revision && !busy && <p className={warn}>These settings were saved again since you started. Undo your changes to see what's saved now.</p>}
      <div className="flex flex-wrap gap-3"><button type="button" className={go} disabled={off || !draft} onClick={save}>{busy ? "Saving…" : "Save the settings"}</button>{draft && <button type="button" className={alt} disabled={!!busy} onClick={() => { setDraft(null); setProblem(""); clear(); }}>Undo my changes</button>}</div>
    </div>}</section>;
}

const LEFT = { gluten_free: "gluten-free crust, bought in", size_option: "no size in its name, so only the size picked for it is counted", unknown: "not counted" };
function Counted({ d }) {
  const second = r => r.why === "unknown" || (r.why === "size_option" && !!d.sales.no_size.length), odd = d.left_out.filter(second);   // a pizza sold with no size picked wasn't counted either
  return <section className={`${card} p-5`} aria-label="What was counted"><h2 className={h2}>What was counted</h2>
    <p className={soft}>Toast sales from {d.sales.from ? `${date(d.sales.from)} to ${date(d.sales.through)}, ${d.sales.open_days} open days` : "no days"}. The lists below cover the last 4 weeks. Items typed in by hand on the register aren't seen here, so their dough isn't counted.</p>
    {!!odd.length && <div className="mt-3"><h3 className={strong}>Looks like dough, not counted</h3>{odd.map(r => <p key={r.name} className="text-base text-jm-ink border-t border-jm-line py-1.5">{r.name}: {r.sold} sold</p>)}</div>}
    <details className="mt-3"><summary className="min-h-[44px] text-lg font-bold text-jm-ink-strong cursor-pointer">Every item and the balls it takes</summary>
      {d.counted.map(r => <p key={`${r.name}:${r.small}:${r.large}`} className="text-base text-jm-ink border-t border-jm-line py-1.5">{r.name}: {and(SIZES.filter(s => r[s]).map(s => `${r[s]} ${s}`))} each, {r.sold} sold</p>)}
      {d.left_out.filter(r => !second(r)).map(r => <p key={r.name} className="text-base text-jm-ink-2 border-t border-jm-line py-1.5">{r.name}: {LEFT[r.why]}, {r.sold} sold</p>)}</details></section>;
}

export function DoughPage({ rid, drafts }) {
  const [data, setData] = useState(null), [error, setError] = useState(""), [day, setDay] = useState(null), [epoch, setEpoch] = useState(0), [open, setOpen] = useState(() => !!drafts?.get(`dough-settings:${rid}`)), reads = useRef(0), settings = useRef(null);
  useEffect(() => {
    const mine = ++reads.current; setError("");
    Promise.resolve().then(() => api.dough(rid, day)).then(d => { if (!whole(d, rid)) throw new Error("The answer wasn't complete."); if (mine !== reads.current) return; const why = !d.available && noSalesReason(d); if (why) setError(why); setData(old => !why || !old?.available ? d : { ...old, stale: true, ...(d.day === old.day ? { settings: d.settings, count: d.count, can_save: d.can_save } : {}) });   // what was saved still shows; only the numbers are older
       }).catch(e => { if (mine === reads.current) setError(`Couldn't read the dough numbers: ${errorText(e)}.`.replace(/\.\.$/, ".")); });
    return () => { reads.current += 1; };
  }, [rid, day, epoch]);
  const again = () => setEpoch(n => n + 1), d = data?.available ? data : null, s = d?.sales;
  const forms = data?.reason !== "on_hold";   // without sales the dough can still be counted and the settings changed
  const back = n => { const x = new Date(`${data.today}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - n); return x.toISOString().slice(0, 10); };
  return <div className="space-y-4" data-testid="dough-page">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className={h1}>Dough Bot</h1><p className={soft}>Dough balls needed, and what to mix for which day, from Toast sales.</p></div>
      <div className="flex flex-wrap items-end gap-3">{data?.today && <label className="text-base font-semibold text-jm-ink-strong">Day<input type="date" aria-label="Day to show" className={field} value={day || data.today} min={back(28)} max={data.today} onChange={e => { if (e.target.value) setDay(e.target.value === data.today ? null : e.target.value); }} /></label>}<button type="button" className={alt} onClick={again}>Refresh</button></div></div>
    {!(data && !data.available && data.reason === "on_hold") && <p className={warn} data-testid="provisional">Provisional. These numbers aren't approved yet. Nothing here changes a par, a prep list or stock.</p>}
    {error && <div role="alert" className={`${bad} flex flex-wrap justify-between items-center gap-3`}><span>{error}{d ? ` The numbers below are for ${dayText(d.day)}, from the last time it could be read, so they leave out anything saved since.` : ""}</span><button type="button" className={alt} onClick={again}>Try again</button></div>}
    {!data ? !error && <p role="status" className="text-base">Loading…</p> : !d && !forms ? <p role="status" className="text-lg text-jm-ink">Dough at this store is on hold while Rudd's and Papa's go first.</p> : !d ? <>
      <p role="status" className={`${card} p-5 text-lg text-jm-ink`}>{error ? "" : "Toast sales aren't set up for this store yet. "}No dough numbers can be worked out without sales. You can still count the dough and change the settings.</p>
      <Count key={`${rid}:${data.day}`} d={data} rid={rid} drafts={drafts} onSaved={again} />
      <Settings key={rid} d={data} rid={rid} drafts={drafts} onSaved={again} open={open} setOpen={setOpen} /></> : <>
      {!!s.not_in.length && <p className={warn}>Toast sales aren't all in for {and(s.not_in.map(short))}. The averages use the days that are in.</p>}
      {!!s.no_size.length && <p className={warn}>More pizzas sold than sizes picked on {and(s.no_size.map(short))}, so some balls are missed and those days are uncertain. The Toast menu may have changed.</p>}
      {!!s.extra_size.length && <p className={warn}>More sizes picked than pizzas known to need one on {and(s.extra_size.map(x => `${short(x.day)} (${x.pizzas} more)`))}, so those days may be too high and are uncertain. There may be a new pizza on the menu, or one counted twice.</p>}
      {!!s.both_ways.length && <p className={warn}>Pizzas sold both with a size in the name and with a size picked on {and(s.both_ways.map(x => `${short(x.day)} (${x.pizzas})`))}. If any of those were one pizza, it's counted twice or another's size is wrong, so numbers that rest on those days are marked uncertain.</p>}
      {!!s.quiet.length && <p className={warn}>Few or no orders came in on {and(s.quiet.map(short))}, so those days are left out of the averages. If the store was closed, add the day as closed under Days that are different. If it was open and just slow, add it there without Closed and with no numbers, and what it sold counts.</p>}
      {!!s.review.length && <p className={soft}>Toast marked {and(s.review.map(short))} for a check. {s.review.length === 1 ? "Its" : "Their"} sales still count, and numbers that rest on {s.review.length === 1 ? "it" : "them"} are marked uncertain.</p>}
      <MixToday d={d} onSettings={() => { setOpen(true); settings.current?.scrollIntoView?.({ behavior: "smooth" }); }} />
      <Count key={`${rid}:${d.day}`} d={d} rid={rid} drafts={drafts} onSaved={again} />
      <WeekAhead d={d} />
      <div ref={settings}><Settings key={rid} d={d} rid={rid} drafts={drafts} onSaved={again} open={open} setOpen={setOpen} /></div>
      <Counted d={d} /></>}
  </div>;
}
