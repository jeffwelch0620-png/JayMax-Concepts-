import { inpCls } from "../components/common";

export const DEFAULT_TIMEZONE = "America/New_York"; // All three stores are in Eastern Tennessee.
// Night counts are taken on a tablet: larger text and touch targets.
export const tabletInput = `${inpCls} text-lg py-3`;

// The count's time stamp: now, as an offset timestamp plus that day's date in the store's zone.
export function countStamp(timezone, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(now).map(p => [p.type, p.value]));
  const local = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
  const offset = Math.round((Date.parse(`${local}Z`) - Math.floor(now.getTime() / 1000) * 1000) / 60000);
  const sign = offset < 0 ? "-" : "+", abs = Math.abs(offset);
  return { performed_at: `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`, business_date: local.slice(0, 10), timezone_name: timezone };
}

// The unit last used for an item in a zone (a bucket in back, a pan on the line), kept on this
// device so the next night's count starts in the same containers.
const unitMemory = (id, zone) => `jm.zoneUnit.${id}.${zone}`;
export function remembered(id, zone) { try { return window.localStorage.getItem(unitMemory(id, zone)) || ""; } catch { return ""; } }
export function remember(id, zone, unit) { try { window.localStorage.setItem(unitMemory(id, zone), unit); } catch { /* private mode: nothing kept */ } }

// Each zone of an item may be counted in its own verified unit. When the zones differ, the server
// adds them up in base amounts (migrations/20261221_count_zone_units.sql) and the line is kept in
// the item's smallest unit, so the total stays exact; it refuses a total it cannot keep exactly.
export function lineUnit(profiles, chosen) {
  const used = [...new Set(chosen)];
  if (used.length === 1) return { profile_id: used[0], perZone: false };
  const smallest = [...profiles].sort((a, b) => Number(a.base_units_per_source_unit) - Number(b.base_units_per_source_unit))[0];
  return { profile_id: smallest?.id || "", perZone: true };
}

