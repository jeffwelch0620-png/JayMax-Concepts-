import { canSeeAnalytics } from "./positions";

// Which tabs a login sees. Read-only logins (including the Auditor) get the dashboard and history,
// plus analytics when their position allows it (positions.py see_analytics, Jeff 2026-11-19); staff
// get their prep screens. The server checks every permission again.
export const GM_TRIAL_TABS = ["managerOverview", "prep", "counts"];

export const visibleTabs = (tabs, user, { analyticsEnabled = false, managerHandoffEnabled = false } = {}) => {
  const analytics = t => t.id === "analytics" && analyticsEnabled && canSeeAnalytics(user);
  if (user?.role === "readonly") return tabs.filter(t => ["dashboard", "history"].includes(t.id) || analytics(t));
  if (user?.role === "staff") return tabs.filter(t => ["dashboard", "prep", "counts"].includes(t.id));
  // Trial (Jeff 2026-12-21): a General Manager sees the Managers page, Prep and Counts only. The other tabs come
  // back once they are reworked; the server still checks every permission.
  if (user?.role === "manager" && user?.position === "GM") return tabs.filter(t => GM_TRIAL_TABS.includes(t.id));
  return tabs.filter(t => (t.id !== "managerOverview" || ["owner", "manager"].includes(user?.role))
    && (t.id !== "managerHandoff" || (managerHandoffEnabled && ["owner", "manager"].includes(user?.role)))
    && (t.id !== "analytics" || analytics(t)));
};

// With the new screens on, an owner's daily pages come first and every other tab they have sits under
// Back office (Jeff 2026-12-21). It only moves tabs: main and back together are always exactly the tabs given.
export const groupTabs = (visible, user, newLook) => {
  if (!newLook || user?.role !== "owner") return { main: visible, back: [] };
  const main = GM_TRIAL_TABS.map(id => visible.find(t => t.id === id)).filter(Boolean);
  return { main, back: visible.filter(t => !main.includes(t)) };
};
