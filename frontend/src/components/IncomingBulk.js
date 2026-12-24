import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { canonicalStoreId } from "../lib/purchaseContract";
import { BULK_MADE_AT } from "../lib/prepTracks";
import { RequestCard, storeName } from "./BulkSupply";
import { cardCls } from "./common";

// Incoming Bulk (Jeff 2026-12-21) on the Managers page, for a store whose Bulk is made at another store (Bert's at
// Rudd's): the selected day's Bulk delivery and any delivery still waiting to be accepted. The General Manager accepts
// a delivery on arrival with the existing accept step (RequestCard); the server checks who may (positions.py bulk_request).

const sinceDay = iso => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 7); return d.toISOString().slice(0, 10); };
const detail = e => typeof e?.response?.data?.detail === "string" ? e.response.data.detail : "Bulk deliveries could not be read. Refresh.";

export function IncomingBulk({ rid, day, generation = 0, readApi = api }) {
  const maker = BULK_MADE_AT[rid];
  const enabled = !!maker && typeof readApi.bulkSupply === "function";
  const [view, setView] = useState(null), [epoch, setEpoch] = useState(0);
  const scope = JSON.stringify([rid, day]), key = JSON.stringify([rid, day, generation, epoch, enabled]);
  useEffect(() => {
    let active = true;
    if (!enabled) { setView(null); return; }
    // A refresh of the same store and day keeps the cards on screen, so an open accept form keeps its retry.
    setView(prior => prior?.scope === scope && prior.data ? { ...prior, key, state: "loading" } : { key, scope, state: "loading" });
    Promise.resolve().then(() => readApi.bulkSupply(rid, sinceDay(day))).then(data => {
      if (data?.store_id !== canonicalStoreId(rid) || !Array.isArray(data.requests)) throw new Error("mismatch");
      if (active) setView({ key, scope, state: "ready", data });
    }).catch(e => {
      const message = e?.message === "mismatch" ? "Bulk deliveries were not confirmed for this store. Refresh." : detail(e);
      if (active) setView(prior => ({ key, scope, state: "error", message, data: prior?.scope === scope ? prior.data : undefined }));
    });
    return () => { active = false; };
    // key holds the store, day, refresh generation, the reload after an accept and whether the read is available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, readApi]);
  if (!maker) return null;
  // Only this store and day's answer is shown; a late answer for an earlier selection never lands (active above).
  const current = view?.scope === scope ? view : null;
  const store = current?.data?.store_id;
  const requests = current?.data ? current.data.requests.filter(r => r.store_id === store && (r.run_date === day || r.status === "sent")) : [];
  return <section className={`${cardCls} p-5 mt-6 space-y-3`} aria-label="Incoming Bulk" data-testid="incoming-bulk">
    <h2 className="font-bold">Incoming Bulk from {storeName(maker)} · {day}</h2>
    <p className="text-sm text-slate-400">This day's Bulk delivery and any delivery still waiting to be accepted. Accept a delivery when it arrives: enter what actually came in.</p>
    {!enabled ? <p role="status">Bulk deliveries are not available here.</p>
      : !current || (current.state === "loading" && !current.data) ? <p role="status">Loading Bulk deliveries…</p>
      : <>
        {current.state === "error" && <p role="alert">{current.message}</p>}
        {current.data && (!requests.length ? <p>No Bulk delivery for this day.</p>
          : requests.map(r => <RequestCard key={r.id} rid={rid} store={store} request={r} held={current.data.made_not_received} onChange={() => setEpoch(n => n + 1)}/>))}
      </>}
  </section>;
}
