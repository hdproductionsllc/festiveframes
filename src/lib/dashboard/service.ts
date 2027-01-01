import {PILOT_SCHOOL,intendedPilotEmail} from "@/lib/live-pilot/policy";
import { createHash, randomUUID } from "node:crypto";
import {taxRefundState} from "@/lib/school-designs/ordinary-tax";
import type { PoolClient } from "pg";
import type { Actor } from "./auth";
import { portalPool, tx, uuid } from "./db";
export class PortalError extends Error {}
function no(message:string):never {throw new PortalError(message)}
const string=(x:unknown,max=180)=>typeof x==="string"&&x.trim()&&x.length<=max&&!/[\u0000-\u001f\u007f]/.test(x)?x.trim():no("Invalid text");
const id=(x:unknown)=>uuid(x)?x:no("Invalid ID");
const slug=(x:unknown)=>typeof x==="string"&&/^[a-z0-9-]{1,100}$/.test(x)?x:no("Invalid school");
const cents=(x:unknown)=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0&&x<=2_000_000_000?x:no("Invalid amount");
const day=(x:unknown)=>typeof x==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&!isNaN(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x&&x<=new Date().toISOString().slice(0,10)?x:no("Invalid date");
const hash=(o:unknown)=>createHash("sha256").update(JSON.stringify(o)).digest("hex");
type Q = Pick<PoolClient,"query">;
// One row per order: verified delivery comes only from a reviewed independent fact, never production email.
const orderFacts=`
 SELECT o.order_id,o.school_slug,o.customer_id,o.created_at,o.paid_at,o.refunded_at,o.amount_cents,o.payment_status,o.subtotal_cents,o.discount_cents,o.tax_cents,
 EXISTS(SELECT 1 FROM msf_checkout_intents i WHERE i.order_id=o.order_id AND i.tax_contract='exclusive-v1') AS tax_required,
 (SELECT max(amount_cents) FROM msf_payment_facts WHERE order_id=o.order_id AND kind IN ('partial_refund','full_refund')) AS refunded_gross_cents,
 o.donation_cents,o.gift_cents,ag.agreement_id,agr.payout_days,
 d.id AS delivery_id,d.occurred_at AS delivered_at,coalesce(d.carrier,sh.carrier) AS carrier,coalesce(d.tracking_number,sh.tracking_number) AS tracking_number,
 coalesce((SELECT sum(i.donation_cents+i.gift_cents) FROM msf_order_items i WHERE i.order_id=o.order_id),0)::int AS contractual_cents,
 (SELECT f.kind FROM msf_payment_facts f WHERE f.order_id=o.order_id AND f.kind LIKE 'dispute_%' ORDER BY f.occurred_at DESC,f.created_at DESC LIMIT 1) AS dispute,
 EXISTS(SELECT 1 FROM msf_payment_facts f WHERE f.order_id=o.order_id AND f.kind IN ('partial_refund','full_refund')) AS refund_fact,
 claim.batch_id AS allocated_batch, coalesce((SELECT sum(delta_cents) FROM msf_credit_events ce WHERE ce.order_id=o.order_id),0)::int AS ledger_cents,
 o.status
 FROM school_orders o LEFT JOIN msf_order_agreement ag ON ag.order_id=o.order_id
 LEFT JOIN msf_school_agreements agr ON agr.id=ag.agreement_id
 LEFT JOIN LATERAL(SELECT id,occurred_at,carrier,tracking_number FROM msf_delivery_facts
  WHERE order_id=o.order_id AND kind IN ('verified','revoked') ORDER BY created_at DESC,id DESC LIMIT 1) d ON EXISTS (SELECT 1 FROM msf_delivery_facts v WHERE v.id=d.id AND v.kind='verified')
 LEFT JOIN LATERAL(SELECT carrier,tracking_number FROM msf_shipments WHERE order_id=o.order_id ORDER BY recorded_at DESC LIMIT 1) sh ON true LEFT JOIN msf_payout_claims claim ON claim.order_id=o.order_id
`;
type Fact={order_id:string;school_slug:string|null;customer_id:string|null;created_at:Date;paid_at:Date|null;refunded_at:Date|null;amount_cents:number|null;subtotal_cents:number|null;discount_cents:number|null;tax_cents:number|null;tax_required:boolean;refunded_gross_cents:number|null;payment_status:string;donation_cents:number;gift_cents:number;agreement_id:string|null;payout_days:number|null;delivery_id:string|null;delivered_at:Date|null;carrier:string|null;tracking_number:string|null;contractual_cents:number;dispute:string|null;refund_fact:boolean;allocated_batch:string|null;ledger_cents:number;status:string};
function eligible(o:Fact){return !!(o.paid_at&&o.payment_status==="paid"&&(o.amount_cents??0)>0&&!o.refunded_at&&!o.refund_fact&&o.dispute!=="dispute_open"&&o.dispute!=="dispute_lost"&&o.agreement_id&&o.delivery_id&&o.contractual_cents>0&&(!o.tax_required||o.tax_cents!==null)&&o.contractual_cents<=Number(o.amount_cents)-(o.tax_cents??0)&&o.ledger_cents===o.contractual_cents);}
function stage(o:Fact){return o.refunded_at||o.refund_fact?"Refund / finance review":o.dispute==="dispute_open"||o.dispute==="dispute_lost"?"Payment dispute":!o.paid_at?"Awaiting payment":!o.agreement_id?"Agreement not linked":!o.delivery_id?"Awaiting verified delivery":eligible(o)?"Delivered / eligible":"Finance review";}
function displayOrder(o:Fact,buyer=false,operator=false){return {orderId:o.order_id,school:o.school_slug,date:o.created_at,stage:stage(o),verifiedDelivery:o.delivered_at,verificationReference:o.delivery_id,eligibleCents:eligible(o)?o.contractual_cents:0,promisedCents:o.agreement_id?o.contractual_cents:null,agreementLinked:!!o.agreement_id,...(buyer||operator?{originalGrossCents:o.amount_cents,subtotalCents:o.subtotal_cents,discountCents:o.discount_cents,taxCents:o.tax_cents,refundedGrossCents:o.refunded_at?o.amount_cents:o.refunded_gross_cents,taxRefundState:taxRefundState(o.tax_cents,!!o.refunded_at,o.refunded_gross_cents)}:{}),...(buyer?{carrier:o.carrier,tracking:o.tracking_number}:{}),allocated:!!o.allocated_batch};}
async function records(q:Q,where:string,args:unknown[]):Promise<Fact[]>{return (await q.query(orderFacts+" WHERE ("+where+") AND NOT EXISTS(SELECT 1 FROM msf_live_pilot_orders pilot WHERE pilot.ordinary_order_id=o.order_id) ORDER BY o.created_at DESC",args)).rows;}
async function hold(q:Q,school:string){
 // Every recorded bank disbursement remains deducted; a pending or discrepant recipient report
 // cannot release the school for another payout until independent bank evidence and review.
 const r=await q.query(`SELECT EXISTS(SELECT 1 FROM msf_payout_batches b WHERE b.school_slug=$1 AND b.state='settled'
 AND NOT EXISTS(SELECT 1 FROM msf_payout_events a
 JOIN msf_payout_events ev ON ev.id=a.confirms_id AND ev.kind='bank_evidence'
 JOIN msf_payout_events rp ON rp.id=ev.confirms_id AND rp.kind='receipt_match'
 WHERE a.batch_id=b.id AND a.kind='adjudicated_match' AND a.id=(SELECT latest.id FROM msf_payout_events latest WHERE latest.batch_id=b.id AND latest.kind IN ('adjudicated_match','adjudicated_hold') ORDER BY latest.occurred_at DESC,latest.id DESC LIMIT 1)
 AND rp.id=(SELECT id FROM msf_payout_events rr WHERE rr.batch_id=b.id AND rr.kind IN ('receipt_match','receipt_discrepancy','receipt_missing') ORDER BY occurred_at DESC,id DESC LIMIT 1)
 AND ev.id=(SELECT id FROM msf_payout_events ee WHERE ee.batch_id=b.id AND ee.kind='bank_evidence' ORDER BY occurred_at DESC,id DESC LIMIT 1))) AS held`,[school]);
 return !!r.rows[0].held;
}
async function samePerson(c:PoolClient,a:string,b:string){const q=await c.query("SELECT x.person_id=y.person_id AS same FROM msf_portal_members x,msf_portal_members y WHERE x.id=$1 AND y.id=$2",[a,b]);return !!q.rows[0]?.same;}
async function payoutView(q:Q,school:string,operator=true){
 const r=await q.query(`SELECT b.id,b.state,b.created_at,b.reviewed_at,b.settled_at,coalesce(sum(i.amount_cents),0)::int AS amount_cents FROM msf_payout_batches b JOIN msf_payout_items i ON i.batch_id=b.id WHERE b.school_slug=$1 GROUP BY b.id ORDER BY b.created_at DESC`,[school]);
 const e=await q.query(`SELECT e.id,e.batch_id,e.kind,e.occurred_at,e.amount_cents,e.on_date,e.confirms_id FROM msf_payout_events e JOIN msf_payout_batches b ON b.id=e.batch_id WHERE b.school_slug=$1 ORDER BY e.occurred_at,e.id`,[school]);
 return r.rows.map(b=>({...b,events:e.rows.filter(x=>x.batch_id===b.id&&(operator||x.kind!=="bank_evidence"))}));
}
export async function dashboard(a:Actor){
 const p=portalPool();
 const customer=a.customerId?(await records(p,"o.customer_id=$1",[a.customerId])).map(o=>displayOrder(o,true)):[];
 const schools=a.operatorId?(await p.query("SELECT school_slug FROM msf_school_agreements UNION SELECT school_slug FROM school_orders WHERE school_slug IS NOT NULL UNION SELECT school_slug FROM msf_portal_members WHERE role='booster' AND active=true AND school_slug IS NOT NULL ORDER BY school_slug")).rows.map(r=>r.school_slug as string):Object.keys(a.booster);
 const unassigned=a.operatorId?(await records(p,"o.school_slug IS NULL",[])).map(o=>displayOrder(o,false,true)):[];
 const schoolData=await Promise.all(schools.filter(school=>school!==PILOT_SCHOOL||!!a.operatorId&&a.email===intendedPilotEmail()).map(async school=>{
 const orders=await records(p,"o.school_slug=$1",[school]); const pilotOrders=a.operatorId?(await p.query("SELECT o.order_id,o.created_at,o.status,o.amount_cents,o.placement,p.receipt_state,p.completed_at FROM school_orders o JOIN msf_live_pilot_orders p ON p.ordinary_order_id=o.order_id WHERE o.school_slug=$1 AND ($1<>'msf-internal-test' OR EXISTS(SELECT 1 FROM msf_live_pilot_invites i WHERE i.id=p.invite_id AND i.operator_id=$2 AND i.email=$3)) ORDER BY o.created_at DESC",[school,a.operatorId,a.email])).rows:[]; const payouts=await payoutView(p,school,!!a.operatorId);
 const earned=orders.reduce((s,o)=>s+(eligible(o)?o.contractual_cents:0),0);
 const settled=payouts.filter(b=>b.state==="settled").reduce((s,b)=>s+b.amount_cents,0);
 const allocated=payouts.filter(b=>b.state==="prepared"||b.state==="reviewed").reduce((s,b)=>s+b.amount_cents,0);
 const needsReview=orders.some(o=>!o.agreement_id||o.allocated_batch&&!eligible(o));
 return {school,pilotOrders,reportRequests:(await p.query("SELECT period_start,created_at FROM msf_statement_requests WHERE school_slug=$1 ORDER BY period_start DESC",[school])).rows,orders:orders.map(o=>displayOrder(o,false,!!a.operatorId)),deliveryQueue:a.operatorId?(await p.query("SELECT d.id,d.order_id,d.occurred_at,d.evidence_ref FROM msf_delivery_facts d JOIN school_orders o ON o.order_id=d.order_id WHERE o.school_slug=$1 AND d.kind='delivered' AND NOT EXISTS(SELECT 1 FROM msf_delivery_facts v WHERE v.confirms_id=d.id)",[school])).rows:[],agreements:(await p.query("SELECT id,version,donation_cents,payout_days,effective_at,approved_at FROM msf_school_agreements WHERE school_slug=$1 ORDER BY version DESC",[school])).rows,payouts,earnedCents:earned,settledCents:settled,allocatedCents:allocated,netCents:earned-settled-allocated,held:await hold(p,school)||needsReview};
 }));
 return {customer,unassigned,schools:schoolData,canOperate:!!a.operatorId,boosterSchools:Object.keys(a.booster)};
}
async function event(c:PoolClient,batch:string,kind:string,actor:string,amount:number|null=null,ref:string|null=null,onDate:string|null=null,confirms:string|null=null){
 const eid=randomUUID(); await c.query("INSERT INTO msf_payout_events(id,batch_id,kind,actor_id,amount_cents,reference,on_date,confirms_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[eid,batch,kind,actor,amount,ref,onDate,confirms]);return eid;
}
async function lockedBatch(c:PoolClient,batch:string){const r=(await c.query("SELECT * FROM msf_payout_batches WHERE id=$1 FOR UPDATE",[batch])).rows[0];return r||no("Unknown payout");}
async function lockedOrder(c:PoolClient,order:string){const r=(await c.query("SELECT order_id,school_slug,created_at,paid_at FROM school_orders WHERE order_id=$1 AND NOT EXISTS(SELECT 1 FROM msf_live_pilot_orders p WHERE p.ordinary_order_id=school_orders.order_id) FOR UPDATE",[order])).rows[0];return r||no("Unknown order");}
async function verifyBatch(c:PoolClient,b:Record<string,string>){
 if(await hold(c,b.school_slug))no("School receipt discrepancy requires review");
 const items=(await c.query("SELECT * FROM msf_payout_items WHERE batch_id=$1",[b.id])).rows;
 await c.query("SELECT order_id FROM school_orders WHERE school_slug=$1 ORDER BY order_id FOR UPDATE",[b.school_slug]);
 const facts=await records(c,"o.school_slug=$1",[b.school_slug]);
 const earned=facts.reduce((s,o)=>s+(eligible(o)?o.contractual_cents:0),0);
 const settled=Number((await c.query("SELECT coalesce(sum(i.amount_cents),0) s FROM msf_payout_items i JOIN msf_payout_batches b ON b.id=i.batch_id WHERE b.school_slug=$1 AND b.state='settled'",[b.school_slug])).rows[0].s);
 const otherReserved=Number((await c.query("SELECT coalesce(sum(i.amount_cents),0) s FROM msf_payout_items i JOIN msf_payout_batches b ON b.id=i.batch_id WHERE b.school_slug=$1 AND b.state IN ('prepared','reviewed') AND b.id<>$2",[b.school_slug,b.id])).rows[0].s);
 const total=items.reduce((s,i)=>s+Number(i.amount_cents),0);
 for(const i of items){const o=facts.find(x=>x.order_id===i.order_id);if(!o||!eligible(o)||o.delivery_id!==i.delivery_fact_id||o.agreement_id!==i.agreement_id||o.allocated_batch!==b.id||i.amount_cents!==o.contractual_cents)no("Payout evidence changed; void and re-prepare");}
 if(total<=0||earned-settled-otherReserved<total)no("Payout balance changed; void and re-prepare");
 return total;
}
export async function action(a:Actor,body:Record<string,unknown>){
 const key=id(body.key), kind=string(body.kind,40);
 return tx(async c=>{
  const op=a.operatorId;
  const batchId=body.batchId? id(body.batchId):null;
  const school=body.school?slug(body.school):null;
  const actor=(kind.startsWith("receipt_")||kind==="request_monthly_report")?(school?a.booster[school]:null):op;
  if(!actor)no("Not authorized");
  const checked=await c.query("SELECT id FROM msf_portal_members WHERE id=$1 AND active=true FOR UPDATE",[actor]);
  if(!checked.rowCount)no("Access revoked");
  const prior=(await c.query("SELECT body_hash,result FROM msf_portal_actions WHERE actor_id=$1 AND action_key=$2",[actor,key])).rows[0];
  const h=hash(body); if(prior){if(prior.body_hash!==h)no("Idempotency key reused");return prior.result;}
  let result:Record<string,unknown>={ok:true};
  if(kind==="request_monthly_report"){ if(!school)no("School required"); const month=day(body.periodStart); if(!month.endsWith("-01"))no("Use the first date of the month"); await c.query("INSERT INTO msf_statement_requests(id,school_slug,period_start,requested_by) VALUES($1,$2,$3,$4) ON CONFLICT(school_slug,period_start) DO NOTHING",[randomUUID(),school,month,actor]); }else if(kind==="delivery_record"){
   const order=id(body.orderId); const o=await lockedOrder(c,order);
   const carrier=string(body.carrier,40).toLowerCase(), tracking=string(body.tracking,100).toUpperCase().replace(/[ -]/g,""), ref=string(body.reference), date=day(body.date); if(date<new Date(o.created_at).toISOString().slice(0,10))no("Delivery predates order");
   if(!/^[A-Z0-9]{4,100}$/.test(tracking))no("Invalid tracking"); const parcel=await c.query("INSERT INTO msf_shipments(id,order_id,carrier,tracking_number,recorded_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(carrier,tracking_number) DO NOTHING RETURNING id",[randomUUID(),order,carrier,tracking,actor]); const shipment=parcel.rows[0]||(await c.query("SELECT id,order_id FROM msf_shipments WHERE carrier=$1 AND tracking_number=$2",[carrier,tracking])).rows[0]; if(!shipment||shipment.order_id&&shipment.order_id!==order)no("Tracking already belongs to a different order"); if((await c.query("SELECT 1 FROM msf_delivery_facts WHERE shipment_id=$1 AND kind IN ('delivered','verified') AND NOT EXISTS(SELECT 1 FROM msf_delivery_facts r WHERE r.confirms_id=msf_delivery_facts.id AND r.kind='rejected')",[shipment.id])).rowCount)no("Delivery evidence already recorded");
   const fact=randomUUID();await c.query("INSERT INTO msf_delivery_facts(id,order_id,kind,carrier,tracking_number,evidence_ref,occurred_at,actor_id,event_key,shipment_id) VALUES($1,$2,'delivered',$3,$4,$5,$6,$7,$8,$9)",[fact,order,carrier,tracking,ref,date,actor,key,shipment.id]); result={ok:true,factId:fact,school:o.school_slug};
  } else if(kind==="delivery_verify"||kind==="delivery_reject"){
   const fact=id(body.factId);const d=(await c.query("SELECT * FROM msf_delivery_facts WHERE id=$1 AND kind='delivered'",[fact])).rows[0];if(!d)no("Unknown evidence");
   await lockedOrder(c,d.order_id);if(await samePerson(c,d.actor_id,actor))no("Independent reviewer required");
   if((await c.query("SELECT 1 FROM msf_delivery_facts WHERE confirms_id=$1",[fact])).rowCount)no("Already reviewed");
   const next=randomUUID();await c.query("INSERT INTO msf_delivery_facts(id,order_id,kind,carrier,tracking_number,evidence_ref,occurred_at,actor_id,confirms_id,event_key,shipment_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",[next,d.order_id,kind==="delivery_verify"?"verified":"rejected",d.carrier,d.tracking_number,string(body.reference),d.occurred_at,actor,fact,key,d.shipment_id]);result={ok:true,factId:next};
  } else if(kind==="prepare"){
   if(!school)no("School required"); if(await hold(c,school))no("Receipt verification pending holds payout");
   await c.query("SELECT order_id FROM school_orders WHERE school_slug=$1 ORDER BY order_id FOR UPDATE",[school]);
   const facts=await records(c,"o.school_slug=$1",[school]);const ps=await payoutView(c,school);
   if(facts.some(o=>o.allocated_batch&&!eligible(o)))no("Existing payout has changed payment/delivery evidence; independent reconciliation required"); const available=facts.reduce((s,o)=>s+(eligible(o)?o.contractual_cents:0),0)-ps.filter(p=>p.state!=="void").reduce((s,p)=>s+p.amount_cents,0);
   // Whole single-frame orders only. Negative balance remains held, never overpay.
   let left=available;const chosen=facts.filter(o=>eligible(o)&&!o.allocated_batch).filter(o=>{if(o.contractual_cents>left)return false;left-=o.contractual_cents;return true;});
   if(chosen.length===0)no("No payable verified deliveries"); const batch=randomUUID();
   await c.query("INSERT INTO msf_payout_batches(id,school_slug,state,prepared_by) VALUES($1,$2,'prepared',$3)",[batch,school,actor]);
   for(const o of chosen){await c.query("INSERT INTO msf_payout_items(batch_id,order_id,delivery_fact_id,agreement_id,amount_cents) VALUES($1,$2,$3,$4,$5)",[batch,o.order_id,o.delivery_id,o.agreement_id,o.contractual_cents]);await c.query("INSERT INTO msf_payout_claims(order_id,batch_id) VALUES($1,$2)",[o.order_id,batch]);}
   await event(c,batch,"prepared",actor,available-left);result={ok:true,batchId:batch,amountCents:available-left};
  } else {
   if(!batchId)no("Payout required");const b=await lockedBatch(c,batchId);
   if(school&&school!==b.school_slug)no("Wrong school");
   if(kind==="review"){
    if(b.state!=="prepared"||await samePerson(c,b.prepared_by,actor))no("Independent reviewer required");const total=await verifyBatch(c,b);
    await c.query("UPDATE msf_payout_batches SET state='reviewed',reviewed_by=$2,reviewed_at=now() WHERE id=$1",[batchId,actor]);await event(c,batchId,"reviewed",actor,total);
   }else if(kind==="void"){
    if(!["prepared","reviewed"].includes(b.state))no("Only unsettled drafts may be voided");
    await c.query("UPDATE msf_payout_batches SET state='void' WHERE id=$1",[batchId]);await c.query("DELETE FROM msf_payout_claims WHERE batch_id=$1",[batchId]);await event(c,batchId,"void",actor,null,string(body.reference));
   }else if(kind==="settle"){
    if(b.state!=="reviewed"||await samePerson(c,b.prepared_by,actor)||await samePerson(c,b.reviewed_by,actor))no("Separate settlement recorder required");
    const total=await verifyBatch(c,b);if(cents(body.amountCents)!==total)no("Bank amount must match reviewed payout");
    const on=day(body.date);if(on<new Date(b.reviewed_at).toISOString().slice(0,10))no("Settlement predates review");
    await c.query("UPDATE msf_payout_batches SET state='settled',settled_at=now() WHERE id=$1",[batchId]);await event(c,batchId,"settled",actor,total,string(body.reference),on);
   }else if(kind==="receipt_match"||kind==="receipt_discrepancy"||kind==="receipt_missing"){
    if(!school||!a.booster[school]||b.state!=="settled")no("Not authorized");
    const st=(await c.query("SELECT * FROM msf_payout_events WHERE batch_id=$1 AND kind='settled'",[batchId])).rows[0];
    const amount=cents(body.amountCents), on=day(body.date); if(on<String(st.on_date.toISOString?st.on_date.toISOString().slice(0,10):st.on_date))no("Receipt predates settlement");
    if(kind==="receipt_match"&&(amount!==st.amount_cents||amount===0)||kind==="receipt_discrepancy"&&(amount===st.amount_cents||amount===0)||kind==="receipt_missing"&&amount!==0)no("Amount contradicts report");
    const reportRef=string(body.reference); const previous=(await c.query("SELECT * FROM msf_payout_events WHERE batch_id=$1 AND kind IN ('receipt_match','receipt_discrepancy','receipt_missing') ORDER BY occurred_at DESC,id DESC LIMIT 1",[batchId])).rows[0]; if(previous&&previous.kind===kind&&previous.amount_cents===amount&&previous.reference===reportRef&&new Date(previous.on_date).toISOString().slice(0,10)===on)result={ok:true,reportId:previous.id}; else result={ok:true,reportId:await event(c,batchId,kind,actor,amount,reportRef,on)};
   }else if(kind==="bank_evidence"){
    if(b.state!=="settled")no("Settlement required");
    const report=(await c.query("SELECT * FROM msf_payout_events WHERE batch_id=$1 AND kind IN ('receipt_discrepancy','receipt_match','receipt_missing') ORDER BY occurred_at DESC,id DESC LIMIT 1",[batchId])).rows[0];if(!report||report.id!==id(body.reportId))no("Stale discrepancy");
    const st=(await c.query("SELECT * FROM msf_payout_events WHERE batch_id=$1 AND kind='settled'",[batchId])).rows[0];
    if(await samePerson(c,actor,st.actor_id)||await samePerson(c,actor,b.prepared_by)||await samePerson(c,actor,b.reviewed_by))no("Separate bank observer required"); const observedDay=day(body.date); if(observedDay<new Date(st.on_date).toISOString().slice(0,10))no("Bank observation predates settlement");
    result={ok:true,evidenceId:await event(c,batchId,"bank_evidence",actor,cents(body.amountCents),string(body.reference),observedDay,report.id)};
   }else if(kind==="adjudicate_match"||kind==="adjudicate_hold"){
    const ev=(await c.query("SELECT * FROM msf_payout_events WHERE batch_id=$1 AND kind='bank_evidence' ORDER BY occurred_at DESC LIMIT 1",[batchId])).rows[0];if(!ev||ev.id!==id(body.evidenceId)||!await samePerson(c,actor,b.reviewed_by)||await samePerson(c,actor,ev.actor_id))no("Independent reviewer and current evidence required");
    const report=(await c.query("SELECT * FROM msf_payout_events WHERE batch_id=$1 AND kind IN ('receipt_discrepancy','receipt_match','receipt_missing') ORDER BY occurred_at DESC LIMIT 1",[batchId])).rows[0];
    const discrepancy=(await c.query("SELECT * FROM msf_payout_events WHERE batch_id=$1 AND kind IN ('receipt_discrepancy','receipt_match','receipt_missing') ORDER BY occurred_at DESC,id DESC LIMIT 1",[batchId])).rows[0];
    const st=(await c.query("SELECT * FROM msf_payout_events WHERE batch_id=$1 AND kind='settled'",[batchId])).rows[0];
    if(!report||!discrepancy||ev.confirms_id!==report.id||report.kind!=="receipt_match"||report.amount_cents!==st.amount_cents||ev.amount_cents!==st.amount_cents||String(ev.on_date)!==String(report.on_date)||ev.reference!==report.reference){if(kind==="adjudicate_match")no("Bank and latest school reports do not reconcile");}
    const conflicting=(await c.query("SELECT 1 FROM msf_payout_events WHERE batch_id=$1 AND kind='bank_evidence' AND confirms_id=$2 AND id<>$3 AND (amount_cents IS DISTINCT FROM $4 OR on_date IS DISTINCT FROM $5 OR reference IS DISTINCT FROM $6)",[batchId,report.id,ev.id,ev.amount_cents,ev.on_date,ev.reference])).rowCount; if(conflicting&&kind==="adjudicate_match")no("Conflicting bank observations require investigation"); await event(c,batchId,kind==="adjudicate_match"?"adjudicated_match":"adjudicated_hold",actor,null,string(body.reference),null,ev.id);
   }else no("Unknown action");
  }
  await c.query("INSERT INTO msf_portal_actions(actor_id,action_key,body_hash,result) VALUES($1,$2,$3,$4)",[actor,key,h,JSON.stringify(result)]);
  return result;
 });
}

// Public earnings use the identical verified-delivery and cleared-payment invariant as the private portal.
// No customer, tracking number, or order ID crosses this API.
export async function verifiedSchoolTotals(school:string) {
 const orders=await records(portalPool(),"o.school_slug=$1",[slug(school)]);
 const cut=Date.now()-30*86400000;
 const total={school,frames:0,raisedCents:0,giftsCents:0,frames30d:0,raised30dCents:0,firstAt:null as number|null,lastAt:null as number|null};
 for(const order of orders){
  if(!eligible(order))continue;
  const at=new Date(order.delivered_at!).getTime();
  total.frames++;total.raisedCents+=order.contractual_cents;
  total.giftsCents+=Math.min(order.gift_cents,order.contractual_cents);
  if(at>=cut){total.frames30d++;total.raised30dCents+=order.contractual_cents}
  if(total.firstAt===null||at<total.firstAt)total.firstAt=at;
  if(total.lastAt===null||at>total.lastAt)total.lastAt=at;
 }
 return total;
}