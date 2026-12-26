import React from "react";
import { amountOf, costText, unitMoney } from "../lib/costText";

// Prep items and menu buttons with what goes into them (backend/menu_costs.py). One part with no cost leaves the whole
// without one, and the part is named. A button's cost is whole only once somebody said that is everything on it: until
// then what is set up is shown as so far.
const soft = "text-base text-jm-ink-2";
const PART = { not_bought: "wasn't bought in these dates", no_charge: "had nothing paid for it in these dates", returned: "went back", none_came: "was billed but none of it came in", no_unit: "was never matched to an invoice", no_recipe: "has no approved recipe", circle: "goes into itself through its own recipe" };
export const missingText = row => row.missing.map(m => m.why === "not_all" ? "Nobody has said this is everything on it, so a bun or cheese may be left out. An owner or the Ops Lead says so under Menu portions"
  : m.why === "prep_only" ? "This is its prep only. Items straight from the case, like a bun, can't be added on this server yet"
  : m.why === "no_portions" ? "Nothing is set up for it, only that it uses no tracked prep"
  : m.why === "no_recipe" && m.name === row.name ? "It has no approved recipe" : `${m.name} ${PART[m.why] || "has no cost"}`).join(". ");

export function CostedList({ rows, view }) {
  const prep = view === "preps";
  return <ul>{rows.map(r => <li key={prep ? r.product_id : `${r.kind}:${r.guid}`} className="border-t border-jm-line py-3" data-testid={`cost-${prep ? r.product_id : r.guid}`}>
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-1"><b className="text-lg text-jm-ink-strong">{r.name}{r.kind === "modifier" && <span className={`${soft} font-normal`}> add-on</span>}</b>
      {r.cost === null ? <span className="text-base text-jm-warn font-semibold">{r.so_far ? `${unitMoney(r.so_far)} so far` : "No cost"}</span> : <b className="text-lg text-jm-ink-strong">{prep ? costText(r.cost, r.unit) : unitMoney(r.cost)}</b>}</div>
    {r.cost === null ? <p className={soft}>{missingText(r)}.</p> : prep && <p className={soft}>{unitMoney(r.batch_cost)} goes in, {amountOf(r.makes, r.unit)} can be used.</p>}
    {!!r.lines.length && <details className="text-base"><summary className="cursor-pointer min-h-[44px] flex items-center font-semibold text-jm-ink-strong">What goes into it</summary>
      <ul>{r.lines.map((l, i) => <li key={i} className="border-t border-jm-line py-2 flex flex-wrap justify-between gap-3"><span>{amountOf(l.quantity, l.unit)} {l.name}</span><b className={l.known ? "text-jm-ink-strong" : "text-jm-warn"}>{l.known ? unitMoney(l.cost) : "No cost"}</b></li>)}</ul></details>}
  </li>)}</ul>;
}
