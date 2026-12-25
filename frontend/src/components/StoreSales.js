import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { canSeeAnalytics } from "../lib/positions";
import { canonicalStoreId } from "../lib/purchaseContract";
import { change, money, toast } from "./GroupAnalytics";
import { noSalesReason, salesLinkDown } from "../lib/noSales";

// Sales for the last 7 full days, for the logins that see analytics (General Manager and above).
export function SalesLine({ sales }) {
  if (!sales?.available) return <p role={salesLinkDown(sales) ? "alert" : undefined} className={`text-base ${salesLinkDown(sales) ? "text-jm-warn" : "text-jm-ink-2"}`}>{noSalesReason(sales) || "Sales aren't set up for this store yet."}</p>;
  const [fresh, late] = toast(sales);
  return <><p className="text-3xl font-bold text-jm-ink-strong" data-testid="sales-total">{sales.days ? money(sales.net_sales) : "No sales yet"}</p>
    {!!sales.days && <p className="text-base text-jm-ink-2">{change(sales)}</p>}<p className={`text-base ${late ? "text-jm-warn font-semibold" : "text-jm-ink-2"}`}>{fresh}</p></>;
}

export function StoreSales({ rid, user, round, className }) {
  const [data, setData] = useState(null), [error, setError] = useState(false), shown = !!api.analyticsEnabled && canSeeAnalytics(user);
  useEffect(() => {
    if (!shown) return undefined;
    let live = true;
    setData(null); setError(false);
    api.analyticsSummary().then(d => live && setData(d)).catch(() => live && setError(true));
    return () => { live = false; };
  }, [shown, rid, round]);
  if (!shown) return null;
  const mine = data?.stores?.find(s => s.store_id === canonicalStoreId(rid));
  return <section className={className} aria-label="Sales"><h2 className="font-display text-2xl font-bold text-jm-ink-strong mb-2">Sales, last 7 days</h2>
    {error || (data && !mine) ? <p role="alert" className="text-base text-jm-warn">Couldn't read sales. Refresh to try again.</p> : !data ? <p role="status">Loading…</p> : <SalesLine sales={mine.sales} />}</section>;
}
