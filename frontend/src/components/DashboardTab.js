import React, { useMemo, useState } from "react";
import { Search, CalendarRange, X } from "lucide-react";
import { buildPeriodReport, isCountActive, isOrderEnabled, statusOf, preferredSku, fmtMoney, fmtPlanningCost, fmtDate, num } from "../lib/calc";
import { MetricCard, PageTitle, EmptyState, Field, SectionLabel, cardCls, inpCls, btnGhost } from "./common";
import { DashboardPrepWindow } from "./DashboardPrepWindow";

export function DashboardTab({ rid, items, purchases, dishes, adjustments, salesPeriod, reportingPeriods, onOpenHistory, flaggedOnly, setFlaggedOnly }) {
  const [selectedPeriodId, setSelectedPeriodId] = useState("current");
  const [customMode, setCustomMode] = useState(false);
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [search, setSearch] = useState("");
  const [areaFilter, setAreaFilter] = useState("All");
  const [showInactive, setShowInactive] = useState(false);

  // A custom range can only pull real Actual/Theoretical COGS if it exactly matches a
  // period someone has already closed in Sales Tracking — beginning/ending counts and
  // dish-sales totals are recorded once per saved period, not day-by-day, so there's no
  // way to compute COGS for an arbitrary slice of dates that isn't one of those snapshots.
  const matchedCustomPeriod = customMode && customFrom && customTo
    ? [salesPeriod, ...reportingPeriods].find((p) => p.periodStart === customFrom && p.periodEnd === customTo)
    : null;
  const noMatchForCustom = customMode && customFrom && customTo && !matchedCustomPeriod;

  const selectedPeriod = useMemo(() => customMode
    ? (matchedCustomPeriod || { periodStart: customFrom, periodEnd: customTo, dishSales: {}, itemCounts: {} })
    : (selectedPeriodId === "current" ? salesPeriod : (reportingPeriods.find((p) => p.id === selectedPeriodId) || salesPeriod)),
    [customMode, matchedCustomPeriod, customFrom, customTo, selectedPeriodId, salesPeriod, reportingPeriods]);
  const report = useMemo(() => buildPeriodReport(selectedPeriod, items, purchases, dishes, adjustments), [selectedPeriod, items, purchases, dishes, adjustments]);

  function openCustomRange() {
    setCustomFrom(salesPeriod.periodStart || "");
    setCustomTo(salesPeriod.periodEnd || "");
    setCustomMode(true);
  }

  const filtered = useMemo(() => items.filter((it) => {
    const q = search.toLowerCase();
    const mS = it.name.toLowerCase().includes(q) || it.controlNumber.toLowerCase().includes(q);
    const mA = areaFilter === "All" || it.storageArea === areaFilter;
    const mI = showInactive || isCountActive(it);
    const mF = !flaggedOnly || (isOrderEnabled(it) && statusOf(it).key !== "ok");
    return mS && mA && mI && mF;
  }), [items, search, areaFilter, showInactive, flaggedOnly]);
  const areaNames = useMemo(() => [...new Set(items.map((it) => it.storageArea))].sort(), [items]);
  const topVariance = [...report.trackedRows].filter((r) => r.unexplainedCost !== null).sort((a, b) => Math.abs(b.unexplainedCost) - Math.abs(a.unexplainedCost)).slice(0, 8);
  const unknownVarianceCount = report.trackedRows.filter(r => r.unexplainedCost == null).length;
  const wasteRows = Object.entries(report.wasteByReason).sort((a, b) => a[1] == null ? (b[1] == null ? 0 : 1) : b[1] == null ? -1 : b[1] - a[1]);
  const countCoverage = report.trackedRows.length ? Math.round((report.usableRows.length / report.trackedRows.length) * 100) : 0;

  if (items.length === 0) return <EmptyState text="No items yet. Head to Item Setup to add your first item." />;

  return (
    <div className="fade-slide-in" data-testid="dashboard-tab">
      <div className="flex justify-between gap-3 flex-wrap items-end mb-4">
        <div>
          <PageTitle>Management Dashboard</PageTitle>
          <div className="text-slate-500 text-xs -mt-4">Period reporting uses saved beginning/ending counts, purchases, recipe-driven theoretical usage, and logged adjustments.</div>
        </div>
        {!customMode ? (
          <div className="flex gap-2 items-end">
            <Field label="Reporting Period">
              <select data-testid="period-select" className={inpCls} value={selectedPeriodId} onChange={(e) => setSelectedPeriodId(e.target.value)}>
                <option value="current">Current Working Period — {fmtDate(salesPeriod.periodStart)} to {fmtDate(salesPeriod.periodEnd)}</option>
                {[...reportingPeriods].sort((a, b) => (b.periodEnd || "").localeCompare(a.periodEnd || "")).map((p) => (
                  <option key={p.id} value={p.id}>{p.name || `${fmtDate(p.periodStart)} – ${fmtDate(p.periodEnd)}`}</option>
                ))}
              </select>
            </Field>
            <button className={btnGhost} onClick={openCustomRange} data-testid="custom-range-button"><CalendarRange size={14} /> Custom Range</button>
          </div>
        ) : (
          <div className="flex gap-2 items-end flex-wrap">
            <Field label="From"><input type="date" className={inpCls} data-testid="custom-range-from" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} /></Field>
            <Field label="To"><input type="date" className={inpCls} data-testid="custom-range-to" value={customTo} onChange={(e) => setCustomTo(e.target.value)} /></Field>
            <button className={btnGhost} onClick={() => setCustomMode(false)} data-testid="custom-range-close"><X size={14} /> Back to Periods</button>
          </div>
        )}
      </div>

      {noMatchForCustom && (
        <div className="bg-amber-500/10 border border-amber-500/40 rounded-lg px-3.5 py-2.5 text-amber-300 text-xs mb-4" data-testid="custom-range-no-match-banner">
          <b>No saved period matches {fmtDate(customFrom)}–{fmtDate(customTo)}.</b> Purchases and Waste/Adjustments below reflect this exact range (real transaction dates),
          but Actual COGS, Theoretical COGS, and Variance need a period closed in Sales Tracking with these same start/end dates — close one there to see them for this range.
        </div>
      )}

      <div className="grid gap-3 mb-5" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))" }}>
        <MetricCard testId="metric-purchases" label="Purchases" value={fmtPlanningCost(report.purchaseSpend)} sub={`${report.periodPurchases.length} invoice lines`} />
        <MetricCard testId="metric-actual-cogs" label="Actual COGS" value={noMatchForCustom ? "No saved period" : report.usableRows.length ? fmtPlanningCost(report.actualCogs) : "Needs counts"} sub={noMatchForCustom ? "for this custom range" : `${countCoverage}% tracked-count coverage`} tone={noMatchForCustom || !report.usableRows.length ? "warn" : "normal"} />
        <MetricCard testId="metric-theo-cogs" label="Theoretical COGS" value={noMatchForCustom ? "No saved period" : fmtPlanningCost(report.theoreticalCogs)} sub={noMatchForCustom ? "for this custom range" : "from menu sales + recipes"} tone={noMatchForCustom ? "warn" : "normal"} />
        <MetricCard testId="metric-variance" label="Unexplained Variance" value={noMatchForCustom ? "No saved period" : report.usableRows.length ? fmtPlanningCost(report.unexplainedCost) : "Needs counts"} sub={noMatchForCustom ? "for this custom range" : "after known adjustments"} tone={noMatchForCustom || !report.usableRows.length || report.unexplainedCost == null ? "warn" : (Math.abs(report.unexplainedCost) > 0 ? "warn" : "good")} />
        <MetricCard testId="metric-inv-value" label="Live Inventory Value" value={fmtPlanningCost(report.liveInventoryValue)} sub="current stock × preferred price" />
        <MetricCard testId="metric-order-exposure" label="Next Order Exposure" value={fmtPlanningCost(report.orderExposure)} sub="preferred-vendor estimate" />
      </div>

      <DashboardPrepWindow items={items} dishes={dishes} rid={rid} />

      {report.usableRows.length === 0 && !noMatchForCustom && (
        <div className="bg-amber-500/10 border border-amber-500/40 rounded-lg px-3.5 py-2.5 text-amber-300 text-xs mb-5" data-testid="counts-incomplete-banner">
          <b>Period counts are incomplete.</b> Purchases, theoretical usage, waste and live inventory can still be shown, but Actual COGS and variance require beginning + ending counts in Sales Tracking.
        </div>
      )}

      <div className="grid gap-4 mb-5" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(330px,1fr))" }}>
        <div className={`${cardCls} p-5`} data-testid="variance-card">
          <SectionLabel>Top Unexplained Variance</SectionLabel>
          {!noMatchForCustom && unknownVarianceCount > 0 && <p role="status" data-testid="variance-unavailable" className="text-amber-400 text-sm mb-2">
            {unknownVarianceCount} {unknownVarianceCount === 1 ? "item has" : "items have"} Unknown variance. Review sales quantities, recipe mappings, prices, conversions and beginning/ending counts.
          </p>}
          {topVariance.length === 0 ? <div className="text-slate-500 text-[13px]">No completed variance rows for this period.</div> : (
            <table className="ops-table"><thead><tr><th>Item</th><th>Portions</th><th>$ Impact</th></tr></thead>
              <tbody>{topVariance.map((r) => (
                <tr key={r.item.controlNumber}>
                  <td><button onClick={() => onOpenHistory(r.item.controlNumber)} className="font-bold hover:underline" style={{ color: "var(--jm-accent)" }}>{r.item.controlNumber}</button> — {r.item.name}</td>
                  <td className="num">{num(r.unexplainedPortions, 1)}</td>
                  <td className="num font-bold" style={{ color: (r.unexplainedCost || 0) > 0 ? "var(--jm-bad)" : "var(--jm-ok)" }}>{fmtMoney(r.unexplainedCost)}</td>
                </tr>))}
              </tbody></table>
          )}
        </div>
        <div className={`${cardCls} p-5`} data-testid="waste-card">
          <SectionLabel>Waste / Adjustments by Reason</SectionLabel>
          {wasteRows.length === 0 ? <div className="text-slate-500 text-[13px]">No adjustments logged in this period.</div> : (
            <div>{wasteRows.map(([reason, value]) => (
              <div key={reason} className="flex justify-between gap-3 py-2 border-b border-[var(--jm-line-soft)] text-sm">
                <span className="text-slate-300">{reason}</span><b className="num">{fmtPlanningCost(value)}</b>
              </div>))}
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-4 mb-6" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(330px,1fr))" }}>
        <div className={`${cardCls} p-5`} data-testid="price-alerts-card">
          <SectionLabel>Price Change Alerts (≥5%)</SectionLabel>
          {report.priceAlerts.length === 0 ? <div className="text-slate-500 text-[13px]">No material two-purchase price changes found.</div> : (
            <table className="ops-table"><thead><tr><th>Item</th><th>Prior</th><th>Latest</th><th>Change</th></tr></thead>
              <tbody>{report.priceAlerts.slice(0, 8).map((a) => (
                <tr key={a.item.controlNumber}>
                  <td>{a.item.controlNumber} — {a.item.name}</td>
                  <td className="num">{fmtMoney(a.prior.unitCost)}</td>
                  <td className="num">{fmtMoney(a.latest.unitCost)}</td>
                  <td className="num font-bold" style={{ color: a.pct > 0 ? "var(--jm-bad)" : "var(--jm-ok)" }}>{a.pct > 0 ? "+" : ""}{num(a.pct, 1)}%</td>
                </tr>))}
              </tbody></table>
          )}
        </div>
        <div className={`${cardCls} p-5`} data-testid="food-cost-variance-card">
          <SectionLabel>Menu Profitability — Highest Food Cost %</SectionLabel>
          {report.menuProfitability.length === 0 ? <div className="text-slate-500 text-[13px]">Add menu prices and recipe ingredients to calculate profitability.</div> : (
            <table className="ops-table"><thead><tr><th>Menu Item</th><th>Plate Cost</th><th>Price</th><th>Food Cost</th></tr></thead>
              <tbody>{report.menuProfitability.slice(0, 8).map((m) => (
                <tr key={m.recipe.id}>
                  <td>{m.recipe.menuCode || "—"} — {m.recipe.name}</td>
                  <td className="num" title={m.costIssues.join("; ")}>{fmtPlanningCost(m.cost)}</td>
                  <td className="num">{fmtPlanningCost(m.price)}</td>
                  <td className="num font-bold" style={{ color: m.foodCostPct !== null && m.foodCostPct > (Number(m.recipe.targetPct) || 30) ? "var(--jm-bad)" : "var(--jm-ok)" }}>{m.foodCostPct === null ? "—" : `${num(m.foodCostPct, 1)}%`}</td>
                </tr>))}
              </tbody></table>
          )}
        </div>
      </div>

      <SectionLabel>Live Inventory Status</SectionLabel>
      {flaggedOnly && (
        <div className="flex items-center justify-between bg-red-500/10 border border-red-500/40 rounded-lg px-3.5 py-2 mb-3.5 text-[13px] text-red-400 font-semibold" data-testid="flagged-filter-banner">
          <span>Showing only order-enabled items that need attention</span>
          <button onClick={() => setFlaggedOnly(false)} className="underline font-bold" data-testid="clear-flagged-filter">Clear filter</button>
        </div>
      )}
      <div className="flex gap-2.5 mb-3.5 flex-wrap items-center">
        <div className="relative flex-1 min-w-[220px]">
          <Search size={15} className="absolute left-2.5 top-2.5 text-slate-500" />
          <input data-testid="inventory-search" className={`${inpCls} w-full pl-8`} placeholder="Search name or control #…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select data-testid="area-filter" className={inpCls} value={areaFilter} onChange={(e) => setAreaFilter(e.target.value)}>
          <option value="All">All Storage Areas</option>
          {areaNames.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <label className="text-[13px] flex items-center gap-1.5 text-slate-400"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show excluded from count</label>
        <label className="text-[13px] flex items-center gap-1.5 text-slate-400"><input type="checkbox" data-testid="flagged-only-toggle" checked={flaggedOnly} onChange={(e) => setFlaggedOnly(e.target.checked)} /> Needs attention only</label>
      </div>
      <div className={`${cardCls} overflow-hidden`} data-testid="inventory-status-table">
        <div className="overflow-x-auto">
          <table className="ops-table">
            <thead><tr><th></th><th>Item Code</th><th>Item</th><th>Area</th><th>Vendor</th><th>Stock</th><th>Par</th></tr></thead>
            <tbody>
              {filtered.map((it) => {
                const st = statusOf(it), pref = preferredSku(it);
                return (
                  <tr key={it.controlNumber} style={{ opacity: isCountActive(it) ? 1 : 0.5 }} data-testid={`inventory-row-${it.controlNumber}`}>
                    <td><span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: isOrderEnabled(it) ? st.color : "var(--jm-line-strong)" }} title={st.label} /></td>
                    <td><button onClick={() => onOpenHistory(it.controlNumber)} className="font-bold hover:underline" style={{ color: "var(--jm-accent)" }}>{it.controlNumber}</button></td>
                    <td className="font-semibold text-slate-200">{it.name}</td>
                    <td>{it.storageArea}</td>
                    <td>{pref?.vendor || "—"}</td>
                    <td className="num">{num(it.currentStock)} {it.purchaseUnit}</td>
                    <td className="num">{num(it.par)} {it.purchaseUnit}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
