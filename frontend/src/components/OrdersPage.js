import React, { useEffect, useRef, useState } from "react";
import * as api from "../lib/api";
import { many } from "../lib/prepSetup";
import { canApproveOrders, canOrder } from "../lib/positions";
import { errorText, useSave } from "../lib/useSave";
import { alt, box, card, go } from "./BulkPrepSheetNew";
import { DeliveryCheck } from "./DeliveryCheck";
import { OrderCycle } from "./OrderCycle";
import { dollars } from "./OrderPlanPage";

// Orders (Jeff 2026-12-23, step 5 of the new screens; layout only): every order by what it waits for, and one order
// opened to approve it, say it was placed, or check in its delivery. The commands and their checks are the same as
// before (NativeOrderWorkflow.js). Placing an order still happens outside the app.
const h1 = "font-display text-3xl font-bold text-jm-ink-strong", h2 = "font-display text-2xl font-bold text-jm-ink-strong", bad = "rounded-xl bg-jm-bad-soft text-jm-bad font-semibold p-3 text-base", soft = "text-base text-jm-ink-2";
const GROUPS = [["pending", "Waiting for approval"], ["approved", "Approved, not placed yet"], ["coming", "On the way"], ["rejected", "Sent back"], ["draft", "Drafts"], ["received", "Received"]];
const groupOf = o => ["sent", "receiving"].includes(o.status) ? "coming" : o.status;
export const STATUS = { draft: "Draft", pending: "Waiting for approval", approved: "Approved, not placed yet", rejected: "Sent back", sent: "Placed, on the way", receiving: "Partly delivered", received: "Received" };
const TO = { submit: "pending", approve: "approved", reject: "rejected", reopen: "draft", send: "sent", reorder: "draft" };
const SAID = { submit: "Sent for approval.", approve: "Order approved.", reject: "Order sent back.", reopen: "The order is a draft again.", send: "Marked as placed. The app sent nothing to the supplier.", archive: "Order put away. Its history is kept.", reorder: "A new draft with the same items is ready." };
const LOG = { draft: "Draft", pending: "Sent for approval", approved: "Approved", rejected: "Sent back", sent: "Placed", receiving: "Part delivered", received: "Received", archived: "Put away" };
const SHOWN = 10;   // received orders, before "Show more"
const when = at => { const d = new Date(at); return at && !Number.isNaN(d.getTime()) ? d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""; };
const last = o => o.receivedAt || o.sentAt || o.approvedAt || o.submittedAt || o.createdAt || "";
const whole = o => !!o?.id && Number.isSafeInteger(o.orderVersion) && o.orderVersion > 0 && Array.isArray(o.lines);
const money = o => o.total == null ? "no total, a price is missing" : `about ${dollars(o.total)}`;
const items = o => o.lines.length === 1 ? "1 item" : `${o.lines.length} items`;

// The server's answer is this command's: the same order, moved on, in the state it was sent to.
export function confirmedOrder(r, a, rid) {
  const o = r?.order, act = a.body.action;
  if (r?.request_key !== a.key || !whole(o) || o.restaurantId !== rid) return false;
  if (act === "reorder") { if (o.status !== "draft") return false; }
  else if (o.id !== a.ref || o.orderVersion <= a.version || (act === "archive" ? !o.archivedAt : o.status !== TO[act])) return false;
  const now = r.current_order || (r.replayed ? null : o);
  return whole(now) && now.id === o.id && now.restaurantId === rid && now.orderVersion >= o.orderVersion;
}

export function OrdersPage({ rid, user, focusOrder, drafts, onOpen, onInventoryChange, showToast }) {
  const [orders, setOrders] = useState(null), [error, setError] = useState(""), [open, setOpen] = useState(focusOrder?.id || null), [epoch, setEpoch] = useState(0), [more, setMore] = useState(false), [gone, setGone] = useState(false);
  const reads = useRef(0), live = useRef(true), top = useRef(null);
  async function load() {
    const n = ++reads.current; setError("");
    try {
      const list = await api.listOrders(rid);
      if (!live.current || n !== reads.current) return;
      if (!Array.isArray(list) || !list.every(whole)) throw new Error("The answer wasn't complete.");
      setOrders(list);
    } catch (e) { if (live.current && n === reads.current) setError(`Couldn't read the orders: ${errorText(e)}`); }
  }
  useEffect(() => { live.current = true; load(); return () => { live.current = false; }; }, [rid, epoch]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (focusOrder?.id) setOpen(focusOrder.id); }, [focusOrder]);
  useEffect(() => { top.current?.scrollIntoView?.({ block: "start" }); }, [open]);
  const order = orders?.find(o => o.id === open) || null;
  useEffect(() => { setGone(!!open && !!orders && !order); }, [open, orders, order]);
  const refresh = () => setEpoch(n => n + 1);
  // A finished command: a read that was already on its way is older than this, so it is dropped.
  function put(now, act) {
    ++reads.current; onInventoryChange?.();
    if (!live.current) return;
    setOrders(list => now.archivedAt ? list.filter(o => o.id !== now.id) : [now, ...list.filter(o => o.id !== now.id)]);
    setOpen(now.archivedAt ? null : now.id); showToast?.(SAID[act]);
  }
  const trouble = error && <div role="alert" className={`${bad} flex flex-wrap justify-between items-center gap-3`}><span>{error}</span><button type="button" className={alt} onClick={refresh}>Try again</button></div>;
  if (order) return <div ref={top} className="space-y-4 scroll-mt-32" data-testid="orders-page">{trouble}<Order key={order.id} rid={rid} user={user} order={order} drafts={drafts} onBack={() => { setOpen(null); refresh(); }} onDone={put} onStale={refresh} onOpen={onOpen} onReceived={() => { refresh(); onInventoryChange?.(); }} /></div>;
  return <div ref={top} className="space-y-4 scroll-mt-32" data-testid="orders-page">
    <div className="flex flex-wrap justify-between items-end gap-3"><div><h1 className={h1}>Orders</h1><p className={soft}>Each order goes from draft to approved, placed and received.</p></div>
      <span className="flex flex-wrap gap-2"><button type="button" className={alt} onClick={refresh}>Refresh</button>{canOrder(user) && <button type="button" className={go} onClick={() => onOpen("order")}>Plan an order</button>}</span></div>
    {trouble}{gone && <p role="alert" className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base">That order isn't on this store's list any more. It may have been put away.</p>}
    <OrderCycle rid={rid} epoch={epoch} />
    {!orders ? !error && <p role="status" className="text-base">Loading…</p> : !orders.length ? <p className="text-base">There are no orders yet.</p> : GROUPS.map(([id, title]) => {
      const mine = orders.filter(o => groupOf(o) === id).sort((a, b) => last(b).localeCompare(last(a))), shown = id === "received" && !more ? mine.slice(0, SHOWN) : mine;
      return !mine.length ? null : <section key={id} className={`${card} p-5`} aria-label={title}><h2 className={h2}>{title} ({mine.length})</h2>
        {shown.map(o => <div key={o.id} data-testid={`order-${o.id}`} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between items-center gap-3 text-base"><span><b className="block text-lg text-jm-ink-strong">{o.vendor}</b>{items(o)}, {money(o)}<span className="block text-jm-ink-2">{STATUS[o.status] || o.status}{when(last(o)) ? `, ${when(last(o))}` : ""}{o.rejectedReason ? `. Why: ${o.rejectedReason}` : ""}</span></span>
          <button type="button" className={id === "pending" && canApproveOrders(user) ? go : alt} aria-label={`Open the ${o.vendor} order from ${when(last(o)) || "an unknown day"}`} onClick={() => setOpen(o.id)}>{id === "pending" && canApproveOrders(user) ? "Review" : id === "coming" ? "Check it in" : "Open"}</button></div>)}
        {shown.length < mine.length && <button type="button" className={`${alt} mt-3`} onClick={() => setMore(true)}>Show {mine.length - shown.length} more</button>}</section>; })}
  </div>;
}

function Order({ rid, user, order, drafts, onBack, onDone, onStale, onOpen, onReceived }) {
  const [note, setNote] = useState(""), [away, setAway] = useState(false), save = useSave(`order:${rid}`, drafts), may = canOrder(user), judge = canApproveOrders(user), mine = !!order.creatorActor && order.creatorActor === user?.id, text = note.trim();
  async function send(action) {
    // A reorder makes a new order and leaves this one as it is, so a kept one is always the one sent again.
    const again = action === "reorder", id = again ? `${order.id}:again` : order.id, body = { action, note: again || action === "archive" ? "" : text };
    const r = await save.run(id, () => ({ ref: order.id, version: order.orderVersion, body }), a => api.orderCommand(rid, a.ref, a.body, a.version, a.key), (got, a) => confirmedOrder(got, a, rid), again ? null : `${action}|${order.orderVersion}|${body.note}`);
    if (r) { setNote(""); setAway(false); onDone(r.current_order || r.order, action); } else if (save.status() === 409) onStale();
  }
  const s = order.status, press = (action, label, look = go, off = false) => <button type="button" className={look} disabled={!!save.busy || off} onClick={() => send(action)}>{save.busy ? "Saving…" : label}</button>;
  const why = (label, name) => <label className="block text-base font-semibold text-jm-ink-strong">{label}<input aria-label={name} className={`${box} block w-full min-h-[52px] mt-1 font-normal`} maxLength={2000} value={note} disabled={!!save.busy} onChange={e => { setNote(e.target.value); save.clear(); }} /></label>;
  const putAway = away ? <span className="flex flex-wrap items-center gap-3"><b className="text-base text-jm-ink-strong">Put this order away for good?</b>{press("archive", "Yes, put it away", alt)}<button type="button" className={alt} disabled={!!save.busy} onClick={() => setAway(false)}>Keep it</button></span> : <button type="button" className={alt} disabled={!!save.busy} onClick={() => { setAway(true); save.clear(); }}>Put it away</button>;
  const history = Array.isArray(order.history) ? order.history : [];
  return <>
    <button type="button" className={alt} onClick={onBack}>Back to all orders</button>
    <section className={`${card} p-5`} aria-label={`${order.vendor} order`}><h1 className={h1}>{order.vendor} order</h1><p className="text-lg text-jm-ink"><b>{STATUS[s] || s}</b>, {items(order)}, {money(order)}</p>
      {order.note && <p className={soft}>Note: {order.note}</p>}{s === "rejected" && order.rejectedReason && <p className="text-base text-jm-warn font-semibold">Sent back because: {order.rejectedReason}</p>}
      {order.lines.map((l, i) => <div key={i} className="border-t border-jm-line mt-3 pt-3 flex flex-wrap justify-between gap-3 text-lg"><span><b className="block text-jm-ink-strong">{l.name}</b><span className={soft}>{l.vendorSku ? `Item ${l.vendorSku}. ` : ""}{l.unitCost == null ? "No price" : `${dollars(l.unitCost)} a ${l.purchaseUnit}`}</span></span><b className="text-jm-ink-strong">{Number(l.qty)} {many(l.qty, l.purchaseUnit)}</b></div>)}
      <p className={`${soft} border-t border-jm-line mt-3 pt-3`}>Prices are the ones saved when it was planned. The invoice decides what it costs.</p>
      <div className="mt-4 space-y-3">
        {s === "draft" && (may ? <>{why("A note, if it's past the order time or helps the person approving", "Note for this order")}<div className="flex flex-wrap items-center gap-3">{press("submit", "Send for approval")}{putAway}</div><p className={soft}>An order's items can't be changed here. To change them, plan a new one and put this away.</p></> : null)}
        {s === "pending" && (!judge ? <p className={soft}>A General Manager or an owner approves it.</p> : <>{mine && <p className="rounded-xl bg-jm-warn-soft text-jm-warn font-semibold p-3 text-base">You made this order, so someone else has to approve it. You can send it back.</p>}{why("What's wrong with it? Only needed to send it back", "Why it's sent back")}<div className="flex flex-wrap gap-3">{!mine && press("approve", "Approve this order")}{press("reject", "Send it back", alt, !text)}</div></>)}
        {s === "approved" && (may ? <><p className="text-base text-jm-ink">Place this order with {order.vendor} the way you do now. The app doesn't contact them.</p>{press("send", "I placed this order")}</> : <p className={soft}>A manager places it with {order.vendor}.</p>)}
        {s === "rejected" && may && <div className="flex flex-wrap items-center gap-3">{press("reopen", "Make it a draft again")}{putAway}</div>}
        {save.error && <p role="alert" className={bad}>{save.error.text}{save.status() === 409 ? " Here is the order as it is now." : ""}</p>}
      </div></section>
    {["sent", "receiving", "received"].includes(s) && <DeliveryCheck key={`${order.id}:${order.orderVersion}`} rid={rid} orderRef={order.id} drafts={drafts} canCheckIn={user?.role !== "readonly"} onSaved={onReceived} onOpen={onOpen} />}
    {may && !["draft"].includes(s) && <section className={`${card} p-5 flex flex-wrap justify-between items-center gap-3`} aria-label="Order the same again"><p className="text-base text-jm-ink">Need the same items again? This makes a new draft. Nothing is ordered.</p>{press("reorder", "Order the same again", alt)}</section>}
    {!!history.length && <section className={`${card} p-5`} aria-label="What happened"><h2 className={h2}>What happened</h2>{history.map((h, i) => <p key={i} className="border-t border-jm-line mt-2 pt-2 text-base text-jm-ink"><b>{LOG[h.status] || h.status}</b>{when(h.at) ? `, ${when(h.at)}` : ""}{h.note && !/^(Created draft$|Reviewed reorder from )/.test(h.note) ? `: ${h.note}` : ""}</p>)}</section>}
  </>;
}
