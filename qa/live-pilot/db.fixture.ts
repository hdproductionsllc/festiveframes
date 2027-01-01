import Stripe from "stripe";
import {test,expect,vi} from "vitest";
import {randomUUID,randomBytes,createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {getPool,ensureSchema} from "@/lib/school-designs/db";
import {portalPool} from "@/lib/dashboard/db";
import {currentLivePilot,redeemLivePilot,reservePilot,bindPilot,holdPilot,claimPilotReceipt,markPilotReceipt,pilotReport} from "@/lib/live-pilot/store";
import {reserveSchoolCheckout,bindSchoolCheckoutSession,matchesSchoolCheckoutSession} from "@/lib/school-designs/checkout-intent";
import {recordSchoolOrderPayment,holdSchoolOrder,claimSchoolOrder,markSchoolOrderSent,markSchoolOrderRefunded} from "@/lib/school-designs/orders";
import {linkCustomerOnPayment} from "@/lib/school-designs/people";
import {dashboard} from "@/lib/dashboard/service";
import {GET as report} from "@/app/api/portal/report/route";
import type {RevisionRecord} from "@/lib/school-designs/store";

const providerMock=vi.hoisted(()=>({session:null as null|Record<string,unknown>,lines:[] as Record<string,unknown>[],mail:[] as Record<string,unknown>[]}));
const signing=new Stripe("sk_test_SYNTHETIC_ONLY");
vi.mock("@/lib/stripe",()=>({getStripe:()=>({webhooks:signing.webhooks,checkout:{sessions:{retrieve:async()=>providerMock.session,listLineItems:async()=>({data:providerMock.lines,has_more:false})}}})}));
vi.mock("@/lib/school-designs/purchase-proof",()=>({validPurchaseProof:async()=>true})); // artifact bytes/hash remain real; browser separately validates real rendered proof.
vi.mock("resend",()=>({Resend:class{emails={send:async(msg:Record<string,unknown>)=>{providerMock.mail.push(msg);return {data:{id:"fixture"},error:null}}}}}));

const ctx=vi.hoisted(()=>({email:"operator@fixture.invalid",operator:undefined as string|undefined,session:"synthetic-session"}));
vi.mock("next/headers",()=>({cookies:async()=>({get:()=>({value:ctx.session})})}));
vi.mock("@/lib/dashboard/auth",async(orig)=>({...await orig<typeof import("@/lib/dashboard/auth")>(),actorFor:async()=>({email:ctx.email,operatorId:ctx.operator,customerId:null,booster:{}})}));
const hash=(v:string)=>createHash("sha256").update(v).digest("hex");const hashBuffer=(v:Buffer)=>createHash("sha256").update(v).digest("hex");
test("actual isolated Postgres one-use invite, order binding, receipt claim and no production or financial rows",async()=>{
 const url=new URL(process.env.DATABASE_URL??"");
 expect(url.origin).toBe("null"); // postgres URL never HTTP
 if(url.hostname!=="127.0.0.1"||url.port!=="55442"||url.username!=="msf_test"||!/^[/]msf_release_test_livepilot(?:_[a-z0-9]+)?$/.test(url.pathname)||
   process.env.MSF_LIVE_PILOT_DB_FIXTURE!=="new-empty-synthetic"||process.env.NODE_ENV==="production"||process.env.STRIPE_SECRET_KEY||process.env.RESEND_API_KEY)throw Error("Refuse non-synthetic pilot DB");
 const p=getPool();
 try{
  const initial=await p.query("select count(*)::int n from information_schema.tables where table_schema='public'");expect(initial.rows[0].n).toBe(0);
  await ensureSchema();
  for(const f of ["release_readonly_20261228.sql","release_checkout_candidate.sql","release_live_pilot_candidate.sql","release_internal_nonfundraising_candidate.sql","release_ordinary_tax_candidate.sql"])await p.query(readFileSync("migrations/"+f,"utf8").replace(/^\uFEFF/,""));
  const op=randomUUID(),invite=randomUUID(),school="msf-internal-test",token=randomBytes(32).toString("base64url"),placement="bill-live-pilot-abcd";
  ctx.operator=op;process.env.MSF_INTERNAL_PILOT_RECIPIENT=ctx.email;
  await p.query("INSERT INTO msf_portal_members(id,email,role,school_slug) VALUES($1,$2,'operator',NULL)",[op,ctx.email]);
  await p.query("INSERT INTO msf_live_pilot_invites(id,token_digest,operator_id,email,school_slug,placement,scope,authorization_evidence_ref,stripe_account_id,stripe_customer_id,stripe_coupon_id,stripe_promotion_id,expires_at) VALUES($1,$2,$3,$4,$5,$6,'internal_nonfundraising','SYNTHETIC only','acct_fixture','cus_fixture','coupon_fixture','promo_fixture',now()+interval '45 minutes')",[invite,hash(token),op,ctx.email,school,placement]);
  expect(await currentLivePilot()).toBeNull();
  expect(await redeemLivePilot(token,"bill-live-pilot-wrong")).toBe(false);
  ctx.email="other@fixture.invalid";expect(await redeemLivePilot(token,placement)).toBe(false);ctx.email="operator@fixture.invalid";
  const red=await Promise.all([redeemLivePilot(token,placement),redeemLivePilot(token,placement)]);expect(red.sort()).toEqual([false,true]);
  const i=await currentLivePilot();expect(i?.id).toBe(invite);
  ctx.session="other-session";expect(await currentLivePilot()).toBeNull();ctx.session="synthetic-session";
  const bytes=Buffer.from("iVBORw0KGgo=","base64"),proofSha=hashBuffer(bytes);await p.query("INSERT INTO school_artifacts(sha256,mime,bytes) VALUES($1,'image/png',$2)",[proofSha,bytes]);
  const createRev=async()=>{const design=randomUUID(),proof={sha256:proofSha};
   await p.query("INSERT INTO school_designs(id,token_hash,school_slug) VALUES($1,$2,$3)",[design,hash(randomUUID()),school]);
   await p.query("INSERT INTO school_design_revisions(design_id,n,design,proof,panels,artifact_shas,variant,created_by,approved_at,approval_wording_version,parts) VALUES($1,1,'{}',$2,'[]','{}','flush','fixture',now(),'live-pilot-test-only-2026-12-30',$3)",[design,JSON.stringify(proof),JSON.stringify({designName:"Internal test",plateState:"MO",tileSizeInches:1,qr:{enabled:false,url:""},rows:[],totalTiles:0,totalCells:0,bars:[]})]);
   await p.query("INSERT INTO msf_live_pilot_designs(design_id,revision,invite_id) VALUES($1,1,$2)",[design,invite]);
   return {designId:design,n:1,school,proof,approval:{at:Date.now(),wordingVersion:"live-pilot-test-only-2026-12-30"}} as unknown as RevisionRecord;
  };
  const r=await createRev();const [one,two]=await Promise.all([reservePilot(i!,r),reservePilot(i!,r)]);expect(one.id).toBe(two.id);
  await expect(reservePilot(i!,await createRev())).rejects.toThrow(/already used/);
  // This literal is synthetic only, used for the mode parser in the local DB fixture.
  process.env.STRIPE_SECRET_KEY="sk_live_FIXTURE_ONLY";
  const reserve={rev:r,donationCents:0,giftCents:0,priceCents:2495,shippingCents:500,anonId:null,placement,pilot:{orderId:one.id,inviteId:invite}};
  await expect(reserveSchoolCheckout({...reserve,pilot:undefined})).rejects.toThrow(/authorization/);
  await expect(reserveSchoolCheckout({...reserve,donationCents:500})).rejects.toThrow(/authorization/);
  const [normal,normalRetry]=await Promise.all([reserveSchoolCheckout(reserve),reserveSchoolCheckout(reserve)]);expect(normal.orderId).toBe(normalRetry.orderId);
  expect((await p.query("SELECT campaign_id,agreement_id,internal_pilot_id FROM msf_checkout_intents WHERE order_id=$1",[normal.orderId])).rows[0]).toEqual({campaign_id:null,agreement_id:null,internal_pilot_id:one.id});
  for(const table of ["msf_school_agreements","msf_purchase_campaigns","msf_order_agreement"])expect((await p.query("SELECT count(*)::int n FROM "+table)).rows[0].n).toBe(0);
  await expect(p.query("UPDATE msf_order_items SET donation_cents=500 WHERE order_id=$1",[normal.orderId])).rejects.toThrow(/immutable|Internal order items/);
  await expect(p.query("INSERT INTO msf_order_items(id,order_id,sku,quantity,donation_cents,gift_cents) VALUES($1,$2,'school-frame',1,500,0)",[randomUUID(),normal.orderId])).rejects.toThrow(/Internal order items/);
  await expect(p.query("UPDATE msf_checkout_intents SET internal_pilot_id=NULL WHERE order_id=$1",[normal.orderId])).rejects.toThrow();
  await bindSchoolCheckoutSession(normal.orderId,{id:"cs_live_FIXTURE",url:"https://checkout.stripe.com/c/pay/cs_live_FIXTURE",livemode:true});
  expect(await matchesSchoolCheckoutSession({id:"cs_live_FIXTURE",livemode:true,amount_subtotal:2995,metadata:{kind:"school-frame",orderId:normal.orderId,school,proofSha256:r.proof.sha256,revision:"1",donationCents:"0",giftCents:"0"}})).toBe(true);
  delete process.env.STRIPE_SECRET_KEY;
  await bindPilot(one,"cs_live_FIXTURE","https://checkout.stripe.com/c/pay/cs_live_FIXTURE");
  await recordSchoolOrderPayment(normal.orderId,{sessionId:"cs_live_FIXTURE",paymentStatus:"no_payment_required",amountCents:0}); // normal helper must be inert
  await holdSchoolOrder(normal.orderId,"generic production hold must be inert");
  expect((await p.query("SELECT status FROM school_orders WHERE order_id=$1",[normal.orderId])).rows[0].status).toBe("awaiting_payment");
  await expect(bindPilot(one,"cs_live_OTHER","https://checkout.stripe.com/c/pay/cs_live_OTHER")).rejects.toThrow(/conflict/);
  // Fault injected only into this newly created local fixture. Failure of the
  // second write must roll back the first, proving a single atomic transaction.
  await p.query("CREATE FUNCTION fixture_reject_pilot_hold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='zero_held' THEN RAISE EXCEPTION 'SYNTHETIC hold failure'; END IF; RETURN NEW; END $$");
  await p.query("CREATE TRIGGER fixture_reject_pilot_hold BEFORE UPDATE ON msf_live_pilot_orders FOR EACH ROW EXECUTE FUNCTION fixture_reject_pilot_hold()");
  await expect(holdPilot(one.id,0,true)).rejects.toThrow(/SYNTHETIC hold failure/);
  expect((await p.query("SELECT status,payment_status,amount_cents FROM school_orders WHERE order_id=$1",[normal.orderId])).rows[0]).toEqual({status:"awaiting_payment",payment_status:null,amount_cents:null});
  expect((await p.query("SELECT status FROM msf_live_pilot_orders WHERE id=$1",[one.id])).rows[0].status).toBe("checkout_bound");
  await p.query("DROP TRIGGER fixture_reject_pilot_hold ON msf_live_pilot_orders; DROP FUNCTION fixture_reject_pilot_hold()");
  // Actual webhook route, SDK-local signature, synthetic provider response, real stored ordinary record and receipt renderer, intercepted mail.
  process.env.STRIPE_SECRET_KEY="sk_live_FIXTURE_ONLY";process.env.STRIPE_WEBHOOK_SECRET="whsec_FIXTURE_ONLY";process.env.RESEND_API_KEY="re_FIXTURE_ONLY";process.env.MSF_EMAIL_FROM="test@myschoolframe.com";process.env.MSF_ORDER_EMAIL="school-contact@fixture.invalid";
  providerMock.session={id:"cs_live_FIXTURE",livemode:true,status:"complete",payment_status:"no_payment_required",amount_total:0,amount_subtotal:2995,currency:"usd",payment_intent:null,total_details:{amount_discount:2995,amount_tax:0,amount_shipping:0},customer:"cus_fixture",customer_details:{email:ctx.email,name:"Synthetic Buyer"},discounts:[{promotion_code:"promo_fixture"}],automatic_tax:{enabled:true,status:"complete"},collected_information:{shipping_details:{name:"Synthetic Buyer",address:{country:"US",postal_code:"63119"}}},metadata:{kind:"school-frame",orderId:normal.orderId,pilotOrderId:one.id,inviteId:invite,school,placement,scope:"internal_nonfundraising",donationCents:"0",giftCents:"0",proofSha256:r.proof.sha256,revision:"1",testOnly:"HOLD_NO_PRINT"}};
  providerMock.lines=[{price:{product:"msf_frame"},quantity:1,currency:"usd",amount_subtotal:2495,amount_discount:2495,amount_tax:0,amount_total:0},{price:{product:"msf_shipping"},quantity:1,currency:"usd",amount_subtotal:500,amount_discount:500,amount_tax:0,amount_total:0}];
  const {POST}=await import("@/app/api/stripe/webhook/route");const payload=JSON.stringify({id:"evt_FIXTURE_INTERNAL",livemode:true,type:"checkout.session.completed",created:Math.floor(Date.now()/1000),data:{object:providerMock.session}});
  const call=(secret:string)=>POST(new Request("http://127.0.0.1:8843/api/stripe/webhook",{method:"POST",headers:{"stripe-signature":signing.webhooks.generateTestHeaderString({payload,secret})},body:payload}));
  expect((await call("whsec_WRONG_FIXTURE")).status).toBe(400);expect(providerMock.mail).toHaveLength(0);
  expect((await call(process.env.STRIPE_WEBHOOK_SECRET)).status).toBe(200);expect(providerMock.mail).toHaveLength(1);expect(providerMock.mail[0].to).toBe(ctx.email);expect(providerMock.mail[0].bcc).toBeUndefined();expect(providerMock.mail[0].cc).toBeUndefined();expect(JSON.stringify(providerMock.mail)).not.toContain("school-contact@fixture.invalid");expect(JSON.stringify(providerMock.mail)).not.toMatch(/marquette/i);expect(JSON.stringify(providerMock.mail)).toContain(normal.orderId);
  expect((await call(process.env.STRIPE_WEBHOOK_SECRET)).status).toBe(200);expect(providerMock.mail).toHaveLength(1);expect(await claimPilotReceipt(one.id)).toBe("already");
  delete process.env.STRIPE_SECRET_KEY;delete process.env.STRIPE_WEBHOOK_SECRET;delete process.env.RESEND_API_KEY;
  expect((await pilotReport({operator:op,email:ctx.email},one.id))?.order.status).toBe("zero_held");
  expect(await pilotReport({operator:randomUUID(),email:ctx.email},one.id)).toBeNull();
  expect((await p.query("SELECT count(*)::int n FROM school_orders WHERE payment_status='no_payment_required' AND status='held' AND amount_cents=0")).rows[0].n).toBe(1);
  // Direct writes cannot acquire paid, production, customer, refund or finance state.
  for(const q of ["UPDATE school_orders SET status='paid' WHERE order_id=$1","UPDATE school_orders SET status='sent',sent_at=now() WHERE order_id=$1","UPDATE school_orders SET controlled_test=false WHERE order_id=$1","UPDATE school_orders SET claim_until=now(),attempts=1 WHERE order_id=$1","UPDATE school_orders SET refunded_at=now() WHERE order_id=$1","UPDATE school_orders SET amount_cents=1 WHERE order_id=$1","DELETE FROM school_orders WHERE order_id=$1","INSERT INTO msf_credit_events(order_id,delta_cents,source) VALUES($1,500,'SYNTHETIC')","INSERT INTO msf_payment_facts(id,order_id,event_key,kind,amount_cents,occurred_at) VALUES(gen_random_uuid(),$1,'evt_SYNTHETIC','full_refund',1,now())","INSERT INTO events(kind,order_id) VALUES('paid',$1)"])await expect(p.query(q,[normal.orderId])).rejects.toThrow();
  await expect(p.query("UPDATE msf_live_pilot_orders SET ordinary_order_id=NULL WHERE id=$1",[one.id])).rejects.toThrow(/permanent/);
  await expect(p.query("INSERT INTO msf_shipments(id,order_id,carrier,tracking_number,recorded_by) VALUES($1,$2,'fixture','TEST1234',$3)",[randomUUID(),normal.orderId,op])).rejects.toThrow(/Controlled test/);
  await expect(p.query("INSERT INTO msf_delivery_facts(id,order_id,kind,carrier,tracking_number,evidence_ref,occurred_at,actor_id,event_key) VALUES($1,$2,'delivered','fixture','TEST1234','SYNTHETIC',now(),$3,'fixture-delivery')",[randomUUID(),normal.orderId,op])).rejects.toThrow(/Controlled test/);
  expect(await claimSchoolOrder(normal.orderId)).toBe("held");
  await markSchoolOrderSent(normal.orderId);expect(await markSchoolOrderRefunded(normal.orderId)).toBe(false);
  expect(await linkCustomerOnPayment({email:"fixture-buyer@example.invalid",orderId:normal.orderId,studentId:null,optIn:true})).toBeNull();
  expect((await p.query("SELECT count(*)::int n FROM customers")).rows[0].n).toBe(0);
  const d=await dashboard({operatorId:op,email:ctx.email,customerId:null,booster:{}} as Parameters<typeof dashboard>[0]);expect(d.schools[0].pilotOrders[0].order_id).toBe(normal.orderId);expect(d.schools[0].earnedCents).toBe(0);expect(d.schools[0].orders).toHaveLength(0);
  const csv=await report(new Request("http://localhost/api/portal/report?school=msf-internal-test"));expect(csv.status).toBe(200);const csvText=await csv.text();expect(csvText).toContain(normal.orderId);expect(csvText).toContain(placement);expect(csvText).toContain("CONTROLLED TEST ORDERS - NOT INCLUDED IN FINANCIAL TOTALS");expect(csvText).toContain("NO PRINT / NO SHIP");
  for(const table of ["msf_credit_events","msf_payout_batches","msf_school_agreements","msf_purchase_campaigns","msf_order_agreement","msf_shipments","msf_delivery_facts","events"])expect((await p.query("SELECT count(*)::int n FROM "+table)).rows[0].n).toBe(0);
  expect((await p.query("SELECT count(*)::int n FROM msf_live_pilot_orders")).rows[0].n).toBe(1);
  // Normal nonpilot lifecycle still functions in same schema, local data only.
  const normalDesign=randomUUID(),normalOrder=randomUUID();
  await p.query("INSERT INTO school_designs(id,token_hash,school_slug) VALUES($1,$2,$3)",[normalDesign,hash(randomUUID()),"eureka-wildcats"]);
  await p.query("INSERT INTO school_design_revisions(design_id,n,design,proof,panels,artifact_shas,variant,created_by) VALUES($1,1,'{}',$2,'[]','{}','flush','fixture')",[normalDesign,JSON.stringify({sha256:"c".repeat(64)})]);
  await p.query("INSERT INTO school_orders(order_id,design_id,revision,proof_sha256,school_slug,status) VALUES($1,$2,1,$3,$4,'awaiting_payment')",[normalOrder,normalDesign,"c".repeat(64),"eureka-wildcats"]);
  await recordSchoolOrderPayment(normalOrder,{sessionId:"cs_live_SYNTHETIC_NORMAL",paymentStatus:"paid",amountCents:2995});
  expect(await claimSchoolOrder(normalOrder)).toBe("claimed");
  await markSchoolOrderSent(normalOrder);expect(await markSchoolOrderRefunded(normalOrder)).toBe(true);
  const n=(await p.query("SELECT controlled_test,status,payment_status,amount_cents,sent_at,refunded_at FROM school_orders WHERE order_id=$1",[normalOrder])).rows[0];expect(n).toMatchObject({controlled_test:false,status:"sent",payment_status:"paid",amount_cents:2995});expect(n.sent_at).not.toBeNull();expect(n.refunded_at).not.toBeNull();
 }finally{await p.end();await portalPool().end();}
});
