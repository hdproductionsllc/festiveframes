import { beforeEach, expect, test, vi } from "vitest";
import { checkSubmission } from "@/lib/school-designs/submission";
import { saveSchoolDesign, approveRevision } from "@/lib/school-designs/store";
import { randomUUID } from "node:crypto";
const state = vi.hoisted(() => ({create:vi.fn(),allow:false})); const create=state.create;
vi.mock("@/lib/school-designs/purchase-proof",()=>({validPurchaseProof:async()=>true}));
vi.mock("@/lib/school-designs/checkout-intent",()=>({schoolCampaignOpen:async(s:string)=>state.allow&&s==="marquette-mustangs",SchoolCheckoutBlocked:class extends Error {},bindSchoolCheckoutSession:async()=>{},reserveSchoolCheckout:async(o:{rev:{designId:string;n:number}})=>({orderId:o.rev.designId,sessionUrl:null,idempotencyKey:"fixture:"+o.rev.designId+":"+o.rev.n})}));
vi.mock("@/lib/stripe", () => ({ getStripe: () => ({ checkout: { sessions: { create } } }) }));
vi.mock("@/lib/school-checkout-access", () => ({ schoolCheckoutAccess: async () => "open" }));
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const school = "marquette-mustangs";
beforeEach(() => {
  vi.stubEnv("MSF_ORDINARY_TAX_CONFIG_VERIFIED","true");
  vi.stubEnv("MSF_DASHBOARDS_ENABLED","true");vi.stubEnv("MSF_DASHBOARD_ACTIONS_ENABLED","true");vi.stubEnv("MSF_DASHBOARD_FINANCE_ENABLED","true");vi.stubEnv("MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED","true");
  vi.stubEnv("MSF_DASHBOARD_PREVIEW","false");
  state.allow=false;
  create.mockReset().mockImplementation(async (_args, options) => ({ id: options?.idempotencyKey || randomUUID(), url: "https://checkout.fixture.invalid/" + (options?.idempotencyKey || randomUUID()) }));
});
async function approved(slug = school) {
  const saved = await saveSchoolDesign({
    school: slug, contact: null,
    revision: {
      design: { designName: randomUUID(), slots: {} },
      parts: { rows: [{ pieceId: "panel:top", size: "11.00 x 0.75" }] },
      proof: { name: "OVERVIEW", dataUrl: PNG }, panels: [], artworkRights: null, variant: "flush", createdBy: "parent",
    },
  });
  if (!saved) throw Error("fixture save failed");
  await approveRevision(saved.token, saved.revision, { wordingVersion: "release-fixture", ip: null, userAgent: null });
  return { kind: "school-frame", token: saved.token, revision: saved.revision };
}
async function checkout(body: unknown, origin = "http://127.0.0.1:8831") {
  const { POST } = await import("@/app/api/checkout/route");
  return POST(new Request("http://127.0.0.1:8831/api/checkout", { method: "POST", headers: { "Content-Type": "application/json", origin }, body: JSON.stringify(body) }));
}
test("RISK-01: unrecognized school is not an accepted production submission", () => {
  const result = checkSubmission({ school: "fixture-unrecognized-9876", designName: "fixture", printPng: PNG, design: { slots: {} }, partsList: { rows: [] } });
  expect(result.ok).toBe(false);
});
test("RISK-02: forged closed school cannot start checkout even when global flag is open", async () => {
  const res = await checkout(await approved("fixture-unrecognized-9876"));
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(create).not.toHaveBeenCalled();
});
test("RISK-03: simultaneous retry of the same revision yields one logical checkout and stable idempotency key", async () => {
  state.allow=true;
  const input = await approved();
  const replies = await Promise.all([checkout(input), checkout(input)]);
  const payloads = await Promise.all(replies.map(r => r.json()));
  expect(replies.map(r => r.status)).toEqual([200, 200]);
  const ids = create.mock.calls.map(([args]) => args.metadata.orderId);
  expect(new Set(ids).size).toBe(1);
  expect(create.mock.calls[0]?.[1]?.idempotencyKey).toEqual(expect.any(String));
  expect(new Set(payloads.map(p => p.url)).size).toBe(1);
});
test("RISK-04: arbitrary caller origin cannot control processor success/cancel redirects", async () => {
  state.allow=true;
  await checkout(await approved(), "https://attacker.fixture.invalid");
  expect(create).toHaveBeenCalledOnce();
  for (const [args] of create.mock.calls) {
    expect(new URL(args.success_url).hostname).not.toBe("attacker.fixture.invalid");
    expect(new URL(args.cancel_url).hostname).not.toBe("attacker.fixture.invalid");
  }
});
test("RISK-09: known pilot school without approved signed agreement cannot start payment", async () => {
  const calls = create.mock.calls.length;
  const res = await checkout(await approved("ladue-rams"));
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(create.mock.calls.length).toBe(calls);
});
test("RISK-10: malformed proof bytes and empty part manifest cannot be accepted into purchase path", () => {
  const result=checkSubmission({school,designName:"fake proof",printPng:"data:image/png;base64,YWJj",design:{slots:{}},partsList:{rows:[]},panels:[]});
  expect(result.ok).toBe(false);
});