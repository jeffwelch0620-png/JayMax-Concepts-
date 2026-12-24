import { RESTAURANTS } from "./calc";

// The store this device signs staff in to (Jeff 2026-12-22: "Each Staff Login should also be logged in only to
// their own store"). A manager or owner sets it once from the menu; until then the PIN page offers every store.
// A PIN only ever works at its person's own store, whatever this says.
const KEY = "jm.tabletStore";
export function tabletStore() {
  try { const id = localStorage.getItem(KEY); return RESTAURANTS.some(r => r.id === id) ? id : ""; } catch { return ""; }
}
// false when this device blocks storage, so the page can say it wasn't kept.
export function setTabletStore(id) {
  try { if (id) localStorage.setItem(KEY, id); else localStorage.removeItem(KEY); return tabletStore() === (id || ""); } catch { return false; }
}
// The stores a PIN page offers, out of the ones it may: only this device's store once one is set.
export const offeredStores = stores => { const only = tabletStore(); return stores.some(s => s.id === only) ? stores.filter(s => s.id === only) : stores; };
