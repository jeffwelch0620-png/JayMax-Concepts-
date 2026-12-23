import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { Field, cardCls, inpCls, btnAcc, btnGhost } from "./common";
import { locationTotal } from "../lib/overviewDecimal";
import { DEFAULT_TIMEZONE, countStamp, lineUnit, remember, remembered, tabletInput } from "../lib/zoneCount";
import { BulkCountSheet, PrintableCountSheet } from "./BulkCountSheet";
import { STORE_CODES, sheetColumn } from "../lib/bulkCountSheet";
import { NIGHTLY_WALKTHROUGH, prepTrackLabel, walkthroughFlows } from "../lib/prepTracks";
import { RESTORED_NOTICE, countDraft, draftOwner, keptNumbers, keptText, keptUnits, typed } from "../lib/countDraft";

export { DEFAULT_TIMEZONE, countStamp, lineUnit };

// The closing manager's evening prep count, walked zone by zone (Bert's Salad Bar: Walk-in,
// Cooler, Below bar, Salad station). Each prepared item is counted in every zone it is kept
// in; the server adds the zones up into the one prep count line, so moving a pan between
// zones never creates food.

const detail = e => { const d = e?.response?.data?.detail; return typeof d === "string" ? d : Array.isArray(d) ? d.map(x => x.msg).join("; ") : e.message || "Request failed"; };

export function ZoneLayoutForm({ products, proposal, onSave }) {
  const [zones, setZones] = useState(() => proposal.zones.map(z => ({ name: z.name, product_ids: [...z.product_ids] })));
  const [newZone, setNewZone] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const attempt = useRef(null);
  const name = id => products.find(p => p.product_id === id)?.name || id;
  function edit(fn) { attempt.current = null; setError(""); setZones(z => fn(z.map(x => ({ ...x, product_ids: [...x.product_ids] })))); }
  const move = (i, d) => edit(z => { const j = i + d; if (j < 0 || j >= z.length) return z; [z[i], z[j]] = [z[j], z[i]]; return z; });
  const toggle = (i, id) => edit(z => { z[i].product_ids = z[i].product_ids.includes(id) ? z[i].product_ids.filter(x => x !== id) : [...z[i].product_ids, id]; return z; });
  const unplaced = products.filter(p => !zones.some(z => z.product_ids.includes(p.product_id)));
  async function save() {
    if (unplaced.length) { setError(`Place every prepared item in a zone: ${unplaced.map(p => p.name).join(", ")}`); return; }
    if (!attempt.current) attempt.current = { key: crypto.randomUUID(), body: { note: "Evening count zones confirmed by manager", zones: zones.filter(z => z.product_ids.length) } };
    setBusy(true); setError("");
    try { await onSave(attempt.current.body, attempt.current.key); }
    catch (e) { if ([409, 422].includes(e?.response?.status)) attempt.current = null; setError(detail(e)); }
    finally { setBusy(false); }
  }
  return <section className={`${cardCls} p-4 space-y-3`} aria-label="Evening count zones">
    <h3 className="font-semibold">Set up evening count zones</h3>
    <p className="text-sm text-slate-400">List the places prepared food is kept, in the order you walk them, and tick which items are kept in each. An item kept in two places is counted in both and added up.</p>
    {zones.map((z, i) => <div key={i} className="border border-slate-700 rounded-lg p-3 space-y-2">
      <div className="flex gap-2 items-end">
        <Field label={`Zone ${i + 1}`}><input aria-label={`Zone name ${i + 1}`} className={inpCls} value={z.name} onChange={e => { const v = e.target.value; edit(x => { x[i].name = v; return x; }); }} /></Field>
        <button className={btnGhost} aria-label={`Move zone ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
        <button className={btnGhost} aria-label={`Move zone ${i + 1} down`} disabled={i === zones.length - 1} onClick={() => move(i, 1)}>↓</button>
        <button className={btnGhost} aria-label={`Remove zone ${i + 1}`} onClick={() => edit(x => x.filter((_, n) => n !== i))}>Remove</button>
      </div>
      <div className="flex flex-wrap gap-3 text-sm">{products.map(p => <label key={p.product_id} className="flex gap-1"><input type="checkbox" aria-label={`${p.name} in zone ${i + 1}`} checked={z.product_ids.includes(p.product_id)} onChange={() => toggle(i, p.product_id)} />{name(p.product_id)}</label>)}</div>
    </div>)}
    <div className="flex gap-2 items-end">
      <Field label="New zone"><input aria-label="New zone name" className={inpCls} value={newZone} onChange={e => setNewZone(e.target.value)} placeholder="e.g. Salad station" /></Field>
      <button className={btnGhost} disabled={!newZone.trim()} onClick={() => { edit(z => [...z, { name: newZone.trim(), product_ids: [] }]); setNewZone(""); }}>Add zone</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <button className={btnAcc} disabled={busy || !zones.some(z => z.product_ids.length)} onClick={save}>{attempt.current ? "Retry saving zones" : "Save count zones"}</button>
  </section>;
}

// With prep flows from the server (setup.tracks), the count covers one flow's items and names it.
// draft ({ rid, owner, flow }): keep what is typed on this tablet until it is saved (lib/countDraft.js).
export function ZoneCountForm({ setup, track, onPreview, onSave, now, draft: scope }) {
  const byFlow = !!(setup.tracks && track), products = byFlow ? setup.products.filter(p => setup.tracks[p.product_id] === track) : setup.products;
  const layout = setup.zoneLayout, timezone = setup.policy?.timezone_name || DEFAULT_TIMEZONE;
  const byProduct = Object.fromEntries(products.map(p => [p.product_id, p]));
  const profilesFor = p => setup.profiles.filter(u => u.product_version_id === p.id);
  const where = id => layout.zones.filter(z => z.product_ids.includes(id)).map(z => z.zone_code);
  const clock = () => now?.() || new Date();
  const [startUnits] = useState(() => Object.fromEntries(products.flatMap(p => {
    const own = profilesFor(p);
    return where(p.product_id).map(z => { const kept = remembered(p.product_id, z); return [`${p.product_id}|${z}`, own.some(u => u.id === kept) ? kept : own[0]?.id || ""]; });
  })));
  const [draft] = useState(() => scope ? countDraft({ ...scope, timezone, now: clock() }) : null);
  const [kept] = useState(() => draft?.read() || null);
  const okUnit = (k, id) => { const p = byProduct[k.split("|")[0]]; return !!p && profilesFor(p).some(u => u.id === id); };
  const [values, setValues] = useState(() => keptNumbers(kept?.values, Object.keys(startUnits)));
  const [units, setUnits] = useState(() => ({ ...startUnits, ...keptUnits(kept?.units, startUnits, okUnit) }));
  const [note, setNote] = useState(() => keptText(kept?.note)), [review, setReview] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(false);
  const attempt = useRef(null);
  // Only what was typed is kept: boxes left blank stay out of the draft, so they come back blank.
  // A typed amount keeps its own unit: the tablet's remembered unit can change before the closer is back.
  const fields = { values: typed(values), units: Object.fromEntries(Object.entries(units).filter(([k, v]) => v && (v !== startUnits[k] || (values[k] ?? "") !== ""))), note };
  const written = useRef(JSON.stringify(kept)), snapshot = JSON.stringify(fields);
  const [restored] = useState(() => !!kept && (Object.keys(fields.values).length > 0 || !!fields.note));
  useEffect(() => {
    if (!draft || saved || snapshot === written.current) return;
    written.current = snapshot;
    if (!Object.keys(fields.values).length && !Object.keys(fields.units).length && !fields.note) draft.clear(); else draft.write(fields, clock());
  }, [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const value = (id, zone) => values[`${id}|${zone}`] ?? "";
  const unit = (id, zone) => units[`${id}|${zone}`] ?? "";
  const unitName = id => setup.profiles.find(u => u.id === id)?.source_unit || "";
  const counted = products.filter(p => where(p.product_id).length);
  const missing = products.filter(p => !where(p.product_id).length);
  function set(id, zone, v) { if (!/^\d*\.?\d*$/.test(v)) return; attempt.current = null; setReview(null); setValues(x => ({ ...x, [`${id}|${zone}`]: v })); }
  function setUnit(id, zone, v) { attempt.current = null; setReview(null); remember(id, zone, v); setUnits(x => ({ ...x, [`${id}|${zone}`]: v })); }
  const blank = counted.some(p => where(p.product_id).some(z => value(p.product_id, z) === "" || !unit(p.product_id, z)));
  function body() {
    return { ...countStamp(timezone, now?.()), calendar_date_confirmed: true, note: note.trim(), complete_scope_confirmed: true, zone_layout_id: layout.header.id, ...(byFlow ? { track } : {}),
      lines: counted.map(p => {
        const places = where(p.product_id), line = lineUnit(profilesFor(p), places.map(z => unit(p.product_id, z)));
        return { product_version_id: p.id, profile_id: line.profile_id, evidence: `Counted by zone: ${note.trim()}`,
          zones: places.map(z => ({ zone_code: z, quantity: value(p.product_id, z), ...(line.perZone ? { profile_id: unit(p.product_id, z) } : {}) })) };
      }) };
  }
  async function preview() {
    setError("");
    if (!note.trim()) { setError("Add a short count note (who counted)."); return; }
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
  if (!products.length) return <p className={`${cardCls} p-4`}>No items are in this prep flow yet, so there is nothing to count here.</p>;
  if (saved) return <p role="status" className={`${cardCls} p-4`}>Evening prep count saved for {review.body.business_date}. Refresh to start another count.</p>;
  return <section className={`${cardCls} p-4 space-y-3`} aria-label="Evening zone count">
    <h3 className="font-semibold">Evening prep count by zone</h3>
    {restored && <p role="status" className="text-sm text-amber-200">{RESTORED_NOTICE}</p>}
    <p className="text-sm text-slate-400">Walk the zones in order. Enter what is in each zone in the container you count it in (buckets in back, pans on the line), 0 if it is empty. Items in more than one zone are added up for you. Time and date are taken when you save ({timezone}).</p>
    {!!missing.length && <p role="alert">Not in any zone yet: {missing.map(p => p.name).join(", ")}. Add them in the zone setup before counting.</p>}
    <fieldset disabled={busy || !!attempt.current} className="space-y-3">
      {layout.zones.filter(z => z.product_ids.some(id => byProduct[id])).map(z => <div key={z.zone_code} className="border border-slate-700 rounded-lg p-3 space-y-2" aria-label={`Zone ${z.name}`}>
        <h4 className="font-semibold text-lg">{z.walk_position}. {z.name}</h4>
        {z.product_ids.map(id => { const p = byProduct[id]; if (!p) return null; const places = where(id), profiles = profilesFor(p), chosen = places.map(c => unit(id, c));
          const sameUnit = new Set(chosen).size === 1, total = sameUnit ? locationTotal(places.map(c => value(id, c))) : null;
          return <div key={id} className="grid grid-cols-2 md:grid-cols-3 gap-3 items-end">
            <Field label={p.name}><input aria-label={`Count ${p.name} in ${z.name}`} inputMode="decimal" className={tabletInput} value={value(id, z.zone_code)} onChange={e => set(id, z.zone_code, e.target.value)} /></Field>
            {profiles.length > 1 ? <Field label="Unit"><select aria-label={`Unit ${p.name} in ${z.name}`} className={tabletInput} value={unit(id, z.zone_code)} onChange={e => setUnit(id, z.zone_code, e.target.value)}>{profiles.map(u => <option key={u.id} value={u.id}>{u.source_unit}</option>)}</select></Field>
              : <p className="text-base">{profiles[0]?.source_unit || "No verified count unit"}</p>}
            {places.length > 1 && <p className="text-xs text-slate-400 col-span-2 md:col-span-1">{sameUnit ? `Total ${total ?? "incomplete"} ${unitName(chosen[0])} across ${places.length} zones` : `Counted in ${places.length} zones in different units; the total shows when you review`}</p>}
          </div>; })}
      </div>)}
      <Field label="Count note"><input aria-label="Evening count note" className={inpCls} value={note} onChange={e => { attempt.current = null; setReview(null); setNote(e.target.value); }} placeholder="e.g. Closing count, J. Smith" /></Field>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {review ? <div className="space-y-2">
      <p>Totals: {review.result.review.lines.map(l => `${byProduct[l.product_id]?.name || l.product_id} ${l.quantity}${l.profile_id && unitName(l.profile_id) ? ` ${unitName(l.profile_id)}` : ""}`).join(" · ")}</p>
      <button className={btnAcc} disabled={busy} onClick={save}>{attempt.current ? "Retry same count save" : "Save evening count"}</button>
    </div> : <button className={btnAcc} disabled={busy || blank || !!missing.length} onClick={preview}>Review totals</button>}
  </section>;
}

// staff: a night manager signed in with name + PIN. They count and save with their own sign-in; zones
// stay a manager's job.
export function EveningZoneCount({ rid, track, staff = false, now }) {
  // Whose typed count this is, fixed while the screen is open; a new sign-in opens a new screen.
  const [owner] = useState(() => draftOwner(staff));
  const draft = flow => owner ? { rid, owner, flow } : null;
  const [setup, setSetup] = useState(null), [error, setError] = useState(""), [epoch, setEpoch] = useState(0), [editing, setEditing] = useState(false);
  const read = staff ? api.staffNightCountSetup : api.nativePrepObservationSetup;
  const onPreview = b => staff ? api.staffNightCountPreview(rid, b) : api.previewNativePrepObservation(rid, "count", b);
  const onSave = (b, k) => staff ? api.staffNightCountSave(rid, b, k) : api.saveNativePrepObservation(rid, "count", b, k);
  useEffect(() => {
    let active = true; setSetup(null); setError("");
    Promise.resolve().then(() => read(rid)).then(d => active && setSetup(d)).catch(e => active && setError(detail(e)));
    return () => { active = false; };
  }, [rid, epoch]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <p role="alert">{error}</p>;
  if (!setup) return <p>Loading evening count…</p>;
  if (!setup.zoneLayout && !setup.proposedZoneLayout) return <p>Count zones are awaiting setup on this server.</p>;
  if (staff && !setup.zoneLayout) return <p role="status">The count zones aren't set up yet. Ask a manager to set them up under Prep, Evening Count.</p>;
  const reload = () => { setEditing(false); setEpoch(n => n + 1); };
  // Bert's and Rudd's count Bulk on the Bulk sheet once their layout has Backup and Line zones.
  // Daily and Salad Bar keep the zone form, for their own items when the server splits counts by flow.
  // The nightly walkthrough (track "all", Jeff 2026-12-21) counts every flow in one visit, Bulk first, each
  // flow saved as its own count. Without flows from the server it is the one whole-store count, as before.
  const flows = track === NIGHTLY_WALKTHROUGH && setup.tracks ? walkthroughFlows(rid).filter(f => setup.products.some(p => setup.tracks[p.product_id] === f)) : null;
  const one = track === NIGHTLY_WALKTHROUGH ? undefined : track;
  const code = STORE_CODES[rid], columns = (setup.zoneLayout?.zones || []).map(z => sheetColumn(z.name)), bulk = !one || one === "bulk";
  const sheetReady = !!code && !editing && columns.includes("backup") && columns.includes("line");
  const sheet = bulk && sheetReady, bulkSheetShown = sheetReady && (flows ? flows.includes("bulk") : bulk);
  const flowCount = (f, n) => <section key={f} className="space-y-2" aria-label={`Nightly count: ${prepTrackLabel(f)}`}>
    <h3 className="font-semibold text-lg">{n + 1} of {flows.length}: {prepTrackLabel(f)}</h3>
    {f === "bulk" && sheetReady
      ? <BulkCountSheet key={`${setup.zoneLayout.header.id}:${epoch}`} code={code} setup={setup} onPreview={onPreview} onSave={onSave} now={now} draft={draft(`sheet:${track}:${f}`)} />
      : <ZoneCountForm key={`${setup.zoneLayout.header.id}:${f}:${epoch}`} setup={setup} track={f} onPreview={onPreview} onSave={onSave} now={now} draft={draft(`zones:${track}:${f}`)} />}
  </section>;
  return <div className="space-y-4" data-testid="evening-zone-count">
    {code && bulk && !bulkSheetShown && <div className="flex justify-end"><button type="button" className={btnGhost} onClick={() => window.print()}>Print paper backup</button><PrintableCountSheet code={code} setup={setup} /></div>}
    {!setup.zoneLayout || editing
      ? <ZoneLayoutForm products={setup.products} proposal={editing && setup.zoneLayout ? { zones: setup.zoneLayout.zones } : setup.proposedZoneLayout}
          onSave={async (body, key) => { const r = await api.saveNativePrepZones(rid, body, key); if (!r?.header?.id) throw new Error("Zones were not confirmed. Retry the same save."); reload(); }} />
      : <>
        <div className="flex gap-2 items-center"><p className="text-sm">Zones (revision {setup.zoneLayout.header.revision}): {setup.zoneLayout.zones.map(z => z.name).join(" → ")}</p>{!staff && <button className={btnGhost} onClick={() => setEditing(true)}>Change zones</button>}</div>
        {flows ? (flows.length ? <>
            <p className="text-sm">One walkthrough of tonight's count: {flows.map(prepTrackLabel).join(", then ")}. Save each part when it is counted.</p>
            {flows.map(flowCount)}
          </> : <p>No prepared items are planned on any flow here yet, so there is nothing to count.</p>)
          : sheet
          ? <BulkCountSheet key={`${setup.zoneLayout.header.id}:${epoch}`} code={code} setup={setup} onPreview={onPreview} onSave={onSave} now={now} draft={draft(`sheet:${track || "store"}`)} />
          : <ZoneCountForm key={`${setup.zoneLayout.header.id}:${one}:${epoch}`} setup={setup} track={one} onPreview={onPreview} onSave={onSave} now={now} draft={draft(`zones:${track || "store"}`)} />}
      </>}
  </div>;
}
