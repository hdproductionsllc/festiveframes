// Server-side policy only. Private candidate; never creates provider resources.
import type Stripe from "stripe";
import { schoolStripeProducts } from "@/config/offers";
export const PILOT_KIND="school-frame-live-pilot";
import {INTERNAL_PILOT_SLUG} from "@/data/internal-pilot-kit";
export const PILOT_SCHOOL=INTERNAL_PILOT_SLUG;
export const INTERNAL_SCOPE="internal_nonfundraising";
export function intendedPilotEmail(env:NodeJS.ProcessEnv=process.env):string|null{
 const email=env.MSF_INTERNAL_PILOT_RECIPIENT;
 return email&&email===email.toLowerCase()&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)?email:null;
}
export function internalInvite(i:Pick<PilotInvite,"scope"|"school_slug"|"email">):boolean {
 return i.scope===INTERNAL_SCOPE&&i.school_slug===PILOT_SCHOOL&&i.email===intendedPilotEmail();
}
export const PILOT_TOTAL=2995;
export const PILOT_FRAME=2495;
export const PILOT_SHIPPING=500;
export const validPlacement=(s:unknown):s is string=>typeof s==="string"&&/^bill-live-pilot-[a-z0-9]{4,20}$/.test(s);
export const validInviteToken=(s:unknown):s is string=>typeof s==="string"&&/^[A-Za-z0-9_-]{43}$/.test(s);
export const enabled=(env:NodeJS.ProcessEnv=process.env)=>env.MSF_LIVE_PILOT_ENABLED==="true";
export type PilotInvite={id:string;email:string;school_slug:string;scope:string;placement:string;expires_at:Date;stripe_account_id:string;stripe_customer_id:string;stripe_coupon_id:string;stripe_promotion_id:string;authorization_evidence_ref:string;revoked_at?:Date|null;};
export type PilotOrder={id:string;invite_id:string;design_id:string;revision:number;proof_sha256:string;session_id:string|null;session_url:string|null;status:string;receipt_state:string;ordinary_order_id?:string|null;created_at:Date;stripe_amount_cents?:number|null;};
const id=(x:string|{id:string}|null|undefined)=>typeof x==="string"?x:x?.id;
const fail=():never=>{throw Error("Live pilot provider or proof validation failed");};
export function expiry(i:PilotInvite,now=Date.now()){
 const e=new Date(i.expires_at).getTime();
 if(!Number.isFinite(e)||e-now<32*60_000||e-now>60*60_000)fail();
 return Math.floor(e/1000);
}
export async function verifyPilotProvider(stripe:Stripe,i:PilotInvite){
 if(!internalInvite(i))fail();
 expiry(i);
 const [account,frame,shipping,coupon,promo,customer,cards]=await Promise.all([
  stripe.accounts.retrieve(null),stripe.products.retrieve(schoolStripeProducts.frame),stripe.products.retrieve(schoolStripeProducts.shipping),
  stripe.coupons.retrieve(i.stripe_coupon_id,{expand:["applies_to"]}),stripe.promotionCodes.retrieve(i.stripe_promotion_id),
  stripe.customers.retrieve(i.stripe_customer_id),stripe.paymentMethods.list({customer:i.stripe_customer_id,type:"card",limit:1})
 ]);
 const products=coupon.applies_to?.products??[];
 if(account.id!==i.stripe_account_id||frame.id!==schoolStripeProducts.frame||shipping.id!==schoolStripeProducts.shipping||
   frame.livemode!==true||shipping.livemode!==true||!frame.active||!shipping.active)fail();
 if(coupon.id!==i.stripe_coupon_id||coupon.livemode!==true||!coupon.valid||coupon.percent_off!==100||coupon.duration!=="once"||
   coupon.max_redemptions!==1||coupon.times_redeemed!==0||products.length!==2||!products.includes(frame.id)||!products.includes(shipping.id))fail();
 if(promo.id!==i.stripe_promotion_id||promo.livemode!==true||!promo.active||promo.times_redeemed!==0||promo.max_redemptions!==1||
   id(promo.promotion.coupon)!==coupon.id||id(promo.customer)!==i.stripe_customer_id)fail();
 // A dedicated, explicitly provisioned customer only. No existing saved card.
 if("deleted" in customer&&customer.deleted)fail();
 const c=customer as Stripe.Customer;
 if(c.id!==i.stripe_customer_id||c.livemode!==true||c.email?.toLowerCase()!==i.email||
   c.metadata?.msf_live_pilot_invite!==i.id||c.invoice_settings?.default_payment_method||c.default_source||cards.data.length)fail();
 return true;
}
export function pilotSessionParams(i:PilotInvite,o:PilotOrder,origin:string,ordinaryOrderId?:string):Stripe.Checkout.SessionCreateParams {
 if(origin!=="https://www.myschoolframe.com"||!internalInvite(i)||!ordinaryOrderId)fail();
 return {mode:"payment",customer:i.stripe_customer_id,payment_method_collection:"if_required",automatic_tax:{enabled:true},customer_update:{shipping:"auto"},
  // No arbitrary customer code or payment fallback: discount the two fixed products
  // at creation with the unique, pre-verified, customer-restricted promotion.
  discounts:[{promotion_code:i.stripe_promotion_id}],
  line_items:[{quantity:1,price_data:{currency:"usd",unit_amount:PILOT_FRAME,product:schoolStripeProducts.frame}},
   {quantity:1,price_data:{currency:"usd",unit_amount:PILOT_SHIPPING,product:schoolStripeProducts.shipping}}],
  expires_at:expiry(i),shipping_address_collection:{allowed_countries:["US"]},success_url:ordinaryOrderId?origin+"/school/thanks?session_id={CHECKOUT_SESSION_ID}&order="+ordinaryOrderId:origin+"/school/live-pilot/thanks?order="+o.id,
  cancel_url:origin+"/s/"+PILOT_SCHOOL,metadata:{kind:ordinaryOrderId?"school-frame":PILOT_KIND,orderId:ordinaryOrderId??o.id,...(ordinaryOrderId?{pilotOrderId:o.id,donationCents:"0",giftCents:"0",scope:INTERNAL_SCOPE}:{}),inviteId:i.id,school:PILOT_SCHOOL,
   proofSha256:o.proof_sha256,revision:String(o.revision),placement:i.placement,testOnly:"HOLD_NO_PRINT"}};
}
export function hasPilotZeroTotals(s:Stripe.Checkout.Session):boolean {
 return s.amount_total===0&&s.amount_subtotal===PILOT_TOTAL&&s.currency==="usd"&&
  s.total_details?.amount_discount===PILOT_TOTAL&&s.total_details?.amount_tax===0&&
  s.total_details?.amount_shipping===0&&!s.shipping_cost;
}
export function matchesPilotZero(i:PilotInvite,o:PilotOrder,s:Stripe.Checkout.Session,lines:Stripe.LineItem[]):boolean {
 const m=s.metadata??{},p=s.discounts??[];
 if(!internalInvite(i)||!o.ordinary_order_id||m.scope!==INTERNAL_SCOPE||m.donationCents!=="0"||m.giftCents!=="0"||s.id!==o.session_id||s.livemode!==true||s.status!=="complete"||s.payment_status!=="no_payment_required"||
    !hasPilotZeroTotals(s)||
    s.payment_intent!==null||id(s.customer)!==i.stripe_customer_id||s.customer_details?.email?.toLowerCase()!==i.email||
    (o.ordinary_order_id&&(s.automatic_tax?.enabled!==true||s.automatic_tax.status!=="complete"||!s.collected_information?.shipping_details?.address))||
    p.length!==1||id(p[0].promotion_code)!==i.stripe_promotion_id||
    m.kind!==(o.ordinary_order_id?"school-frame":PILOT_KIND)||m.orderId!==(o.ordinary_order_id??o.id)||(o.ordinary_order_id&&m.pilotOrderId!==o.id)||m.inviteId!==i.id||m.school!==i.school_slug||m.placement!==i.placement||
    m.proofSha256!==o.proof_sha256||m.revision!==String(o.revision)||m.testOnly!=="HOLD_NO_PRINT"||lines.length!==2)return false;
 return [[schoolStripeProducts.frame,PILOT_FRAME],[schoolStripeProducts.shipping,PILOT_SHIPPING]].every(([product,amount])=>
   lines.some(l=>id(l.price?.product)===product&&l.quantity===1&&l.currency==="usd"&&l.amount_subtotal===amount&&l.amount_discount===amount&&l.amount_tax===0&&l.amount_total===0));
}
