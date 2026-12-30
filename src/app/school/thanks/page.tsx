import Link from "next/link";
import {operatorContext,pilotForOrdinaryOrder,pilotReport} from "@/lib/live-pilot/store";
import { MsfPageShell, msfMetadata } from "@/components/school/MsfPageShell";
import { ShareYourFrame } from "@/components/school/ShareYourFrame";
import { OrderFulfiller, type FulfillMessages } from "@/components/site/thanks/OrderFulfiller";
import { SITE_URL } from "@/config/season";
import { MSF_THANKS_PATH, MSF_WARRANTY_PATH } from "@/content/msf-pages";
import { SCHOOL_CONTACT_EMAIL } from "@/content/school-contact";
import { getSchoolKit } from "@/data/school-kits";
import { firstParam, getOrderView } from "@/lib/order/thanks-order";

// ─── Where a parent lands after paying for a school frame ────────────────────
//
// The school checkout's `success_url`. It used to be the holiday /thanks, in the
// Festive Frames sticker chrome with the holiday inbox in its footer: the first
// page every paying parent would see once SCHOOL_CHECKOUT_OPEN flips. Same order
// logic (`lib/order/thanks-order`), MySchoolFrame's own page.
//
// Only a session Stripe calls settled is spoken of as an order; anything else gets
// "we couldn't find that order" and a way back to the builder.

export const metadata = msfMetadata({
  title: "Your order",
  description: "Your MySchoolFrame order: what happens next, and who to write to.",
  path: MSF_THANKS_PATH,
  index: false,
});

// Per-request session id; never prerendered (and never calls Stripe at build).
export const dynamic = "force-dynamic";

const MESSAGES: FulfillMessages = {
  working: "Getting your proof ready and sending it to your inbox…",
  done: "Your proof is on its way to your email, and your frame is now in line to be printed.",
  failed:
    "Your payment went through and your order is with us. We're still getting your proof ready, so if it doesn't reach your inbox soon, just reply to your receipt or write to us at",
};

export default async function MsfThanksPage({
  searchParams,
}: {
  searchParams: Promise<{ session_id?: string | string[]; order?: string | string[] }>;
}) {
  const params = await searchParams;
  const sessionId = firstParam(params.session_id);
  const orderId = firstParam(params.order);
  // The immutable local binding is authoritative for a controlled test even
  // while provider verification is pending or the provider is unavailable.
  const localPilot=orderId&&sessionId&&/^[a-f0-9-]{36}$/i.test(orderId)?await pilotForOrdinaryOrder(orderId).catch(()=>null):null;
  const privateGate=<MsfPageShell title="Controlled checkout test"><p>Sign in with the authorized operator account to view the test verification.</p><Link href="/portal">Sign in</Link></MsfPageShell>;
  if(localPilot){
    const actor=await operatorContext().catch(()=>null);
    if(!actor||actor.email!==localPilot.invite.email||localPilot.order.session_id!==sessionId)return privateGate;
    const pilot=await pilotReport(actor,localPilot.order.id).catch(()=>null);
    if(!pilot||pilot.order.session_id!==sessionId||pilot.order.ordinary_order_id!==orderId)return privateGate;
    const verified=pilot.order.status==="zero_held"&&pilot.order.stripe_amount_cents===0;
    const exception=pilot.order.status==="exception_held";
    const verifiedTotal=verified&&typeof pilot.order.stripe_amount_cents==="number"
      ?new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(pilot.order.stripe_amount_cents/100):null;
    return <MsfPageShell eyebrow={verified?"Verified internal test":exception?"Verification exception":"Verification pending"}
      title={verified?"Your no-charge test checkout is confirmed.":exception?"Your test checkout needs review.":"Your test checkout is awaiting verification."}>
      <p>Internal nonfundraising test. No school agreement, school credit or payout. No manufacturing is authorized; nothing will be printed or shipped.</p>
      {verified?<p>Verified total: {verifiedTotal}. No payment was collected. Order details will be on your receipt once it is issued.</p>:exception?<p>The actual Stripe total or checkout details could not be verified. The test is held for manual review; do not retry or assume that no payment occurred.</p>:<p>Awaiting verification of the actual Stripe total. A no-charge completion and receipt are not yet confirmed.</p>}
      <p>Order reference: {orderId}</p>
      {verified?<p>Receipt status: {pilot.order.receipt_state}. Receipt provider acceptance is not proof of inbox delivery.</p>:<p>No verified receipt is available yet.</p>}
      <Link href="/portal">Return to order dashboard</Link>
    </MsfPageShell>;
  }
  const order = sessionId ? await getOrderView(sessionId) : null;

  if (!order || !order.schoolFrame) {
    return (
      <MsfPageShell title="We couldn't find that order">
        <p>
          This link doesn&apos;t carry an order we can look up. If you&apos;ve just
          checked out, your emailed receipt is the record of it, and if you send
          that to us we&apos;ll track the order down.
        </p>
        <p>
          You can write to us any time at{" "}
          <a href={`mailto:${SCHOOL_CONTACT_EMAIL}`}>{SCHOOL_CONTACT_EMAIL}</a>.
        </p>
        <div className="msf-ctas">
          <Link href="/school#find-my-school" className="msf-btn msf-btn-primary">
            Find your school
          </Link>
        </div>
      </MsfPageShell>
    );
  }

  // Only when the school has a page to point at: sharing a link to a school whose
  // page does not exist is worse than not asking.
  // A provider-marked test without a verified local binding cannot use the
  // normal customer confirmation or fulfillment relay.
  if(order.controlledPilot)return privateGate;
  const kit = order.school ? getSchoolKit(order.school) : undefined;
  const origin = (process.env.SITE_URL || SITE_URL).replace(/\/$/, "");

  return (
    <MsfPageShell eyebrow="Order confirmed" title="Thank you! Your order is in.">
      {orderId && sessionId && (
        <OrderFulfiller
          orderId={orderId}
          sessionId={sessionId}
          supportEmail={SCHOOL_CONTACT_EMAIL}
          messages={MESSAGES}
          className="msf-doc-card"
          style={{}}
        />
      )}
      <h2>What happens next</h2>
      <p>
        We print every frame to order in St.&nbsp;Louis, then ship it to the
        address you gave at checkout. Your emailed receipt has the details.
      </p>
      <p>
        Your frame is covered by our <a href={MSF_WARRANTY_PATH}>one-year warranty</a>.
        If anything goes wrong, write to us at{" "}
        <a href={`mailto:${SCHOOL_CONTACT_EMAIL}`}>{SCHOOL_CONTACT_EMAIL}</a> and
        we&apos;ll make it right.
      </p>
      {kit && (
        <div style={{ marginTop: 32 }}>
          <ShareYourFrame schoolShortName={kit.shortName} schoolUrl={`${origin}/s/${kit.slug}`} />
        </div>
      )}
    </MsfPageShell>
  );
}
