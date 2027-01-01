import { beforeEach, expect, test, vi } from "vitest";
const state=vi.hoisted(()=>({
  campaign:true, access:"open", campaignReadError:false, accessReadError:false, create:vi.fn(), bind:vi.fn(), reserve:vi.fn(), record:vi.fn(),
}));
vi.mock("@/lib/stripe",()=>({getStripe:()=>({checkout:{sessions:{create:state.create}}})}));
vi.mock("@/lib/school-checkout-access",()=>({schoolCheckoutAccess:async()=>{if(state.accessReadError)throw new Error("fixture access read failed");return state.access}}));
vi.mock("@/lib/school-designs/checkout-intent",()=>({
  schoolCampaignOpen:async()=>{if(state.campaignReadError)throw new Error("fixture campaign read failed");return state.campaign}, SchoolCheckoutBlocked:class extends Error {},
  bindSchoolCheckoutSession:state.bind,reserveSchoolCheckout:state.reserve,
}));
vi.mock("@/lib/school-designs/purchase-proof",()=>({validPurchaseProof:async()=>true}));
vi.mock("@/lib/school-designs/funnel",()=>({recordEvent:state.record,coerceTrack:()=>null}));
vi.mock("@/lib/msf-origin",()=>({msfOrigin:()=>"http://127.0.0.1:8831"}));
vi.mock("@/lib/order/store",()=>({getDraft:vi.fn(),saveCartDraft:vi.fn()}));
vi.mock("@/lib/school-designs/store",()=>({
  getRevisionByToken:async()=>({
    designId:"fixture-design",code:"FIXTURE",n:2,school:"marquette-mustangs",
    proof:{sha256:"a".repeat(64)},approval:{wordingVersion:"fixture"},design:{slots:{}},
    parts:{designName:"Fixture",rows:[{pieceId:"panel:top",size:"11.00 x 0.75"}]},artworkRights:null
  })
}));
const url="https://checkout.fixture.invalid/session";
const reserved={orderId:"fixture-order",sessionUrl:null,idempotencyKey:"fixture-order-key"};
const provider={id:"fixture-session",url,livemode:false};
beforeEach(()=>{
  vi.stubEnv("MSF_ORDINARY_TAX_CONFIG_VERIFIED","true");
  vi.stubEnv("MSF_DASHBOARDS_ENABLED","true");vi.stubEnv("MSF_DASHBOARD_ACTIONS_ENABLED","true");vi.stubEnv("MSF_DASHBOARD_FINANCE_ENABLED","true");vi.stubEnv("MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED","true");
  vi.stubEnv("MSF_DASHBOARD_PREVIEW","false");
  state.campaign=true;state.access="open";state.campaignReadError=false;state.accessReadError=false;state.create.mockReset().mockResolvedValue(provider);
  state.bind.mockReset().mockResolvedValue(undefined);state.record.mockReset().mockResolvedValue(undefined);
  state.reserve.mockReset().mockResolvedValue(reserved);
});
async function checkout(){
  const {POST}=await import("@/app/api/checkout/route");
  return POST(new Request("http://127.0.0.1:8831/api/checkout",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({kind:"school-frame",token:"fixture",revision:2,giftCents:500})}));
}
test("application route suppresses newly bound checkout URL if school pauses during provider creation; preserves binding for later reconciliation",async()=>{
  state.create.mockImplementationOnce(async()=>{state.campaign=false;return provider});
  const r=await checkout();
  expect(state.create).toHaveBeenCalledOnce();
  expect(state.bind).toHaveBeenCalledWith("fixture-order",{id:"fixture-session",url,livemode:false});
  expect(r.status).toBe(409);expect(await r.json()).not.toHaveProperty("url");
});
test("application route never returns cached checkout URL if campaign pauses between reserve and response",async()=>{
  state.reserve.mockImplementationOnce(async()=>{state.campaign=false;return {...reserved,sessionUrl:url}});
  const r=await checkout();expect(r.status).toBe(409);expect(await r.json()).not.toHaveProperty("url");
  expect(state.create).not.toHaveBeenCalled();expect(state.bind).not.toHaveBeenCalled();
});
test("application route suppresses URL when global checkout becomes closed before bound response",async()=>{
  state.bind.mockImplementationOnce(async()=>{state.access="closed"});
  const r=await checkout();expect(state.bind).toHaveBeenCalledOnce();expect(r.status).toBe(409);expect(await r.json()).not.toHaveProperty("url");
});
test("unchanged approved checkout returns hosted URL, fixed current product lines, and separate undiscountable gift",async()=>{
  const r=await checkout();expect(r.status).toBe(200);expect(await r.json()).toEqual({url});
  const [args,options]=state.create.mock.calls[0];
  expect(options.idempotencyKey).toBe("fixture-order-key");
  expect(args.allow_promotion_codes).toBe(true);
  expect(args.automatic_tax).toEqual({enabled:true});
  expect(args.line_items.every((l:{price_data:{tax_behavior:string}})=>l.price_data.tax_behavior==="exclusive")).toBe(true);
  expect(args.line_items.map((l:{price_data:{unit_amount:number}})=>l.price_data.unit_amount)).toEqual([2495,500,500]);
  expect(args.line_items[0].price_data.product).toBe("msf_frame");expect(args.line_items[1].price_data.product).toBe("msf_shipping");
  expect(args.line_items[2].price_data).not.toHaveProperty("product");expect(args.line_items[2].price_data.product_data.name).toMatch(/^Gift to /);
  expect(args.metadata).toMatchObject({school:"marquette-mustangs",giftCents:"500",donationCents:"500"});
});
test("application route prevents a new provider session when pause is observed after reservation but before provider creation",async()=>{
  state.record.mockImplementationOnce(async()=>{state.campaign=false});
  const r=await checkout();expect(r.status).toBe(409);expect(await r.json()).not.toHaveProperty("url");
  expect(state.reserve).toHaveBeenCalledOnce();expect(state.create).not.toHaveBeenCalled();expect(state.bind).not.toHaveBeenCalled();
});
test("open cached reservation returns its existing URL without another provider session or binding",async()=>{
  state.reserve.mockResolvedValueOnce({...reserved,sessionUrl:url});
  const r=await checkout();expect(r.status).toBe(200);expect(await r.json()).toEqual({url});
  expect(state.reserve).toHaveBeenCalledOnce();expect(state.create).not.toHaveBeenCalled();expect(state.bind).not.toHaveBeenCalled();
});
test("cached reservation final access read error fails closed without URL or provider creation",async()=>{
  state.reserve.mockImplementationOnce(async()=>{state.accessReadError=true;return {...reserved,sessionUrl:url}});
  const r=await checkout();expect(r.status).toBe(503);expect(await r.json()).not.toHaveProperty("url");
  expect(state.create).not.toHaveBeenCalled();expect(state.bind).not.toHaveBeenCalled();
});
test("fresh session final campaign read error fails closed without URL, keeps immutable binding",async()=>{
  state.bind.mockImplementationOnce(async()=>{state.campaignReadError=true});
  const r=await checkout();expect(r.status).toBe(502);expect(await r.json()).not.toHaveProperty("url");
  expect(state.create).toHaveBeenCalledOnce();
  expect(state.bind).toHaveBeenCalledWith("fixture-order",{id:"fixture-session",url,livemode:false});
});