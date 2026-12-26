import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { canSeeAnalytics } from "../lib/positions";
import { canonicalStoreId } from "../lib/purchaseContract";

// New Toast buttons with no recipe behind them (Jeff 2026-12-25; backend/new_buttons.py). A button added in Toast
// sells right away, and use worked out from sales reads low until somebody says what it uses. Shown to the logins
// that see analytics (General Manager and above). A read that failed says so, and never reads as "none": so do sales
// days that never came in, or came in incomplete, since a new button may have sold on them.
export function useNewButtons(rid, round, on = true) {
  const [view, setView] = useState({}), key = `${rid}|${round}`;
  useEffect(() => {
    if (!on) return undefined;
    let live = true;
    Promise.resolve().then(() => api.newToastButtons(rid)).then(data => {
      if (data?.store_id !== canonicalStoreId(rid) || (data.available && !Array.isArray(data.buttons))) throw new Error("That answer wasn't for this store.");
      if (live) setView({ key, data });
    }).catch(() => live && setView({ key, error: true }));
    return () => { live = false; };
  }, [rid, key, on]);
  // The Toast link being down is a failed read. Not set up yet is nothing to act on. Everything else that can't be told is said.
  const { data, error } = view.key === key ? view : {};
  const unread = data?.days_not_read?.length || 0;
  return { waiting: !data && !error, failed: !!error || data?.reason === "link", cant: cantTell(data, unread), unread, older: data?.earlier_days_not_read || 0, buttons: data?.available ? data.buttons : null };
}

const times = v => Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 });
export const unreadText = n => `Toast sales for ${n} of the last 30 days haven't come in complete, so there may be new buttons not shown here.`;
// Sales that should be here and aren't, so nothing can be said about new buttons. Hoisted for the hook above.
function cantTell(data, unread) {
  if (data?.available !== false || !["behind", "history", "too_soon"].includes(data.reason)) return "";
  return unread ? `Toast sales for ${unread} of the last 30 days haven't come in complete, so new buttons can't be checked.`
    : data.reason === "behind" ? "No Toast sales came in for the last 30 days, so there are no buttons to check."
      : data.reason === "history" ? "Too much of the Toast sales history is missing to tell which buttons are new."
        : "There isn't enough earlier sales history here yet to tell which buttons are new.";
}
export const olderText = n => `Sales for ${n} of the 70 days before aren't in, so one could be older.`;
export const howMany = n => `${n} new Toast ${n === 1 ? "button has" : "buttons have"} no recipe`;

// The store card on the Ownership dashboard: one line, only when there is something to say.
export function useNewButtonsText(rid, round) {
  const { failed, cant, unread, older, buttons } = useNewButtons(rid, round, !!api.analyticsEnabled);
  return failed ? "Couldn't read" : cant ? "Can't check, sales history missing" : buttons?.length ? `${buttons.length} with no recipe${unread ? ", maybe more" : ""}${older ? ", may not all be new" : ""}` : unread ? `Can't be sure, ${unread} ${unread === 1 ? "day" : "days"} of sales missing` : null;
}

// The store's own dashboard: which ones, most sold first.
export function NewToastButtons({ rid, user, round, className }) {
  const on = !!api.analyticsEnabled && canSeeAnalytics(user), { failed, cant, unread, older, buttons } = useNewButtons(rid, round, on);
  if (!on || (!failed && !cant && !unread && !buttons?.length)) return null;
  return <section className={className} aria-label="New Toast buttons"><h2 className="font-display text-2xl font-bold text-jm-ink-strong mb-2">New Toast buttons</h2>
    {failed ? <p role="alert" className="text-base text-jm-warn">Couldn't check for new Toast buttons. Refresh to try again.</p> : cant ? <p className="text-base text-jm-warn">{cant}</p> : <>
      {!!unread && <p className="text-base text-jm-warn">{unreadText(unread)}</p>}
      {!!buttons?.length && <><p className="text-base text-jm-warn font-semibold">{howMany(buttons.length)}.</p>
      {older > 0 && <p className="text-base text-jm-warn">{olderText(older)}</p>}
      <p className="text-base text-jm-ink-2">Food use reads too low until each one says what it uses. An owner or the Ops Lead sets that in Reports, Sales and prep, under Menu portions.</p>
      <ul className="mt-2">{buttons.slice(0, 8).map(b => <li key={`${b.kind}:${b.guid}`} className="border-t border-jm-line py-2 flex justify-between gap-3 text-base"><span><b className="text-jm-ink-strong">{b.name}</b>{b.kind === "modifier" ? " (add-on)" : ""}</span><span className="whitespace-nowrap">{times(b.quantity)} sold</span></li>)}</ul>
      {buttons.length > 8 && <p className="text-base text-jm-ink-2">and {buttons.length - 8} more</p>}</>}</>}</section>;
}
