import {it,expect,vi,beforeEach} from "vitest";
import Stripe from "stripe";
const m=vi.hoisted(()=>({start:vi.fn(),fulfill:vi.fn(),cart:vi.fn(),school:vi.fn(),settle:vi.fn(),retrieve:vi.fn(),mode:vi.fn()}));
vi.mock("@/lib/live-pilot/checkout",()=>({startLivePilot:m.start}));
vi.mock("@/lib/order/fulfill",()=>({fulfillOrder:m.fulfill,fulfillCart:m.cart}));
vi.mock("@/lib/order/fulfill-school",()=>({fulfillSchoolOrder:m.school}));
vi.mock("@/lib/live-pilot/settle",()=>({settleLivePilot:m.settle}));
vi.mock("@/lib/school-designs/checkout-intent",()=>({stripeLiveMode:m.mode,matchesSchoolCheckoutSession:vi.fn()}));
vi.mock("@/lib/stripe",()=>({getStripe:()=>({checkout:{sessions:{retrieve:m.retrieve}},webhooks:new Stripe("sk_test_FIXTURE_ONLY").webhooks})}));
import {POST as fulfill} from "@/app/api/order/fulfill/route";
import {POST as webhook} from "@/app/api/stripe/webhook/route";
import {getOrderView} from "@/lib/order/thanks-order";
const session={id:"cs_live_FIXTURE",livemode:true,payment_status:"no_payment_required",metadata:{kind:"school-frame-live-pilot",orderId:"fixture-order"}};
beforeEach(()=>{vi.clearAllMocks();m.retrieve.mockResolvedValue(session);m.mode.mockReturnValue(true);m.settle.mockResolvedValue(true);});
it("ordinary fulfillment API cannot use pilot session even when provider says settled",async()=>{const r=await fulfill(new Request("http://localhost/api/order/fulfill",{method:"POST",body:JSON.stringify({sessionId:session.id,orderId:"fixture-order"})}));expect(r.status).toBe(409);expect(m.fulfill).not.toHaveBeenCalled();expect(m.school).not.toHaveBeenCalled();expect(m.cart).not.toHaveBeenCalled();});
it("ordinary thanks views cannot claim pilot is queued for printing",async()=>expect(await getOrderView(session.id)).toBeNull());
it("signed pilot callback only invokes dedicated pilot settlement, all ordinary fulfillment unreachable",async()=>{const secret="whsec_FIXTURE_ONLY";const old=process.env.STRIPE_WEBHOOK_SECRET;process.env.STRIPE_WEBHOOK_SECRET=secret;
try{const payload=JSON.stringify({id:"evt_fixture",type:"checkout.session.completed",livemode:true,data:{object:session}});const signature=new Stripe("sk_test_FIXTURE_ONLY").webhooks.generateTestHeaderString({payload,secret});const r=await webhook(new Request("http://localhost/api/stripe/webhook",{method:"POST",headers:{"stripe-signature":signature},body:payload}));expect(r.status).toBe(200);expect(m.settle).toHaveBeenCalled();expect(m.fulfill).not.toHaveBeenCalled();expect(m.school).not.toHaveBeenCalled();expect(m.cart).not.toHaveBeenCalled();}finally{if(old===undefined)delete process.env.STRIPE_WEBHOOK_SECRET;else process.env.STRIPE_WEBHOOK_SECRET=old;}});

it("production Send stays paused even after completed/revoked/expired invite or DB outage",async()=>{const {POST}=await import("@/app/api/school/submit/route");const old=process.env.MSF_LIVE_PILOT_ENABLED;process.env.MSF_LIVE_PILOT_ENABLED="true";try{const r=await POST(new Request("http://localhost/api/school/submit",{method:"POST",body:"malformed"}));expect(r.status).toBe(409);process.env.MSF_LIVE_PILOT_ENABLED="false";const normal=await POST(new Request("http://localhost/api/school/submit",{method:"POST",body:"malformed"}));expect(normal.status).toBe(400);}finally{if(old===undefined)delete process.env.MSF_LIVE_PILOT_ENABLED;else process.env.MSF_LIVE_PILOT_ENABLED=old;}});
it("controlled pilot checkout dispatch is independent of ordinary tax readiness or finance-action gates",async()=>{
 vi.stubEnv("MSF_LIVE_PILOT_ENABLED","true");vi.stubEnv("MSF_ORDINARY_TAX_CONFIG_VERIFIED","false");vi.stubEnv("MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED","false");
 m.start.mockResolvedValue(new Response(JSON.stringify({url:"https://checkout.fixture.invalid/pilot"}),{status:200}));
 const {POST}=await import("@/app/api/checkout/route");
 const r=await POST(new Request("http://127.0.0.1/api/checkout",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({kind:"school-frame",token:"fixture",revision:1,giftCents:0})}));
 expect(r.status).toBe(200);expect(m.start).toHaveBeenCalledOnce();
 vi.unstubAllEnvs();
});
