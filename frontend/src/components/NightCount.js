import React, { useEffect, useMemo, useRef, useState } from "react";
import { Delete } from "lucide-react";
import * as api from "../lib/api";
import { DEFAULT_TIMEZONE, countStamp, remember } from "../lib/zoneCount";
import { STORE_CODES, hasUnit } from "../lib/bulkCountSheet";
import { prepTrackLabel, walkthroughFlows } from "../lib/prepTracks";
import { baseText } from "../lib/countChecks";
import { countDraft, countNight, draftOwner, keptChoice, keptNumbers, keptText, keptUnits, typed } from "../lib/countDraft";
import { FRACTIONS, NO_PLACE, REASONS, amountText, answerTo, answered, buildCount, filled, keptAnswers, lineState, question, saveTimes, savedTonight, toBody, totalText, unitKeys, unitOf } from "../lib/nightCount";

// The new nightly count (Jeff 2026-12-21; the look and steps are his count mockup). One area at a time
// with a number pad, a second look at an unusual number, and "can't count" with a reason in place of a
// made-up number. It is one walk through the store (Jeff 2026-12-23): the cooler, then the line, with Bulk and Daily
// together. Each prep list still gets its own count, so one Save makes one for each, and the night is only called done
// when all of them are in. The old screens stay in EveningZoneCount.js.

const detail = e => { const d = e?.response?.data?.detail;
  if (e?.request && !e.response) return "No answer from the server. Check the connection and try again; a count can't be saved twice.";
  return typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join("; ") : e?.message || "Request failed"; };
const partName = flow => flow ? prepTrackLabel(flow).replace(/ Prep$/, "") : "Prep";
const round = n => String(Math.round(n * 100) / 100);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const card = "bg-jm-surface border border-jm-line rounded-2xl";
const big = "w-full min-h-[60px] rounded-xl px-4 text-lg font-bold bg-jm-accent text-jm-on-accent disabled:opacity-40";
const plain = "w-full min-h-[52px] rounded-xl px-4 text-[17px] font-semibold bg-jm-surface text-jm-ink-strong border-2 border-jm-line-strong disabled:opacity-40";
const small = "min-h-[48px] rounded-xl px-4 text-base font-semibold bg-jm-surface text-jm-ink-strong border border-jm-line-strong";
const box = "w-full rounded-xl border border-jm-line-strong bg-jm-field text-jm-ink-strong text-base p-3";
// The same typed count, whatever order it was typed in.
const markOf = f => JSON.stringify(Object.keys(f || {}).sort().map(k => [k, f[k] && typeof f[k] === "object" ? Object.entries(f[k]).sort(([a], [b]) => a < b ? -1 : 1) : f[k]]));
const and = names => names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
const dayName = iso => new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });

// flows: the prep lists on this walk. before: the ones that already have a count tonight. landed: what was typed for the
// ones whose save was sent earlier, never confirmed, and turned out to be on the record.
export function NightCountWalk({ rid, setup, flows, by, scope, before = [], landed = {}, onPreview, onSave, onProgress, onNext, nextLabel, now, later = false, manager = false, held = null }) {
  const timezone = setup.policy?.timezone_name || DEFAULT_TIMEZONE;
  const clock = () => now?.() || new Date();
  const count = useMemo(() => buildCount({ code: STORE_CODES[rid], flows, setup }), [rid, flows, setup]);
  const { lines, rows, areas } = count, parts = count.flows, boxes = rows.flatMap(r => r.boxes);
  const lineOf = id => lines.find(l => l.id === id);

  // held: the App's store for saves not confirmed yet, so one whose answer was lost is still there after another page was
  // opened; the tablet's draft keeps it through a reload too. Saving the same numbers again repeats it and never makes a
  // second count.
  const own = useRef(new Map()), sent = held || own.current, heldAs = f => `save:night-count:${rid}:${f || "store"}:${countNight(timezone, clock())}`;
  const [draft] = useState(() => scope ? countDraft({ ...scope, flow: walkDraft(flows), timezone, now: clock() }) : null);
  // What was typed before on this tablet, and which parts of it are in: what was typed for a part when it was last saved.
  // When all of it is on the record already, this visit starts empty.
  const [start] = useState(() => {
    const was = draft?.read(), saved = was ? { ...(was.saved && typeof was.saved === "object" ? was.saved : {}), ...landed } : {};
    for (const f of was ? count.flows : []) { const a = was.pending?.[f || "store"]; if (a?.key && a.body && a.mark === partMark(was, count, f) && saved[f || "store"] !== a.mark && !sent.has(heldAs(f))) sent.set(heldAs(f), a); }
    if (!was || count.flows.some(f => saved[f || "store"] !== partMark(was, count, f))) return { kept: was || null, saved };
    draft.clear(); return { kept: null, saved: {} };
  });
  const { kept } = start, [savedAs, setSavedAs] = useState(start.saved), inSoFar = useRef(start.saved);
  const keys = boxes.map(b => b.key), ids = lines.map(l => l.id), starts = Object.fromEntries(boxes.map(b => [b.key, b.start]));
  const [entries, setEntries] = useState(() => ({ values: keptNumbers(kept?.values, keys), fracs: keptChoice(kept?.fracs, keys, FRACTIONS.map(([v]) => v)),
    units: keptUnits(kept?.units, starts, (k, id) => lineOf(k.split("|")[0])?.profiles.some(u => u.id === id)), cant: keptChoice(kept?.cant, ids, Object.keys(REASONS)) }));
  const [ok, setOk] = useState(() => keptAnswers(kept?.ok));
  const [oldest, setOldest] = useState(() => Object.fromEntries(ids.filter(id => keptText(kept?.oldest?.[id], 20)).map(id => [id, keptText(kept.oldest[id], 20)])));
  const [low, setLow] = useState(() => Object.fromEntries(ids.filter(id => kept?.low?.[id] === true).map(id => [id, true])));
  const [thrown, setThrown] = useState(() => keptText(kept?.thrown)), [notes, setNotes] = useState(() => keptText(kept?.notes));
  const typedIn = (f, e) => lines.some(l => l.flow === f && (e.cant[l.id] || l.boxes.some(b => filled(e, b.key))));
  const firstOpen = (e = entries) => boxes.find(b => { const f = lineOf(b.id).flow; return !e.cant[b.id] && !(before.includes(f) && !typedIn(f, e)) && !answered(lineOf(b.id), e, b); }) || null;
  const [current, setCurrent] = useState(() => (firstOpen() || boxes[0])?.key || null);
  const [noPlace, setNoPlace] = useState(null);           // a line with no box, being marked "can't count"
  const [view, setView] = useState(() => boxes.length ? "count" : "review");
  const [ask, setAsk] = useState(null);                   // "cant", or a question from lib/nightCount.js
  const [fresh, setFresh] = useState(true);               // the next key starts the number again
  const [missed, setMissed] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(null);
  const pad = useRef(null);

  // Kept on the tablet as it is typed. A typed amount keeps its own unit, so it comes back as what was counted
  // even if someone counts the item in another container on this tablet in between.
  const keptAs = { ...entries.units, ...Object.fromEntries(boxes.filter(b => filled(entries, b.key)).map(b => [b.key, unitOf(lineOf(b.id), entries, b)?.id || ""])) };
  const fields = { values: typed(entries.values), fracs: typed(entries.fracs), units: typed(keptAs), cant: typed(entries.cant), ok, oldest: typed(oldest), low: typed(low), thrown, notes };
  // Which parts are in, and with what: kept with the rest, so coming back after one part failed only sends that part.
  const markOfPart = f => partMark(fields, count, f), snapshot = JSON.stringify({ ...fields, saved: savedAs }), written = useRef(JSON.stringify(kept));
  const empty = !["values", "fracs", "units", "cant", "oldest", "low"].some(k => Object.keys(fields[k]).length) && !thrown && !notes;
  const [restored] = useState(() => !!kept && !empty);
  // A save can still be running after the closer left this screen and came back to it. Then this one is no longer what
  // they see, so it only marks what landed, on top of the numbers as they stand, and never clears them.
  const alive = useRef(false); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const keep = () => { const now = alive.current ? fields : draft?.read(); if (now) draft?.write({ ...now, saved: inSoFar.current, pending: Object.fromEntries(parts.map(f => [f || "store", sent.get(heldAs(f))]).filter(([, a]) => a)) }, clock()); };
  useEffect(() => {
    if (!draft || saved || snapshot === written.current) return;
    written.current = snapshot;
    if (empty) draft.clear(); else keep();
  }, [snapshot, saved]); // eslint-disable-line react-hooks/exhaustive-deps

  const touched = f => !!savedAs[f || "store"] || typedIn(f, entries);
  // A list that already has a count tonight, with nothing typed on it now, is left as it is.
  const resting = f => before.includes(f) && !touched(f), needed = lines.filter(l => !resting(l.flow)), open = l => !resting(l.flow) && lineState(l, entries) === "open";
  const left = lines.filter(open), toCheck = needed.map(l => [l, question(l, entries, setup, ok)]).filter(([, q]) => q);
  const cant = lines.filter(l => entries.cant[l.id]), counted = needed.length - cant.length - left.length;
  const untouched = parts.every(resting), isIn = f => resting(f) || savedAs[f || "store"] === markOfPart(f), waiting = parts.filter(f => !isIn(f)), allIn = !waiting.length && !left.length && !toCheck.length, state = parts.map(f => `${f || ""}:${isIn(f)}`).join("|");
  useEffect(() => { onProgress?.({ waiting, done: needed.length - left.length, total: needed.length }); }, [state, left.length, needed.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const here = boxes.find(b => b.key === current) || null, line = here ? lineOf(here.id) : null, unit = here ? unitOf(line, entries, here) : null, mode = unitKeys(unit?.source_unit);
  const area = noPlace ? NO_PLACE : here?.area || areas[0];
  const again = waiting.some(f => sent.get(heldAs(f))?.mark === markOfPart(f)), changed = () => { setError(""); setAsk(null); };
  const edit = fn => { changed(); setEntries(fn); };
  function pick(key) { changed(); setNoPlace(null); setCurrent(key); setFresh(true); setView("count"); }
  function openArea(name) {
    const mine = rows.filter(r => r.area === name), key = mine.flatMap(r => r.boxes).find(b => !entries.cant[b.id] && !resting(lineOf(b.id).flow) && !answered(lineOf(b.id), entries, b))?.key || mine.flatMap(r => r.boxes)[0]?.key;
    if (key) pick(key); else { changed(); setNoPlace(mine[0].line.id); setView("count"); }
  }

  function digit(d) {
    if (!here || busy || !unit) return;   // the container comes first
    const was = fresh ? "" : entries.values[current] ?? "";
    if (d === "." && (mode !== "decimal" || was.includes("."))) return;
    const next = d === "." ? `${was || "0"}.` : was === "0" ? d : was + d;
    if (next.replace(".", "").length > 6) return;
    setFresh(false);
    edit(e => ({ ...e, values: { ...e.values, [current]: next }, fracs: { ...e.fracs, ...(fresh ? { [current]: "" } : {}) } }));
  }
  const fraction = f => { setFresh(false); edit(e => ({ ...e, fracs: { ...e.fracs, [current]: e.fracs[current] === f ? "" : f } })); };
  const wipe = () => { setFresh(true); edit(e => ({ ...e, values: { ...e.values, [current]: "" }, fracs: { ...e.fracs, [current]: "" } })); };
  const back = () => { if (busy) return; setFresh(false); edit(e => e.fracs[current] ? { ...e, fracs: { ...e.fracs, [current]: "" } } : { ...e, values: { ...e.values, [current]: (e.values[current] ?? "").slice(0, -1) } }); };
  function changeUnit(id) { if (!here.own) remember(line.id, here.zone, id); setFresh(true); edit(e => ({ ...e, units: { ...e.units, [current]: id }, fracs: { ...e.fracs, [current]: "" } })); }

  // On to the next empty box after this one, then any missed earlier, then the review.
  function advance(e = entries, from = current) {
    const at = boxes.findIndex(b => b.key === from), rest = [...boxes.slice(at + 1), ...boxes.slice(0, at + 1)].find(b => b.key !== from && !e.cant[b.id] && !(resting(lineOf(b.id).flow) && lineOf(b.id).flow !== lineOf(from?.split("|")[0])?.flow) && !answered(lineOf(b.id), e, b));
    if (rest) pick(rest.key); else { changed(); setNoPlace(null); setView("review"); }
  }
  // The unit is asked about box by box; the amount once the item's last box is filled.
  function next(confirmed = ok) {
    const q = filled(entries, current) ? question(line, entries, setup, confirmed, here) : null;
    if (q) { setAsk(q); return; }
    advance();
  }
  function confirm(answer) { const sure = { ...ok, [ask.id]: answerTo(ask, answer) }; setOk(sure); setAsk(null); next(sure); }
  function cantCount(reason) {
    const id = noPlace || line.id, last = lineOf(id).boxes.slice(-1)[0]?.key || null, e = { ...entries, cant: { ...entries.cant, [id]: reason } };
    edit(() => e); advance(e, last);
  }
  function countIt(id) {
    edit(e => ({ ...e, cant: { ...e.cant, [id]: "" } }));
    const first = lineOf(id).boxes[0]; if (first) pick(first.key); else { setNoPlace(id); setView("count"); }
  }
  const check = ([l, q]) => { pick((q.box || l.boxes[l.boxes.length - 1]).key); setAsk(q); };

  async function save() {
    setError("");
    if (left.length) { setMissed(true); const l = left[0], open = l.boxes.find(b => !answered(l, entries, b)); if (open) pick(open.key); else { setNoPlace(l.id); setView("count"); } return; }
    if (toCheck.length) { check(toCheck[0]); return; }
    const has = f => lines.some(l => l.flow === f && lineState(l, entries) === "counted"), now0 = waiting.filter(has), bare = waiting.filter(f => !has(f));
    if (!waiting.length) return;
    if (!now0.length) { setError(`At least one item needs a number before this can be saved.${later || manager ? "" : " Tell a manager if nothing can be counted tonight."}`); return; }
    const took = saveTimes(now0.length, timezone, clock());
    setBusy(true); const got = {}; let failed = null;
    for (const [i, f] of now0.entries()) {
      const mark = markOfPart(f), at = heldAs(f), hold = a => { if (a) sent.set(at, a); else sent.delete(at); keep(); };
      try {
        // The same tap checks the totals with the server and saves them. A lost reply is retried with
        // exactly the same count and key, so a second tap never makes a second count.
        let a = sent.get(at); if (a && a.mark !== mark) a = null;
        if (!a) {
          const body = toBody({ count, flow: f, entries, timezone, now: took[i], by, extras: { oldest, low, thrown, notes, setup, ok, ...(later ? { what: "Counted the next morning" } : {}) } });
          if (body.note.length > (later ? 1500 : 2000)) throw new Error(`Shorten the thrown out and notes boxes; together they can hold about ${later ? "1,400" : "1,900"} characters.`);
          // A server put back to an older version refuses the answers; the count still goes, without them.
          const checked = await onPreview(body).catch(e => { if (e?.response?.status !== 422 || !body.answers) throw e; delete body.answers; return onPreview(body); });
          a = { key: crypto.randomUUID(), body: { body, expected_review_hash: checked.reviewHash, reviewed: true }, mark, flow: f }; hold(a);
        }
        const r = await onSave(a.body, a.key);
        if (!r?.event?.id) throw new Error("The save wasn't confirmed. Tap Save again; it can't be counted twice.");
        got[f || "store"] = mark; hold(null);
        inSoFar.current = { ...inSoFar.current, [f || "store"]: mark }; setSavedAs(inSoFar.current); keep();   // as each one lands, in case the page closes before the next
      } catch (e) { if ([409, 422].includes(e?.response?.status)) hold(null); failed = [f, detail(e)]; break; }
    }
    const names = Object.keys(got).map(k => partName(k === "store" ? null : k));
    setBusy(false);
    if (failed) setError(names.length ? `${and(names)} ${names.length === 1 ? "is" : "are"} saved. ${partName(failed[0])} isn't: ${failed[1]}` : failed[1]);
    else if (bare.length) setError(`${names.length ? `${and(names)} ${names.length === 1 ? "is" : "are"} saved. ` : ""}Nothing on ${and(bare.map(partName))} was counted, so there's no count to save for it.${manager ? "" : " Tell a manager."}`);
    else { if (alive.current) draft?.clear(); setSaved({ at: clock(), counted, cant: cant.map(l => l.name) }); }
  }

  // A keyboard works too, when one is attached.
  useEffect(() => {
    if (view !== "count" || ask || !here || saved) return undefined;
    const press = e => {
      if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || "")) return;
      if (/^[\d.]$/.test(e.key)) digit(e.key); else if (e.key === "Backspace") back(); else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  });
  useEffect(() => { if (view === "count") pad.current?.scrollIntoView?.({ block: "nearest" }); }, [current, noPlace, ask]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!lines.length) return null;
  const where = b => `${b.label}, ${unitOf(lineOf(b.id), entries, b)?.source_unit || "no container picked"}`;
  const total = l => lineState(l, entries) === "counted" ? totalText(l, entries) : "";
  const amountIn = (l, b) => `${b.label}: ${amountText(entries, b.key)} ${unitOf(l, entries, b)?.source_unit || ""}`, amounts = l => l.boxes.map(b => amountIn(l, b)).join(" · ");
  const spot = b => b.label === "On the line" ? "the line" : `the ${b.label.toLowerCase()}`;

  if (saved) return <section className={`${card} p-5 space-y-3`} aria-label="Count saved">
    <h3 className="font-display text-2xl font-bold text-jm-ok">{later ? "Added to last night's count" : "Tonight's count is saved"}</h3>
    <p className="text-base">{saved.at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: timezone })}, by {by}. {saved.counted} counted, {saved.cant.length} can't count.</p>
    {saved.cant.map(name => <p key={name} className="text-base border-t border-jm-line pt-2"><b>{name}</b>: the prep sheet will say to check it first.</p>)}
    {onNext && <button type="button" className={big} onClick={onNext}>{nextLabel}</button>}
    {!later && <button type="button" className={plain} onClick={() => { setSaved(null); setView("review"); }}>Fix a number</button>}
  </section>;

  const row = r => {
    const l = r.line, state = lineState(l, entries), full = state !== "cant" && !!r.boxes.length && r.boxes.every(b => answered(l, entries, b)), odd = full && !!question(l, entries, setup, ok), on = noPlace ? noPlace === l.id : here?.id === l.id && r.boxes.includes(here);
    const tag = resting(l.flow) ? ["text-jm-ok", "Saved tonight"] : state === "cant" ? ["text-jm-warn", "Can't count"] : odd ? ["text-jm-warn", "Check this one"] : full ? ["text-jm-ok", "Done"] : ["text-jm-ink-3", ""];
    return <div key={`${r.area}|${l.id}`} className={`bg-jm-surface rounded-2xl p-3 border-2 ${on ? "border-jm-accent" : missed && open(l) && !full ? "border-dashed border-jm-warn" : "border-jm-line"}`} data-testid={`night-line-${l.id}`}>
      <div className="flex justify-between gap-3 mb-2"><h4 className="text-[19px] leading-tight font-semibold text-jm-ink-strong">{l.name}</h4><span className={`text-sm font-semibold ${tag[0]}`}>{tag[1]}</span></div>
      {state === "cant" ? <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3"><span>{REASONS[entries.cant[l.id]]}</span>
          <button type="button" className={small} aria-label={`Count ${l.name} after all`} onClick={() => countIt(l.id)}>Count it</button></div>
        : !r.boxes.length ? <button type="button" className={small} aria-label={`${l.name} has no place on the count`} onClick={() => { changed(); setNoPlace(l.id); }}>This item has no place on the count yet</button>
        : <div className="grid grid-cols-2 gap-2">{r.boxes.map(b => <button type="button" key={b.key} aria-pressed={!noPlace && b.key === current} aria-label={`${l.name}, ${where(b)}, ${amountText(entries, b.key) || "empty"}`} onClick={() => pick(b.key)}
            className={`min-h-[64px] rounded-xl px-3 py-2 flex items-center gap-3 text-left border-2 ${!noPlace && b.key === current ? "border-jm-accent bg-jm-accent-soft" : "border-jm-line-strong bg-jm-field"}`}>
            <strong className="text-[28px] leading-none min-w-[34px] text-jm-ink-strong">{amountText(entries, b.key) || "\u00a0"}</strong><span className="text-sm leading-tight text-jm-ink">{b.label}<br /><b className={unitOf(l, entries, b) ? "" : "text-jm-warn"}>{unitOf(l, entries, b)?.source_unit || "Pick a container"}</b></span></button>)}</div>}
    </div>;
  };

  const key = "h-[60px] rounded-xl border border-jm-line-strong bg-jm-surface text-jm-ink-strong text-[26px] font-semibold active:bg-jm-accent-soft disabled:opacity-30";
  const about = noPlace ? lineOf(noPlace) : line;
  const base = n => baseText(n, about?.baseUnit);
  const padView = !about ? null : noPlace || ask === "cant" ? <div className="space-y-2">
      <div className="rounded-xl bg-jm-warn-soft p-4"><b className="block text-xl text-jm-ink-strong">Why can't you count {about.name}?</b><p className="text-base">{!noPlace && about.boxes.length > 1 && about.boxes.some(b => filled(entries, b.key)) ? "This leaves the whole item off the count, the other places too. If there's just none here, go back and enter 0. " : ""}{noPlace ? manager ? "It has no count area yet. Add it to one under Count areas and paper copy." : "It isn't set up on the count yet. Tell a manager so it can be fixed." : "The prep sheet will say to check it first."}</p></div>
      {Object.entries(REASONS).map(([k, t]) => <button type="button" key={k} className={plain} onClick={() => cantCount(k)}>{t}</button>)}
      {!noPlace && <button type="button" className={plain} onClick={() => setAsk(null)}>Go back</button>}
    </div>
    : ask ? <div className="space-y-2">
      <div className="rounded-xl bg-jm-warn-soft p-4" role="alert">{ask.kind === "unit"
        ? <><b className="block text-xl text-jm-ink-strong">{amountText(entries, ask.box.key)} full {ask.unit} on the line?</b><p className="text-base">{hasUnit(about.profiles, about.sheet?.panUnits || []) ? "Pans are counted as pans. Pick pans below the number if that's what you counted." : "This item's pan isn't set up yet. If you counted pans, tap Change it, then Can't count" + (manager ? "." : ", and tell a manager.")}</p></>
        : ask.kind === "possible" ? <><b className="block text-xl text-jm-ink-strong">{about.name} comes to {base(ask.total)}. There could be {base(ask.compare)} at most.</b>
          <p className="text-base">{ask.last ? `${base(ask.last)} was` : "None was"} counted on {dayName(ask.night)}, and {ask.added ? `${base(ask.added)} was made or delivered since` : "nothing made or delivered since is in the app"}. Take a second look.</p></>
        : <><b className="block text-xl text-jm-ink-strong">{about.name} comes to {base(ask.total)}. Par is {base(ask.compare)}.</b><p className="text-base">That's more than double par. Take a second look.</p></>}
        <p className="text-base mt-1">{amounts(about)}</p></div>
      {ask.kind === "unit" || about.boxes.length < 2 ? <button type="button" className={big} onClick={() => { setAsk(null); setFresh(true); }}>Change it</button>
        : about.boxes.map(b => <button type="button" key={b.key} className={plain} onClick={() => pick(b.key)}>Change {spot(b)}</button>)}
      <button type="button" className={plain} onClick={() => confirm("right")}>Yes, that's right</button>
      {ask.kind === "possible" && <button type="button" className={plain} onClick={() => confirm("delivery_missing")}>It's right. A delivery isn't in the app</button>}
    </div>
    : !unit ? <div className="space-y-2" data-testid="pick-container">
      <div className="mb-1"><b className="block text-lg leading-tight text-jm-ink-strong">{line.name}</b><span className="text-base text-jm-ink-2">{here.label}</span></div>
      <b className="block text-xl text-jm-ink-strong">What is it in?</b>
      {line.profiles.map(u => { const size = Number(u.base_units_per_source_unit); return <button type="button" key={u.id} className={plain} aria-label={`Count in ${u.source_unit}`} onClick={() => changeUnit(u.id)}>{u.source_unit}{size > 0 && size !== 1 && line.baseUnit ? ` (${round(size)} ${line.baseUnit})` : ""}</button>; })}
      <p className="text-base text-jm-ink-2">Not listed? Don't pick a different size. Tap Can't count{manager ? ". An owner adds the size under Setup, Items and pars." : " and tell a manager."}</p>
      <button type="button" className={plain} onClick={() => setAsk("cant")}>Can't count</button>
      <button type="button" className={plain} onClick={() => advance()}>Skip for now</button>
    </div>
    : <>
      <div className="flex justify-between items-end gap-3 mb-3"><span className="min-w-0"><b className="block text-lg leading-tight text-jm-ink-strong">{line.name}</b><span className="text-base text-jm-ink-2">{here.label}</span></span>
        <span className="text-right" aria-live="polite"><strong className="block text-[44px] leading-none text-jm-ink-strong" data-testid="night-number">{amountText(entries, current) || "–"}</strong><b className="text-lg text-jm-accent" data-testid="night-unit">{unit.source_unit}</b></span></div>
      <div className="grid grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(n => <button type="button" key={n} className={key} onClick={() => digit(n)}>{n}</button>)}
        <button type="button" className={`${key} !text-[17px]`} onClick={wipe}>Clear</button><button type="button" className={key} onClick={() => digit("0")}>0</button>
        <button type="button" className={`${key} flex items-center justify-center`} aria-label="Delete last digit" onClick={back}><Delete size={26} /></button>
        {mode === "decimal" ? <button type="button" className={`${key} col-span-3`} aria-label="Decimal point" onClick={() => digit(".")}>.</button>
          : FRACTIONS.map(([v, t]) => <button type="button" key={v} className={key} aria-label={`Add ${t}`} aria-pressed={entries.fracs[current] === v} disabled={mode === "whole"} onClick={() => fraction(v)}>{t}</button>)}
      </div>
      {line.profiles.length > 1 && <label className="block mt-2 text-sm font-semibold text-jm-ink-2">Counting in
        <select aria-label={`Unit for ${line.name}, ${here.label}`} className={`${box} mt-1 min-h-[48px]`} value={unit?.id || ""} onChange={e => changeUnit(e.target.value)}>{line.profiles.map(u => <option key={u.id} value={u.id}>{u.source_unit}</option>)}</select></label>}
      <div className="space-y-2 mt-3">
        <button type="button" className={big} onClick={() => next()}>{filled(entries, current) ? "Next" : "Skip for now"}</button>
        <button type="button" className={plain} onClick={() => setAsk("cant")}>Can't count</button>
      </div>
      {resting(line.flow) ? <p className="text-base text-jm-ink-2 mt-3">Already saved tonight. To add a label or say it's running low, count it again.</p> : <div className="flex flex-wrap gap-2 items-end mt-3">
        <label className="flex-1 min-w-[150px] text-sm font-semibold text-jm-ink-2">Oldest label (mm/dd)
          <input aria-label={`Oldest label ${line.name}`} className={`${box} mt-1 min-h-[48px]`} value={oldest[line.id] ?? ""} onChange={e => { changed(); setOldest(x => ({ ...x, [line.id]: e.target.value.slice(0, 20) })); }} /></label>
        <button type="button" className={`${small} ${low[line.id] ? "!bg-jm-accent !text-jm-on-accent" : ""}`} aria-pressed={!!low[line.id]} onClick={() => { changed(); setLow(x => ({ ...x, [line.id]: !x[line.id] })); }}>Running low</button>
      </div>}
    </>;

  const item = (l, text, label, onClick) => <div key={l.id} className="flex justify-between items-center gap-3 border-t border-jm-line py-2"><span className="text-base"><b className="text-jm-ink-strong">{l.name}</b><br />{text}</span>
    <button type="button" className={small} aria-label={`${label} ${l.name}`} onClick={onClick}>{label}</button></div>;

  return <section aria-label="Count" className="space-y-4">
   {/* Nothing can be changed while a save is on its way, so what is saved is what is on the screen. */}
   <fieldset disabled={busy} className="min-w-0 space-y-4">
    {!!before.length && <p role="status" className="rounded-xl bg-jm-ok-soft text-jm-ok font-semibold p-3">{and(before.map(partName))} {before.length === 1 ? "was" : "were"} already saved tonight. Only fill {before.length === 1 ? "it" : "them"} in to count again; the newer count is used.</p>}
    {restored && <p role="status" className="rounded-xl bg-jm-accent-soft text-jm-ink-strong p-3">The numbers you typed earlier are still here.</p>}
    <nav className="grid gap-2 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6" aria-label="Count areas">
      {areas.map(a => { const mine = rows.filter(r => r.area === a), n = mine.filter(r => entries.cant[r.line.id] || (r.boxes.length && r.boxes.every(b => answered(r.line, entries, b)))).length, on = view === "count" && area === a;
        return <button type="button" key={a} aria-current={on} className={`min-h-[60px] rounded-xl px-3 py-2 text-left border-2 ${on ? "border-jm-accent bg-jm-accent-soft" : "border-jm-line bg-jm-surface"}`} onClick={() => openArea(a)}>
          <b className="block text-base leading-tight text-jm-ink-strong">{a}</b><small className="text-sm text-jm-ink-2">{n} of {mine.length}</small></button>; })}
      <button type="button" aria-current={view === "review"} className={`min-h-[60px] rounded-xl px-3 py-2 text-left border-2 ${view === "review" ? "border-jm-accent bg-jm-accent-soft" : "border-jm-line bg-jm-surface"}`} onClick={() => { changed(); setView("review"); }}>
        <b className="block text-base leading-tight text-jm-ink-strong">Review and save</b><small className="text-sm text-jm-ink-2">{left.length ? `${left.length} left` : allIn ? "Saved" : "Not saved yet"}</small></button>
    </nav>
    {view === "count" ? <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_332px] items-start">
        <div className="space-y-2"><h3 className="font-display text-2xl font-bold text-jm-ink-strong">{area}</h3>{rows.filter(r => r.area === area).map((r, i, all) => <React.Fragment key={`${r.area}|${r.line.id}`}>{r.line.group && r.line.group !== all[i - 1]?.line.group && <h4 className="text-base font-bold text-jm-ink-2 pt-2">{r.line.group}</h4>}{row(r)}</React.Fragment>)}</div>
        <aside ref={pad} className="rounded-2xl bg-jm-surface-2 p-3 md:sticky md:top-3" aria-label="Number pad">{padView}</aside>
      </div>
      : <div className="space-y-3">
        <div className={`${card} p-4`}>
          <h3 className="font-display text-2xl font-bold text-jm-ink-strong">{left.length ? `${plural(left.length, "line")} left` : toCheck.length ? `${plural(toCheck.length, "number")} to check` : allIn ? `${later ? "This" : "Tonight's count"} is saved` : "Ready to save"}</h3>
          <p className="text-base text-jm-ink-2 mb-3">{counted} counted + {cant.length} can't count + {left.length} not reached = {needed.length}</p>
          {left.map(l => item(l, "Not reached yet", "Count", () => { const b = l.boxes.find(x => !answered(l, entries, x)); if (b) pick(b.key); else { setNoPlace(l.id); setView("count"); } }))}
          {toCheck.map(([l, q]) => item(l, amounts(l), "Check", () => check([l, q])))}
          {cant.map(l => item(l, `Can't count: ${REASONS[entries.cant[l.id]].toLowerCase()}`, "Count", () => countIt(l.id)))}
          {needed.filter(l => lineState(l, entries) === "counted" && !toCheck.some(([x]) => x === l)).map(l => l.boxes.length < 2 ? item(l, amounts(l), "Change", () => pick(l.boxes[0].key))
            : <div key={l.id} className="border-t border-jm-line py-2"><b className="text-base text-jm-ink-strong">{l.name}{total(l) && `: ${total(l)}`}</b>
              {l.boxes.map(b => <div key={b.key} className="flex justify-between items-center gap-3 pt-1"><span className="text-base">{amountIn(l, b)}</span><button type="button" className={small} aria-label={`Change ${l.name}, ${b.label}`} onClick={() => pick(b.key)}>Change</button></div>)}</div>)}
        </div>
        <div className={`${card} p-4 space-y-3`}>
          <label className="block text-base font-semibold text-jm-ink-strong">Thrown out (item, amount, made date, why)<textarea aria-label="Thrown out" disabled={untouched} rows={2} className={`${box} mt-1 font-normal`} value={thrown} onChange={e => { changed(); setThrown(e.target.value); }} /></label>
          <label className="block text-base font-semibold text-jm-ink-strong">Anything prep should know<textarea aria-label="Notes for prep" disabled={untouched} rows={2} className={`${box} mt-1 font-normal`} value={notes} onChange={e => { changed(); setNotes(e.target.value); }} /></label>
          {untouched && <p className="text-base text-jm-ink-2">Everything is already saved tonight. To add a note, count an item again.</p>}
          {error && <p role="alert" className="rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3">{error}</p>}
          <button type="button" className={big} disabled={busy || allIn} onClick={save}>{busy ? "Saving…" : allIn ? "Nothing new to save" : left.length ? "Go to the first line left" : toCheck.length ? "Check the first number" : `Save ${later ? "to last night's count" : "tonight's count"}${again ? " again" : ""}`}</button>
        </div>
      </div>}
   </fieldset>
  </section>;
}

const walkDraft = flows => `walk:${flows.map(f => f || "store").join("+")}`;
// What was typed for one prep list: its own lines and the two notes, which go on every list's count.
function partMark(fields, count, flow) {
  const mine = new Set(count.lines.filter(l => l.flow === flow).map(l => l.id)), pick = map => Object.fromEntries(Object.entries(map || {}).filter(([k]) => mine.has(k.split("|")[0])));
  return markOf({ ...Object.fromEntries(["values", "fracs", "units", "cant", "oldest", "low"].map(k => [k, pick(fields[k])])), thrown: fields.thrown || "", notes: fields.notes || "" });
}

// manager: a manager's own login counts, through the manager's routes; a closer's name and PIN has its own.
export function NightCount({ rid, now, manager = false, held = null }) {
  const [owner] = useState(() => draftOwner(!manager)), [by] = useState(() => manager ? api.currentSession?.()?.user?.name || "the signed-in manager" : api.currentStaffSession?.()?.name || "the signed-in closer");
  const read = () => manager ? api.nativePrepObservationSetup(rid) : api.staffNightCountSetup(rid);
  const onPreview = b => manager ? api.previewNativePrepObservation(rid, "count", b) : api.staffNightCountPreview(rid, b), onSave = (b, k) => manager ? api.saveNativePrepObservation(rid, "count", b, k) : api.staffNightCountSave(rid, b, k);
  const [data, setData] = useState(null), [error, setError] = useState(""), [progress, setProgress] = useState(null);
  useEffect(() => {
    let live = true; setData(null); setError(""); setProgress(null);
    Promise.resolve().then(read).then(d => {
      if (!live) return;
      // A save whose answer was lost but that did land is on the record now, so what was typed for it is done with.
      const landed = {}, night = countNight(d.policy?.timezone_name || DEFAULT_TIMEZONE, now?.() || new Date());
      for (const k of held ? [...held.keys()] : []) { const a = held.get(k); if (!String(k).startsWith(`save:night-count:${rid}:`) || !String(k).endsWith(`:${night}`) || !(d.events || []).some(e => e.request_key === a.key)) continue; landed[a.flow || "store"] = a.mark; held.delete(k); }
      const flows = d.tracks ? walkthroughFlows(rid).filter(f => d.products.some(p => d.tracks[p.product_id] === f)) : [null], timezone = d.policy?.timezone_name || DEFAULT_TIMEZONE;
      const { lines } = d.zoneLayout && flows.length ? buildCount({ code: STORE_CODES[rid], flows, setup: d }) : { lines: [] };
      if (live) setData({ setup: d, flows, landed, timezone, before: flows.filter(f => savedTonight(d, lines.filter(l => l.flow === f), timezone, now?.() || new Date())) }); }).catch(e => live && setError(detail(e)));
    return () => { live = false; };
  }, [rid]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <p role="alert" className={`${card} p-4`}>{error}</p>;
  if (!data) return <p role="status">Loading tonight's count…</p>;
  const { setup, flows, landed, timezone, before } = data;
  if (!setup.zoneLayout) return <p role="status" className={`${card} p-4`}>The count areas aren't set up yet. {manager ? "Go back and set them up under Count areas." : "Ask a manager to set them up under Counts, Nightly count."}</p>;
  if (!flows.length || !setup.products.length) return <p role="status" className={`${card} p-4`}>No prepared items are planned here yet, so there is nothing to count.</p>;
  const waiting = progress ? progress.waiting : flows.filter(f => !before.includes(f)), some = waiting.length < flows.length;
  const today = countStamp(timezone, now?.() || new Date()).business_date, late = countNight(timezone, now?.() || new Date()) !== today;
  return <div className="space-y-4" data-testid="night-count">
    <div className={`${card} p-4`}>
      <h2 className="font-display text-2xl font-bold text-jm-ink-strong">Nightly count</h2>
      <p role="status" className={`text-lg font-semibold ${waiting.length ? "text-jm-warn" : "text-jm-ok"}`} data-testid="night-status">
        {!waiting.length ? "Tonight's count is done and saved." : some ? `Not finished: ${and(waiting.map(partName))} ${waiting.length === 1 ? "is" : "are"} not saved yet.` : `Not saved yet${progress ? `. ${progress.done} of ${progress.total} done.` : "."}`}</p>
      {late && <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 mt-3">It's past midnight, so a count saved now is dated {today}. This morning's prep sheet reads the day before.{manager ? "" : " Tell a manager you saved it late."}</p>}
    </div>
    <NightCountWalk rid={rid} setup={setup} flows={flows} by={by} scope={owner ? { rid, owner } : null} before={before} landed={landed} now={now} onPreview={onPreview} onSave={onSave} manager={manager} held={held} onProgress={setProgress} />
  </div>;
}
