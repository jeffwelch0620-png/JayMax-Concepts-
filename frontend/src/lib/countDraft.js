import * as api from "./api";
import { countStamp } from "./zoneCount";

// An unsaved nightly count, kept on this tablet as it is typed (Dec 22 2026). The personal sign-in
// ends after 30 minutes without a request to the server, and typing sends none, so a closer could
// lose a half-typed count; a page reload loses it too. The draft lives in this device's
// localStorage until the count is saved, and is offered back only to the same person, at the same
// store, on the same count screen, on the same count night.
//
// Key: store · count screen and flow · who is signed in (staff member id for a name + PIN sign-in,
// login id for an email login) · count night. Nothing secret is kept: no PIN, no sign-in token.
//
// Count night (the one expiry rule): the store-local date of the moment 6 hours earlier, so a close
// that runs past midnight is still the night it started, and the next evening is a new night. Last
// night's drafts are never offered and are removed whenever a count screen opens. A draft is also
// never offered more than 16 hours after it was last typed in, which is only a backstop: no two
// count nights are that close.
const PREFIX = "jm.countDraft.v1|";
const NIGHT_SHIFT_MS = 6 * 60 * 60 * 1000;
export const DRAFT_MAX_AGE_MS = 16 * 60 * 60 * 1000;

export function countNight(timezone, now = new Date()) {
  return countStamp(timezone, new Date(now.getTime() - NIGHT_SHIFT_MS)).business_date;
}

// Who the draft belongs to; null when no one is signed in, and then nothing is kept.
export function draftOwner(staff) {
  if (staff) { const id = api.currentStaffSession?.()?.staff_member_id; return id ? `staff:${id}` : null; }
  const id = api.currentSession?.()?.user?.id;
  return id ? `login:${id}` : null;
}

const storage = () => { try { return window.localStorage; } catch { return null; } };
const keyFor = ({ rid, owner, flow, night }) => `${PREFIX}${rid}|${flow}|${owner}|${night}`;

function parse(raw) { try { const d = JSON.parse(raw); return d && typeof d === "object" && d.fields && typeof d.fields === "object" ? d : null; } catch { return null; } }

// Remove drafts from another count night or past the backstop age, whoever they belong to.
export function pruneDrafts(night, now = new Date()) {
  const s = storage(); if (!s) return;
  try {
    for (let i = s.length - 1; i >= 0; i -= 1) {
      const key = s.key(i);
      if (!key || !key.startsWith(PREFIX)) continue;
      const d = parse(s.getItem(key));
      if (!d || !key.endsWith(`|${night}`) || !(now.getTime() - Number(d.savedAt) < DRAFT_MAX_AGE_MS)) s.removeItem(key);
    }
  } catch { /* storage unavailable: nothing to tidy */ }
}

// The count screen's draft handle; null (nothing kept) without a signed-in person or storage.
export function countDraft({ rid, owner, flow, timezone, now = new Date() }) {
  if (!rid || !owner || !flow || !storage()) return null;
  const night = countNight(timezone, now), key = keyFor({ rid, owner, flow, night });
  pruneDrafts(night, now);
  return {
    read() { const d = parse(storage()?.getItem(key)); return d ? d.fields : null; },
    write(fields, at = new Date()) { try { storage().setItem(key, JSON.stringify({ savedAt: at.getTime(), fields })); } catch { /* full or private: not kept */ } },
    clear() { try { storage().removeItem(key); } catch { /* nothing kept */ } },
  };
}

// Reading a draft back takes only what still fits the screen: number boxes that still exist and hold
// a number as typed, units the item still has, plain text.
const own = (map, key) => !!map && typeof map === "object" && Object.prototype.hasOwnProperty.call(map, key);
export function keptNumbers(map, keys) {
  return Object.fromEntries(keys.filter(k => own(map, k) && typeof map[k] === "string" && map[k] !== "" && /^\d*\.?\d*$/.test(map[k])).map(k => [k, map[k]]));
}
export function keptUnits(map, start, ok) {
  return Object.fromEntries(Object.keys(start).filter(k => own(map, k) && typeof map[k] === "string" && ok(k, map[k])).map(k => [k, map[k]]));
}
export function keptChoice(map, keys, allowed) {
  return Object.fromEntries(keys.filter(k => own(map, k) && allowed.includes(map[k])).map(k => [k, map[k]]));
}
export const keptText = (v, max = 2000) => typeof v === "string" ? v.slice(0, max) : "";

// Typed boxes only: an emptied box is dropped, so it comes back blank (never as 0).
export const typed = map => Object.fromEntries(Object.entries(map || {}).filter(([, v]) => v !== "" && v !== false && v != null));

export const RESTORED_NOTICE = "Restored the numbers you typed earlier. Check them, then tap Review totals.";
