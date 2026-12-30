import { beforeEach, expect, test, vi } from "vitest";
import Stripe from "stripe";
import { randomUUID } from "node:crypto";
const state = vi.hoisted(() => ({ retrieve: vi.fn(), fulfill: vi.fn() }));
// SDK signs/verifies locally; no actual key or network call.
const stripe = new Stripe("sk_test_msf_release_fixture_only");
vi.mock("@/lib/stripe", () => ({ getStripe: () => ({ webhooks: stripe.webhooks, checkout: { sessions: { retrieve: state.retrieve } } }) }));
vi.mock("@/lib/order/fulfill-school", () => ({ fulfillSchoolOrder: state.fulfill }));
vi.mock("@/lib/order/fulfill", () => ({ fulfillOrder: vi.fn(), fulfillCart: vi.fn() }));
const secret = "whsec_msf_release_fixture_only";
beforeEach(() => {
  process.env.STRIPE_WEBHOOK_SECRET = secret;
  // Explicitly a synthetic test-mode event. This fake key is never provided to a real client.
  process.env.STRIPE_SECRET_KEY = "sk_test_msf_release_fixture_only";
  state.retrieve.mockReset();
  state.fulfill.mockReset().mockResolvedValue("sent");
});
function sample(payment_status: string, livemode: boolean) {
  const orderId = randomUUID();
  return { id: "evt_" + randomUUID().replaceAll("-", ""), type: "checkout.session.completed", livemode, created: Math.floor(Date.now()/1000), data: { object: { id: "cs_fixture_" + orderId, livemode, payment_status, amount_total: 2495, metadata: { kind:"school-frame",orderId,school:"marquette-mustangs" } } } };
}
async function call(event: ReturnType<typeof sample>, valid = true) {
  const payload = JSON.stringify(event);
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: valid ? secret : "wrong_fixture_key" });
  state.retrieve.mockResolvedValue(event.data.object);
  return (await import("@/app/api/stripe/webhook/route")).POST(new Request("http://127.0.0.1:8831/api/stripe/webhook", { method:"POST", headers:{"stripe-signature":signature}, body:payload }));
}
test("WEBHOOK-01: invalid signature cannot reach fulfillment", async () => {
  expect((await call(sample("paid",false),false)).status).toBe(400);
  expect(state.fulfill).not.toHaveBeenCalled();
});
test("WEBHOOK-02: unpaid session cannot reach fulfillment", async () => {
  await call(sample("unpaid",false));
  expect(state.fulfill).not.toHaveBeenCalled();
});
test("WEBHOOK-RISK-07: signed unknown payment status cannot reach fulfillment", async () => {
  await call(sample("unknown",false));
  expect(state.fulfill).not.toHaveBeenCalled();
});
test("WEBHOOK-RISK-08: signed live-mode callback cannot reach test-mode fulfillment", async () => {
  await call(sample("paid",true));
  expect(state.fulfill).not.toHaveBeenCalled();
});