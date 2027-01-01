import { describe, it, expect, vi, beforeEach } from "vitest";

// The school-frame branch is the one that carries the DONATION ATTRIBUTION —
// `metadata.school` is what makes "your club earned $X" a provable number, and
// until now nothing asserted it was ever written. This file also pins the
// parked-checkout lock on the SERVER: a hidden Buy button is not a lock.

const create = vi.fn();
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({ checkout: { sessions: { create } } }),
}));
// A school parts list as the builder saves it: square side badges and the runners'
// direct-print panel parts.
const SQUARE_DRAFT = {
  parts: {
    rows: [
      { pieceId: "hs:orchestra", size: "2.25 x 2.25" },
      { pieceId: "panel:top", size: "11.00 x 0.75" },
    ],
  },
  artifacts: {},
};
// Existing in-memory unit tests cover request, prices and metadata; actual DB campaign/intent/proof
// behavior is independently exercised by qa/release-contract/db.spec.ts.
vi.mock("@/lib/school-designs/purchase-proof",()=>({validPurchaseProof:async()=>true}));
vi.mock("@/lib/school-designs/checkout-intent",()=>({
 schoolCampaignOpen:async(school:string|null)=>!!school,
 SchoolCheckoutBlocked:class extends Error {},
 bindSchoolCheckoutSession:async()=>{},
 reserveSchoolCheckout:async(input:{rev:{designId:string;n:number;proof:{sha256:string};school:string|null};donationCents:number;giftCents:number;anonId:string|null;placement:string|null})=>{
  const {createSchoolOrder}=await import("@/lib/school-designs/orders");
  const order=await createSchoolOrder({designId:input.rev.designId,revision:input.rev.n,proofSha256:input.rev.proof.sha256,school:input.rev.school,donationCents:input.donationCents,giftCents:input.giftCents,anonId:input.anonId,placement:input.placement});
  return {orderId:order.orderId,sessionUrl:null,idempotencyKey:"fixture:"+order.orderId};
 }
}));
const getDraft = vi.fn();
vi.mock("@/lib/order/store", () => ({
  getDraft: (...a: unknown[]) => getDraft(...a),
  saveCartDraft: vi.fn(),
}));

function req(body: unknown): Request {
  return new Request("http://localhost:3000/api/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("MSF_ORDINARY_TAX_CONFIG_VERIFIED","true");
  vi.stubEnv("MSF_DASHBOARDS_ENABLED","true");vi.stubEnv("MSF_DASHBOARD_ACTIONS_ENABLED","true");vi.stubEnv("MSF_DASHBOARD_FINANCE_ENABLED","true");vi.stubEnv("MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED","true");
  vi.stubEnv("MSF_DASHBOARD_PREVIEW","false");
  create.mockReset();
  create.mockResolvedValue({ url: "https://checkout.stripe.test/s" });
  getDraft.mockReset();
  getDraft.mockResolvedValue(SQUARE_DRAFT);
  vi.resetModules();
});

// A school order is ONE approved revision of a saved design, named by the token
// that proves the browser holds it. These tests save real revisions in the memory
// store (lib/school-designs) and approve them — or deliberately do not.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

async function savedRevision(o: {
  parts?: unknown;
  design?: unknown;
  artworkRights?: unknown;
  school?: string;
  approve?: boolean;
} = {}): Promise<{ token: string; revision: number; code: string; proofSha: string }> {
  const { saveSchoolDesign, approveRevision, getRevisionByToken } = await import("@/lib/school-designs/store");
  const saved = await saveSchoolDesign({
    school: o.school ?? "sluh-jr-bills",
    contact: null,
    revision: {
      design: o.design ?? { designName: "Miller", slots: {} },
      parts: o.parts === undefined ? SQUARE_DRAFT.parts : o.parts,
      proof: { name: "OVERVIEW", dataUrl: PNG },
      panels: [],
      artworkRights: o.artworkRights ?? null,
      variant: "flush",
      createdBy: "parent",
    },
  });
  if (o.approve !== false) {
    await approveRevision(saved!.token, saved!.revision, { wordingVersion: "test", ip: null, userAgent: null });
  }
  const rev = await getRevisionByToken(saved!.token, saved!.revision);
  return { token: saved!.token, revision: saved!.revision, code: saved!.code, proofSha: rev!.proof.sha256 };
}

// Who may buy is ONE answer (lib/school-checkout-access), shared with the page
// that shows Buy. These tests set that answer; its own test covers how it is made.
const checkoutAccess = (a: "open" | "staff" | "closed") =>
  vi.doMock("@/lib/school-checkout-access", () => ({ schoolCheckoutAccess: async () => a }));
const openCheckout = () => checkoutAccess("open");

describe("POST /api/checkout — school-frame", () => {
  it("refuses a school order on the server while checkout is parked (the client hides the button; this is the lock)", async () => {
    checkoutAccess("closed");
    const { POST } = await import("./route");
    const { token, revision } = await savedRevision();
    const res = await POST(req({ kind: "school-frame", token, revision }));
    expect(res.status).toBe(409);
    expect(create).not.toHaveBeenCalled();
  });

  it("takes the order from signed-in STAFF while parked: the live launch test", async () => {
    checkoutAccess("staff");
    const { POST } = await import("./route");
    const { token, revision } = await savedRevision();
    const res = await POST(req({ kind: "school-frame", token, revision }));
    expect(res.status).toBe(200);
    expect(create).toHaveBeenCalledOnce();
  });

  it("sells the frame and shipping AS the fixed MySchoolFrame products, so a coupon limited to them works here only; the gift stays a one-off line no code can reach", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const { schoolStripeProducts, schoolOffer } = await import("@/config/offers");
    const { token, revision } = await savedRevision();
    expect((await POST(req({ kind: "school-frame", token, revision, giftCents: 500 }))).status).toBe(200);
    const [frame, shipping, gift] = create.mock.calls[0][0].line_items;
    expect(frame.price_data).toEqual({ currency: schoolOffer.currency, unit_amount: schoolOffer.schoolPrice, tax_behavior:"exclusive", product: schoolStripeProducts.frame });
    expect(shipping.price_data.product).toBe(schoolStripeProducts.shipping);
    expect(shipping.price_data.product_data).toBeUndefined();
    expect(gift.price_data.product).toBeUndefined();
    expect(Object.values(schoolStripeProducts)).not.toContain(gift.price_data.product);
    expect(create.mock.calls[0][0].allow_promotion_codes).toBe(true);
    expect(create.mock.calls[0][0].automatic_tax).toEqual({enabled:true});
    expect(shipping.price_data.tax_behavior).toBe("exclusive");
    expect(gift.price_data.product_data.tax_code).toBe("txcd_90000001");
    expect(gift.price_data.tax_behavior).toBe("exclusive");
  });

  it("refuses a revision the parent has NOT approved", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const { token, revision } = await savedRevision({ approve: false });
    const res = await POST(req({ kind: "school-frame", token, revision }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/approve/i);
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a token that does not open the design, and ignores a browser-made order id", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const { revision } = await savedRevision();
    const res = await POST(req({ kind: "school-frame", token: "Q".repeat(43), revision, orderId: "o1" }));
    expect(res.status).toBe(409);
    expect(create).not.toHaveBeenCalled();
  });

  it("creates the order on the SERVER for the approved revision, and names the exact proof in Stripe", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const { schoolOffer } = await import("@/config/offers");
    const { __memSchoolOrdersForTest } = await import("@/lib/school-designs/orders");
    const { token, revision, code, proofSha } = await savedRevision();
    const res = await POST(req({ kind: "school-frame", token, revision, orderId: "o1" }));
    expect(res.status).toBe(200);
    const args = create.mock.calls[0][0];
    expect(args.metadata).toMatchObject({
      kind: "school-frame",
      design: code,
      revision: String(revision),
      proofSha256: proofSha,
      school: "sluh-jr-bills",
      donationCents: String(schoolOffer.schoolDonationCents),
    });
    expect(args.metadata.orderId).not.toBe("o1");
    const order = __memSchoolOrdersForTest.get(args.metadata.orderId)!;
    expect(order).toMatchObject({ status: "awaiting_payment", revision, proofSha256: proofSha });
    // A paying parent comes back to MySchoolFrame's own confirmation page.
    const { MSF_THANKS_PATH } = await import("@/content/msf-pages");
    expect(new URL(args.success_url).pathname).toBe(MSF_THANKS_PATH);
  });

  it("records the artwork attestation SAVED with the design on the payment", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const acceptedAt = Date.UTC(2026, 8, 13, 14, 30);
    const { token, revision } = await savedRevision({
      design: { slots: { a: { image: { url: "data:x", fullResId: "p1" } } } },
      artworkRights: { version: "2026-09-13", acceptedAt },
    });
    await POST(req({ kind: "school-frame", token, revision, artUploaded: false }));
    expect(create.mock.calls[0][0].metadata).toMatchObject({
      artUploaded: "yes",
      artRights: `2026-09-13@${new Date(acceptedAt).toISOString()}`,
    });
  });

  it("marks a library-only order rather than saying nothing about its artwork", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const { token, revision } = await savedRevision();
    await POST(req({ kind: "school-frame", token, revision }));
    expect(create.mock.calls[0][0].metadata).toMatchObject({ artUploaded: "no", artRights: "n/a" });
  });

  it("refuses a revision carrying a non-square badge", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const { token, revision } = await savedRevision({ parts: { rows: [{ pieceId: "hs:crest", size: "2.25 x 4.50" }] } });
    const res = await POST(req({ kind: "school-frame", token, revision }));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/square/i);
    expect(json.nonSquare).toEqual(["hs:crest (2.25 x 4.50)"]);
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a revision with no parts list: a paid order must be producible", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const { token, revision } = await savedRevision({ parts: null });
    const res = await POST(req({ kind: "school-frame", token, revision }));
    expect(res.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });
  // ── The parent's optional gift to the school (config/offers `schoolGift`) ──
  it("no gift by default: no gift line, and the order records none", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const { __memSchoolOrdersForTest } = await import("@/lib/school-designs/orders");
    const { token, revision } = await savedRevision();
    expect((await POST(req({ kind: "school-frame", token, revision }))).status).toBe(200);
    const args = create.mock.calls[0][0];
    expect(args.line_items).toHaveLength(2);
    expect(args.metadata.giftCents).toBe("0");
    expect(args.allow_promotion_codes).toBe(true);
    expect(args.automatic_tax).toEqual({enabled:true});
    expect(args.metadata.taxContract).toBe("exclusive-v1");
    expect(__memSchoolOrdersForTest.get(args.metadata.orderId)!.giftCents).toBe(0);
  });

  it("a gift rides on its own receipt line, in Stripe's metadata and on the order, apart from the set $5", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const { schoolOffer } = await import("@/config/offers");
    const { __memSchoolOrdersForTest } = await import("@/lib/school-designs/orders");
    const { token, revision } = await savedRevision();
    expect((await POST(req({ kind: "school-frame", token, revision, giftCents: 1000 }))).status).toBe(200);
    const args = create.mock.calls[0][0];
    const line = args.line_items[2];
    expect(line.price_data.unit_amount).toBe(1000);
    expect(line.price_data.product_data.name).toMatch(/^Gift to /);
    expect(line.price_data.product_data.description).toMatch(/not tax-deductible/i);
    expect(args.metadata).toMatchObject({ giftCents: "1000", donationCents: String(schoolOffer.schoolDonationCents) });
    const order = __memSchoolOrdersForTest.get(args.metadata.orderId)!;
    expect(order).toMatchObject({ giftCents: 1000, donationCents: schoolOffer.schoolDonationCents });
  });

  it("takes the cap exactly and refuses anything that is not whole dollars up to it", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const { token, revision } = await savedRevision();
    expect((await POST(req({ kind: "school-frame", token, revision, giftCents: 25000 }))).status).toBe(200);
    for (const giftCents of [25100, 1050, 50, -500, 10.5, "1000", true]) {
      const res = await POST(req({ kind: "school-frame", token, revision, giftCents }));
      expect(res.status, `giftCents ${JSON.stringify(giftCents)}`).toBe(400);
    }
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("refuses a gift on a design with no school: there is nobody to give it to", async () => {
    openCheckout();
    const { POST } = await import("./route");
    const { saveSchoolDesign, approveRevision } = await import("@/lib/school-designs/store");
    const saved = await saveSchoolDesign({
      school: null,
      contact: null,
      revision: {
        design: { designName: "Lab", slots: {} },
        parts: SQUARE_DRAFT.parts,
        proof: { name: "OVERVIEW", dataUrl: PNG },
        panels: [],
        artworkRights: null,
        variant: "flush",
        createdBy: "parent",
      },
    });
    await approveRevision(saved!.token, saved!.revision, { wordingVersion: "test", ip: null, userAgent: null });
    const res = await POST(req({ kind: "school-frame", token: saved!.token, revision: saved!.revision, giftCents: 500 }));
    expect(res.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("Retired holiday routes cannot open untaxed checkout",()=>{
 it("blocks ordinary provider creation when tax configuration is not verified",async()=>{
  vi.stubEnv("MSF_ORDINARY_TAX_CONFIG_VERIFIED","");
  checkoutAccess("open");const {POST}=await import("./route");
  const {token,revision}=await savedRevision();
  expect((await POST(req({kind:"school-frame",token,revision,taxContract:"exclusive-v1",MSF_ORDINARY_TAX_CONFIG_VERIFIED:true,automatic_tax:{enabled:true}}))).status).toBe(409);
  expect(create).not.toHaveBeenCalled();
 });
 it("tax readiness alone cannot start paid checkout with payment event capture disabled",async()=>{
  vi.stubEnv("MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED","false");
  checkoutAccess("open");const {POST}=await import("./route");
  const {token,revision}=await savedRevision();
  expect((await POST(req({kind:"school-frame",token,revision}))).status).toBe(409);
  expect(create).not.toHaveBeenCalled();
 });
 for(const body of [{kind:"custom-frame",orderId:"old-fixture"},{kind:"cart",lines:[{orderId:"old-fixture",quantity:1}]}]){
  it("rejects retired "+body.kind+" before any provider session",async()=>{
   checkoutAccess("open");
   const {POST}=await import("./route");
   expect((await POST(req(body))).status).toBe(410);
   expect(create).not.toHaveBeenCalled();
  });
 }
});
