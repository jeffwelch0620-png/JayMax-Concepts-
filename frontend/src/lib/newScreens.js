// The new store screens (Jeff 2026-12-21). They ship off: a build turns them on with
// REACT_APP_NEW_SCREENS=true, and any one tablet can go back to the old screens and return.
export const newScreensBuilt = process.env.REACT_APP_NEW_SCREENS === "true";

const OLD = "jm.oldScreens";
export const SCREENS_CHANGED_EVENT = "jm-screens-changed";

// A tablet that blocks storage keeps the new screens; the button then lasts until a reload.
export function oldScreensChosen() {
  try { return localStorage.getItem(OLD) === "1"; } catch { return false; }
}
export function chooseOldScreens(old) {
  try { if (old) localStorage.setItem(OLD, "1"); else localStorage.removeItem(OLD); } catch { /* this visit only */ }
  window.dispatchEvent(new Event(SCREENS_CHANGED_EVENT));   // the tabs follow the choice right away
}
export const newScreensOn = () => newScreensBuilt && !oldScreensChosen();
