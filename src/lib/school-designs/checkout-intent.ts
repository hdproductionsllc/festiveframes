import {PILOT_SCHOOL,PILOT_FRAME,PILOT_SHIPPING,intendedPilotEmail} from "@/lib/live-pilot/policy";
import { createHash, randomUUID } from "node:crypto";
import { ORDINARY_TAX_CONTRACT, ordinaryTaxAmounts, ordinaryDiscountedGiftMatches } from "./ordinary-tax";
import {schoolStripeProducts} from "@/config/offers";
import {getStripe} from "@/lib/stripe";
import type Stripe from "stripe";
import { ensureSchema,getPool,storageMode } from "./db";
import { isBuilderOpen, isPilotAssetReady } from "@/data/school-pilot";
import { resolveSchoolKit } from "@/data/school-resolve";
import type { RevisionRecord } from "./store";

export class SchoolCheckoutBlocked extends Error {}
export function stripeLiveMode():boolean|null{
 const key=process.env.STRIPE_SECRET_KEY??"";
 if(/^(sk|rk)_test_/.test(key))return false;
 if(/^(sk|rk)_live_/.test(key))return true;
 return null;
}
function blocked(message:string):never{throw new SchoolCheckoutBlocked(message);}
export async function schoolCampaignOpen(school:string|null):Promise<boolean>{
 if(!school||!resolveSchoolKit(school)||!isBuilderOpen(school)||!isPilotAssetReady(school)||storageMode()!=="db")return false;
 try{
  await ensureSchema();
  const q=await getPool().query("select c.id from msf_purchase_campaigns c join msf_school_agreements a on a.id=c.agreement_id where c.school_slug=$1 and c.active and c.authorized_at<=now() and c.authorization_evidence_ref is not null and a.school_slug=c.school_slug and a.approved_at<=now() and a.effective_at<=now()",[school]);
  return q.rowCount===1;
 }catch{return false;}
}
export async function schoolCampaignHasAuthorization(school:string):Promise<boolean>{
 if(!isPilotAssetReady(school)||storageMode()!=="db")return false;
 try{
  await ensureSchema();
  const q=await getPool().query("select c.id from msf_purchase_campaigns c join msf_school_agreements a on a.id=c.agreement_id where c.school_slug=$1 and c.authorized_at<=now() and length(c.authorization_evidence_ref)>0 and a.school_slug=c.school_slug and a.approved_at<=now() and a.effective_at<=now()",[school]);
  return q.rowCount===1;
 }catch{return false;}
}
export type Reservation={orderId:string;sessionUrl:string|null;idempotencyKey:string};
/** A single purchase intent per immutable revision. The DB commits it BEFORE Stripe is contacted.
 * A later retry reuses the precise order/session and Stripe idempotency key. An unresolved stale intent
 * requires manual processor reconciliation rather than creating another charge after Stripe's key expiry. */
export async function reserveSchoolCheckout(input:{rev:RevisionRecord;donationCents:number;giftCents:number;priceCents:number;shippingCents:number;anonId:string|null;placement:string|null;taxContract?:typeof ORDINARY_TAX_CONTRACT;pilot?:{orderId:string;inviteId:string}}):Promise<Reservation>{
 const {rev,donationCents,giftCents,priceCents,shippingCents}=input,school=rev.school,live=stripeLiveMode();
 const internal=school===PILOT_SCHOOL,pilot=input.pilot;
 const taxContract=input.taxContract??null;
 if(internal&&taxContract)blocked("Controlled pilot uses its own tax contract.");
 if(!school||storageMode()!=="db"||live===null||internal!==!!pilot||
    (!internal&&(!resolveSchoolKit(school)||!isBuilderOpen(school)||!isPilotAssetReady(school)))||
    (internal&&(!live||donationCents!==0||giftCents!==0||priceCents!==PILOT_FRAME||shippingCents!==PILOT_SHIPPING||input.anonId!==null||!intendedPilotEmail())))
   blocked("Checkout authorization unavailable.");
 await ensureSchema();
 const c=await getPool().connect();
 try{
   await c.query("BEGIN");
   // Serializes concurrent retries, including the no-intent-yet case, without a process-local mutex.
   const source=(await c.query("select d.school_slug,r.proof,r.approved_at from school_designs d join school_design_revisions r on d.id=r.design_id where d.id=$1 and r.n=$2 for update of d",[rev.designId,rev.n])).rows[0];
   if(!source||source.school_slug!==school||source.proof?.sha256!==rev.proof.sha256||!source.approved_at)blocked("The approved school proof changed.");
   const campaign=internal?null:(await c.query("select c.id,c.agreement_id,c.price_cents,c.shipping_cents,c.allow_gifts,a.donation_cents from msf_purchase_campaigns c join msf_school_agreements a on a.id=c.agreement_id where c.school_slug=$1 and c.active and c.authorized_at<=now() and c.authorization_evidence_ref is not null and a.school_slug=c.school_slug and a.approved_at<=now() and a.effective_at<=now() for update of c",[school])).rows[0];
   if(!internal&&(!campaign||campaign.price_cents!==priceCents||campaign.shipping_cents!==shippingCents||campaign.donation_cents!==donationCents||giftCents>0&&!campaign.allow_gifts))blocked("This school campaign is paused or its signed terms do not match.");
   if(internal&&pilot){
    const approved=(await c.query("select p.id,p.ordinary_order_id from msf_live_pilot_orders p join msf_live_pilot_invites i on i.id=p.invite_id where p.id=$1 and p.invite_id=$2 and p.design_id=$3 and p.revision=$4 and p.campaign_id IS NULL and p.scope='internal_nonfundraising' and i.scope='internal_nonfundraising' and i.school_slug=$5 and p.proof_sha256=$6 and i.placement=$7 and i.email=$8 and i.expires_at>now()+interval '32 minutes' and i.revoked_at is null and i.redeemed_at is not null and p.status in('reserved','checkout_bound') for update of p",[pilot.orderId,pilot.inviteId,rev.designId,rev.n,school,rev.proof.sha256,input.placement,intendedPilotEmail()])).rows[0];
    if(!approved)blocked("Controlled internal reservation unavailable.");
   }
   const hash=createHash("sha256").update(JSON.stringify({school,campaign:campaign?.id??null,agreement:campaign?.agreement_id??null,proof:rev.proof.sha256,priceCents,shippingCents,donationCents,giftCents,live,...(taxContract?{taxContract}:{}),...(pilot?{pilot:pilot.orderId}:{})})).digest("hex");
   const existing=(await c.query("select i.*,o.status,o.refunded_at from msf_checkout_intents i join school_orders o on o.order_id=i.order_id where i.design_id=$1 and i.revision=$2",[rev.designId,rev.n])).rows[0];
   let orderId:string,sessionUrl:string|null=null;
   if(existing){
     if((existing.tax_contract??null)!==taxContract||existing.request_hash!==hash||existing.status!=="awaiting_payment"||existing.refunded_at)blocked("This proof already has a different or completed checkout. Save a new design to order again.");
     if(Date.now()-new Date(existing.created_at).getTime()>23*3600000)blocked("Checkout expired or requires reconciliation. Contact support rather than restarting payment.");
     orderId=existing.order_id;sessionUrl=existing.provider_session_url;
   }else{
     orderId=randomUUID();
     await c.query(pilot?"insert into school_orders(order_id,design_id,revision,proof_sha256,school_slug,donation_cents,gift_cents,status,anon_id,placement,controlled_test) values($1,$2,$3,$4,$5,$6,$7,'awaiting_payment',$8,$9,true)":"insert into school_orders(order_id,design_id,revision,proof_sha256,school_slug,donation_cents,gift_cents,status,anon_id,placement) values($1,$2,$3,$4,$5,$6,$7,'awaiting_payment',$8,$9)",[orderId,rev.designId,rev.n,rev.proof.sha256,school,donationCents,giftCents,input.anonId,input.placement]);
     // Internal scope has no school campaign, agreement, order agreement or donation.
     if(!internal){
      await c.query("insert into msf_order_agreement(order_id,agreement_id) values($1,$2) on conflict do nothing",[orderId,campaign.agreement_id]);
      const snap=(await c.query("select agreement_id from msf_order_agreement where order_id=$1",[orderId])).rows[0];
      if(snap?.agreement_id!==campaign.agreement_id)blocked("Agreement snapshot mismatch.");
     }
     await c.query("insert into msf_order_items(id,order_id,sku,quantity,donation_cents,gift_cents) values($1,$2,'school-frame',1,$3,$4) on conflict do nothing",[randomUUID(),orderId,donationCents,giftCents]);
     if(internal)await c.query("insert into msf_checkout_intents(order_id,design_id,revision,campaign_id,agreement_id,request_hash,requested_total_cents,expected_livemode,internal_pilot_id) values($1,$2,$3,NULL,NULL,$4,$5,$6,$7)",[orderId,rev.designId,rev.n,hash,priceCents+shippingCents+giftCents,live,pilot!.orderId]);
     else await c.query("insert into msf_checkout_intents(order_id,design_id,revision,campaign_id,agreement_id,request_hash,requested_total_cents,expected_livemode,tax_contract) values($1,$2,$3,$4,$5,$6,$7,$8,$9)",[orderId,rev.designId,rev.n,campaign.id,campaign.agreement_id,hash,priceCents+shippingCents+giftCents,live,taxContract]);
   }
   if(pilot){const linked=await c.query("update msf_live_pilot_orders set ordinary_order_id=$2 where id=$1 and (ordinary_order_id is null or ordinary_order_id=$2) returning id",[pilot.orderId,orderId]);if(linked.rowCount!==1)blocked("Controlled order binding conflict.");}
   await c.query("COMMIT");
   return {orderId,sessionUrl,idempotencyKey:"msf-school-order:"+orderId};
 }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
export async function bindSchoolCheckoutSession(orderId:string,session:{id:string;url:string|null;livemode?:boolean}){
 if(!session.id||!session.url||!/^https:\/\//.test(session.url))blocked("Processor session invalid.");
 const c=await getPool().connect();
 try{
  await c.query("BEGIN");
  const row=(await c.query("select provider_session_id,provider_session_url,expected_livemode from msf_checkout_intents where order_id=$1 for update",[orderId])).rows[0];
  if(!row||row.expected_livemode!==session.livemode||row.provider_session_id&&row.provider_session_id!==session.id||row.provider_session_url&&row.provider_session_url!==session.url)blocked("Processor session mismatch.");
  await c.query("update msf_checkout_intents set provider_session_id=$2,provider_session_url=$3 where order_id=$1",[orderId,session.id,session.url]);
  const bound=await c.query("update school_orders set session_id=$2 where order_id=$1 and (session_id is null or session_id=$2)",[orderId,session.id]);
  if(bound.rowCount!==1)blocked("Order processor session mismatch.");
  await c.query("COMMIT");
 }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
/** Required before fulfillment and refund/dispute mapping. Reject a validly signed event from another session/order or mode. */
export async function matchesSchoolCheckoutSession(session:Partial<Stripe.Checkout.Session>&{id:string}):Promise<boolean>{
 const meta=session.metadata??{},orderId=meta.orderId;
 if(!orderId||meta.kind!=="school-frame"||!/^[-a-f0-9]{36}$/i.test(orderId)||storageMode()!=="db")return false;
 const expected=stripeLiveMode();if(expected===null||session.livemode!==expected)return false;
 const row=(await getPool().query("select i.provider_session_id,i.expected_livemode,i.requested_total_cents,i.tax_contract,o.session_id,o.school_slug,o.proof_sha256,o.revision,o.donation_cents,o.gift_cents from msf_checkout_intents i join school_orders o on o.order_id=i.order_id where i.order_id=$1",[orderId])).rows[0];
 if(!row||(row.tax_contract??null)!==(meta.taxContract??null)||!(row.provider_session_id===session.id&&row.session_id===session.id&&row.expected_livemode===session.livemode&&row.school_slug===meta.school&&row.proof_sha256===meta.proofSha256&&String(row.revision)===meta.revision&&String(row.donation_cents)===meta.donationCents&&String(row.gift_cents)===meta.giftCents&&row.requested_total_cents===session.amount_subtotal))return false;
 if(row.tax_contract===ORDINARY_TAX_CONTRACT){
   const tax=ordinaryTaxAmounts(session);
   if(!tax)return false;
   if(row.gift_cents>0&&tax.discountCents>0){
     // Existing product-scoped promotions may coexist with an optional gift.
     // Require additional actual line evidence to prove the gift was not discounted.
     // This is a normal read during future settlement; no local test contacts Stripe.
     try{
       const lines=await getStripe().checkout.sessions.listLineItems(session.id,{limit:10});
       if(!ordinaryDiscountedGiftMatches(tax,session.amount_total!,row.gift_cents,lines,schoolStripeProducts))return false;
     }catch{return false;}
   }
 }
 return true;
}