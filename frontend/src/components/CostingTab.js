import React, { useEffect, useMemo, useRef, useState } from "react";
import { confirmSave, useRetainedDraft } from "../lib/saveIntegrity";
import { equalEditorValue, mergeEditorFields, snapshotEditorValue } from "../lib/editorDraft";
import { Plus, Trash2, Save } from "lucide-react";
import { MENU_CATEGORIES, UOM_OPTIONS, nextMenuCode, normalizeRecipeSchema, recipeCostSummary, uid, fmtPlanningCost, num, FREQS } from "../lib/calc";
import { PageTitle, Field, SectionLabel, Pill, cardCls, inpCls, btnAcc, btnGhost, btnDanger } from "./common";

function emptyDish(type = "menu") {
  return { draftToken: uid("recipe-draft"), receiptReviewRequired: false, id: null, recipeType: type, name: "", menuCategory: MENU_CATEGORIES[0].name, menuCode: "", description: "", photoUrl: "", price: "", targetPct: 30, yieldQty: type === "prep" ? "" : 1, yieldUOM: type === "prep" ? "fl oz" : "each", procedure: "", equipment: "", shelfLife: "", portionNote: "", prepPar: 0, frequency: "daily", lines: [] };
}

const RECIPE_FIELDS = ["recipeType", "name", "menuCategory", "menuCode", "description", "photoUrl", "price", "targetPct", "yieldQty", "yieldUOM", "procedure", "equipment", "shelfLife", "portionNote", "prepPar", "frequency", "lines"];
const RECIPE_GROUPS = [{ label: "recipe type, ingredients and yield", fields: ["recipeType", "lines", "yieldQty", "yieldUOM"] }];
function recipeSnapshot(row) {
  const saved = { ...row }; delete saved.draftBase; delete saved.draftRevision;
  delete saved.draftToken; delete saved.receiptReviewRequired;
  return snapshotEditorValue(normalizeRecipeSchema(saved));
}
function recipeFields(row) {
  const normalized = { ...emptyDish(row.recipeType), ...normalizeRecipeSchema(row) };
  const fields = Object.fromEntries(RECIPE_FIELDS.map(key => [key, normalized[key]]));
  return { ...fields, name: fields.name.trim(), price: fields.price === "" || fields.price == null ? null : Number(fields.price), targetPct: Number(fields.targetPct), yieldQty: fields.recipeType === "prep" ? Number(fields.yieldQty) : 1, prepPar: fields.prepPar === "" || fields.prepPar == null ? null : Number(fields.prepPar) };
}
function recipeDraft(row, revision) {
  return { ...recipeSnapshot(row), draftToken: uid("recipe-draft"), receiptReviewRequired: false, draftBase: recipeSnapshot(row), draftRevision: revision };
}

export function CostingTab({ items, dishes, revision = 0, loadLatest, persist, showToast, showError = () => {}, rid, drafts, focusDish }) {
  const normalizedRecipes = useMemo(() => dishes.map(normalizeRecipeSchema), [dishes]);
  const [dish, editDish, clearDish, , reconcileDish] = useRetainedDraft(`recipe:${rid}`, emptyDish(), drafts);
  const currentDish = useRef(dish); currentDish.current = dish;
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [reviewing, setReviewing] = useState(false);
  function setDish(change) {
    editDish(current => {
      const next = typeof change === "function" ? change(current) : change;
      return next.id === current.id ? { ...next, draftBase: current.draftBase, draftRevision: current.draftRevision } : next;
    });
  }
  function openDish(row) { editDish(recipeDraft(row, revision)); setError(""); }
  const focusSeen = useRef(drafts?.get(`recipe-focus:${rid}`));
  const [error, setError] = useState("");
  const fail = message => { setError(message); showError(message); };
  const [pickType, setPickType] = useState("item");
  const [pickCN, setPickCN] = useState(items[0]?.controlNumber || "");
  const [pickRecipeId, setPickRecipeId] = useState("");
  const [pickQty, setPickQty] = useState(1);

  const prepRecipes = useMemo(() => normalizedRecipes.filter(r => r.recipeType === "prep" && r.id !== dish.id), [normalizedRecipes, dish.id]);
  useEffect(() => { if (!pickCN && items.length) setPickCN(items[0].controlNumber); }, [items, pickCN]);
  useEffect(() => { if (!pickRecipeId && prepRecipes.length) setPickRecipeId(prepRecipes[0].id); }, [prepRecipes, pickRecipeId]);

  useEffect(() => {
    if (!focusDish || focusSeen.current === focusDish) return;
    focusSeen.current = focusDish;
    if (drafts) drafts.set(`recipe-focus:${rid}`, focusDish);
    if (focusDish.id) { const found = dishes.find((d) => d.id === focusDish.id); if (found) openDish(found); }
    else setDish(emptyDish("menu"));
  // A polling refresh must not reload the focused recipe over its draft.
  }, [focusDish]); // eslint-disable-line react-hooks/exhaustive-deps

  function switchType(type) { setDish((d) => ({ ...emptyDish(type), id: d.id && d.recipeType === type ? d.id : null })); }
  function onCategoryChange(catName) {
    const cat = MENU_CATEGORIES.find((c) => c.name === catName);
    const menuOnly = dishes.filter((x) => (x.recipeType || "menu") !== "prep");
    setDish((d) => ({ ...d, menuCategory: catName, menuCode: cat ? nextMenuCode(cat.code, menuOnly) : d.menuCode }));
  }
  function addLine() {
    const qty = Number(pickQty);
    if (!Number.isFinite(qty) || qty <= 0) { fail("Ingredient quantity must be finite and greater than zero"); return; }
    if (pickType === "prep") {
      const sub = prepRecipes.find((r) => r.id === pickRecipeId);
      if (!sub) return;
      setDish((d) => ({ ...d, lines: [...d.lines, { sourceType: "prep", recipeId: sub.id, qty, uom: sub.yieldUOM }] }));
    } else {
      const item = items.find((i) => i.controlNumber === pickCN);
      if (!item) return;
      setDish((d) => ({ ...d, lines: [...d.lines, { sourceType: "item", controlNumber: pickCN, itemCode: item.itemCode || null, qty, uom: "portion" }] }));
    }
  }
  function removeLine(idx) { setDish((d) => ({ ...d, lines: d.lines.filter((_, i) => i !== idx) })); }

  const summary = recipeCostSummary(dish, items, normalizedRecipes.map(r => r.id === dish.id ? dish : r));
  const lineDetails = summary.lines;
  const { totalCost, costPerYieldUnit } = summary;
  const targetPct = Number(dish.targetPct) || 0;
  const suggestedPrice = dish.recipeType === "menu" && summary.complete && targetPct > 0 ? totalCost / (targetPct / 100) : null;
  const cycleDetected = summary.cycle;

  async function reviewLatest() {
    const submitted = dish;
    setReviewing(true);
    try {
      const saved = loadLatest ? await loadLatest() : { items, dishes, revision };
      if (!mounted.current || currentDish.current !== submitted) return;
      if (!saved || !Number.isSafeInteger(saved.revision) || !Array.isArray(saved.dishes) || !Array.isArray(saved.items)) throw new Error("Latest recipe data could not be confirmed. Your draft is retained.");
      const latest = saved.dishes.find(row => row.id === submitted.id);
      if (!latest || !submitted.draftBase) throw new Error("The original recipe was removed or its identity changed. Your draft is retained.");
      const merged = mergeEditorFields(recipeFields(submitted.draftBase), recipeFields(submitted), recipeFields(latest), RECIPE_GROUPS);
      if (merged.conflicts.length) throw new Error(`Conflicting recipe changes: ${merged.conflicts.join(", ")}. Review these fields or reload the recipe; your draft is retained.`);
      const next = { ...recipeDraft(latest, saved.revision), ...merged.data };
      const checked = recipeCostSummary(next, saved.items, saved.dishes.map(row => row.id === next.id ? next : row));
      if (!checked.valid) throw new Error(`Latest recipe cannot accept these changes: ${checked.validationIssues.join("; ")}. Your draft is retained.`);
      editDish(next); setError("");
    } catch (e) { if (mounted.current) fail(e.message || "Latest recipe data could not be confirmed. Your draft is retained."); }
    finally { if (mounted.current) setReviewing(false); }
  }

  async function saveDish() {
    if (dish.receiptReviewRequired) { fail("The recipe was created; your later typing is retained. Reload latest and keep my changes before saving again."); return; }
    if (!dish.name.trim()) { fail("Recipe name is required"); return; }
    if (!summary.valid) { fail(summary.validationIssues.join("; ")); return; }
    const latest = dishes.find(row => row.id === dish.id);
    if (dish.id && (!dish.draftBase || !latest || !equalEditorValue(dish.draftBase, recipeSnapshot(latest)))) {
      fail("This recipe changed since you opened it. Your draft is retained. Reload latest and keep my changes, or reload the recipe to discard the draft."); return;
    }
    const menuOnly = dishes.filter((x) => (x.recipeType || "menu") !== "prep");
    const cat = MENU_CATEGORIES.find((c) => c.name === dish.menuCategory);
    const code = dish.recipeType === "menu" ? (String(dish.menuCode || "").trim() || (cat ? nextMenuCode(cat.code, menuOnly) : "")) : "";
    const saved = normalizeRecipeSchema({ ...latest, ...recipeFields(dish), id: dish.id || uid(dish.recipeType === "prep" ? "prep" : "dish"), menuCode: code });
    const exists = dishes.some((d) => d.id === saved.id);
    const next = exists ? dishes.map((d) => d.id === saved.id ? saved : d) : [...dishes, saved];
    let acknowledgement;
    if (!(await confirmSave(async () => { acknowledgement = await persist(next, revision); return acknowledgement; }, fail))) return;
    showToast(saved.recipeType === "prep" ? "Prep recipe saved" : "Menu item saved");
    const savedId = acknowledgement.clientIds?.[saved.id] || saved.id;
    if (!clearDish(dish, recipeDraft(acknowledgement.dishes?.find(row => row.id === savedId) || { ...saved, id: savedId }, acknowledgement.revision)) && !dish.id) {
      const base = { ...recipeSnapshot(dish), id: savedId };
      reconcileDish(current => current.draftToken === dish.draftToken,
        current => ({ ...current, id: savedId, draftBase: base, draftRevision: revision, receiptReviewRequired: true }));
    }
    setError("");
  }
  async function deleteDish(id) {
    const usedBy = dishes.filter((r) => (r.lines || []).some((l) => l.sourceType === "prep" && l.recipeId === id));
    if (usedBy.length) { showToast(`Can't delete — used by ${usedBy.length} recipe${usedBy.length !== 1 ? "s" : ""}`); return; }
    if (!(await confirmSave(() => persist(dishes.filter((d) => d.id !== id), revision), fail))) return;
    if (dish.id === id) setDish(emptyDish());
    showToast("Recipe deleted");
  }

  const typeBtn = (t) => dish.recipeType === t ? btnAcc : btnGhost;

  return (
    <div className="fade-slide-in" data-testid="costing-tab">
      <PageTitle>Recipe & Menu Costing</PageTitle>
      {error && <p role="alert">{error}</p>}
      <div className={`${cardCls} p-5 mb-5`}>
        <SectionLabel>Recipe Type</SectionLabel>
        <div className="flex gap-2 mb-4">
          <button className={typeBtn("menu")} onClick={() => switchType("menu")} data-testid="recipe-type-menu">Menu Item</button>
          <button className={typeBtn("prep")} onClick={() => switchType("prep")} data-testid="recipe-type-prep">Prep / Sub-Recipe</button>
        </div>

        <div className="grid gap-3 mb-3" style={{ gridTemplateColumns: "2fr 1fr 1fr" }}>
          <Field label={dish.recipeType === "prep" ? "Prep Recipe Name" : "Menu Item Name"}>
            <input className={inpCls} data-testid="recipe-name-input" value={dish.name} onChange={(e) => setDish((d) => ({ ...d, name: e.target.value }))} placeholder={dish.recipeType === "prep" ? "e.g. Alfredo Sauce" : "e.g. Grilled Chicken Alfredo"} />
          </Field>
          {dish.recipeType === "menu" ? (
            <>
              <Field label="Menu Category"><select className={inpCls} data-testid="recipe-category-select" value={dish.menuCategory} onChange={(e) => onCategoryChange(e.target.value)}>{MENU_CATEGORIES.map((c) => <option key={c.code} value={c.name}>{c.name} ({c.code})</option>)}</select></Field>
              <Field label="Menu Code"><input className={inpCls} value={dish.menuCode ?? ""} onChange={(e) => setDish((d) => ({ ...d, menuCode: e.target.value }))} /></Field>
            </>
          ) : (
            <>
              <Field label="Batch Yield"><input type="number" step="0.01" className={inpCls} data-testid="recipe-yield-input" value={dish.yieldQty ?? ""} onChange={(e) => setDish((d) => ({ ...d, yieldQty: e.target.value }))} placeholder="128" /></Field>
              <Field label="Yield Unit"><select className={inpCls} value={dish.yieldUOM ?? ""} onChange={(e) => setDish((d) => ({ ...d, yieldUOM: e.target.value }))}><option value="">Unknown unit</option>{UOM_OPTIONS.map((u) => <option key={u} value={u}>{u}</option>)}</select></Field>
            </>
          )}
        </div>
        <Field label="Description / Production Notes"><textarea className={`${inpCls} w-full resize-y`} rows={2} value={dish.description ?? ""} onChange={(e) => setDish((d) => ({ ...d, description: e.target.value }))} /></Field>
        {dish.recipeType === "menu" ? (
          <div className="grid grid-cols-2 gap-3 mt-3">
            <Field label="Menu Price ($)"><input type="number" step="0.01" className={inpCls} data-testid="recipe-price-input" value={dish.price ?? ""} onChange={(e) => setDish((d) => ({ ...d, price: e.target.value }))} /></Field>
            <Field label="Target Food Cost %"><input type="number" step="0.1" className={inpCls} value={dish.targetPct ?? ""} onChange={(e) => setDish((d) => ({ ...d, targetPct: e.target.value }))} /></Field>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 mt-3">
            <Field label="Prep Par (yield units on hand)"><input type="number" step="1" className={inpCls} data-testid="recipe-prep-par" value={dish.prepPar} onChange={(e) => setDish((d) => ({ ...d, prepPar: e.target.value }))} /></Field>
            <Field label="Prep Frequency"><select className={inpCls} data-testid="recipe-prep-frequency" value={dish.frequency || "daily"} onChange={(e) => setDish((d) => ({ ...d, frequency: e.target.value }))}>{FREQS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select></Field>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 mt-3">
          <Field label="Equipment / Station"><input className={inpCls} value={dish.equipment || ""} onChange={(e) => setDish((d) => ({ ...d, equipment: e.target.value }))} placeholder="e.g. 12 qt pot, immersion blender" /></Field>
          <Field label={dish.recipeType === "prep" ? "Shelf Life / Hold" : "Portion / Plating Note"}>
            <input className={inpCls} value={dish.recipeType === "prep" ? (dish.shelfLife || "") : (dish.portionNote || "")}
              onChange={(e) => setDish((d) => dish.recipeType === "prep" ? ({ ...d, shelfLife: e.target.value }) : ({ ...d, portionNote: e.target.value }))}
              placeholder={dish.recipeType === "prep" ? "e.g. 5 days refrigerated" : "e.g. 6 oz sauce, 8 oz chicken"} />
          </Field>
        </div>
        <div className="mt-3"><Field label="Procedure / Method"><textarea className={`${inpCls} w-full resize-y`} rows={5} value={dish.procedure || ""} onChange={(e) => setDish((d) => ({ ...d, procedure: e.target.value }))} placeholder="Numbered or step-by-step kitchen procedure..." /></Field></div>

        <SectionLabel className="mt-4">Ingredients</SectionLabel>
        <div className="flex gap-2.5 items-end flex-wrap mb-3.5">
          <Field label="Source"><select className={inpCls} data-testid="ingredient-source" value={pickType} onChange={(e) => setPickType(e.target.value)}><option value="item">Inventory Item</option><option value="prep" disabled={!prepRecipes.length}>Prep / Sub-Recipe</option></select></Field>
          {pickType === "item" ? (
            <Field label="Ingredient (Internal Control #)"><select className={inpCls} data-testid="ingredient-item" value={pickCN} onChange={(e) => setPickCN(e.target.value)}>{items.map((it) => <option key={it.controlNumber} value={it.controlNumber}>{it.controlNumber} — {it.name}</option>)}</select></Field>
          ) : (
            <Field label="Prep Recipe"><select className={inpCls} data-testid="ingredient-prep" value={pickRecipeId} onChange={(e) => setPickRecipeId(e.target.value)}>{prepRecipes.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.yieldUOM || "Unknown unit"})</option>)}</select></Field>
          )}
          <Field label={pickType === "item" ? "Portions Used" : "Yield Units Used"}><input type="number" step="0.01" className={`${inpCls} w-28`} data-testid="ingredient-qty" value={pickQty} onChange={(e) => setPickQty(e.target.value)} /></Field>
          <button className={btnGhost} onClick={addLine} data-testid="ingredient-add"><Plus size={15} /> Add</button>
        </div>
        {lineDetails.length > 0 && (
          <table className="ops-table mb-3.5">
            <thead><tr><th>Ingredient / Sub-Recipe</th><th>Qty</th><th>Unit Cost</th><th>Extended Cost</th><th></th></tr></thead>
            <tbody>
              {lineDetails.map((l, i) => (
                <tr key={i}><td>{l.name}</td><td className="num">{num(l.qty, 2)} {l.usageUOM}</td><td className="num">{fmtPlanningCost(l.unitCost)}</td><td className="num">{fmtPlanningCost(l.cost)}</td>
                  <td><button aria-label={`Remove ${l.name}`} className="text-red-400 hover:text-red-300" onClick={() => removeLine(i)}><Trash2 size={13} /></button></td></tr>
              ))}
            </tbody>
          </table>
        )}
        {cycleDetected && <div className="p-2.5 bg-red-500/10 text-red-400 rounded-lg mb-3 font-bold border border-red-500/30">Circular recipe reference detected. A prep recipe cannot ultimately contain itself.</div>}
        {!summary.complete && lineDetails.length > 0 && <div role="status" className="text-amber-300 mb-3" data-testid="recipe-cost-incomplete">Planning cost is incomplete: {summary.issues.join("; ")}. Actual Food Cost is calculated separately from received purchases and physical count values.</div>}
        {lineDetails.length > 0 && (
          <div className="flex gap-7 flex-wrap px-3.5 py-3 bg-jm-field rounded-lg mb-3.5 border border-jm-line" data-testid="cost-summary">
            <div><div className="text-[11px] text-slate-500 uppercase">{dish.recipeType === "prep" ? "Planning Batch Cost" : "Estimated Plate Cost"}</div><div className="text-lg font-bold num" style={{ color: "var(--jm-accent)" }}>{fmtPlanningCost(totalCost)}</div></div>
            {dish.recipeType === "prep" ? (
              <div><div className="text-[11px] text-slate-500 uppercase">Cost per {dish.yieldUOM || "Unknown unit"}</div><div className="text-lg font-bold num" style={{ color: "var(--jm-accent)" }}>{fmtPlanningCost(costPerYieldUnit)}</div></div>
            ) : (
              <>
                <div><div className="text-[11px] text-slate-500 uppercase">Estimated Food Cost %</div><div className="text-lg font-bold num" style={{ color: "var(--jm-accent)" }}>{summary.complete && Number(dish.price) > 0 ? num((totalCost / Number(dish.price)) * 100, 1) + "%" : "Unknown"}</div></div>
                <div><div className="text-[11px] text-slate-500 uppercase">Suggested Price ({targetPct || 0}% FC)</div><div className="text-lg font-bold num" style={{ color: "var(--jm-accent)" }}>{fmtPlanningCost(suggestedPrice)}</div></div>
              </>
            )}
          </div>
        )}
        <button className={btnAcc} onClick={saveDish} data-testid="save-recipe-button"><Save size={15} /> Save {dish.recipeType === "prep" ? "Prep Recipe" : "Menu Item"}</button>
        {dish.id && <button className={btnGhost} disabled={reviewing} onClick={reviewLatest} data-testid="review-recipe-draft">Reload latest and keep my changes</button>}
      </div>

      {normalizedRecipes.length > 0 && (
        <div>
          <SectionLabel>Saved Recipes ({normalizedRecipes.length})</SectionLabel>
          <div className={`${cardCls} overflow-hidden`}>
            <div className="overflow-x-auto">
              <table className="ops-table">
                <thead><tr><th>Type</th><th>Code</th><th>Name</th><th>Yield / Price</th><th>Calculated Cost</th><th></th></tr></thead>
                <tbody>
                  {normalizedRecipes.map((r) => {
                    const s = recipeCostSummary(r, items, normalizedRecipes);
                    return (
                      <tr key={r.id} data-testid={`recipe-row-${r.id}`}>
                        <td>{r.recipeType === "prep" ? <Pill color="var(--jm-warn)" bg="var(--jm-warn-soft)">PREP</Pill> : <Pill color="var(--jm-ok)" bg="var(--jm-ok-soft)">MENU</Pill>}</td>
                        <td>{r.menuCode || "—"}</td>
                        <td className="font-semibold text-slate-200">{r.name}</td>
                        <td className="num">{r.recipeType === "prep" ? `${num(r.yieldQty, 2)} ${r.yieldUOM || "Unknown unit"}` : fmtPlanningCost(r.price)}</td>
                        <td className="num" title={s.issues.join("; ")}>{r.recipeType === "prep" ? `${fmtPlanningCost(s.costPerYieldUnit)} / ${r.yieldUOM || "Unknown unit"}` : fmtPlanningCost(s.totalCost)}</td>
                        <td>
                          <div className="flex gap-1.5">
                            <button className={btnGhost} data-testid={`load-recipe-${r.id}`} onClick={() => openDish(r)}>Load</button>
                            <button aria-label={`Delete ${r.name}`} className={btnDanger} data-testid={`delete-recipe-${r.id}`} onClick={() => deleteDish(r.id)}><Trash2 size={14} /></button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
