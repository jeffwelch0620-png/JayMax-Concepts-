import React, { useEffect, useMemo, useRef, useState } from "react";
import { storeMark } from "./theme/storeMark";
import { Toaster, toast } from "sonner";
import {
  LayoutDashboard, ClipboardList, ClipboardCheck, Settings, FileText, ShoppingCart, BookOpen, ChefHat,
  Printer, Activity, AlertTriangle, TrendingUp, Building2, Sparkles, Boxes, CalendarClock, Users, BarChart3,
} from "lucide-react";
import { RESTAURANTS, OWNER, isOrderEnabled, statusOf, downloadJSON, todayISO, workweekRange } from "./lib/calc";
import * as api from "./lib/api";
import { useStoreState } from "./lib/useStoreState";
import { nativeStateMode, retainedAdjustments } from "./lib/stateCutover";
import { confirmed, hasUnsavedDrafts, useDraftUnloadWarning } from "./lib/saveIntegrity";
import { DashboardTab } from "./components/DashboardTab";
import { CountsTab } from "./components/CountsTab";
import { SetupTab } from "./components/SetupTab";
import { InvoicesTab } from "./components/InvoicesTab";
import { ActualInventoryTab } from "./components/ActualInventoryTab";
import { BackupControls } from "./components/BackupControls";
import { OrderTab } from "./components/OrderTab";
import { PurchaseOrdersTab } from "./components/PurchaseOrdersTab";
import { MenuTab } from "./components/MenuTab";
import { CostingTab } from "./components/CostingTab";
import { ItemCosts } from "./components/ItemCosts";
import { RecipeCardsTab } from "./components/RecipeCardsTab";
import { SalesTrackingTab } from "./components/SalesTrackingTab";
import { AdjustmentsTab } from "./components/AdjustmentsTab";
import { HistoryTab } from "./components/HistoryTab";
import { NativePurchaseHistory } from "./components/NativePurchaseHistory";
import { PrepTab } from "./components/PrepTab";
import { ManagersPage } from "./components/ManagersPage";
import { ApprovalsPage } from "./components/ApprovalsPage";
import { BulkPage } from "./components/BulkPage";
import { ItemCountPage } from "./components/ItemCountPage";
import { NightCountPage } from "./components/NightCountPage";
import { InvoicesPage } from "./components/InvoicesPage";
import { FoodCostPage } from "./components/FoodCostPage";
import { StoreReportPage } from "./components/StoreReportPage";
import { ItemsPage } from "./components/ItemsPage";
import { OrderPlanPage } from "./components/OrderPlanPage";
import { OrdersPage } from "./components/OrdersPage";
import { PurchaseHistoryPage } from "./components/PurchaseHistoryPage";
import { PrepItemsPage } from "./components/PrepItemsPage";
import { StaffPage } from "./components/StaffPage";
import { StoreSetupPage } from "./components/StoreSetupPage";
import { StationsPage } from "./components/StationsPage";
import { StockPage } from "./components/StockPage";
import { PrepListPage } from "./components/PrepListPage";
import { ManagerHandoffTab } from "./components/ManagerHandoffTab";
import { AnalyticsTab } from "./components/AnalyticsTab";
import { canSeeAnalytics } from "./lib/positions";
import { visibleTabs as tabsFor } from "./lib/visibleTabs";
import { landingPage, managesStore, menuFor, menuPages } from "./lib/menu";
import { chooseOldScreens, newScreensBuilt, newScreensOn, SCREENS_CHANGED_EVENT } from "./lib/newScreens";
import { overviewContext } from "./lib/managerOverview";
import { SchedulingTab } from "./components/SchedulingTab";
import { StaffTab } from "./components/StaffTab";
import { OwnerDashboard } from "./components/OwnerDashboard";
import { OwnershipHome } from "./components/OwnershipHome";
import { AppShell } from "./components/AppShell";
import { LoginsPanel } from "./components/LoginsPanel";
import { AiAssistant } from "./components/AiAssistant";
import { StaffSheet } from "./components/StaffSheet";
import { Login } from "./components/Login";

const TABS = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "managerOverview", label: "Managers", icon: ClipboardCheck },
  { id: "managerHandoff", label: "Manager handoff", icon: FileText },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
  { id: "prep", label: "Prep", icon: ChefHat },
  { id: "counts", label: "Enter Counts", icon: ClipboardList },
  { id: "setup", label: "Item Setup", icon: Settings },
  { id: "invoices", label: "Invoice Master", icon: FileText },
  { id: "order", label: "Order Generator", icon: ShoppingCart },
  { id: "purchaseOrders", label: "Purchase Orders", icon: ClipboardCheck },
  { id: "menu", label: "Menu", icon: BookOpen },
  { id: "costing", label: "Menu Costing", icon: Boxes },
  { id: "recipeCards", label: "Recipe Cards", icon: Printer },
  { id: "sales", label: "Sales Tracking", icon: Activity },
  { id: "adjustments", label: "Waste / Adjustments", icon: AlertTriangle },
  { id: "history", label: "Price History", icon: TrendingUp },
  { id: "scheduling", label: "Operations", icon: CalendarClock },
  { id: "team", label: "Staff", icon: Users },
];

const DEFAULT_PERIOD = (() => { const w = workweekRange(); return { periodStart: w.start, periodEnd: w.end, dishSales: {}, itemCounts: {} }; })();
// Pages that show the store's saved lists. The others read for themselves and have their own Refresh.
const STATE_PAGES = ["prep", "prepMore", "setup", "setupMore", "costing", "menu", "recipeCards", "invoices", "order"];
const EMPTY_STATE = { items: [], purchases: [], dishes: [], adjustments: [], reportingPeriods: [], prepStock: [], prepLogs: [], salesPeriod: DEFAULT_PERIOD, areas: [] };

// Where a login starts: every store for an owner, else its own store.
const startAt = user => user?.role === "owner" ? "owner" : (user?.locations || [])[0] || "berts";

export default function App() {
  const [session, setSession] = useState(() => api.currentSession());
  const [loginNotice, setLoginNotice] = useState("");
  useEffect(() => {
    const onExpired = () => { setSession(null); setLoginNotice("Your session expired. Please sign in again."); };
    window.addEventListener(api.SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(api.SESSION_EXPIRED_EVENT, onExpired);
  }, []);
  const [loc, setLoc] = useState(() => startAt(api.currentSession()?.user));
  const [activeTab, setActiveTab] = useState(null);   // null: nothing picked yet, so the login's first tab
  const [newLook, setNewLook] = useState(newScreensOn), shownTab = useRef(null);
  useEffect(() => {
    // The page on screen stays put; only the menu around it changes.
    const follow = () => { setNewLook(newScreensOn()); setActiveTab(shownTab.current); };
    window.addEventListener(SCREENS_CHANGED_EVENT, follow);
    return () => window.removeEventListener(SCREENS_CHANGED_EVENT, follow);
  }, []);
  const [prepFocus, setPrepFocus] = useState(null);
  const [handoffFocus, setHandoffFocus] = useState(null);
  const [historyFocusCN, setHistoryFocusCN] = useState(null);
  const [dashboardFlaggedOnly, setDashboardFlaggedOnly] = useState(false);
  const [costingFocus, setCostingFocus] = useState(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiRid, setAiRid] = useState(null);
  const [staffOpen, setStaffOpen] = useState(false);
  const [focusOrder, setFocusOrder] = useState(null);
  const [unitReviewFocus, setUnitReviewFocus] = useState(null);
  const backupRef = useRef(null);
  const pendingTabRef = useRef(null);
  const drafts = useRef(new Map());
  useDraftUnloadWarning(drafts);
  useEffect(() => { drafts.current.clear(); }, [session]);
  const reportSaveError = message => toast.error(message, { id: `save-error:${session?.user?.id || session?.user?.email}:${loc}:${message}` });
  const store = useStoreState(loc, session, EMPTY_STATE, reportSaveError);
  const S = store.state;
  const nativeSharedState = nativeStateMode(S, api.nativePurchasesEnabled);
  const isOwner = !!session && loc === "owner" && session.user.role === "owner";
  const current = isOwner ? OWNER : RESTAURANTS.find((r) => r.id === loc) || RESTAURANTS[0];
  const accessibleRestaurants = RESTAURANTS.filter((r) => session?.user?.role === "owner" || session?.user?.locations?.includes(r.id));
  const visibleTabs = tabsFor(TABS, session?.user, { analyticsEnabled: api.analyticsEnabled, managerHandoffEnabled: api.managerHandoffEnabled });
  const prepPages = !!(api.prepDayTasksEnabled && api.prepExecutionEnabled), newPrep = newLook && prepPages && managesStore(session?.user), journal = !!api.prepObservationsEnabled;
  const newOrders = newPrep && !!api.orderWorkflowEnabled && !!api.actualInventoryEnabled, newBuying = newPrep && !!api.nativePurchasesEnabled;
  // A tab this login does not see (the default Dashboard for a General Manager in the trial) opens its first tab instead.
  // The new menu has its own list of pages for each login, and lands on the store dashboard.
  const pages = newLook ? menuPages(session?.user, visibleTabs, { prepPages, journal, foodCost: !!api.foodCostEnabled, storeReport: prepPages && journal, buying: [...(newOrders ? ["order", "purchaseOrders"] : []), ...(newBuying ? ["invoices", "history"] : [])] }) : null;
  const tab = newLook ? (pages.includes(activeTab) ? activeTab : landingPage(pages))
    : visibleTabs.some(t => t.id === activeTab) ? activeTab : visibleTabs[0]?.id;
  shownTab.current = tab || null;

  useEffect(() => {
    setCostingFocus(null);
    setPrepFocus(null);
    setHandoffFocus(null);
    setActiveTab(pendingTabRef.current || null);
    pendingTabRef.current = null;
  }, [loc, session]);

  const showToast = (msg) => { if (store.isCurrent()) toast.success(msg); };
  const showError = (msg) => { if (store.isCurrent()) reportSaveError(msg); };
  const persistItems = (next, revision) => store.save("items", next, revision);
  const persistPurchases = next => store.save("purchases", next);
  const persistDishes = (next, revision) => store.save("dishes", next, revision);
  const persistAdjustments = next => store.save("adjustments", next);
  const persistReportingPeriods = next => store.save("reportingPeriods", next);
  const persistAreas = next => store.save("areas", next);
  const persistSalesPeriod = (next, revision) => store.save("salesPeriod", next, revision);
  const loadLatestSales = async () => {
    const latest = await store.refresh();
    return latest ? { data: latest.salesPeriod, revision: latest.revision } : null;
  };
  function signOut() {
    if (hasUnsavedDrafts(drafts.current) && !window.confirm("You have unsaved drafts. Sign out and discard unsent drafts? Submitted recovery requests remain in this tab for this account.")) return;
    api.authLogout(); setSession(null);
  }
  function applyPrepResult(res) {
    store.apply(p => ({ ...p, items: res.items ?? p.items, prepStock: res.prepStock ?? p.prepStock,
      prepLogs: res.log ? [res.log, ...(p.prepLogs || [])] : p.prepLogs }));
  }

  function openCosting(dishId) { setCostingFocus({ id: dishId, nonce: Date.now() + Math.random() }); setActiveTab("costing"); }
  function openOrder(rid, orderId) { pendingTabRef.current = "purchaseOrders"; setFocusOrder({ id: orderId, nonce: Date.now() + Math.random() }); if (rid === loc) { setActiveTab("purchaseOrders"); } else { setLoc(rid); } }

  const alertCount = useMemo(() => !S || nativeSharedState ? 0 : S.items.filter((it) => isOrderEnabled(it) && statusOf(it).key !== "ok").length, [S, nativeSharedState]);

  function backupAll() {
    if (nativeSharedState) { toast.error("App files cannot provide a complete inventory backup. Complete recovery is awaiting setup."); return; }
    if (!S) return;
    downloadJSON(`${current.short.replace(/\W+/g, "")}_backup_${todayISO()}.json`, {
      exportedAt: new Date().toISOString(), restaurant: loc,
      items: S.items, purchases: S.purchases, dishes: S.dishes, areas: S.areas, salesPeriod: S.salesPeriod, adjustments: S.adjustments, reportingPeriods: S.reportingPeriods,
    });
    showToast("Backup downloaded");
  }

  function restoreBackup(e) {
    if (nativeSharedState) { toast.error("App files omit inventory history and cannot restore this inventory mode."); return; }
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      if (!store.isCurrent()) return;
      try {
        const data = JSON.parse(String(reader.result || "{}"));
        if (!Array.isArray(data.items) || !Array.isArray(data.purchases)) { toast.error("That file doesn't look like a backup"); return; }
        const ok = window.confirm(`Restoring will replace ALL current data for ${current.name}. This can't be undone. Continue?`);
        if (!ok) return;
        // Only a confirmed revision counts as saved. A detailed failure result
        // is an object too; truthiness must not announce a successful restore.
        const failed = [];
        const step = async (label, fn) => { if (!store.isCurrent() || !confirmed(await fn())) failed.push(label); };
        await step("items", () => persistItems(data.items || []));
        await step("purchases", () => persistPurchases(data.purchases || []));
        await step("dishes", () => persistDishes(data.dishes || []));
        if (data.areas) await step("areas", () => persistAreas(data.areas));
        if (data.salesPeriod) await step("sales period", () => persistSalesPeriod(data.salesPeriod));
        await step("adjustments", () => persistAdjustments(data.adjustments || []));
        await step("reporting periods", () => persistReportingPeriods(data.reportingPeriods || []));
        if (!store.isCurrent()) return;
        if (failed.length) {
          toast.error(`Restore finished with problems — ${failed.join(", ")} did not save. Re-check those sections and try again.`);
        } else {
          showToast("Backup restored");
        }
      } catch (err) { if (store.isCurrent()) toast.error("Couldn't read that file"); }
    };
    reader.readAsText(file);
    if (backupRef.current) backupRef.current.value = "";
  }

  if (!session) {
    return staffOpen
      ? <StaffSheet drafts={drafts.current} onClose={() => { setLoginNotice(""); setStaffOpen(false); }} onPersonalLogin={() => { setStaffOpen(false); setLoginNotice("Manager and owner access requires your personal account."); }} />
      : <Login onLogin={(sess) => { setLoginNotice(""); setLoc(startAt(sess?.user)); setAiRid(null); setAiOpen(false); setSession(sess); }} onOpenStaff={() => { setLoginNotice(""); setStaffOpen(true); }} notice={loginNotice} />;   // the notice was for the email form; the next person starts fresh
  }
  const stores = session.user.role === "owner" ? [OWNER, ...RESTAURANTS] : accessibleRestaurants;
  const openPage = id => { setPrepFocus(null); setHandoffFocus(null); setFocusOrder(null); setUnitReviewFocus(null); setActiveTab(id); };
  // The new pages split what the old Prep tab held: each link goes to the page that now has it.
  const openPrepPage = selection => {
    if (selection.page) { openPage(selection.page); return; }
    if (!overviewContext(loc, selection.day, selection.track, session.user)) return;
    setHandoffFocus(null); setPrepFocus({ ...selection, rid: loc });
    setActiveTab(selection.sub === "accept" ? "approvals" : selection.sub === "count" && journal ? "nightCount" : ["count", "list"].includes(selection.sub) ? "prepMore" : selection.track === "bulk" ? "bulk" : "prep");
  };
  const content = newLook && tab === "logins" && session.user.role === "owner" ? (
          <LoginsPanel showToast={showToast} />
        ) : isOwner ? (
          newLook ? <OwnershipHome onOpenLocation={(id) => setLoc(id)} onOpenOrder={openOrder} onOpenReport={prepPages && journal ? id => { pendingTabRef.current = "storeReport"; setLoc(id); } : null} />
            : <OwnerDashboard onOpenLocation={(id) => setLoc(id)} onOpenOrder={openOrder} />
        ) : tab === "managerOverview" && ["owner", "manager"].includes(session?.user?.role) ? (
          <ManagersPage key={`${session.user.id}:${loc}`} rid={loc} user={session.user} framed={newLook}
            onOpenHandoff={selection => {
              if (!api.managerHandoffEnabled || selection.rid !== loc || !overviewContext(loc, selection.day, selection.track, session.user)) return;
              setHandoffFocus(selection); setActiveTab("managerHandoff");
            }}
            onOpenCounts={() => { if (api.actualInventoryEnabled) setActiveTab("counts"); }}
            onOpenPrep={selection => {
              // Prep progress opens a Prep subtab (list, acceptance queue, Bulk prep sheet), which needs the dated prep workflow.
              if (!(selection.sub ? api.prepDayTasksEnabled : api.prepExecutionEnabled) || selection.rid !== loc || !overviewContext(loc, selection.day, selection.track, session.user)) return;
              if (newPrep) { openPrepPage(selection); return; }
              setPrepFocus(selection); setActiveTab("prep");
            }}/>
        ) : newPrep && tab === "approvals" ? (
          <ApprovalsPage key={`${session.user.id}:${loc}:${prepFocus?.day || ""}`} rid={loc} user={session.user} initialDay={prepFocus?.day} drafts={drafts.current} onOpen={openPrepPage} onOpenOrder={openOrder} />
        ) : newPrep && tab === "bulk" ? (
          <BulkPage key={`${session.user.id}:${loc}:${prepFocus?.day || ""}`} rid={loc} user={session.user} initialDay={prepFocus?.day} onOpen={openPrepPage} />
        ) : newPrep && tab === "prep" ? (
          <PrepListPage key={`${session.user.id}:${loc}:${prepFocus?.day || ""}:${prepFocus?.track || ""}`} rid={loc} initialContext={prepFocus} drafts={drafts.current} onOpen={openPrepPage} />
        ) : newPrep && tab === "stock" ? (
          <StockPage key={`${session.user.id}:${loc}`} rid={loc} drafts={drafts.current} onOpen={openPrepPage} />
        ) : newPrep && tab === "stations" ? (
          <StationsPage key={`${session.user.id}:${loc}`} rid={loc} user={session.user} />
        ) : newPrep && tab === "nightCount" ? (
          <NightCountPage key={`${session.user.id}:${loc}:${prepFocus?.day || ""}`} rid={loc} initialDay={prepFocus?.day} drafts={drafts.current} />
        ) : newPrep && tab === "counts" && api.actualInventoryEnabled ? (
          <ItemCountPage key={`${session.user.id}:${loc}`} rid={loc} drafts={drafts.current} />
        ) : newPrep && tab === "prepItems" && session.user.role === "owner" ? (
          <PrepItemsPage key={`${session.user.id}:${loc}`} rid={loc} drafts={drafts.current} showToast={showToast} />
        ) : newPrep && tab === "team" ? (
          <StaffPage key={`${session.user.id}:${loc}`} rid={loc} user={session.user} />
        ) : newOrders && tab === "purchaseOrders" ? (
          <OrdersPage key={`${session.user.id}:${loc}`} rid={loc} user={session.user} focusOrder={focusOrder} drafts={drafts.current} onOpen={openPage} onInventoryChange={store.refresh} showToast={showToast} />
        ) : newBuying && tab === "invoices" ? (
          <InvoicesPage key={`${session.user.id}:${loc}`} drafts={drafts.current} rid={loc} actorId={session.user.id} focus={unitReviewFocus?.restaurantId === loc ? unitReviewFocus : null} onUnitsSaved={store.refresh} onOpen={openPage} />
        ) : newBuying && tab === "history" ? (
          <PurchaseHistoryPage key={`${session.user.id}:${loc}`} rid={loc} onOpen={openPage} />
        ) : newLook && tab === "storeReport" ? (
          <StoreReportPage key={`${session.user.id}:${loc}`} rid={loc} onOpen={openPage} pages={pages} />
        ) : newLook && tab === "foodCost" ? (
          <FoodCostPage key={`${session.user.id}:${loc}`} rid={loc} onOpen={openPage} canOpenInvoices={pages.includes("invoices")} />
        ) : tab === "analytics" && api.analyticsEnabled && canSeeAnalytics(session?.user) ? (
          <AnalyticsTab key={`${session.user.id}:${loc}`} rid={loc} />
        ) : tab === "managerHandoff" && api.managerHandoffEnabled && ["owner", "manager"].includes(session?.user?.role) ? (
          <ManagerHandoffTab key={`${session.user.id}:${loc}:${handoffFocus?.day || "default"}:${handoffFocus?.track || "bulk"}`} rid={loc} user={session.user} initialContext={handoffFocus} drafts={drafts.current} showToast={showToast}/>
        ) : !S ? (
          <div className="text-slate-500 text-sm p-10 text-center" data-testid="loading-state">
            {store.loadError ? <>
              <p role="alert">{store.loadError}</p>
              <p>Location data could not be loaded. If this test database has native inventory installed, ask the build administrator to check the matching application feature settings.</p>
              <button className="mt-3 text-slate-200" onClick={store.refresh}>Retry loading location</button>
            </> : <>Loading {current.name}…</>}
          </div>
        ) : (
          <>
            {tab === "dashboard" && (api.actualInventoryEnabled ? <ActualInventoryTab key={`${loc}:report`} restaurantId={loc} view="report" /> : nativeSharedState ? <p>Accounting reports are awaiting Actual Inventory setup and explicit physical count values. Purchases are reviewed in Invoice Master.</p> : <DashboardTab rid={loc} items={S.items} purchases={S.purchases} dishes={S.dishes} adjustments={S.adjustments} salesPeriod={S.salesPeriod} reportingPeriods={S.reportingPeriods} onOpenHistory={(cn) => { setHistoryFocusCN(cn); setActiveTab("history"); }} flaggedOnly={dashboardFlaggedOnly} setFlaggedOnly={setDashboardFlaggedOnly} />)}
            {(tab === "prep" || tab === "prepMore") && <PrepTab tools={tab === "prepMore"} initialContext={prepFocus} showError={showError} drafts={drafts.current} key={`${loc}:${prepFocus?.day || "default"}:${prepFocus?.track || "daily"}:${prepFocus?.sub || "list"}`} rid={loc} items={S.items} dishes={S.dishes} persistDishes={persistDishes} prepStock={S.prepStock} prepLogs={S.prepLogs} prepReadStatus={S.prepReadStatus} prepCapabilities={S.prepCapabilities} applyPrepResult={applyPrepResult} salesPeriod={S.salesPeriod} showToast={showToast} />}
            {tab === "counts" && (api.actualInventoryEnabled ? <ActualInventoryTab key={`${loc}:counts`} restaurantId={loc} /> : nativeSharedState ? <p>Physical counts are awaiting Actual Inventory setup. Legacy count entry is unavailable.</p> : <CountsTab key={loc} rid={loc} items={S.items} onCountsApplied={(next) => store.apply(p => ({ ...p, items: next }))} showToast={showToast} />)}
            {newPrep && tab === "setup" && <ItemsPage key={`${session.user.id}:${loc}`} rid={loc} user={session.user} items={S.items} areas={S.areas} onRefresh={store.refresh} onSave={persistItems} drafts={drafts.current} showToast={showToast} />}
            {newPrep && tab === "storeSetup" && <StoreSetupPage key={`${session.user.id}:${loc}`} rid={loc} items={S.items} areas={S.areas || []} onSaveAreas={(next, revision) => store.save("areas", next, revision)} onRefresh={store.refresh} onOpen={openPage} pages={pages} drafts={drafts.current} showToast={showToast} />}
            {((!newPrep && tab === "setup") || tab === "setupMore") && <SetupTab tools={tab === "setupMore"} actorId={session.user.id} revision={S.revision} onCatalogLinked={store.refresh} onVerifySupplier={selection => { setUnitReviewFocus({ ...selection, restaurantId: loc }); setActiveTab("invoices"); }} showError={showError} drafts={drafts.current} key={loc} items={S.items} persistItems={persistItems} areas={S.areas} persistAreas={persistAreas} showToast={showToast} rid={loc} />}
            {tab === "invoices" && <InvoicesTab actorId={session.user.id} unitReviewFocus={unitReviewFocus?.restaurantId === loc ? unitReviewFocus : null} onUnitReviewSaved={store.refresh} showError={showError} drafts={drafts.current} key={`${session.user.id}:${loc}`} rid={loc} items={S.items} persistItems={persistItems} purchases={S.purchases} persistPurchases={persistPurchases} showToast={showToast} restaurantName={current.name} />}
            {newOrders && tab === "order" && <OrderPlanPage key={`${session.user.id}:${loc}`} rid={loc} items={S.items} drafts={drafts.current} onMade={id => openOrder(loc, id)} showToast={showToast} />}
            {!newOrders && tab === "order" && <OrderTab key={loc} items={S.items} showToast={showToast} restaurantName={current.name} rid={loc} onCreatedPO={() => setActiveTab("purchaseOrders")} />}
            {tab === "purchaseOrders" && <PurchaseOrdersTab key={loc} rid={loc} showToast={showToast} focusOrder={focusOrder} onInventoryChange={store.refresh} />}
            {tab === "menu" && <MenuTab dishes={S.dishes} onAddNew={() => openCosting(null)} onOpenDish={(id) => openCosting(id)} />}
            {tab === "costing" && api.nativePurchasesEnabled && canSeeAnalytics(session?.user) && <ItemCosts key={`costs:${loc}`} rid={loc} />}
            {tab === "costing" && <CostingTab revision={S.revision} loadLatest={store.refresh} rid={loc} showError={showError} drafts={drafts.current} key={loc} items={S.items} dishes={S.dishes} persist={persistDishes} showToast={showToast} focusDish={costingFocus} />}
            {tab === "recipeCards" && <RecipeCardsTab items={S.items} dishes={S.dishes} />}
            {tab === "sales" && <SalesTrackingTab revision={S.revision} rid={loc} showError={showError} drafts={drafts.current} key={loc} actualMode={nativeSharedState} items={S.items} dishes={S.dishes} purchases={S.purchases} adjustments={S.adjustments} salesPeriod={S.salesPeriod} persist={persistSalesPeriod} loadLatestSales={loadLatestSales} reportingPeriods={S.reportingPeriods} persistReportingPeriods={persistReportingPeriods} showToast={showToast} />}
            {tab === "adjustments" && <AdjustmentsTab readOnly={retainedAdjustments(S)} rid={loc} showError={showError} drafts={drafts.current} key={loc} items={S.items} adjustments={S.adjustments} persist={persistAdjustments} showToast={showToast} />}
            {tab === "history" && (api.nativePurchasesEnabled ? <NativePurchaseHistory key={loc} restaurantId={loc} onOpenInvoices={() => setActiveTab("invoices")} /> : nativeSharedState ? <p>Received purchase history is awaiting setup. Review purchases in Invoice Master.</p> : <HistoryTab items={S.items} purchases={S.purchases} focusControlNumber={historyFocusCN} />)}
            {tab === "scheduling" && <SchedulingTab key={loc} rid={loc} showToast={showToast} />}
            {tab === "team" && <StaffTab key={loc} rid={loc} showToast={showToast} showLogins={!newLook} />}
          </>
        );
  const overlays = <>
      {staffOpen && <StaffSheet stores={accessibleRestaurants} drafts={drafts.current} onClose={() => setStaffOpen(false)} onPersonalLogin={() => { setStaffOpen(false); setLoginNotice("Manager and owner access requires your personal account."); }} />}
      <AiAssistant rid={aiRid || (isOwner ? "berts" : loc)} setRid={setAiRid} stores={accessibleRestaurants} open={aiOpen} onClose={() => setAiOpen(false)} />
  </>;
  // One frame for both looks, so a change of look keeps an open staff screen and what is typed in it.
  const look = newLook ? { "data-jm-theme": "light", "data-jm-store": current.id, "data-jm-page": "light" }
    : { className: "min-h-screen bg-jm-bg text-slate-100", style: { "--jm-accent": storeMark(current.id), "--acc": "var(--jm-accent)" } };
  return (
    <div {...look}>
      <Toaster position="bottom-center" theme={newLook ? "light" : "dark"} offset={newLook ? 84 : undefined} mobileOffset={newLook ? { bottom: 84 } : undefined} toastOptions={{ style: { background: "var(--jm-surface)", border: "1px solid var(--jm-line-strong)", color: "var(--jm-ink-strong)", ...(newLook ? { fontSize: "16px" } : {}) } }} />
      {newLook ? <AppShell title={isOwner ? "All stores" : current.short} stores={stores} loc={loc} onStore={id => id === loc ? openPage(null) : setLoc(id)} email={session.user.email}
        menu={isOwner ? { tabs: [], setup: menuFor(["logins"]).setup } : menuFor(pages)} home={isOwner ? { id: "home", label: "Ownership dashboard" } : null}
        page={isOwner && tab !== "logins" ? "home" : tab} onPage={openPage} onRefresh={STATE_PAGES.includes(tab) && !(newPrep && ["prep", "setup"].includes(tab)) && !(newBuying && tab === "invoices") && !isOwner ? store.refresh : null}
        canSetTablet={["owner", "manager"].includes(session.user.role)} onStaff={() => setStaffOpen(true)} onAsk={() => setAiOpen(true)}
        onOldScreens={() => chooseOldScreens(true)} onSignOut={signOut}>{content}</AppShell> : <>
      <header className="sticky top-0 z-40 bg-[#0B0F17]/90 backdrop-blur-md border-b border-jm-line" data-testid="app-header">
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 pt-4">
          <div className="flex justify-between items-center flex-wrap gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center font-display font-extrabold text-lg text-jm-on-accent" style={{ background: storeMark(current.id) }}>
                {isOwner ? <Building2 size={20} /> : current.short[0]}
              </div>
              <div>
                <div className="font-display text-lg font-bold tracking-tight leading-tight" data-testid="header-title">{current.name}</div>
                <div className="text-[10px] uppercase tracking-[0.14em] text-slate-500 font-bold">
                  {isOwner ? "Group Overview · 3 Locations · ~$8M Annual Sales" : `${current.location ? current.location + " · " : ""}Inventory · Costing · Prep · Ordering`}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {!isOwner && alertCount > 0 && (
                <button
                  onClick={() => { setDashboardFlaggedOnly(true); setActiveTab("dashboard"); }}
                  className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 transition"
                  data-testid="alerts-badge"
                >
                  <AlertTriangle size={13} /> {alertCount} item{alertCount !== 1 ? "s" : ""} need attention
                </button>
              )}
              {!isOwner && (
                <>
                  <button onClick={store.refresh} data-testid="refresh-location-data" className="text-xs text-slate-300">Refresh saved data</button>
                  <BackupControls nativeMode={nativeSharedState} onBackup={backupAll} onRestore={() => backupRef.current?.click()} />
                  {!nativeSharedState && <input ref={backupRef} type="file" accept=".json,application/json" onChange={restoreBackup} className="hidden" />}
                </>
              )}
              <button
                onClick={() => setStaffOpen(true)}
                className="flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold border border-jm-line-strong bg-jm-surface text-slate-300 hover:border-[var(--jm-accent)] hover:text-white transition"
                data-testid="open-staff-sheet"
              >
                <ClipboardCheck size={13} /> Prep Sheet
              </button>
              <button
                onClick={() => setAiOpen(true)}
                className="flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold text-jm-on-accent hover:brightness-110 transition"
                style={{ background: "var(--jm-accent)" }}
                data-testid="open-ai-assistant"
              >
                <Sparkles size={13} /> Ask Sous
              </button>
            </div>
          </div>

          <div className="flex gap-1.5 mt-4 overflow-x-auto pb-1" data-testid="location-selector">
            {(session.user.role === "owner" ? [OWNER, ...RESTAURANTS] : accessibleRestaurants).map((r) => (
              <button
                key={r.id}
                onClick={() => setLoc(r.id)}
                data-testid={`location-tab-${r.id}`}
                className={`flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-bold border transition ${loc === r.id ? "text-jm-on-accent" : "text-slate-400 bg-jm-surface border-jm-line hover:text-white"}`}
                style={loc === r.id ? { background: storeMark(r.id), borderColor: storeMark(r.id) } : {}}
              >
                {r.id === "owner" && <Building2 size={12} />}
                {r.short}
              </button>
            ))}
          </div>
          <button onClick={signOut} data-testid="sign-out" className="mt-2 text-xs text-slate-500 hover:text-white">Sign out ({session.user.email})</button>
          {newScreensBuilt && <button onClick={() => chooseOldScreens(false)} data-testid="use-new-screens" className="mt-2 ml-4 text-xs text-slate-300 underline">Use the new screens</button>}

          {!isOwner && <nav className="flex gap-0.5 mt-2 overflow-x-auto" data-testid="main-nav">
            {visibleTabs.map(t => { const Icon = t.icon; return (
              <button key={t.id} onClick={() => openPage(t.id)} data-testid={`nav-tab-${t.id}`} style={tab === t.id ? { borderBottomColor: "var(--jm-accent)" } : {}}
                className={`flex items-center gap-1.5 whitespace-nowrap px-3 py-2.5 text-xs font-semibold border-b-2 transition ${tab === t.id ? "text-white" : "text-slate-500 border-transparent hover:text-slate-300"}`}>
                <Icon size={13} />{t.label}
              </button>); })}
          </nav>}
        </div>
      </header>

      <main className="max-w-[1280px] mx-auto px-4 sm:px-6 py-6 pb-20">{content}</main>
      </>}

      {overlays}
    </div>
  );
}
