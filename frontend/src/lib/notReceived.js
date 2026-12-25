import { short } from "./prepList";
import { receiveUnit } from "./needsAction";

// Made, not received (Jeff 2026-12-24): what the Bulk kitchen made for this store and this store hasn't received yet.
// It is this store's stock, so it shows with its stock, in its own place; nobody counts it. From day 7 it no longer
// counts toward need. The server keeps the amounts (backend/bulk_not_received.py); this only words them.
export const PLACE = "Made, not received";
export const REASONS = [["past_date", "Past its date"], ["spoiled", "Spoiled"], ["missing", "Can't find it"], ["other", "Something else"]];
export const lotKey = l => `${l.request_id}:${l.ordinal}`;
// The amount still at the kitchen as a line the receive helpers read (needsAction.js): its own container when tidy.
export const asLine = l => ({ ...l, sent_base_quantity: l.movable_base_quantity });
export const amountOf = (base, l) => Number(l.factor) > 0 && l.source_unit ? `${short(Number(base) / Number(l.factor))} ${l.source_unit}` : `${short(base)} ${l.base_unit}`;
export const lotsOf = (supply, id) => (supply?.made_not_received?.lots || []).filter(l => id == null || l.product_id === id);
export const unitFor = l => receiveUnit(asLine(l));
// Was it already here for the last count? Only a question when that count was after it was signed off.
export const maybeCounted = (lastCountAt, signedAt) => { const a = Date.parse(String(lastCountAt || "").replace(" ", "T")), b = Date.parse(String(signedAt || "").replace(" ", "T")); return a > 0 && b > 0 && a >= b; };
export const pastDate = supply => lotsOf(supply).filter(l => l.past_date);
