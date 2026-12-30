process.env.MSF_INTERNAL_PILOT_RECIPIENT="operator@fixture.invalid";
import {describe,it,expect,vi} from "vitest";
import type Stripe from "stripe";
import {expiry,pilotSessionParams,matchesPilotZero,verifyPilotProvider,validInviteToken,validPlacement,PILOT_KIND,type PilotInvite,type PilotOrder} from "@/lib/live-pilot/policy";
const i:PilotInvite={id:"00000000-0000-4000-8000-000000000001",email:"operator@fixture.invalid",school_slug:"msf-internal-test",scope:"internal_nonfundraising",placement:"bill-live-pilot-aaaa",expires_at:new Date(Date.now()+45*60_000),stripe_account_id:"acct_fixture",stripe_customer_id:"cus_fixture",stripe_coupon_id:"coupon_fixture",stripe_promotion_id:"promo_fixture",authorization_evidence_ref:"SYNTHETIC"};
const o:PilotOrder={id:"00000000-0000-4000-8000-000000000002",invite_id:i.id,ordinary_order_id:"00000000-0000-4000-8000-000000000004",design_id:"00000000-0000-4000-8000-000000000003",revision:1,proof_sha256:"a".repeat(64),session_id:"cs_live_FIXTURE",session_url:"https://checkout.stripe.com/c/pay/cs_live_FIXTURE",status:"checkout_bound",receipt_state:"pending",created_at:new Date()};
function provider(){
 const account={id:i.stripe_account_id};const products={retrieve:vi.fn(async(id:string)=>({id,livemode:true,active:true}))};
 const coupon={id:i.stripe_coupon_id,livemode:true,valid:true,percent_off:100,duration:"once",max_redemptions:1,times_redeemed:0,applies_to:{products:["msf_frame","msf_shipping"]}};
 const promo={id:i.stripe_promotion_id,livemode:true,active:true,max_redemptions:1,times_redeemed:0,promotion:{coupon:coupon.id},customer:i.stripe_customer_id};
 const customer={id:i.stripe_customer_id,livemode:true,email:i.email,metadata:{msf_live_pilot_invite:i.id},invoice_settings:{default_payment_method:null},default_source:null};
 const cards={data:[] as unknown[]};const stripe={accounts:{retrieve:vi.fn(async()=>account)},products,coupons:{retrieve:vi.fn(async()=>coupon)},promotionCodes:{retrieve:vi.fn(async()=>promo)},customers:{retrieve:vi.fn(async()=>customer)},paymentMethods:{list:vi.fn(async()=>cards)}};
 return {stripe:stripe as unknown as Stripe,account,products,coupon,promo,customer,cards};
}
function session(){
 const s={id:o.session_id,livemode:true,status:"complete",payment_status:"no_payment_required",amount_total:0,amount_subtotal:2995,currency:"usd",
  total_details:{amount_discount:2995,amount_tax:0,amount_shipping:0},payment_intent:null,customer:i.stripe_customer_id,customer_details:{email:i.email},discounts:[{promotion_code:i.stripe_promotion_id}],automatic_tax:{enabled:true,status:"complete"},collected_information:{shipping_details:{address:{country:"US"}}},metadata:{kind:"school-frame",orderId:o.ordinary_order_id,pilotOrderId:o.id,donationCents:"0",giftCents:"0",scope:"internal_nonfundraising",inviteId:i.id,school:i.school_slug,placement:i.placement,proofSha256:o.proof_sha256,revision:"1",testOnly:"HOLD_NO_PRINT"}};
 const lines=[{price:{product:"msf_frame"},quantity:1,currency:"usd",amount_subtotal:2495,amount_discount:2495,amount_total:0,amount_tax:0},{price:{product:"msf_shipping"},quantity:1,currency:"usd",amount_subtotal:500,amount_discount:500,amount_total:0,amount_tax:0}];
 return {s,lines,check:()=>matchesPilotZero(i,o,s as unknown as Stripe.Checkout.Session,lines as unknown as Stripe.LineItem[])};
}
describe("closed, one-use live pilot provider contract (all mocks, no provider)",()=>{
 it("validates high entropy invite and exact placement only",()=>{expect(validInviteToken("a".repeat(43))).toBe(true);expect(validInviteToken("short")).toBe(false);expect(validPlacement(i.placement)).toBe(true);expect(validPlacement("newsletter")).toBe(false);});
 it("requires expiry window 32�60 minutes",()=>{expect(expiry(i)).toBeGreaterThan(Date.now()/1000);expect(()=>expiry({...i,expires_at:new Date(Date.now()+31*60_000)})).toThrow();expect(()=>expiry({...i,expires_at:new Date(Date.now()+61*60_000)})).toThrow();});
 it("preapplies exact restricted code, no card collection or alternative coupon",()=>{const params=pilotSessionParams(i,o,"https://www.myschoolframe.com",o.ordinary_order_id!);expect(params.discounts).toEqual([{promotion_code:i.stripe_promotion_id}]);expect(params.allow_promotion_codes).toBeUndefined();expect(params.customer).toBe(i.stripe_customer_id);expect(params.payment_method_collection).toBe("if_required");expect(params.line_items?.length).toBe(2);expect(params.metadata?.testOnly).toBe("HOLD_NO_PRINT");expect(params.success_url).toContain("/school/thanks");expect(()=>pilotSessionParams(i,o,"https://other.invalid")).toThrow();});
 it("accepts exact provider account and dedicated customer only",async()=>{const p=provider();expect(await verifyPilotProvider(p.stripe,i)).toBe(true);});
 it("rejects wrong account",async()=>{const p=provider();p.account.id="acct_other";await expect(verifyPilotProvider(p.stripe,i)).rejects.toThrow();});
 it("rejects broad coupon",async()=>{const p=provider();p.coupon.applies_to.products=[];await expect(verifyPilotProvider(p.stripe,i)).rejects.toThrow();});
 it("rejects already used coupon",async()=>{const p=provider();p.coupon.times_redeemed=1;await expect(verifyPilotProvider(p.stripe,i)).rejects.toThrow();});
 it("rejects unbound promotion",async()=>{const p=provider();p.promo.customer="cus_wrong";await expect(verifyPilotProvider(p.stripe,i)).rejects.toThrow();});
 it("rejects reused customer or saved cards",async()=>{const p=provider();p.customer.metadata.msf_live_pilot_invite="wrong";await expect(verifyPilotProvider(p.stripe,i)).rejects.toThrow();const p2=provider();p2.cards.data.push({});await expect(verifyPilotProvider(p2.stripe,i)).rejects.toThrow();});
 it("only accepts exact live zero-dollar session and two fully discounted lines",()=>expect(session().check()).toBe(true));
 it("rejects positive amount, test mode, wrong promo, wrong customer email and proof",()=>{for(const [key,value] of Object.entries({amount_total:1,livemode:false,payment_intent:"pi_wrong",payment_status:"paid",customer:"cus_wrong",discounts:[{promotion_code:"promo_wrong"}],customer_details:{email:"other@fixture.invalid"}})){const f=session();Object.assign(f.s,{[key]:value});expect(f.check()).toBe(false);}const f=session();f.s.metadata.proofSha256="b".repeat(64);expect(f.check()).toBe(false);});
 it("rejects foreign line/product or partial discount",()=>{const f=session();f.lines[0].price.product="foreign";expect(f.check()).toBe(false);const g=session();g.lines[0].amount_discount=2494;expect(g.check()).toBe(false);});
});

it("rejects tax and shipping surcharges even if total still zero",()=>{const a=session();a.s.total_details.amount_tax=1;expect(a.check()).toBe(false);const b=session();b.s.total_details.amount_shipping=1;expect(b.check()).toBe(false);const c=session();c.lines[1].amount_tax=1;expect(c.check()).toBe(false);});
it("refuses school or unconfigured/wrong receipt recipient",()=>{expect(()=>pilotSessionParams({...i,school_slug:"marquette-mustangs"},o,"https://www.myschoolframe.com",o.ordinary_order_id!)).toThrow();expect(()=>pilotSessionParams({...i,email:"other@fixture.invalid"},o,"https://www.myschoolframe.com",o.ordinary_order_id!)).toThrow();const f=session();f.s.metadata.scope="school";expect(f.check()).toBe(false);});
