// ─────────────────────────────────────────────────────────────
// POST /api/checkout  —  the checkout entry point.
//
// Festive Frames is DESIGN-FIRST. The only live checkout is the
// design-backed custom frame: the builder renders a real design + artifacts,
// stashes them (server draft + localStorage relay), then calls this with
// `kind: "custom-frame"` and an orderId. The amount is ALWAYS re-derived here
// from @/config/offers — never read from the request body.
//
// The legacy "buy a kit" path (selection/kitIds → instant Stripe checkout for a
// pre-made kit) is RETIRED: it could charge for a frame that was never designed.
// Any request that isn't `kind: "custom-frame"` now returns 410 Gone. The
// multi-design cart (`kind: "cart"`) lands in a follow-up phase.
// ─────────────────────────────────────────────────────────────

import { NextResponse } from "next/server";
import type Stripe from "stripe";

import { getStripe } from "@/lib/stripe";
import { ORDINARY_TAX_CONTRACT, ordinaryTaxConfigured } from "@/lib/school-designs/ordinary-tax";
import { enabled as livePilotEnabled } from "@/lib/live-pilot/policy";
import { startLivePilot } from "@/lib/live-pilot/checkout";
import { nonSquareBadgeRows, SCHOOL_BADGES_ARE_SQUARE, SQUARE_RULE_MESSAGE } from "@/lib/order/square-badges";
import { offer, priceForFramesCents, MAX_CART_FRAMES, schoolOffer, schoolStripeProducts, coerceSchoolGiftCents, formatUsd, schoolGift } from "@/config/offers";
import { schoolCheckoutAccess } from "@/lib/school-checkout-access";
import { resolveSchoolKit } from "@/data/school-resolve";
import { artworkOrderMetadata, coerceArtworkRights, designHasUploadedArt } from "@/lib/order/artwork-rights";
import { getRevisionByToken } from "@/lib/school-designs/store";
import { reserveSchoolCheckout, bindSchoolCheckoutSession, schoolCampaignOpen, SchoolCheckoutBlocked } from "@/lib/school-designs/checkout-intent";
import { validPurchaseProof } from "@/lib/school-designs/purchase-proof";
import { msfOrigin } from "@/lib/msf-origin";
import { coerceTrack, recordEvent } from "@/lib/school-designs/funnel";
import { SITE_URL, season } from "@/config/season";
import { MSF_THANKS_PATH } from "@/content/msf-pages";
import { HOLIDAY_SHOP_OPEN } from "@/config/holiday-shop";
import { getDraft, saveCartDraft, type CartLineRef } from "@/lib/order/store";

export const runtime = "nodejs";

/**
 * Base origin for success/cancel URLs. The live request origin wins so
 * checkout returns to whatever domain the visitor is actually on; env and
 * the compiled constant are fallbacks. Pricing is unaffected by this.
 */
function getBaseUrl(request: Request): string {
  return request.headers.get("origin") || process.env.SITE_URL || SITE_URL;
}

/** Recheck the two checkout switches immediately before exposing a provider URL
 * (including cached sessions). This stops delivery of a URL when a pause is
 * observed while reservation/creation is in flight. It does not remotely expire
 * links already issued, and cannot make the provider and DB pause atomic. */
async function schoolCheckoutStillOpen(school: string): Promise<boolean> {
  return ordinaryTaxConfigured() && (await schoolCheckoutAccess()) !== "closed" && await schoolCampaignOpen(school);
}
function pausedCheckoutResponse(): NextResponse {
  return NextResponse.json({
    error: "This school's checkout is paused. Your saved design is still available."
  }, { status: 409 });
}
async function returnSchoolCheckoutUrl(school: string, url: string): Promise<NextResponse> {
  if (!await schoolCheckoutStillOpen(school)) return pausedCheckoutResponse();
  return NextResponse.json({ url }, { status: 200 });
}
function badRequest(error: string): NextResponse {
  return NextResponse.json({ error }, { status: 400 });
}

export async function POST(request: Request): Promise<NextResponse> {
  // Parse JSON defensively.
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return badRequest("Invalid request body.");
  }

  if(livePilotEnabled() && (rawBody as Record<string,unknown>)?.kind==="school-frame") return startLivePilot(rawBody as Record<string,unknown>);
  // THE HOLIDAY SHOP IS CLOSED (config/holiday-shop). Only school frames may
  // start a checkout; a holiday order would take money for a frame nobody makes.
  if ((rawBody as Record<string, unknown>)?.kind !== "school-frame" && !HOLIDAY_SHOP_OPEN) {
    return NextResponse.json(
      { error: "Festive Frames is closed. MySchoolFrame lives at myschoolframe.com." },
      { status: 410 },
    );
  }

  // The public checkout switch is checked before constructing any processor client.
  if ((rawBody as Record<string, unknown>)?.kind === "school-frame" && (await schoolCheckoutAccess()) === "closed") {
    return NextResponse.json({error:"School checkout is not open yet. Send your design instead and we will follow up."},{status:409});
  }
  // Ordinary tax configuration must be independently verified before exposing a
  // paid Checkout URL. Controlled Bill-only pilot returns above and does not depend on this gate.
  if ((rawBody as Record<string, unknown>)?.kind === "school-frame" && !ordinaryTaxConfigured()) {
    return NextResponse.json({error:"Checkout setup is not complete. Your saved design remains available."},{status:409});
  }
  // Initialize Stripe lazily; missing key degrades gracefully.
  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch {
    return NextResponse.json({ error: "Stripe not configured" }, { status: 500 });
  }

  const baseUrl = (rawBody as Record<string, unknown>)?.kind === "school-frame" ? msfOrigin() : getBaseUrl(request);

  // ── Custom builder order: one made-to-order frame at the flat single price.
  // Pricing is server-authoritative (offer.singlePrice). allow_promotion_codes
  // exposes the "Add promotion code" field so a 100%-off code can test at $0,
  // while a real customer simply pays. The small orderId rides in metadata; the
  // full design + artifacts are stashed via /api/order/draft + localStorage relay.
  if ((rawBody as Record<string, unknown>)?.kind === "custom-frame") {
    const orderId = (rawBody as Record<string, unknown>).orderId;
    if (typeof orderId !== "string" || !orderId) {
      return badRequest("Missing orderId for custom order.");
    }
    const rawName = (rawBody as Record<string, unknown>).designName;
    const designName = typeof rawName === "string" && rawName.trim() ? rawName.trim().slice(0, 80) : "Custom License Plate Frame";
    try {
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        allow_promotion_codes: true,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: offer.currency,
              unit_amount: offer.singlePrice,
              product_data: { name: designName, description: "Made-to-order custom license plate frame" },
            },
          },
          // Shipping as a LINE ITEM (not a shipping_option) so a 100%-off promo
          // code zeroes the WHOLE order — frame + shipping — for true $0 testing.
          // Real customers (no code) still pay frame + shipping.
          {
            quantity: 1,
            price_data: {
              currency: offer.currency,
              unit_amount: season.flatShippingCents,
              product_data: { name: season.shippingLabel },
            },
          },
        ],
        shipping_address_collection: { allowed_countries: ["US"] },
        success_url: `${baseUrl}/thanks?session_id={CHECKOUT_SESSION_ID}&order=${encodeURIComponent(orderId)}`,
        cancel_url: `${baseUrl}/build`,
        metadata: { kind: "custom-frame", orderId, designName },
      });
      if (!session.url) {
        return NextResponse.json({ error: "Could not start checkout. Please try again." }, { status: 502 });
      }
      return NextResponse.json({ url: session.url }, { status: 200 });
    } catch (err) {
      console.error("[checkout] custom-frame session creation failed:", err);
      return NextResponse.json({ error: "Could not start checkout. Please try again." }, { status: 502 });
    }
  }

  // ── MySchoolFrame order: one school-fundraiser frame, direct-to-parent.
  // Same rails as custom-frame with two differences: the draft must already be
  // stashed (a school design carries print files the builder just rendered —
  // paying for one we can't produce is the cart bug all over again), and the
  // session metadata carries the school slug + per-frame donation so every
  // school's fundraiser take can be totalled straight from Stripe.
  if ((rawBody as Record<string, unknown>)?.kind === "school-frame") {
    // The parked-checkout decision is stated in config/offers and hides the Buy
    // button on the client. A hidden button is not a lock: a direct POST once
    // charged the old placeholder price. The figures are owner-confirmed now, but
    // checkout waits on one end-to-end test payment, and the server holds the
    // same line until then — for everyone but signed-in staff, who run that test
    // (lib/school-checkout-access: the same answer the page used to show Buy).
    if ((await schoolCheckoutAccess()) === "closed") {
      return NextResponse.json(
        { error: "School checkout is not open yet. Send your design instead and we will follow up." },
        { status: 409 },
      );
    }
    // WHAT is being bought: one APPROVED revision of a saved design, named by the
    // token that proves this browser holds it. Never a browser-supplied order id
    // or files — the order is created here, pointing at an immutable revision, so
    // there is nothing to replace once checkout starts (lib/school-designs/orders).
    const body = rawBody as Record<string, unknown>;
    const rev = await getRevisionByToken(String(body.token ?? ""), Number(body.revision));
    if (!rev) {
      return NextResponse.json(
        { error: "We couldn't find your saved design. Please try Buy again." },
        { status: 409 },
      );
    }
    if (!rev.approval || rev.approval.wordingVersion==="live-pilot-test-only-2026-12-30") {
      return NextResponse.json({ error: "Please check and approve your proof first." }, { status: 409 });
    }
    // The parent's optional gift: whole dollars up to the cap, and only to a
    // school — a design with no school has nobody to pass it to.
    const giftCents = coerceSchoolGiftCents(body.giftCents);
    if (giftCents === null) {
      return badRequest(`A gift must be whole dollars, up to ${formatUsd(schoolGift.maxCents)}.`);
    }
    if (giftCents > 0 && !rev.school) {
      return badRequest("A gift needs a school to go to.");
    }
    // THE SQUARE RULE, on the parts list saved with the revision — the same check
    // the save ran. A paid order is the one that reaches a printer, so a revision
    // with no parts list at all is refused too: there is nothing to produce it from.
    const parts = rev.parts as { rows?: unknown; designName?: unknown } | null;
    if (SCHOOL_BADGES_ARE_SQUARE) {
      const rows = parts?.rows;
      const bad = Array.isArray(rows) ? nonSquareBadgeRows(rows) : ["no parts list"];
      if (bad.length > 0) {
        return NextResponse.json({ error: SQUARE_RULE_MESSAGE, nonSquare: bad.slice(0, 12) }, { status: 400 });
      }
    }
    const designName =
      typeof parts?.designName === "string" && parts.designName.trim()
        ? parts.designName.trim().slice(0, 80)
        : "MySchoolFrame";
    if(!await schoolCampaignOpen(rev.school)){
      return NextResponse.json({error:"This school campaign is not approved or is paused."},{status:409});
    }
    if(!await validPurchaseProof(rev)){
      return NextResponse.json({error:"Saved print proof or required panel manifest is invalid. Please rebuild your design."},{status:400});
    }
    const school = rev.school!;
    let orderId:string, idempotencyKey:string;
    try {
      const track=coerceTrack(body.track);
      const reservation=await reserveSchoolCheckout({rev,donationCents:schoolOffer.schoolDonationCents,giftCents,priceCents:schoolOffer.schoolPrice,shippingCents:season.flatShippingCents,taxContract:ORDINARY_TAX_CONTRACT,anonId:track?.anonId??null,placement:track?.placement??null});
      if(reservation.sessionUrl)return await returnSchoolCheckoutUrl(school,reservation.sessionUrl);
      orderId=reservation.orderId;idempotencyKey=reservation.idempotencyKey;
      await recordEvent({kind:"checkout",anonId:track?.anonId,school,placement:track?.placement,orderId});
    } catch (err) {
      if(err instanceof SchoolCheckoutBlocked)return NextResponse.json({error:err.message},{status:409});
      console.error("[checkout] school order reservation failed:", err instanceof Error?err.message:"unknown");
      return NextResponse.json({error:"Could not start checkout safely. Please try again."},{status:503});
    }
    try {
      if (!await schoolCheckoutStillOpen(school)) return pausedCheckoutResponse();
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        // New guest Checkout collects a US shipping address; Stripe calculates tax on that basis.
        automatic_tax: { enabled: true },
        adaptive_pricing: { enabled: false },
        // Retain existing owner-approved fixed-product promotions with optional gifts.
        // A discounted gift itself is held by actual provider-line settlement validation.
        allow_promotion_codes: true,
        line_items: [
          {
            quantity: 1,
            // Sold AS our fixed products (config/offers `schoolStripeProducts`), so a
            // coupon limited to them works here and nowhere else on the shared
            // account. The design's own name is in the metadata and our emails.
            price_data: {
              currency: schoolOffer.currency,
              unit_amount: schoolOffer.schoolPrice,
              tax_behavior: "exclusive",
              product: schoolStripeProducts.frame,
            },
          },
          {
            quantity: 1,
            price_data: {
              currency: schoolOffer.currency,
              unit_amount: season.flatShippingCents,
              tax_behavior: "exclusive",
              product: schoolStripeProducts.shipping,
            },
          },
          // The gift on a line of its own, so the receipt says exactly what it was.
          ...(giftCents > 0
            ? [{
                quantity: 1,
                price_data: {
                  currency: schoolOffer.currency,
                  unit_amount: giftCents,
                  tax_behavior: "exclusive" as const,
                  product_data: {
                    name: `Gift to ${resolveSchoolKit(school)?.schoolName ?? school}`,
                    description: "Your extra gift. All of it goes to the school. Not tax-deductible.",
                    // Verified Stripe category Cash Donation: optional money, no goods purchased in return.
                    // Classification and registration must be confirmed before public checkout opens.
                    tax_code: "txcd_90000001",
                  },
                },
              }]
            : []),
        ],
        shipping_address_collection: { allowed_countries: ["US"] },
        // MySchoolFrame's own confirmation page, not the holiday /thanks.
        success_url: `${baseUrl}${MSF_THANKS_PATH}?session_id={CHECKOUT_SESSION_ID}&order=${encodeURIComponent(orderId)}`,
        cancel_url: school ? `${baseUrl}/s/${school}` : `${baseUrl}/lab/school`,
        metadata: {
          kind: "school-frame",
          taxContract: ORDINARY_TAX_CONTRACT,
          orderId,
          // The exact proof being paid for: production refuses anything else.
          design: rev.code,
          revision: String(rev.n),
          proofSha256: rev.proof.sha256,
          designName,
          school,
          donationCents: String(schoolOffer.schoolDonationCents),
          giftCents: String(giftCents),
          // Who said they had the right to print this — read off the SAVED design,
          // not the request. The payment record is the one artifact that certainly
          // survives, so the attestation rides on it.
          ...artworkOrderMetadata(
            designHasUploadedArt(rev.design as Parameters<typeof designHasUploadedArt>[0]),
            coerceArtworkRights(rev.artworkRights),
          ),
        },
      }, {idempotencyKey});
      if (!session.url) {
        return NextResponse.json({ error: "Could not start checkout. Please try again." }, { status: 502 });
      }
      await bindSchoolCheckoutSession(orderId,{id:session.id,url:session.url,livemode:session.livemode});
      // Keep the immutable provider binding even if a pause occurred mid-flight; reconciliation needs it.
      return await returnSchoolCheckoutUrl(school,session.url);
    } catch (err) {
      console.error("[checkout] school-frame session creation failed:", err);
      return NextResponse.json({ error: "Could not start checkout. Please try again." }, { status: 502 });
    }
  }

  // ── Cart order: one or more designed frames, PAIRS pricing (2-for-$69),
  // checked out in a single Stripe session. The cart *is* the order; a single
  // frame is just a cart of length 1. Pricing is server-authoritative: we
  // re-derive the subtotal from the frame count and apply the bulk savings as a
  // one-off Stripe coupon, so the receipt itemizes each design and the discount.
  if ((rawBody as Record<string, unknown>)?.kind === "cart") {
    const rawLines = (rawBody as Record<string, unknown>).lines;
    if (!Array.isArray(rawLines) || rawLines.length === 0) {
      return badRequest("Your cart is empty.");
    }

    // Validate every line and confirm its design draft still exists server-side.
    const resolved: { orderId: string; quantity: number; name: string }[] = [];
    let frames = 0;
    for (const raw of rawLines) {
      const orderId = (raw as Record<string, unknown>)?.orderId;
      const qtyRaw = (raw as Record<string, unknown>)?.quantity;
      const quantity = typeof qtyRaw === "number" ? Math.floor(qtyRaw) : NaN;
      if (typeof orderId !== "string" || !orderId || !Number.isInteger(quantity) || quantity < 1) {
        return badRequest("Invalid cart line.");
      }
      const draft = await getDraft(orderId);
      if (!draft) {
        // A design draft expired or was never saved — fail loud so the buyer
        // re-adds it rather than paying for a design we can't produce.
        return NextResponse.json(
          { error: "One of your designs is no longer available. Please re-open it in the builder and add it again." },
          { status: 409 },
        );
      }
      const clientName = (raw as Record<string, unknown>)?.designName;
      const name =
        (typeof draft.parts?.designName === "string" && draft.parts.designName.trim()) ||
        (typeof clientName === "string" && clientName.trim()) ||
        "Custom License Plate Frame";
      resolved.push({ orderId, quantity, name: String(name).slice(0, 80) });
      frames += quantity;
    }

    if (frames < 1 || frames > MAX_CART_FRAMES) {
      return badRequest(`Orders are limited to ${MAX_CART_FRAMES} frames. Please adjust your cart.`);
    }

    const cartId = `cart_${(crypto.randomUUID?.() ?? `${Date.now()}-${Math.floor(Math.random() * 1e6)}`)}`;
    const lineRefs: CartLineRef[] = resolved.map(({ orderId, quantity }) => ({ orderId, quantity }));

    // Stash the cart (design refs + quantities) so fulfillment can rebuild it.
    try {
      await saveCartDraft(cartId, lineRefs);
    } catch (err) {
      console.error("[checkout] saveCartDraft failed:", err);
      return NextResponse.json({ error: "Could not start checkout. Please try again." }, { status: 502 });
    }

    // One line item per design (named, so the receipt is legible) + shipping once.
    // Bake the pairs price (2-for-$69) DIRECTLY into a single consolidated frames
    // line item — do NOT use a Stripe coupon for the bulk discount. Stripe forbids
    // combining `discounts` with `allow_promotion_codes`, so a coupon would HIDE
    // the "Add promotion code" field — meaning a customer (or a $0 founder test)
    // couldn't enter their own code on a multi-frame order. With the discount
    // already in the price, we keep promo codes enabled on every cart. Per-design
    // names live in the line description + the production/customer emails.
    const designsSummary = resolved
      .map((r) => (r.quantity > 1 ? `${r.name} ×${r.quantity}` : r.name))
      .join(", ");
    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [
      {
        quantity: 1,
        price_data: {
          currency: offer.currency,
          unit_amount: priceForFramesCents(frames), // authoritative pairs total
          product_data: {
            name: frames > 1 ? `${frames} custom license plate frames` : "Custom license plate frame",
            description: designsSummary,
          },
        },
      },
      // Shipping as a LINE ITEM (not a shipping_option) so a 100%-off promo code
      // zeroes the WHOLE order — frames + shipping — for true $0 founder testing.
      {
        quantity: 1,
        price_data: {
          currency: offer.currency,
          unit_amount: season.flatShippingCents,
          product_data: { name: season.shippingLabel },
        },
      },
    ];

    try {
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        line_items: lineItems,
        // Always on — the bulk discount is in the price, so the promo-code field
        // stays available for founder/marketing codes (incl. 100%-off testing).
        allow_promotion_codes: true,
        shipping_address_collection: { allowed_countries: ["US"] },
        success_url: `${baseUrl}/thanks?session_id={CHECKOUT_SESSION_ID}&cart=${encodeURIComponent(cartId)}`,
        cancel_url: `${baseUrl}/cart`,
        metadata: {
          kind: "cart",
          cartId,
          frames: String(frames),
          // Sanity check against the server's authoritative pairs price.
          expectedTotalCents: String(priceForFramesCents(frames) + season.flatShippingCents),
        },
      });
      if (!session.url) {
        return NextResponse.json({ error: "Could not start checkout. Please try again." }, { status: 502 });
      }
      return NextResponse.json({ url: session.url }, { status: 200 });
    } catch (err) {
      console.error("[checkout] cart session creation failed:", err);
      return NextResponse.json({ error: "Could not start checkout. Please try again." }, { status: 502 });
    }
  }

  // Retired legacy kit checkout (and any unrecognized kind): design-first only.
  return NextResponse.json(
    { error: "This checkout path is no longer available. Design your frame at /build." },
    { status: 410 },
  );
}
