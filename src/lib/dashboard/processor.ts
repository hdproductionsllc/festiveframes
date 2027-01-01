import { randomUUID } from "node:crypto";
import type {PoolClient} from "pg";
import { tx, uuid } from "./db";
import {getPool} from "@/lib/school-designs/db";
export type ProcessorFact="partial_refund"|"full_refund"|"dispute_open"|"dispute_won"|"dispute_lost";
function assertFact(orderId:string,eventKey:string,amountCents:number,occurredAt:number){
 if(!uuid(orderId)||!/^evt_[A-Za-z0-9]+$/.test(eventKey)||!Number.isSafeInteger(amountCents)||amountCents<0||!Number.isFinite(occurredAt))throw new Error("Invalid processor fact");
}
async function appendFact(c:PoolClient,orderId:string,eventKey:string,kind:ProcessorFact,amountCents:number,occurredAt:number,taxContract:boolean){
 // Ordinary tax evidence has its own strict, immutable authorization; never accepts an internal pilot.
 const o=await c.query("SELECT order_id FROM school_orders WHERE order_id=$1 AND NOT controlled_test AND NOT EXISTS(SELECT 1 FROM msf_live_pilot_orders t WHERE t.ordinary_order_id=school_orders.order_id) AND (NOT $2::boolean OR EXISTS(SELECT 1 FROM msf_checkout_intents i WHERE i.order_id=school_orders.order_id AND i.tax_contract='exclusive-v1')) FOR UPDATE",[orderId,taxContract]);if(!o.rowCount)throw new Error("School order absent");
 const r=await c.query("INSERT INTO msf_payment_facts(id,order_id,event_key,kind,amount_cents,occurred_at) VALUES($1,$2,$3,$4,$5,to_timestamp($6)) ON CONFLICT(event_key) DO NOTHING RETURNING id",[randomUUID(),orderId,eventKey,kind,amountCents,occurredAt]);
 if(!r.rowCount){const old=(await c.query("SELECT order_id,kind,amount_cents,extract(epoch FROM occurred_at)::int AS occurred FROM msf_payment_facts WHERE event_key=$1",[eventKey])).rows[0];if(old.order_id!==orderId||old.kind!==kind||old.amount_cents!==amountCents||old.occurred!==occurredAt)throw new Error("Conflicting processor event");}
}
// Called ONLY after existing Stripe raw-body signature verification and server-side session lookup.
// Unique processor event identity and order lock prohibit duplicate ledger adjustments on retries.
export async function recordProcessorFact(orderId:string,eventKey:string,kind:ProcessorFact,amountCents:number,occurredAt:number){
 assertFact(orderId,eventKey,amountCents,occurredAt);
 await tx(c=>appendFact(c,orderId,eventKey,kind,amountCents,occurredAt,false));
}
/** Record facts about a previously authorised, settled ordinary tax order EVEN if checkout
 * or dashboard actions have since been paused. This does not activate finance or move money.
 * A failure must redeliver; an acknowledged partial refund must never disappear. */
export async function recordOrdinaryTaxProcessorFact(orderId:string,eventKey:string,kind:ProcessorFact,amountCents:number,occurredAt:number){
 assertFact(orderId,eventKey,amountCents,occurredAt);
 const c=await getPool().connect();
 try{await c.query("BEGIN ISOLATION LEVEL SERIALIZABLE");await appendFact(c,orderId,eventKey,kind,amountCents,occurredAt,true);await c.query("COMMIT");}
 catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
}
