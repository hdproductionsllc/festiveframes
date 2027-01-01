import { beforeAll, afterAll, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { ensureSchema, getPool } from "@/lib/school-designs/db";
import { portalPool } from "@/lib/dashboard/db";
import { actorFor, requestToken, exchange, signOut } from "@/lib/dashboard/auth";
import { recordProcessorFact } from "@/lib/dashboard/processor";
import { dashboard, action } from "@/lib/dashboard/service";
import type { Actor } from "@/lib/dashboard/auth";
import { schoolTotals, paidSchoolTotals, listSchoolOrders, provisionalSchoolCreditCents } from "@/lib/school-designs/orders";
import { createCanvas } from "@napi-rs/canvas";
import Stripe from "stripe";
import { saveSchoolDesign,approveRevision,getRevisionByToken } from "@/lib/school-designs/store";
import { matchesSchoolCheckoutSession } from "@/lib/school-designs/checkout-intent";
import { validPurchaseProof } from "@/lib/school-designs/purchase-proof";
import { canonicalSchoolManifest } from "@/lib/school-designs/canonical-manifest";
import { SCHOOL_VARIANTS } from "@/data/school-variants";
import { schoolOffer } from "@/config/offers";
import { season } from "@/config/season";
const reportState=vi.hoisted(()=>({cookie:""}));
vi.mock("next/headers",()=>({cookies:async()=>({get:()=>reportState.cookie?{value:reportState.cookie}:undefined})}));
const mailSink=vi.hoisted(()=>({keys:new Set<string>(),sent:0}));
vi.mock("resend",()=>({Resend:class {emails={send:async(_msg:unknown,opts?:{idempotencyKey?:string})=>{const key=opts?.idempotencyKey;if(!key||!mailSink.keys.has(key)){mailSink.sent++;if(key)mailSink.keys.add(key);}return {data:{id:"fixture-mail"},error:null};}}}}));
const signingSDK=new Stripe("sk_test_release_signing_fixture");
const provider=vi.hoisted(()=>({calls:[] as Array<{args:Record<string,unknown>;key:string;session:Record<string,unknown>}>,sessions:new Map<string,Record<string,unknown>>(),lines:new Map<string,Stripe.LineItem[]>()}));
vi.mock("@/lib/school-checkout-access",()=>({schoolCheckoutAccess:async()=>"open"}));
vi.mock("@/lib/stripe",()=>({getStripe:()=>({webhooks:signingSDK.webhooks,checkout:{sessions:{listLineItems:async(id:string)=>({has_more:false,data:provider.lines.get(id)??[]}),retrieve:async(id:string)=>[...provider.sessions.values()].find(s=>s.id===id),list:async({payment_intent}:{payment_intent:string})=>({data:[...provider.sessions.values()].filter(s=>s.payment_intent===payment_intent)}),create:async(args:Record<string,unknown>,options?:{idempotencyKey?:string})=>{
 const key=options?.idempotencyKey;if(!key)throw Error("Missing processor idempotency key");
 let session=provider.sessions.get(key);
 if(!session){
 const gift=Number((args.metadata as Record<string,string>).giftCents??0),base=schoolOffer.schoolPrice+season.flatShippingCents;
 const id="cs_fixture_"+key,tax=gift>0?0:237,discount=gift>0?base:0;
 session={id,url:"https://checkout.fixture.invalid/"+encodeURIComponent(key),livemode:false,metadata:args.metadata,amount_subtotal:base+gift,amount_total:base+gift-discount+tax,currency:"usd",mode:"payment",status:"complete",automatic_tax:{enabled:true,status:"complete"},collected_information:{shipping_details:{address:{country:"US",state:"MO",postal_code:"63144"}}},shipping_cost:null,payment_status:"paid",payment_intent:"pi_"+key,customer_details:{email:"adult-qa@fixture.invalid",name:"Synthetic Adult"},total_details:{amount_discount:discount,amount_shipping:0,amount_tax:tax}};provider.sessions.set(key,session);
 if(gift>0){const line=(product:string,subtotal:number,discount:number)=>({price:{product,tax_behavior:"exclusive"},quantity:1,currency:"usd",amount_subtotal:subtotal,amount_discount:discount,amount_tax:0,amount_total:subtotal-discount}) as Stripe.LineItem;
 provider.lines.set(id,[line("msf_frame",schoolOffer.schoolPrice,schoolOffer.schoolPrice),line("msf_shipping",season.flatShippingCents,season.flatShippingCents),line("gift_fixture_product",gift,0)]);}
 }
 provider.calls.push({args,key,session});return session;
}}}})}));

// No production DB, no skip. Runner requires a dedicated and entirely empty local database.
const raw = process.env.DATABASE_URL || "";
const dbURL = new URL(raw);
if (!["127.0.0.1", "localhost"].includes(dbURL.hostname) ||
    !["55438", "55439", "5432"].includes(dbURL.port) ||
    !/^\/msf_release_test(?:_[a-z0-9]+)?$/.test(dbURL.pathname) ||
    dbURL.username !== "msf_test" || process.env.MSF_RELEASE_CONTRACT !== "fixture-only" ||
    process.env.NODE_ENV === "production") throw Error("Refusing non-isolated database");

const mk = randomUUID;
const schoolA = "marquette-mustangs", schoolB = "ladue-rams";
const buyerA = mk(), buyerB = mk(), orderA = mk(), orderB = mk();
const fixtureEmails = ["one", "two", "north", "south", "buyer", "other"].map(v => v + "@fixture.invalid");
async function login(email: string) {
  const t = await requestToken(email);
  if (!t) throw Error("Fixture login token absent");
  const session = await exchange(t.token);
  if (!session) throw Error("Fixture session absent");
  const actor = await actorFor(session);
  if (!actor) throw Error("Fixture actor absent");
  return { actor, session, token: t.token };
}
async function seedOrder(orderId: string, slug: string, customer: string) {
  const p = portalPool(), design = mk();
  await p.query("INSERT INTO school_designs (id,token_hash,school_slug) VALUES($1,$2,$3)", [design, mk(), slug]);
  await p.query("INSERT INTO school_design_revisions(design_id,n,design,proof,panels,artifact_shas,variant,created_by,approved_at) VALUES($1,1,'{}','{}','[]','{}','flush','fixture',now())", [design]);
  await p.query("INSERT INTO school_orders(order_id,design_id,revision,proof_sha256,school_slug,donation_cents,gift_cents,status,payment_status,amount_cents,customer_id,paid_at) VALUES($1,$2,1,'fixture',$3,500,0,'paid','paid',2495,$4,now())", [orderId, design, slug, customer]);
}

beforeAll(async () => {
  process.env.MSF_ORDINARY_TAX_CONFIG_VERIFIED="true"; // synthetic provider only
  process.env.MSF_DASHBOARDS_ENABLED="true";process.env.MSF_DASHBOARD_ACTIONS_ENABLED="true";process.env.MSF_DASHBOARD_FINANCE_ENABLED="true";process.env.MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED="true";
  process.env.MSF_DASHBOARD_PREVIEW="false";
  const initial = await getPool().query("select count(*)::int n from information_schema.tables where table_schema='public'");
  if (initial.rows[0].n !== 0) throw Error("Fixture database must be empty; choose a brand-new database");
  await ensureSchema();
  await portalPool().query(readFileSync("migrations/release_readonly_20261228.sql", "utf8").replace(/^\uFEFF/, ""));
  // Test the exact migrated schema: ordinary dashboards query quarantined pilot rows.
  for(const migration of ["release_checkout_candidate.sql","release_live_pilot_candidate.sql","release_internal_nonfundraising_candidate.sql","release_ordinary_tax_candidate.sql"])await portalPool().query(readFileSync("migrations/"+migration,"utf8").replace(/^\uFEFF/,""));
  const p = portalPool();
  await p.query("INSERT INTO customers(id,email,verified_at) VALUES($1,$2,now()),($3,$4,now())", [buyerA, fixtureEmails[4], buyerB, fixtureEmails[5]]);
  await p.query("INSERT INTO msf_portal_members(id,email,role,school_slug) VALUES($1,$2,'booster',$3),($4,$5,'booster',$6),($7,$8,'operator',NULL),($9,$10,'operator',NULL)",
    [mk(),fixtureEmails[2],schoolA,mk(),fixtureEmails[3],schoolB,mk(),fixtureEmails[0],mk(),fixtureEmails[1]]);
  for (const school of [schoolA,schoolB]) await p.query("INSERT INTO msf_school_agreements(id,school_slug,version,donation_cents,payout_days,effective_at,approved_at,evidence_ref) VALUES($1,$2,1,500,30,now()-interval '1 day',now()-interval '1 day','SYNTHETIC fixture agreement')", [mk(), school]);
  await seedOrder(orderA, schoolA, buyerA);
  await seedOrder(orderB, schoolB, buyerB);
}, 30000);
afterAll(async () => { await portalPool().end(); await getPool().end(); });

test("DB-01: real Postgres auth one-use login, customer A/B, school A/B, and logout", async () => {
  const a = await login(fixtureEmails[4]), b = await login(fixtureEmails[5]), north = await login(fixtureEmails[2]), south = await login(fixtureEmails[3]);
  expect((await dashboard(a.actor)).customer.map(x=>x.orderId)).toEqual([orderA]);
  expect((await dashboard(b.actor)).customer.map(x=>x.orderId)).toEqual([orderB]);
  expect((await dashboard(north.actor)).schools.map(x=>x.school)).toEqual([schoolA]);
  expect((await dashboard(south.actor)).schools.map(x=>x.school)).toEqual([schoolB]);
  expect(JSON.stringify(await dashboard(north.actor))).not.toContain(fixtureEmails[4]);
  expect(await exchange(a.token)).toBeNull();
  await signOut(a.session);
  expect(await actorFor(a.session)).toBeNull();
});
test("DB-02: independent oracle, paid but undelivered yields zero earned", async () => {
  const north = await login(fixtureEmails[2]);
  expect((await dashboard(north.actor)).schools[0].earnedCents).toBe(0);
});
test("DB-RISK-05: public raised total matches oracle; paid but undelivered is not earned", async () => {
  expect((await schoolTotals(schoolA)).raisedCents).toBe(0);
});
function fixtureImage(width:number,height:number):string{
 const canvas=createCanvas(width,height),ctx=canvas.getContext("2d");ctx.fillStyle="#223344";ctx.fillRect(0,0,width,height);return canvas.toDataURL("image/png");
}
async function checkoutFixture(school:string,valid=true,forged=false){
 const panelDims:[string,number,number][]=[["wing-left",675,2025],["top",248,3300],["bottom",540,3300],["wing-right",675,2025]];
 const design={designName:"fixture print",plateState:"MO",dieCut:false,qrCode:{enabled:false,url:"https://www.myschoolframe.com",size:40},frameConfig:SCHOOL_VARIANTS.flush.config,slots:{},textBars:[],sections:{top:{mode:"text",text:{text:"SYNTHETIC PREVIEW",fontFamily:"'Graduate', serif",backgroundColor:"#223344",textColor:"#fff",fontSize:1,textAlign:"center"}}}};
 const derived=canonicalSchoolManifest(design,school);if(!derived)throw Error("Canonical synthetic design invalid");
 const parts=forged?{...derived,rows:[{sku:"MADE-UP-SKU",name:"Forged panel",pieceId:"panel:made-up-nonexistent",color:"#223344",qty:50,span:{cols:50,rows:50},size:"999 x 999",dieCut:false}],totalTiles:50,totalCells:125000}:derived;
 const saved=await saveSchoolDesign({school,contact:null,revision:{design,parts,proof:{name:"OVERVIEW",dataUrl:fixtureImage(valid?2025:1,valid?4650:1)},panels:panelDims.map(([name,w,h])=>({name,dataUrl:fixtureImage(w,h)})),artworkRights:null,variant:"flush",createdBy:"parent"}});
 if(!saved)throw Error("Could not save fixture");
 await approveRevision(saved.token,saved.revision,{wordingVersion:"fixture",ip:null,userAgent:null});
 return saved;
}
async function callCheckout(saved:{token:string;revision:number},origin="https://attacker.fixture.invalid",giftCents=0){
 const {POST}=await import("@/app/api/checkout/route");
 return POST(new Request("http://127.0.0.1:8831/api/checkout",{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify({kind:"school-frame",token:saved.token,revision:saved.revision,giftCents})}));
}
test("DB-RISK-06: actual signed active campaign only; approved order snapshots exact agreement, one immutable item and provider session under concurrent retry",async()=>{
 // Exact read-only migration intentionally cannot infer agreement for historical paid orders.
 expect((await portalPool().query("select 1 from msf_order_agreement where order_id=$1",[orderA])).rowCount).toBe(0);
 // Separate staged candidate migration, deliberately applied ONLY to this synthetic DB.
 await portalPool().query(readFileSync("migrations/release_checkout_candidate.sql","utf8"));
 process.env.STRIPE_SECRET_KEY="sk_test_fixture_no_provider_network";
 const campaignId=mk();
 const agreementId=(await portalPool().query("select id from msf_school_agreements where school_slug=$1",[schoolA])).rows[0].id;
 await portalPool().query("insert into msf_purchase_campaigns(id,school_slug,agreement_id,price_cents,shipping_cents,active,authorized_at,authorization_evidence_ref) values($1,$2,$3,$4,$5,false,now(),'fixture only')",[campaignId,schoolA,agreementId,schoolOffer.schoolPrice,season.flatShippingCents]);
 const fixture=await checkoutFixture(schoolA);const denied=await callCheckout(fixture);expect(denied.status).toBe(409);expect(provider.calls).toHaveLength(0);
 const unsigned=await checkoutFixture(schoolB);expect((await callCheckout(unsigned)).status).toBe(409);
 // Even a synthetic signed campaign must not enable a preview-only school missing its reviewed customized preview asset.
 const missingSchool="cbc-cadets",missingAgreement=mk();
 await portalPool().query("insert into msf_school_agreements(id,school_slug,version,donation_cents,payout_days,effective_at,approved_at,evidence_ref) values($1,$2,1,500,30,now()-interval '1 day',now()-interval '1 day','fixture only')",[missingAgreement,missingSchool]);
 await portalPool().query("insert into msf_purchase_campaigns(id,school_slug,agreement_id,price_cents,shipping_cents,active,authorized_at,authorization_evidence_ref) values($1,$2,$3,$4,$5,true,now(),'fixture only')",[mk(),missingSchool,missingAgreement,schoolOffer.schoolPrice,season.flatShippingCents]);
 const missing=await checkoutFixture(missingSchool);expect((await callCheckout(missing)).status).toBe(409);expect(provider.calls).toHaveLength(0);
 await portalPool().query("update msf_purchase_campaigns set active=true where id=$1",[campaignId]);
 const bad=await checkoutFixture(schoolA,false);expect((await callCheckout(bad)).status).toBe(400);expect(provider.calls).toHaveLength(0);
 const forged=await checkoutFixture(schoolA,true,true);expect((await callCheckout(forged)).status).toBe(400);expect(provider.calls).toHaveLength(0);
 const rev=await getRevisionByToken(fixture.token,fixture.revision);expect(await validPurchaseProof(rev!)).toBe(true);
 const results=await Promise.all([callCheckout(fixture),callCheckout(fixture),callCheckout(fixture)]);
 expect(results.map(r=>r.status)).toEqual([200,200,200]);
 const json=await Promise.all(results.map(r=>r.json()));expect(new Set(json.map(x=>x.url)).size).toBe(1);
 expect(provider.sessions.size).toBe(1);expect(new Set(provider.calls.map(c=>c.key)).size).toBe(1);
 const rows=(await portalPool().query("select o.order_id,o.school_slug,x.agreement_id,i.sku,i.quantity,i.donation_cents,ci.provider_session_id from school_orders o join msf_order_agreement x on x.order_id=o.order_id join msf_order_items i on i.order_id=o.order_id join msf_checkout_intents ci on ci.order_id=o.order_id where o.design_id=$1",[fixture.id])).rows;
 expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({school_slug:schoolA,agreement_id:agreementId,sku:"school-frame",quantity:1,donation_cents:500});
 const session=[...provider.sessions.values()][0] as Parameters<typeof matchesSchoolCheckoutSession>[0];
 expect(rows[0].provider_session_id).toBe(session.id);expect(await matchesSchoolCheckoutSession(session)).toBe(true);
 expect(await matchesSchoolCheckoutSession({...session,amount_total:3233})).toBe(false);
 expect(await matchesSchoolCheckoutSession({...session,metadata:{...session.metadata,taxContract:""}})).toBe(false);
 expect(await matchesSchoolCheckoutSession({...session,id:"cs_wrong"})).toBe(false);expect(await matchesSchoolCheckoutSession({...session,livemode:true})).toBe(false);
 expect(await matchesSchoolCheckoutSession({...session,metadata:{...session.metadata,school:schoolB}})).toBe(false);
 expect(provider.calls.every(x=>new URL(String(x.args.success_url)).hostname!=="attacker.fixture.invalid")).toBe(true);
 await portalPool().query("update msf_purchase_campaigns set active=false where id=$1",[campaignId]);
 expect((await callCheckout(fixture)).status).toBe(409);
},30000);
test("DB-03: replayed monetary fact idempotent, changed payload/order rejected, no duplicate facts", async () => {
  const key="evt_releasefixture1", at=Math.floor(Date.now()/1000);
  await recordProcessorFact(orderB,key,"partial_refund",499,at);
  await recordProcessorFact(orderB,key,"partial_refund",499,at);
  await expect(recordProcessorFact(orderA,key,"partial_refund",499,at)).rejects.toThrow("Conflicting");
  const q = await portalPool().query("select count(*)::int n from msf_payment_facts where event_key=$1",[key]);
  expect(q.rows[0].n).toBe(1);
});
test("DB-04: migration protects immutable evidence", async () => {
  await expect(portalPool().query("update msf_school_agreements set donation_cents=999")).rejects.toThrow(/immutable/);
});
const lifecycleSchool="msf-release-lifecycle-fixture";
let preparedActor:Actor, reviewedActor:Actor, settledActor:Actor, bankActor:Actor, treasurerActor:Actor, settledBatch:unknown, settledEvidence:unknown, settledOrder:string;
const today=()=>new Date().toISOString().slice(0,10);
async function addActor(email:string,role:"operator"|"booster"):Promise<Actor>{
 const id=mk();await portalPool().query("insert into msf_portal_members(id,email,role,school_slug) values($1,$2,$3,$4)",[id,email,role,role==="booster"?lifecycleSchool:null]);
 return{email,customerId:null,operatorId:role==="operator"?id:null,booster:role==="booster"?{[lifecycleSchool]:id}:{}};
}
async function delivery(orderId:string){
 const fact=await action(preparedActor,{kind:"delivery_record",key:mk(),orderId,carrier:"Fixture carrier",tracking:"QA"+mk().replaceAll("-",""),reference:"synthetic-only fixture",date:today()});
 await expect(action(preparedActor,{kind:"delivery_verify",factId:fact.factId,key:mk(),reference:"self verify"})).rejects.toThrow(/Independent reviewer/i);
 return action(reviewedActor,{kind:"delivery_verify",key:mk(),factId:fact.factId,reference:"synthetic independent evidence"});
}
const lifecycleView=async()=>(await dashboard(treasurerActor)).schools[0];
const ledger=async(orderId:string)=>Number((await portalPool().query("select coalesce(sum(delta_cents),0) n from msf_credit_events where order_id=$1",[orderId])).rows[0].n);

test("DB-LIFECYCLE-01: test-only finance triggers, delivered credit, dispute reversal/restoration, receipt evidence, actor separation and cents reconciliation",async()=>{
 // The exact read-only release does not enable these hooks. Activate ONLY inside this verified fixture DB.
 await portalPool().query("CREATE TRIGGER msf_order_terms_capture AFTER INSERT ON school_orders FOR EACH ROW EXECUTE FUNCTION msf_capture_order_terms(); CREATE TRIGGER msf_credit_order_update AFTER UPDATE OF paid_at,payment_status,amount_cents,refunded_at ON school_orders FOR EACH ROW EXECUTE FUNCTION msf_credit_after_order(); CREATE TRIGGER msf_credit_delivery_insert AFTER INSERT ON msf_delivery_facts FOR EACH ROW EXECUTE FUNCTION msf_credit_after_delivery(); CREATE TRIGGER msf_credit_payment_insert AFTER INSERT ON msf_payment_facts FOR EACH ROW EXECUTE FUNCTION msf_credit_after_payment();");
 preparedActor=await addActor("prep@fixture.invalid","operator");reviewedActor=await addActor("review@fixture.invalid","operator");
 settledActor=await addActor("settle@fixture.invalid","operator");bankActor=await addActor("bank@fixture.invalid","operator");treasurerActor=await addActor("treasurer@fixture.invalid","booster");
 await portalPool().query("INSERT INTO msf_school_agreements(id,school_slug,version,donation_cents,payout_days,effective_at,approved_at,evidence_ref) VALUES($1,$2,1,500,7,now()-interval '2 days',now()-interval '2 days','fixture only')",[mk(),lifecycleSchool]);
 const order=mk();await seedOrder(order,lifecycleSchool,buyerA);
 expect(await ledger(order)).toBe(0);
 await delivery(order);expect(await ledger(order)).toBe(500);expect((await lifecycleView()).earnedCents).toBe(500);
 const ts=Math.floor(Date.now()/1000),evt1="evt_"+mk().replaceAll("-",""),evt2="evt_"+mk().replaceAll("-","");
 await recordProcessorFact(order,evt1,"dispute_open",2495,ts-10);expect(await ledger(order)).toBe(0);
 await recordProcessorFact(order,evt2,"dispute_won",2495,ts);expect(await ledger(order)).toBe(500);
 await recordProcessorFact(order,evt1,"dispute_open",2495,ts-10);expect(await ledger(order)).toBe(500);
 const key=mk(), draft=await action(preparedActor,{kind:"prepare",school:lifecycleSchool,key});expect(draft.amountCents).toBe(500);
 expect(await action(preparedActor,{kind:"prepare",school:lifecycleSchool,key})).toEqual(draft);
 await expect(action(preparedActor,{kind:"review",batchId:draft.batchId,key:mk()})).rejects.toThrow(/Independent reviewer/i);
 await action(reviewedActor,{kind:"review",batchId:draft.batchId,key:mk()});
 await expect(action(settledActor,{kind:"settle",batchId:draft.batchId,key:mk(),date:today(),amountCents:501,reference:"wrong cents"})).rejects.toThrow(/Bank amount/i);
 await action(settledActor,{kind:"settle",batchId:draft.batchId,key:mk(),date:today(),amountCents:500,reference:"fixture transaction"});
 expect((await lifecycleView()).settledCents).toBe(500);expect((await lifecycleView()).held).toBe(true);
 const receipt=await action(treasurerActor,{kind:"receipt_match",school:lifecycleSchool,batchId:draft.batchId,key:mk(),date:today(),amountCents:500,reference:"fixture bank ref"});
 const bank=await action(bankActor,{kind:"bank_evidence",batchId:draft.batchId,key:mk(),date:today(),amountCents:500,reference:"fixture bank ref",reportId:receipt.reportId});
 await action(reviewedActor,{kind:"adjudicate_match",batchId:draft.batchId,key:mk(),reference:"first match",evidenceId:bank.evidenceId});
 expect((await lifecycleView()).netCents).toBe(0);
 expect((await lifecycleView()).held).toBe(false);
 settledBatch=draft.batchId;settledEvidence=bank.evidenceId;settledOrder=order;
},30000);
test("DB-RISK-12: latest independent hold must supersede an earlier matched receipt and block new payout",async()=>{
 expect(settledBatch).toBeDefined();expect(settledEvidence).toBeDefined();
 const order=mk();await seedOrder(order,lifecycleSchool,buyerA);await delivery(order);
 await action(reviewedActor,{kind:"adjudicate_hold",batchId:settledBatch,key:mk(),reference:"new hold after inspection",evidenceId:settledEvidence});
 await expect(action(preparedActor,{kind:"prepare",school:lifecycleSchool,key:mk()})).rejects.toThrow(/Receipt verification pending holds payout/i);
},30000);
test("DB-LIFECYCLE-02: refund correction reconciles exactly to quarter/month CSV; unrelated school denied",async()=>{
 expect(settledOrder).toBeDefined();
 const ts=Math.floor(Date.now()/1000);
 await recordProcessorFact(settledOrder,"evt_"+mk().replaceAll("-",""),"full_refund",2495,ts);
 expect(await ledger(settledOrder)).toBe(0);expect((await lifecycleView()).netCents).toBe(0);
 const loginToken=await requestToken(treasurerActor.email);expect(loginToken).not.toBeNull();
 reportState.cookie=(await exchange(loginToken!.token))!;
 const {GET}=await import("@/app/api/portal/report/route");
 const base="http://127.0.0.1:8831/api/portal/report";
 expect((await GET(new Request(base+"?school="+schoolA))).status).toBe(403);
 const now=new Date(),month=now.toISOString().slice(0,7)+"-01";
 const q=await GET(new Request(base+"?school="+lifecycleSchool));expect(q.status).toBe(200);
 const quarter=await q.text();
 expect(quarter).toContain('"period earned/adjustments","500"');
 expect(quarter).toContain('"period recorded settlements","500"');
 expect(quarter).toContain('"period ending net","0"');
 expect(quarter).not.toContain("fixture.invalid");expect(quarter).not.toContain("Fixture carrier");
 expect((await GET(new Request(base+"?school="+lifecycleSchool+"&period=month&start="+month))).status).toBe(403);
 await action(treasurerActor,{kind:"request_monthly_report",school:lifecycleSchool,periodStart:month,key:mk()});
 const m=await GET(new Request(base+"?school="+lifecycleSchool+"&period=month&start="+month));expect(m.status).toBe(200);expect(await m.text()).toContain('"period ending net","0"');
 await signOut(reportState.cookie);reportState.cookie="";
},30000);
test("DB-END-TO-END-01: real app checkout, signed callback replay, isolated mail sink, verified delivery, refund and school ledger reconcile",async()=>{
 // This entire transaction is synthetic, using fixture-only SDK signature and email sink.
 // Actual Stripe/Resend/carrier sandbox and physical order still required.
 const school="eureka-wildcats",agreement=mk(),campaign=mk();
 await portalPool().query("insert into msf_school_agreements(id,school_slug,version,donation_cents,payout_days,effective_at,approved_at,evidence_ref) values($1,$2,1,500,30,now()-interval '1 day',now()-interval '1 day','fixture only')",[agreement,school]);
 await portalPool().query("insert into msf_purchase_campaigns(id,school_slug,agreement_id,price_cents,shipping_cents,active,authorized_at,authorization_evidence_ref) values($1,$2,$3,$4,$5,true,now(),'fixture only')",[campaign,school,agreement,schoolOffer.schoolPrice,season.flatShippingCents]);
 const proof=await checkoutFixture(school);expect((await callCheckout(proof)).status).toBe(200);
 const row=(await portalPool().query("select o.order_id,o.session_id,o.status from school_orders o where o.design_id=$1",[proof.id])).rows[0];
 expect(row.status).toBe("awaiting_payment");expect(await ledger(row.order_id)).toBe(0);
 const session=[...provider.sessions.values()].find(s=>s.id===row.session_id)!;expect(session).toBeDefined();
 process.env.STRIPE_WEBHOOK_SECRET="whsec_release_fixture_only";
 process.env.RESEND_API_KEY="re_fixture_no_network";process.env.MSF_ORDER_EMAIL="factory@fixture.invalid";process.env.MSF_EMAIL_FROM="msf@fixture.invalid";
 process.env.MSF_DASHBOARD_ACTIONS_ENABLED="true";process.env.MSF_DASHBOARD_FINANCE_ENABLED="true";process.env.MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED="true";
 const eventAt=Math.floor(Date.now()/1000);
 const callback=async(type:string,object:unknown,id:string)=>{
  const payload=JSON.stringify({id,type,livemode:false,created:eventAt,data:{object}});
  const signature=signingSDK.webhooks.generateTestHeaderString({payload,secret:process.env.STRIPE_WEBHOOK_SECRET!});
  const {POST}=await import("@/app/api/stripe/webhook/route");
  return POST(new Request("http://127.0.0.1:8831/api/stripe/webhook",{method:"POST",headers:{"stripe-signature":signature},body:payload}));
 };
 const evt="evt_"+mk().replaceAll("-","");
 const initialMail=mailSink.sent;
 expect((await callback("checkout.session.completed",session,evt)).status).toBe(200);
 const afterMail=mailSink.sent;expect(afterMail).toBeGreaterThan(initialMail);
 expect((await callback("checkout.session.completed",session,evt)).status).toBe(200);expect(mailSink.sent).toBe(afterMail);
 const paid=(await portalPool().query("select status,payment_status,amount_cents,subtotal_cents,discount_cents,tax_cents from school_orders where order_id=$1",[row.order_id])).rows[0];
 expect(paid).toEqual({status:"sent",payment_status:"paid",amount_cents:schoolOffer.schoolPrice+season.flatShippingCents+237,subtotal_cents:2995,discount_cents:0,tax_cents:237});
 await expect(portalPool().query("update school_orders set tax_cents=238,amount_cents=3233 where order_id=$1",[row.order_id])).rejects.toThrow(/immutable/i);
 expect((await schoolTotals(school)).raisedCents).toBe(0);
 await delivery(row.order_id);expect(await ledger(row.order_id)).toBe(500);expect((await schoolTotals(school)).raisedCents).toBe(500);
 expect((await paidSchoolTotals(school)).raisedCents).toBe(500);
 const excessive="evt_"+mk().replaceAll("-","");
 expect((await callback("charge.refunded",{id:"ch_fixture",payment_intent:session.payment_intent,refunded:false,amount_refunded:3233},excessive)).status).toBe(500);
 expect(await ledger(row.order_id)).toBe(500);
 const partialEvt="evt_"+mk().replaceAll("-","");
 // Payment event/finance/dashboard flags may have changed after session creation.
 // Durable observation of this tax-contract refund must not depend on them.
 process.env.MSF_DASHBOARDS_ENABLED="false";
 process.env.MSF_DASHBOARD_ACTIONS_ENABLED="false";
 process.env.MSF_DASHBOARD_FINANCE_ENABLED="false";
 process.env.MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED="false";
 expect((await callback("charge.refunded",{id:"ch_fixture",payment_intent:session.payment_intent,refunded:false,amount_refunded:100},partialEvt)).status).toBe(200);
 // Re-enable synthetic fixture views only after successful callback; no production flag changes.
 process.env.MSF_DASHBOARDS_ENABLED="true";
 process.env.MSF_DASHBOARD_ACTIONS_ENABLED="true";
 process.env.MSF_DASHBOARD_FINANCE_ENABLED="true";
 process.env.MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED="true";
 expect(await ledger(row.order_id)).toBe(0);
 expect((await paidSchoolTotals(school)).raisedCents).toBe(0);
 const legacy=(await listSchoolOrders()).find(o=>o.orderId===row.order_id)!;expect(provisionalSchoolCreditCents(legacy)).toBeNull();
 const view=(await dashboard(preparedActor)).schools.find(x=>x.school===school)!.orders.find(x=>x.orderId===row.order_id)!;
 expect(view).toMatchObject({originalGrossCents:3232,taxCents:237,refundedGrossCents:100,taxRefundState:"review-partial",eligibleCents:0});
 const refundEvt="evt_"+mk().replaceAll("-","");
 expect((await callback("charge.refunded",{id:"ch_fixture",payment_intent:session.payment_intent,refunded:true,amount_refunded:paid.amount_cents},refundEvt)).status).toBe(200);
 expect((await callback("charge.refunded",{id:"ch_fixture",payment_intent:session.payment_intent,refunded:true,amount_refunded:paid.amount_cents},refundEvt)).status).toBe(200);
 expect(await ledger(row.order_id)).toBe(0);expect((await schoolTotals(school)).raisedCents).toBe(0);
 const facts=(await portalPool().query("select count(*)::int n from msf_payment_facts where event_key=$1",[refundEvt])).rows[0];expect(facts.n).toBe(1);
 const afterRefund=(await dashboard(preparedActor)).schools.find(x=>x.school===school)!.orders.find(x=>x.orderId===row.order_id)!;
 expect(afterRefund).toMatchObject({originalGrossCents:3232,taxCents:237,refundedGrossCents:3232,taxRefundState:"fully-refunded",eligibleCents:0});
 const operator=await login(fixtureEmails[0]);reportState.cookie=operator.session;
 const {GET}=await import("@/app/api/portal/report/route");
 const csv=await GET(new Request("http://127.0.0.1:8831/api/portal/report?school="+school));
 expect(csv.status).toBe(200);const csvText=await csv.text();expect(csvText).toContain('"original sales tax cents"');expect(csvText).toContain('"237","3232","3232","fully-refunded"');expect(csvText).not.toContain("fixture.invalid");
 reportState.cookie="";

 await portalPool().query("update msf_purchase_campaigns set active=false where id=$1",[campaign]);
},30000);
test("DB-TAX-CAP: no school credit can come from collected tax even when gross covers promised share",async()=>{
 const id=mk();await seedOrder(id,lifecycleSchool,buyerA);
 // 500 cents promised, only 451 cents collected before tax. Synthetic gross exceeds promise.
 await portalPool().query("update school_orders set subtotal_cents=2995,discount_cents=2544,tax_cents=50,amount_cents=501 where order_id=$1",[id]);
 await delivery(id);expect(await ledger(id)).toBe(0);
 const row=(await dashboard(preparedActor)).schools.find(x=>x.school===lifecycleSchool)!.orders.find(x=>x.orderId===id)!;
 expect(row).toMatchObject({originalGrossCents:501,taxCents:50,eligibleCents:0});
 const legacy=(await listSchoolOrders()).find(o=>o.orderId===id)!;
 expect(provisionalSchoolCreditCents(legacy)).toBeNull();
},30000);

test("DB-TAX-GIFT: bound finalized gift+coupon requires full actual gift-line evidence and missing tax cannot be settled",async()=>{
 const p=portalPool();
 await p.query("update msf_purchase_campaigns set active=true,allow_gifts=true where school_slug=$1",[schoolA]);
 const proof=await checkoutFixture(schoolA);
 expect((await callCheckout(proof,undefined,500)).status).toBe(200);
 const row=(await p.query("select order_id,session_id from school_orders where design_id=$1",[proof.id])).rows[0];
 const session=[...provider.sessions.values()].find(s=>s.id===row.session_id)! as Parameters<typeof matchesSchoolCheckoutSession>[0];
 expect(session.amount_total).toBe(500);expect(await matchesSchoolCheckoutSession(session)).toBe(true);
 const lines=provider.lines.get(session.id)!;
 provider.lines.set(session.id,[{...lines[0],amount_discount:2395,amount_total:100},lines[1],{...lines[2],amount_discount:100,amount_total:400}]);
 expect(await matchesSchoolCheckoutSession(session)).toBe(false);
 provider.lines.set(session.id,lines);
 // The real migration refuses setting paid state for tax-v1 without the breakdown.
 await expect(p.query("update school_orders set payment_status='paid',amount_cents=500,paid_at=now() where order_id=$1",[row.order_id])).rejects.toThrow(/complete tax evidence/);
 await p.query("update msf_purchase_campaigns set active=false where school_slug=$1",[schoolA]);
},30000);
