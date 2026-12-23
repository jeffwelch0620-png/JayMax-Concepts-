import React, { useEffect, useRef, useState } from "react";
import { Field, cardCls, inpCls, btnAcc, btnGhost } from "./common";
import { locationTotal } from "../lib/overviewDecimal";
import { DEFAULT_TIMEZONE, countStamp, lineUnit, remember, remembered, tabletInput } from "../lib/zoneCount";
import { COUNT_TIMES, STORE_TITLES, hasUnit, isStorage, matchSheet, paperLabels, sheetColumn, startUnit } from "../lib/bulkCountSheet";
import { RESTORED_NOTICE, countDraft, keptChoice, keptNumbers, keptText, keptUnits, typed } from "../lib/countDraft";

// The nightly Bulk count on a tablet, laid out like the Dec 17 paper sheet (Jeff 2026-12-20):
// sections in paper order; for each item the full bulk backup containers, the partial one
// (0 ¼ ½ ¾), what is panned on the line, the oldest label date and a Low? check. Steaks and
// chops are whole pieces. Each column is a count zone (Backup, Line, Held at Rudd's), counted
// in its own container; the server adds them up. Items the sheet does not list are still in a
// full count, so they follow under "Other prep items". Oldest made and Low? go in each line's
// evidence; who counted, the count time, what was thrown out and notes go in the count note.

const detail = e => { const d = e?.response?.data?.detail; return typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join("; ") : e.message || "Request failed"; };
const PARTS = [["0", "0"], ["0.25", "¼"], ["0.5", "½"], ["0.75", "¾"]];
const HOW = "Count after the line is broken down. Write a number in every box, 0 if none. Bulk = full, unopened containers; pick the part left in the one opened bulk container. Panned = pans/bags on the line or in the reach-in.";
const PIECES = { BRT: " Steaks and chops: count every piece in the walk-in and on the line, and write one total. Never write pans.", RUD: " Pulled pork on the line: count 5-oz portions." };
const HOW_END = " Oldest made = made date on the oldest label. Check Low? if it won't last to the next delivery.";

// draft ({ rid, owner, flow }): keep every box as typed on this tablet until the count is saved
// (lib/countDraft.js), so an ended sign-in or a reload doesn't lose it.
export function BulkCountSheet({ code, setup, onPreview, onSave, now, draft: scope }) {
  const layout = setup.zoneLayout, timezone = setup.policy?.timezone_name || DEFAULT_TIMEZONE;
  const zones = Object.fromEntries(layout.zones.map(z => [z.zone_code, z]));
  const where = id => layout.zones.filter(z => z.product_ids.includes(id)).map(z => z.zone_code);
  const profilesFor = p => setup.profiles.filter(u => u.product_version_id === p.id);
  // The Bulk count covers the store's Bulk items only (the server checks the same scope); salad
  // items go to the Salad Bar flow. Without flow data from the server it stays a whole-store count.
  const byFlow = !!setup.tracks, products = byFlow ? setup.products.filter(p => setup.tracks[p.product_id] === "bulk") : setup.products;
  const { sections, others } = matchSheet(code, products);
  const sheetLines = sections.flatMap(s => s.items.filter(i => i.product));
  // Items on the paper sheet always start in the paper's units, so the paper backup and the tablet
  // ask for the same thing every night. Only items the paper doesn't list remember a closer's unit.
  const start = (p, zone, line) => {
    const own = profilesFor(p), kept = remembered(p.product_id, zone);
    if (!line && own.some(u => u.id === kept)) return kept;
    const column = sheetColumn(zones[zone]?.name);
    return startUnit(own, column === "line" ? line?.panUnits : isStorage(zones[zone]?.name) ? line?.bulkUnits : []);
  };
  const clock = () => now?.() || new Date();
  const [startUnits] = useState(() => Object.fromEntries([...sheetLines.map(l => [l.product, l]), ...others.map(p => [p, null])]
    .flatMap(([p, line]) => where(p.product_id).map(z => [`${p.product_id}|${z}`, start(p, z, line)]))));
  const [draft] = useState(() => scope ? countDraft({ ...scope, timezone, now: clock() }) : null);
  const [kept] = useState(() => draft?.read() || null);
  const ids = products.map(p => p.product_id), okUnit = (k, id) => setup.profiles.some(u => u.id === id && products.some(p => p.id === u.product_version_id && p.product_id === k.split("|")[0]));
  const [values, setValues] = useState(() => keptNumbers(kept?.values, Object.keys(startUnits)));
  const [parts, setParts] = useState(() => keptChoice(kept?.parts, ids, PARTS.map(([v]) => v)));
  const [oldest, setOldest] = useState(() => Object.fromEntries(ids.filter(id => keptText(kept?.oldest?.[id], 20)).map(id => [id, keptText(kept.oldest[id], 20)])));
  const [low, setLow] = useState(() => Object.fromEntries(ids.filter(id => kept?.low?.[id] === true).map(id => [id, true])));
  const [units, setUnits] = useState(() => ({ ...startUnits, ...keptUnits(kept?.units, startUnits, okUnit) }));
  const [countedBy, setCountedBy] = useState(() => keptText(kept?.countedBy)), [when, setWhen] = useState(() => COUNT_TIMES.includes(kept?.when) ? kept.when : "");
  const [thrown, setThrown] = useState(() => keptText(kept?.thrown)), [notes, setNotes] = useState(() => keptText(kept?.notes));
  const [review, setReview] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(false);
  const attempt = useRef(null);
  // Only what was typed is kept: boxes left blank stay out of the draft, so they come back blank.
  // A typed amount keeps its own unit: the tablet's remembered unit can change before the closer is back.
  const fields = { values: typed(values), parts: Object.fromEntries(Object.entries(parts).filter(([, v]) => v !== "0")), oldest: typed(oldest), low: typed(low),
    units: Object.fromEntries(Object.entries(units).filter(([k, v]) => v && (v !== startUnits[k] || (values[k] ?? "") !== ""))), countedBy, when, thrown, notes };
  const written = useRef(JSON.stringify(kept)), snapshot = JSON.stringify(fields);
  const empty = f => !Object.keys(f.values).length && !Object.keys(f.parts).length && !Object.keys(f.oldest).length && !Object.keys(f.low).length
    && !Object.keys(f.units).length && !f.countedBy && !f.when && !f.thrown && !f.notes;
  const [restored] = useState(() => !!kept && !empty({ ...fields, units: {} }));
  useEffect(() => {
    if (!draft || saved || snapshot === written.current) return;
    written.current = snapshot;
    if (empty(fields)) draft.clear(); else draft.write(fields, clock());
  }, [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = (id, zone) => `${id}|${zone}`;
  const value = (id, zone) => values[key(id, zone)] ?? "";
  const unit = (id, zone) => units[key(id, zone)] ?? "";
  const unitName = id => setup.profiles.find(u => u.id === id)?.source_unit || "";
  const reset = () => { attempt.current = null; setReview(null); };
  function set(id, zone, v) { if (!/^\d*\.?\d*$/.test(v)) return; reset(); setValues(x => ({ ...x, [key(id, zone)]: v })); }
  function setUnit(id, zone, v) { reset(); if (!lineFor(id)) remember(id, zone, v); if (sheetColumn(zones[zone]?.name) === "backup") setParts(x => ({ ...x, [id]: "0" })); setUnits(x => ({ ...x, [key(id, zone)]: v })); }
  const counted = products.filter(p => where(p.product_id).length);
  const missing = products.filter(p => !where(p.product_id).length);
  const notSetUp = sections.flatMap(s => s.items.filter(i => !i.product));
  // The backup zone holds the full containers plus the part of the opened one. The part is a fraction
  // of the paper's container, so it is offered only while backup is counted in that container; in any
  // other unit (pounds, say) the closer enters the whole measured amount.
  // An item kept in two backup areas still has one opened container, so its part is on the first of them only.
  const backups = id => where(id).filter(z => sheetColumn(zones[z]?.name) === "backup");
  const partial = (p, zone, line) => !!line?.partial && backups(p.product_id)[0] === zone
    && hasUnit(setup.profiles.filter(u => u.id === unit(p.product_id, zone)), line.bulkUnits);
  const amount = (p, zone, line) => partial(p, zone, line) && parts[p.product_id] && parts[p.product_id] !== "0"
    ? locationTotal([value(p.product_id, zone), parts[p.product_id]]) : value(p.product_id, zone);
  const blank = counted.some(p => where(p.product_id).some(z => value(p.product_id, z) === "" || !unit(p.product_id, z)));
  const lineFor = id => sheetLines.find(l => l.product.product_id === id);
  const note = [countedBy.trim() && `Counted by ${countedBy.trim()}`, when, thrown.trim() && `Thrown out: ${thrown.trim()}`, notes.trim() && `Notes: ${notes.trim()}`].filter(Boolean).join(" · ");
  function evidence(p) {
    const line = lineFor(p.product_id);
    if (!line) return `Counted by zone: ${countedBy.trim()}`;
    const extra = [oldest[p.product_id]?.trim() && `oldest made ${oldest[p.product_id].trim()}`, low[p.product_id] && "low before the next delivery"].filter(Boolean);
    return `Bulk count sheet: ${countedBy.trim()}${extra.length ? ` (${extra.join("; ")})` : ""}`;
  }
  function body() {
    return { ...countStamp(timezone, now?.()), calendar_date_confirmed: true, note, complete_scope_confirmed: true, zone_layout_id: layout.header.id, ...(byFlow ? { track: "bulk" } : {}),
      lines: counted.map(p => {
        const places = where(p.product_id), line = lineUnit(profilesFor(p), places.map(z => unit(p.product_id, z))), sheet = lineFor(p.product_id);
        return { product_version_id: p.id, profile_id: line.profile_id, evidence: evidence(p),
          zones: places.map(z => ({ zone_code: z, quantity: amount(p, z, sheet), ...(line.perZone ? { profile_id: unit(p.product_id, z) } : {}) })) };
      }) };
  }
  async function preview() {
    setError("");
    if (!countedBy.trim()) { setError("Write who counted."); return; }
    if (!when) { setError("Pick which count this is."); return; }
    if (note.length > 2000) { setError("Shorten the thrown out and notes boxes; the count note is limited to 2,000 characters."); return; }
    setBusy(true);
    try { const b = body(); setReview({ body: b, result: await onPreview(b) }); }
    catch (e) { setError(detail(e)); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!attempt.current) attempt.current = { key: crypto.randomUUID(), body: { body: review.body, expected_review_hash: review.result.reviewHash, reviewed: true } };
    setBusy(true); setError("");
    try { const r = await onSave(attempt.current.body, attempt.current.key); if (!r?.event?.id) throw new Error("The count was not confirmed. Retry the same save."); draft?.clear(); setSaved(true); }
    catch (e) { if ([409, 422].includes(e?.response?.status)) { attempt.current = null; setReview(null); } setError(detail(e)); }
    finally { setBusy(false); }
  }
  if (saved) return <p role="status" className={`${cardCls} p-4`}>Bulk count saved for {review.body.business_date}. Refresh to start another count.</p>;

  const box = (p, zone, label) => <div className="flex gap-2 items-end" key={zone}>
    <Field label={label}><input aria-label={`${p.name} ${label}`} inputMode="decimal" className={`${tabletInput} w-24`} value={value(p.product_id, zone)} onChange={e => set(p.product_id, zone, e.target.value)} /></Field>
    {profilesFor(p).length > 1 ? <select aria-label={`Unit ${p.name} ${label}`} className={tabletInput} value={unit(p.product_id, zone)} onChange={e => setUnit(p.product_id, zone, e.target.value)}>
      {profilesFor(p).map(u => <option key={u.id} value={u.id}>{u.source_unit}</option>)}</select> : <span className="text-base pb-3">{unitName(unit(p.product_id, zone)) || "No verified count unit"}</span>}
  </div>;
  const zoneLabel = (z, line, many, twoBackups) => { const c = sheetColumn(zones[z]?.name), name = zones[z]?.name || z;
    if (line?.pieces) return many ? `Pieces, ${name}` : "Pieces";
    return c === "backup" && !twoBackups ? "Bulk backup" : c === "line" ? "On the line" : name; };

  return <section className={`${cardCls} p-4 space-y-4`} aria-label="Bulk prep count">
    <div className="flex flex-wrap gap-2 items-center justify-between bg-jm-surface-3 rounded-lg px-4 py-3">
      <h3 className="font-bold text-lg">{STORE_TITLES[code]} | BULK PREP COUNT</h3>
      <button type="button" className={btnGhost} onClick={() => window.print()}>Print paper backup</button>
    </div>
    {restored && <p role="status" className="text-sm text-amber-200">{RESTORED_NOTICE}</p>}
    <fieldset disabled={busy || !!attempt.current} className="space-y-4">
      <div className="grid md:grid-cols-2 gap-3">
        <Field label="Counted by"><input aria-label="Counted by" className={tabletInput} value={countedBy} onChange={e => { reset(); setCountedBy(e.target.value); }} /></Field>
        <div role="radiogroup" aria-label="Count" className="flex flex-wrap gap-2 items-end">{COUNT_TIMES.map(t => <button type="button" key={t} role="radio" aria-checked={when === t}
          className={when === t ? btnAcc : btnGhost} onClick={() => { reset(); setWhen(t); }}>{t}</button>)}</div>
      </div>
      <p className="text-sm text-slate-400">{HOW}{PIECES[code]}{HOW_END} Date and time are taken when you save ({timezone}).</p>
      {!!missing.length && <p role="alert">Not in any count spot yet: {missing.map(p => p.name).join(", ")}. Add them in the zone setup before counting.</p>}
      {!!notSetUp.length && <p className="text-sm text-slate-400">On the paper sheet but not set up in the app here: {notSetUp.map(i => i.name).join(", ")}.</p>}
      {sections.map(s => <div key={s.title} className="space-y-2" aria-label={s.title}>
        <h4 className={`font-semibold text-sm rounded px-3 py-2 ${s.pieces && code === "BRT" ? "bg-jm-accent text-jm-on-accent" : "bg-jm-surface-3"}`}>{s.title}</h4>
        {s.items.filter(i => i.product && where(i.product.product_id).length).map(i => { const p = i.product, places = where(p.product_id);
          return <div key={p.product_id} className={`border rounded-lg p-3 space-y-2 ${i.pieces || i.highlight ? "border-[var(--jm-accent)]" : "border-jm-line"}`} aria-label={`Count ${i.name}`}>
            <div className="flex flex-wrap justify-between gap-2"><p className="font-semibold text-lg">{i.name}</p>
              <p className="text-xs text-slate-400">{[i.bulk && `Bulk: ${i.bulk}`, `Line: ${i.pan}${i.panNote ? ` (${i.panNote})` : ""}`].filter(Boolean).join(" · ")}</p></div>
            {paperLabels(i, profilesFor(p)).changed && <p className="text-sm text-slate-300">The app has no {[i.bulk && !hasUnit(profilesFor(p), i.bulkUnits) && i.bulkUnits[0], !hasUnit(profilesFor(p), i.panUnits) && i.panUnits[0]].filter(Boolean).join(" or ")} size for this item yet, so count it in the unit shown. The paper backup asks for the same unit.</p>}
            <div className="flex flex-wrap gap-4 items-end">
              {places.map(z => <div key={z} className="flex gap-2 items-end">{box(p, z, zoneLabel(z, i, places.length > 1, backups(p.product_id).length > 1))}
                {partial(p, z, i) && <div role="radiogroup" aria-label={`Partial bulk ${i.name}`} className="flex gap-1 pb-1">
                  {PARTS.map(([v, l]) => <button type="button" key={v} role="radio" aria-checked={(parts[p.product_id] || "0") === v} aria-label={`Partial ${l} ${i.name}`}
                    className={`${(parts[p.product_id] || "0") === v ? btnAcc : btnGhost} min-w-11 text-lg`} onClick={() => { reset(); setParts(x => ({ ...x, [p.product_id]: v })); }}>{l}</button>)}</div>}
              </div>)}
              <Field label="Oldest made"><input aria-label={`Oldest made ${i.name}`} placeholder="mm/dd" className={`${tabletInput} w-28`} value={oldest[p.product_id] ?? ""} onChange={e => { reset(); setOldest(x => ({ ...x, [p.product_id]: e.target.value.slice(0, 20) })); }} /></Field>
              <label className="flex gap-2 items-center text-base pb-3"><input type="checkbox" className="w-6 h-6" aria-label={`Low ${i.name}`} checked={!!low[p.product_id]} onChange={e => { reset(); setLow(x => ({ ...x, [p.product_id]: e.target.checked })); }} />Low?</label>
            </div>
          </div>; })}
      </div>)}
      {!!others.filter(p => where(p.product_id).length).length && <div className="space-y-2" aria-label="Other prep items">
        <div className="flex flex-wrap gap-2 items-center justify-between bg-jm-surface-3 rounded px-3 py-2">
          <h4 className="font-semibold text-sm">{byFlow ? "OTHER BULK ITEMS (not on the paper sheet; still part of the Bulk count)" : "OTHER PREP ITEMS (not on the paper sheet; still part of the full count)"}</h4>
          <button type="button" className={btnGhost} onClick={() => { reset(); setValues(x => ({ ...x, ...Object.fromEntries(others.flatMap(p => where(p.product_id).map(z => [key(p.product_id, z), "0"]))) })); }}>Enter 0 for every other item</button>
        </div>
        {others.filter(p => where(p.product_id).length).map(p => <div key={p.product_id} className="border border-jm-line rounded-lg p-3 space-y-2" aria-label={`Count ${p.name}`}>
          <p className="font-semibold">{p.name}</p>
          <div className="flex flex-wrap gap-4 items-end">{where(p.product_id).map(z => box(p, z, zones[z]?.name || z))}</div>
        </div>)}
      </div>}
      <Field label="Thrown out (item · amount · made date · why)"><textarea aria-label="Thrown out" rows={2} className={`${inpCls} text-base`} value={thrown} onChange={e => { reset(); setThrown(e.target.value); }} /></Field>
      <Field label="Quality issues / notes"><textarea aria-label="Quality issues and notes" rows={2} className={`${inpCls} text-base`} value={notes} onChange={e => { reset(); setNotes(e.target.value); }} /></Field>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {review ? <div className="space-y-2">
      <p>Totals: {review.result.review.lines.map(l => `${setup.products.find(p => p.product_id === l.product_id)?.name || l.product_id} ${l.quantity}${unitName(l.profile_id) ? ` ${unitName(l.profile_id)}` : ""}`).join(" · ")}</p>
      <button className={btnAcc} disabled={busy} onClick={save}>{attempt.current ? "Retry same count save" : "Save Bulk count"}</button>
    </div> : <button className={`${btnAcc} text-lg px-6 py-3`} disabled={busy || blank || !!missing.length} onClick={preview}>Review totals</button>}
    <PrintableCountSheet code={code} setup={setup} />
  </section>;
}

// The paper backup: the same sheet, blank, for printing (the browser's print dialog also saves a PDF).
// Shown only when printing; see .count-print-sheet in index.css. With the store's setup, each column
// names the unit the app counts that item in, so numbers copied from paper mean the same thing.
export function PrintableCountSheet({ code, setup }) {
  const { sections } = matchSheet(code, setup?.products || []), items = sections.reduce((n, s) => n + s.items.length, 0);
  const profilesFor = p => p ? (setup?.profiles || []).filter(u => u.product_version_id === p.id) : [];
  return <div className="count-print-sheet hidden print:block" aria-hidden="true">
    <div className="cps-title">{STORE_TITLES[code]} | BULK PREP COUNT</div>
    <div className="cps-info"><span><b>Date</b> ____/____/______</span><span><b>Counted by</b> ____________________</span><span><b>Time</b> ________</span></div>
    <div className="cps-info"><b>Count:</b>{COUNT_TIMES.map(t => <span key={t}>[ &nbsp;] {t}</span>)}</div>
    <p className="cps-how">{HOW}{PIECES[code]}{HOW_END}</p>
    <table className="cps-table"><thead><tr><th>Item</th><th>Bulk backup<br /><small>full, unopened: how many</small></th><th>Partial bulk<br /><small>circle one</small></th>
      <th>Panned / on the line<br /><small>how many</small></th><th>Oldest made<br /><small>label date</small></th><th>Low?</th></tr></thead>
      <tbody>{sections.flatMap(s => [<tr key={s.title} className={s.pieces && code === "BRT" ? "cps-section cps-pieces" : "cps-section"}><td colSpan={6}>{s.title}</td></tr>,
        ...s.items.map(i => { const l = paperLabels(i, profilesFor(i.product));
          return <tr key={`${s.title}|${i.name}|${i.products[code]}`} className={i.pieces || i.highlight ? "cps-pieces-row" : ""}>
          <td><b>{i.name}</b></td>
          <td>{i.pieces ? "—" : <>_____ <small>{l.bulk}</small></>}</td>
          <td className="cps-center">{l.partial ? "0   ¼   ½   ¾" : "—"}</td>
          <td>_____ {i.pieces || i.highlight ? <b>{l.pan}</b> : <small>{l.pan}</small>}{l.panNote && <small> ({l.panNote})</small>}</td>
          <td className="cps-center">___/___</td><td className="cps-center">[ &nbsp; ]</td></tr>; })])}</tbody></table>
    <div className="cps-lines"><b>THROWN OUT (item · amount · made date · why)</b><div /><div /></div>
    <div className="cps-lines"><b>QUALITY ISSUES / NOTES</b><div /><div /></div>
    <p className="cps-foot">Paper backup for the app count: enter the same numbers in the app. · {items} items</p>
  </div>;
}
