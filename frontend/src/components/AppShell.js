import React, { useEffect, useRef, useState } from "react";
import { BarChart3, ChefHat, ClipboardList, LayoutDashboard, Menu, ShoppingCart, X } from "lucide-react";
import { setTabletStore, tabletStore } from "../lib/tabletStore";

// The frame around every manager and owner page in the new look: light, five tabs, the open tab's pages and Setup
// at the side. On a phone the tabs sit at the bottom and everything else is behind Menu. Only a login with more
// than one store gets the row of stores.
const ICONS = { today: LayoutDashboard, prep: ChefHat, counts: ClipboardList, buying: ShoppingCart, reports: BarChart3 };
const row = active => `w-full text-left rounded-lg px-3 min-h-[44px] text-base ${active ? "bg-jm-accent-soft text-jm-ink-strong font-bold" : "text-jm-ink hover:bg-jm-surface-2"}`;
const heading = "px-3 pt-4 pb-1 text-sm font-semibold text-jm-ink-2";

function StoreRow({ stores, loc, onStore, className = "" }) {
  if (stores.length < 2) return null;
  return <div className={`flex flex-wrap gap-2 ${className}`} role="group" aria-label="Stores">
    {stores.map(s => <button key={s.id} type="button" aria-pressed={s.id === loc} onClick={() => onStore(s.id)} data-testid={`location-tab-${s.id}`}
      className={`min-h-[44px] rounded-full px-4 text-base font-semibold border ${s.id === loc ? "bg-jm-accent text-jm-on-accent border-transparent" : "bg-jm-surface text-jm-ink-strong border-jm-line-strong"}`}>{s.id === "owner" ? "All stores" : s.short}</button>)}
  </div>;
}

function TabletStore({ stores }) {
  const [value, setValue] = useState(tabletStore), [note, setNote] = useState("");
  const choices = stores.filter(s => s.id !== "owner");
  return <label className="block px-3 pt-2 text-sm text-jm-ink-2">Staff PIN sign-in on this device
    <select data-testid="tablet-store" className="mt-1 w-full min-h-[44px] rounded-lg border border-jm-line-strong bg-jm-field text-jm-ink-strong text-base px-2" value={value}
      onChange={e => { const id = e.target.value, kept = setTabletStore(id); setValue(kept ? id : tabletStore()); setNote(kept ? "" : "This device didn't keep that. Its browser blocks saved settings."); }}>
      <option value="">Any store</option>
      {/* A device set to a store this login doesn't have still shows what it is set to. */}
      {value && !choices.some(s => s.id === value) && <option value={value}>Another store</option>}
      {choices.map(s => <option key={s.id} value={s.id}>{s.short} only</option>)}
    </select>{note && <span role="alert" className="block mt-1 text-jm-bad">{note}</span>}</label>;
}

export function AppShell({ title, stores, loc, onStore, menu, page, onPage, home, email, onRefresh, onStaff, onAsk, onOldScreens, onSignOut, canSetTablet, children }) {
  const [open, setOpen] = useState(false), opener = useRef(null), closer = useRef(null), dialog = useRef(null);
  const tab = menu.tabs.find(t => t.pages.some(p => p.id === page)), pages = tab?.pages || [];
  const close = () => setOpen(false);
  const go = id => { setOpen(false); onPage(id); };
  useEffect(() => {
    if (!open) return undefined;
    closer.current?.focus();
    // Tab stays inside the menu while it is open, and closing it gives focus back to its button.
    const key = e => {
      if (e.key === "Escape") return close();
      if (e.key !== "Tab") return undefined;
      const all = [...dialog.current.querySelectorAll("button, select")], first = all[0], last = all[all.length - 1], at = document.activeElement;
      if (!dialog.current.contains(at) || at === (e.shiftKey ? first : last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      return undefined;
    };
    const button = opener.current;
    const wide = () => { if (window.innerWidth >= 1024) close(); };   // turned sideways, the menu is at the side instead
    window.addEventListener("keydown", key); window.addEventListener("resize", wide);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("resize", wide); button?.focus(); };
  }, [open]);
  const link = p => <button key={p.id} type="button" className={row(p.id === page)} aria-current={p.id === page ? "page" : undefined} onClick={() => go(p.id)} data-testid={`nav-page-${p.id}`}>{p.label}</button>;
  const act = (label, fn, testId) => fn && <button type="button" className={row(false)} onClick={() => { setOpen(false); fn(); }} data-testid={testId}>{label}</button>;
  const side = <>
    {home && link(home)}
    {pages.length > 1 && <div data-testid="tab-pages">{pages.map(link)}</div>}
    {!!menu.setup.length && <div data-testid="setup-pages"><p className={heading}>Setup</p>{menu.setup.map(link)}</div>}
    <p className={heading}>This app</p>
    {act("Staff screens", onStaff, "open-staff-sheet")}
    {act("Refresh", onRefresh, "refresh-location-data")}
    {canSetTablet && <TabletStore stores={stores} />}
    {act("Use the old screens", onOldScreens, "use-old-screens")}
    <button type="button" className={`${row(false)} break-words`} onClick={onSignOut} data-testid="sign-out">Sign out<span className="block text-sm text-jm-ink-2 break-all">{email}</span></button>
  </>;
  return <div className="min-h-screen bg-jm-bg text-jm-ink lg:pb-0 pb-20" data-testid="app-shell">
    <header className="sticky top-0 z-40 bg-jm-surface border-b border-jm-line no-print" data-testid="app-header">
      <div className="max-w-[1360px] mx-auto px-4 sm:px-6 min-h-[60px] py-2 flex items-center gap-3">
        <div className="font-display text-xl font-bold text-jm-ink-strong mr-auto truncate" data-testid="header-title">{title}</div>
        <StoreRow stores={stores} loc={loc} onStore={onStore} className="hidden lg:flex" />
        <button type="button" onClick={onAsk} data-testid="open-ai-assistant" className="min-h-[44px] rounded-lg px-4 text-base font-semibold border border-jm-line-strong text-jm-ink-strong whitespace-nowrap">Ask Sous</button>
        <button type="button" ref={opener} onClick={() => setOpen(true)} aria-expanded={open} aria-haspopup="dialog" data-testid="open-menu" className="lg:hidden min-h-[44px] rounded-lg px-3 text-base font-semibold border border-jm-line-strong text-jm-ink-strong inline-flex items-center gap-2"><Menu size={20} aria-hidden="true" />Menu</button>
      </div>
      {!!menu.tabs.length && <nav aria-label="Main" className="hidden lg:block border-t border-jm-line" data-testid="main-nav"><div className="max-w-[1360px] mx-auto px-6 flex gap-1">
        {menu.tabs.map(t => { const Icon = ICONS[t.id]; return <button key={t.id} type="button" aria-current={t === tab ? "page" : undefined} onClick={() => go(t.pages[0].id)} data-testid={`nav-tab-${t.id}`}
          className={`min-h-[48px] px-4 text-base font-semibold inline-flex items-center gap-2 border-b-[3px] ${t === tab ? "border-jm-accent text-jm-ink-strong" : "border-transparent text-jm-ink-2 hover:text-jm-ink-strong"}`}><Icon size={18} aria-hidden="true" />{t.label}</button>; })}
      </div></nav>}
    </header>
    <div className="max-w-[1360px] mx-auto lg:px-6 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-6">
      <aside className="hidden lg:block py-5 no-print" aria-label="Pages" data-testid="side-menu">{side}</aside>
      <main className="px-4 sm:px-6 lg:px-0 py-5 min-w-0">
        {pages.length > 1 && <div className="lg:hidden flex flex-wrap gap-2 mb-4 no-print" role="group" aria-label={`${tab.label} pages`}>
          {pages.map(p => <button key={p.id} type="button" aria-pressed={p.id === page} onClick={() => go(p.id)} className={`min-h-[44px] rounded-lg px-3 text-base border ${p.id === page ? "border-jm-accent bg-jm-accent-soft font-bold text-jm-ink-strong" : "border-jm-line-strong bg-jm-surface text-jm-ink"}`}>{p.label}</button>)}</div>}
        {children}
      </main>
    </div>
    {!!menu.tabs.length && <nav aria-label="Main" className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-jm-surface border-t border-jm-line flex no-print" style={{ paddingBottom: "env(safe-area-inset-bottom)" }} data-testid="bottom-nav">
      {menu.tabs.map(t => { const Icon = ICONS[t.id]; return <button key={t.id} type="button" aria-current={t === tab ? "page" : undefined} onClick={() => go(t.pages[0].id)}
        className={`flex-1 min-w-0 min-h-[60px] flex flex-col items-center justify-center gap-0.5 text-sm ${t === tab ? "text-jm-accent font-bold" : "text-jm-ink-2"}`}><Icon size={22} aria-hidden="true" />{t.label}</button>; })}
    </nav>}
    {open && <div className="lg:hidden fixed inset-0 z-50 bg-black/60 no-print" onClick={close}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-label="Menu" data-testid="menu-dialog" onClick={e => e.stopPropagation()} className="ml-auto h-full w-[320px] max-w-[88vw] bg-jm-surface overflow-y-auto p-3 pb-8">
        <div className="flex justify-between items-center mb-2"><b className="px-3 text-lg text-jm-ink-strong">Menu</b>
          <button type="button" ref={closer} aria-label="Close menu" onClick={close} className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-jm-line-strong text-jm-ink-strong"><X size={20} aria-hidden="true" /></button></div>
        <StoreRow stores={stores} loc={loc} onStore={id => { setOpen(false); onStore(id); }} className="px-3 mb-2" />
        {side}
      </div></div>}
  </div>;
}
