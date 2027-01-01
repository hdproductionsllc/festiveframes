import {beforeEach,afterEach,it,expect,vi} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
const mock=vi.hoisted(()=>({actor:vi.fn(),query:vi.fn(),operator:vi.fn(),pilot:vi.fn(),report:vi.fn(),view:vi.fn()}));
vi.mock("next/headers",()=>({cookies:async()=>({get:()=>({value:"fixture-session"})})}));
vi.mock("@/lib/dashboard/auth",()=>({actorFor:mock.actor,COOKIE:"fixture"}));
vi.mock("@/lib/dashboard/db",()=>({portalEnabled:()=>true,portalPool:()=>({query:mock.query})}));
vi.mock("@/lib/live-pilot/store",()=>({operatorContext:mock.operator,pilotForOrdinaryOrder:mock.pilot,pilotReport:mock.report}));
vi.mock("@/lib/order/thanks-order",()=>({getOrderView:mock.view,firstParam:(v:unknown)=>v}));
vi.mock("@/components/school/MsfPageShell",async()=>{const React=await import("react");return {msfMetadata:()=>({}),MsfPageShell:({title,eyebrow,children}:{title:string,eyebrow?:string,children:unknown})=>React.createElement("main",{},React.createElement("span",{},eyebrow),React.createElement("h1",{},title),children as React.ReactNode)}});
vi.mock("@/components/school/ShareYourFrame",()=>({ShareYourFrame:()=>null}));
vi.mock("@/components/site/thanks/OrderFulfiller",()=>({OrderFulfiller:()=>null}));
import {GET as csvReport} from "@/app/api/portal/report/route";
import ThanksPage from "@/app/school/thanks/page";
const id="00000000-0000-4000-8000-000000000001",session="cs_live_SYNTHETIC_ONLY",email="operator@fixture.invalid",op="00000000-0000-4000-8000-000000000002";
const authorized={email,operatorId:op,booster:{}};
const pilot=(status:string,amount:number|null)=>({invite:{email},order:{id:"fixture-pilot",ordinary_order_id:id,session_id:session,status,stripe_amount_cents:amount,receipt_state:status==="zero_held"?"sent":"pending"}});
const old=process.env.MSF_INTERNAL_PILOT_RECIPIENT;
beforeEach(()=>{
 vi.resetAllMocks();process.env.MSF_INTERNAL_PILOT_RECIPIENT=email;mock.actor.mockResolvedValue(authorized);mock.operator.mockResolvedValue({email,operator:op,session:"fixture-session"});mock.pilot.mockResolvedValue(pilot("checkout_bound",null));mock.report.mockResolvedValue(pilot("checkout_bound",null));mock.view.mockResolvedValue(null);
 mock.query.mockImplementation(async(sql:string)=>sql.includes("msf_live_pilot_orders")?{rows:[{order_id:id,placement:"bill-live-pilot-fixture",created_at:new Date("2026-10-01T12:00:00Z"),status:"held",amount_cents:0,receipt_state:"sent",completed_at:new Date("2026-10-01T12:00:00Z")}]}:sql.includes("coalesce(sum")?{rows:[{value:"0"}]}:{rows:[]});
});
afterEach(()=>{if(old===undefined)delete process.env.MSF_INTERNAL_PILOT_RECIPIENT;else process.env.MSF_INTERNAL_PILOT_RECIPIENT=old;});
const reportRequest=(school:string,period="quarter")=>new Request("http://localhost/api/portal/report?school="+school+"&period="+period+"&start=2026-10-01");
it("internal CSV has exact ordinary ID, zero cents and explicit no agreement/credit/payout without querying financial tables",async()=>{
 const r=await csvReport(reportRequest("msf-internal-test"));expect(r.status).toBe(200);const body=await r.text();
 expect(body).toContain("No school agreement, school credit or payout.");expect(body).toContain(id);expect(body).toContain('"held","0","sent"');expect(body).toContain("NO PRINT / NO SHIP");
 for(const text of ["Payout timing is governed","period earned/adjustments","period ending net","opening net","payout event","credit event","period recorded settlements"])expect(body).not.toContain(text);
 expect(mock.query).toHaveBeenCalledTimes(1);expect(mock.query.mock.calls[0][0]).toContain("msf_live_pilot_orders");expect(mock.query.mock.calls[0][1]).toContain(op);expect(mock.query.mock.calls[0][1]).toContain(email);
});
it("ordinary school quarterly financial CSV keeps agreement and finance labels",async()=>{
 const r=await csvReport(reportRequest("eureka-wildcats"));expect(r.status).toBe(200);const body=await r.text();expect(body).toContain("Payout timing is governed by a signed agreement");expect(body).toContain("period ending net");expect(body).toContain("ORIGINAL SALES / TAX EVIDENCE - OPERATOR ONLY - NOT SCHOOL CREDIT OR TAX RETURN");expect(body).not.toContain(email);expect(mock.query).toHaveBeenCalledTimes(6);
});
it("other operator cannot obtain an internal CSV",async()=>{mock.actor.mockResolvedValue({...authorized,email:"other@fixture.invalid"});expect((await csvReport(reportRequest("msf-internal-test"))).status).toBe(403);expect(mock.query).not.toHaveBeenCalled();});
const page=async(orderId=id,sessionId=session)=>renderToStaticMarkup(await ThanksPage({searchParams:Promise.resolve({order:orderId,session_id:sessionId})}));
it("pending test with immutable local binding does not rely on provider or claim confirmation",async()=>{const html=await page();expect(html).toContain("Verification pending");expect(html).toContain("awaiting verification");expect(html).toContain("No manufacturing is authorized");expect(html).not.toContain("Verified total");expect(html).not.toContain("No payment was collected");expect(html).not.toContain("Order confirmed");expect(mock.view).not.toHaveBeenCalled();});
it("exception test gives manual-review wording without asserting zero or inviting retry",async()=>{mock.report.mockResolvedValue(pilot("exception_held",125));const html=await page();expect(html).toContain("Verification exception");expect(html).toContain("held for manual review");expect(html).toContain("do not retry");expect(html).not.toContain("Verified total");expect(html).not.toContain("No payment was collected");expect(mock.view).not.toHaveBeenCalled();});
it("verified zero held shows accurate total and no printing/shipping, not inbox-delivery claim",async()=>{mock.report.mockResolvedValue(pilot("zero_held",0));const html=await page();expect(html).toContain("Your no-charge test checkout is confirmed");expect(html).toContain("Verified total: $0.00");expect(html).toContain("No payment was collected");expect(html).toContain("No manufacturing is authorized");expect(html).toContain("not proof of inbox delivery");expect(html).toContain(id);expect(mock.view).not.toHaveBeenCalled();});
it("wrong session, wrong operator or missing local binding never exposes test confirmation or ordinary fulfillment",async()=>{
 let html=await page(id,"cs_live_WRONG_FIXTURE");expect(html).toContain("Sign in with the authorized operator");expect(html).not.toContain(id);
 mock.operator.mockResolvedValue(null);html=await page();expect(html).toContain("Sign in with the authorized operator");expect(html).not.toContain("Verified total");
 mock.pilot.mockResolvedValue(null);mock.view.mockResolvedValue({schoolFrame:true,controlledPilot:true});html=await page();expect(html).toContain("Sign in with the authorized operator");expect(html).not.toContain("in line to be printed");
});
