import { randomUUID } from "node:crypto";
import { tx, uuid } from "./db";
export type ProcessorFact="partial_refund"|"full_refund"|"dispute_open"|"dispute_won"|"dispute_lost";
// Called ONLY after existing Stripe raw-body signature verification and server-side session lookup.
// Unique processor event identity and order lock prohibit duplicate ledger adjustments on retries.
export async function recordProcessorFact(orderId:string,eventKey:string,kind:ProcessorFact,amountCents:number,occurredAt:number){
 if(!uuid(orderId)||!/^evt_[A-Za-z0-9]+$/.test(eventKey)||!Number.isSafeInteger(amountCents)||amountCents<0||!Number.isFinite(occurredAt))throw new Error("Invalid processor fact");
 await tx(async c=>{
 const o=await c.query("SELECT order_id FROM school_orders WHERE order_id=$1 AND NOT EXISTS(SELECT 1 FROM msf_live_pilot_orders t WHERE t.ordinary_order_id=school_orders.order_id) FOR UPDATE",[orderId]);if(!o.rowCount)throw new Error("School order absent");
 const r=await c.query("INSERT INTO msf_payment_facts(id,order_id,event_key,kind,amount_cents,occurred_at) VALUES($1,$2,$3,$4,$5,to_timestamp($6)) ON CONFLICT(event_key) DO NOTHING RETURNING id",[randomUUID(),orderId,eventKey,kind,amountCents,occurredAt]);
 if(!r.rowCount){const old=(await c.query("SELECT order_id,kind,amount_cents,extract(epoch FROM occurred_at)::int AS occurred FROM msf_payment_facts WHERE event_key=$1",[eventKey])).rows[0];if(old.order_id!==orderId||old.kind!==kind||old.amount_cents!==amountCents||old.occurred!==occurredAt)throw new Error("Conflicting processor event");}
 });
}
