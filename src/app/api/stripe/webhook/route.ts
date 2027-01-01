// ─────────────────────────────────────────────────────────────
// POST /api/stripe/webhook  —  Stripe event receiver.
//
// Verifies the Stripe signature against the RAW request body and the
// STRIPE_WEBHOOK_SECRET. On checkout.session.completed it logs a
// structured order record so Henry can prep and ship orders. On
// charge.refunded it marks a fully refunded school order, which takes it out of
// its school's total (see handleRefund).
//
// IMPORTANT: signature verification requires the unparsed body. We read
// request.text() and never request.json() here.
// ─────────────────────────────────────────────────────────────

import { NextResponse } from "next/server";
import type Stripe from "stripe";

import { getStripe } from "@/lib/stripe";
import { PILOT_KIND } from "@/lib/live-pilot/policy";
import { settleLivePilot } from "@/lib/live-pilot/settle";
import { stripeLiveMode, matchesSchoolCheckoutSession } from "@/lib/school-designs/checkout-intent";
import {ORDINARY_TAX_CONTRACT,validTaxRefund} from "@/lib/school-designs/ordinary-tax";
import { fulfillOrder, fulfillCart, type FulfillResult } from "@/lib/order/fulfill";
import { fulfillSchoolOrder, type SchoolFulfillResult } from "@/lib/order/fulfill-school";
import { recordProcessorFact, recordOrdinaryTaxProcessorFact } from "@/lib/dashboard/processor";
import { portalActionsEnabled } from "@/lib/dashboard/db";
const msfProcessorEventsEnabled=()=>portalActionsEnabled()&&process.env.MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED === "true";
import { markSchoolOrderRefunded } from "@/lib/school-designs/orders";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<NextResponse> {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return NextResponse.json(
      { error: "Stripe not configured" },
      { status: 500 },
    );
  }

  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch {
    return NextResponse.json(
      { error: "Stripe not configured" },
      { status: 500 },
    );
  }

  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  // Raw body is mandatory for signature verification.
  const rawBody = await request.text();

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid signature";
    console.error("[stripe-webhook] Signature verification failed:", message);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  const mode=stripeLiveMode();
  if(mode===null||event.livemode!==mode)return NextResponse.json({error:"Processor mode mismatch"},{status:400});
  if (event.type === "charge.refunded") {
    return handleRefund(stripe, event.data.object as Stripe.Charge, event);
  }

  if (event.type === "charge.dispute.created" || event.type === "charge.dispute.closed") { return handleDispute(stripe,event); }
  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;
    const metadata = session.metadata ?? {};
    // Separate controlled pilot: never fall through to ordinary fulfillment.
    if(metadata.kind===PILOT_KIND){
      try{return await settleLivePilot(stripe,session)?NextResponse.json({received:true}):redeliver();}
      catch{return redeliver();}
    }

    // This Stripe account is SHARED with Still Beside Me (stillbesideme.com),
    // and Stripe fans every checkout.session.completed out to BOTH sites'
    // webhook endpoints. Every live Festive Frames session carries
    // metadata.kind ("custom-frame" | "cart" — the kit path is retired), so a
    // session without a recognized kind is another site's sale and must be
    // ignored. Before this guard, a Still Beside Me pet-tribute order fell
    // through to a generic branch here and sent bogus Festive Frames order
    // emails (2026-07-19).
    if (metadata.kind !== "custom-frame" && metadata.kind !== "cart" && metadata.kind !== "school-frame") {
      console.log(
        `[stripe-webhook] ignoring session ${session.id}: no Festive Frames metadata.kind` +
          (metadata.orderId ? " (has orderId — likely Still Beside Me)" : ""),
      );
      return NextResponse.json({ received: true }, { status: 200 });
    }

    // Only fulfill PAID sessions. `completed` ≈ paid for US card checkout, but an
    // async/delayed or failed payment can emit `completed` while unpaid — never
    // produce a free order. (The /thanks relay enforces the same gate.)
    if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") {
      console.warn(`[stripe-webhook] session ${session.id} completed but UNPAID; skipping fulfillment.`);
      return NextResponse.json({ received: true }, { status: 200 });
    }

    // ── The fundraiser. There is no separate ledger to write: a school's total is
    // SUMMED from its orders (lib/school-designs/orders), and fulfillSchoolOrder
    // records the payment on the order as its first step, before and
    // independently of producing it. A 100%-off order records
    // `no_payment_required` and so credits the school nothing.

    // ── MySchoolFrame order: an approved, immutable revision (lib/order/
    // fulfill-school). Its own path since 2026-09-25 — it never reads a draft.
    if (metadata.kind === "school-frame" && metadata.orderId) {
      try {
        // collected_information.shipping_details is embedded on the Checkout Session.
        // For new tax orders, never request an undocumented expansion of that object.
        const full = metadata.taxContract===ORDINARY_TAX_CONTRACT
          ? await stripe.checkout.sessions.retrieve(session.id)
          : await stripe.checkout.sessions.retrieve(session.id,{expand:["collected_information.shipping_details"]});
        if(full.livemode!==mode||full.id!==session.id||full.payment_status!=="paid"&&full.payment_status!=="no_payment_required"||!await matchesSchoolCheckoutSession(full))return redeliver();
        const result = await fulfillSchoolOrder(full);
        console.log(`[stripe-webhook] school order ${metadata.orderId} via webhook: ${result}`);
        if (!schoolSettled(result)) return redeliver();
      } catch (err) {
        console.error("[stripe-webhook] school order fulfillment failed:", err);
        return redeliver();
      }
      return NextResponse.json({ received: true }, { status: 200 });
    }

    // ── Custom builder order: fulfill from the in-memory draft (backup to the
    // /thanks relay). fulfillOrder is idempotent, so whichever trigger fires
    // second is a no-op. Production/customer emails are handled there.
    if (metadata.kind === "custom-frame" && metadata.orderId) {
      try {
        // Expand the shipping address so fulfillOrder's emails get a real
        // "Ship to" block — it lives at collected_information.shipping_details
        // on the pinned API version and must be expanded to populate.
        const full = await stripe.checkout.sessions.retrieve(session.id, {
          expand: ["collected_information.shipping_details"],
        });
        const result = await fulfillOrder(metadata.orderId, full);
        console.log(`[stripe-webhook] custom order ${metadata.orderId} fulfill via webhook: ${result}`);
        if (!fulfilled(result)) return redeliver();
      } catch (err) {
        console.error("[stripe-webhook] custom order fulfillment failed:", err);
        return redeliver();
      }
      return NextResponse.json({ received: true }, { status: 200 });
    }

    // ── Multi-design cart order: fulfill from the server-side cart draft
    // (backup to the /thanks relay). fulfillCart is idempotent (claim keyed by
    // cartId), so whichever trigger fires second is a no-op.
    if (metadata.kind === "cart" && metadata.cartId) {
      try {
        const full = await stripe.checkout.sessions.retrieve(session.id, {
          expand: ["collected_information.shipping_details"],
        });
        const result = await fulfillCart(metadata.cartId, full);
        console.log(`[stripe-webhook] cart ${metadata.cartId} fulfill via webhook: ${result}`);
        if (!fulfilled(result)) return redeliver();
      } catch (err) {
        console.error("[stripe-webhook] cart fulfillment failed:", err);
        return redeliver();
      }
      return NextResponse.json({ received: true }, { status: 200 });
    }

    // A recognized kind with a missing id (orderId/cartId) is a malformed
    // session from our own checkout — log loudly; nothing can be fulfilled.
    console.error(
      `[stripe-webhook] session ${session.id} has kind=${metadata.kind} but no order/cart id; nothing fulfilled.`,
    );
  }

  return NextResponse.json({ received: true }, { status: 200 });
}

/**
 * Did this trigger leave the order produced? "sent" and "already" (another
 * trigger won) are done. "failed" and "no-payload" are NOT — the claim has been
 * released and a human alerted, and a 200 here would tell Stripe to stop
 * retrying, leaving the parent's reload of the thanks page as the only other
 * way the order ever reaches the printer. A redelivery is safe: the claim is
 * idempotent and so is the school ledger.
 */
function fulfilled(result: FulfillResult): boolean {
  return result === "sent" || result === "already";
}

/**
 * Is there nothing more a redelivery could do for this school order? Sent, done
 * by another trigger, HELD for a person (a retry would only hold it again), or
 * naming no order at all (alerted; a retry cannot conjure one). "in-progress"
 * (another attempt holds the claim — possibly a crashed one whose claim will
 * expire) and "failed" come back later.
 */
function schoolSettled(result: SchoolFulfillResult): boolean {
  return result === "sent" || result === "already" || result === "held" || result === "no-order";
}

/** Ask Stripe to deliver this event again (it retries non-2xx for up to 3 days). */
function redeliver(): NextResponse {
  return NextResponse.json({ received: true, retry: true }, { status: 500 });
}

/**
 * A refund takes the order back out of what the school raised.
 *
 * Without this, a refunded frame stayed in the ledger and the club was still told
 * it earned that order's donation. Only a FULL refund counts: a partial one (a
 * shipping credit, a damaged-part discount) is still a frame that sold, so it
 * keeps its donation and is only logged for a human to judge.
 *
 * A charge does not carry our metadata; the Checkout Session that took the
 * payment does, so the session is looked up by its payment intent. The account
 * is shared with Still Beside Me, so anything that is not a school frame is
 * ignored exactly as the completed branch ignores it. A lookup that fails asks
 * Stripe to redeliver; the ledger mark is idempotent, so a retry is safe.
 *
 * Needs `charge.refunded` ticked on the webhook endpoint in the Stripe dashboard.
 */
async function handleRefund(stripe: Stripe, charge: Stripe.Charge, event: Stripe.Event): Promise<NextResponse> {
  const ok = NextResponse.json({ received: true }, { status: 200 });
  // We cannot skip lookup just because finance actions are paused: a paid tax
  // contract may have been created earlier. Resolve its bound identity before deciding.
  const paymentIntent =
    typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
  if (!paymentIntent) return ok;

  let session: Stripe.Checkout.Session | undefined;
  try {
    const found = await stripe.checkout.sessions.list({ payment_intent: paymentIntent, limit: 1 });
    session = found.data[0];
  } catch (err) {
    console.error("[stripe-webhook] refund: session lookup failed:", err instanceof Error ? err.message : err);
    return redeliver();
  }
  const metadata = session?.metadata ?? {};
  if (metadata.kind !== "school-frame" || !metadata.orderId) return ok;

  // The order row exists from checkout, so this finds it even when Stripe delivers
  // the refund before the purchase (review 2026-09-25, #7). A storage failure asks
  // Stripe to redeliver; the mark is idempotent.
  try {
    // Ordinary tax settlements require the same full collected shipping details as
    // the completed event, even when Charge lookup only returned a shallow session.
    if(session?.metadata?.taxContract===ORDINARY_TAX_CONTRACT){
      const originalId=session.id;
      session=await stripe.checkout.sessions.retrieve(originalId);
      if(session.id!==originalId||(typeof session.payment_intent==="string"?session.payment_intent:session.payment_intent?.id)!==paymentIntent||!validTaxRefund(session.amount_total,charge.amount_refunded,charge.refunded))return redeliver();
    }
    const taxContract=session?.metadata?.taxContract===ORDINARY_TAX_CONTRACT;
    if(!taxContract&&!charge.refunded&&!msfProcessorEventsEnabled())return ok; // legacy behavior
    if(!session||!await matchesSchoolCheckoutSession(session))return redeliver();
    if(taxContract)await recordOrdinaryTaxProcessorFact(metadata.orderId,event.id,charge.refunded?"full_refund":"partial_refund",charge.amount_refunded,event.created);
    else if(msfProcessorEventsEnabled())await recordProcessorFact(metadata.orderId,event.id,charge.refunded?"full_refund":"partial_refund",charge.amount_refunded,event.created);
    if(!charge.refunded)return ok;
    const marked = await markSchoolOrderRefunded(metadata.orderId);
    console.log(
      marked
        ? `[stripe-webhook] school order ${metadata.orderId} (${metadata.school ?? "?"}) refunded; out of the school's total.`
        : `[stripe-webhook] school order ${metadata.orderId} refunded but no such order exists.`,
    );
  } catch (err) {
    console.error("[stripe-webhook] refund: could not mark the order:", err instanceof Error ? err.message : err);
    return redeliver();
  }
  return ok;
}

async function handleDispute(stripe:Stripe,event:Stripe.Event):Promise<NextResponse>{
 const d=event.data.object as Stripe.Dispute;
 const pi=typeof d.payment_intent==="string"?d.payment_intent:d.payment_intent?.id;
 if(!pi)return NextResponse.json({received:true});
 try{
 let s=(await stripe.checkout.sessions.list({payment_intent:pi,limit:1})).data[0];
 if(s?.metadata?.kind!=="school-frame"||!s.metadata.orderId)return NextResponse.json({received:true});
 if(s.metadata.taxContract===ORDINARY_TAX_CONTRACT){
   const originalId=s.id;
   s=await stripe.checkout.sessions.retrieve(originalId);
   if(s.id!==originalId||(typeof s.payment_intent==="string"?s.payment_intent:s.payment_intent?.id)!==pi)return redeliver();
 }
 const taxContract=s.metadata?.taxContract===ORDINARY_TAX_CONTRACT;
 if(!taxContract&&!msfProcessorEventsEnabled())return NextResponse.json({received:true});
 if(!await matchesSchoolCheckoutSession(s))return redeliver();
 const kind=d.status==="won"?"dispute_won":d.status==="lost"?"dispute_lost":"dispute_open";
 if(taxContract)await recordOrdinaryTaxProcessorFact(s.metadata!.orderId,event.id,kind,d.amount,event.created);
 else await recordProcessorFact(s.metadata!.orderId,event.id,kind,d.amount,event.created);
 return NextResponse.json({received:true});
 }catch{return redeliver();}
}
