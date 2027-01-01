import type Stripe from "stripe";

/** Versioned exclusive tax contract for new ordinary MSF sessions. The pilot has its own contract. */
export const ORDINARY_TAX_CONTRACT = "exclusive-v1";
/** Review seller registration, product classifications, Stripe settings and the refund/reporting path
 * before enabling this ordinary checkout. No assumption based on a zero-tax or successful pilot. */
export function ordinaryTaxConfigured():boolean {
  return process.env.MSF_ORDINARY_TAX_CONFIG_VERIFIED === "true" &&
    process.env.MSF_DASHBOARDS_ENABLED==="true" && process.env.MSF_DASHBOARD_PREVIEW!=="true" &&
    process.env.MSF_DASHBOARD_ACTIONS_ENABLED==="true" && process.env.MSF_DASHBOARD_FINANCE_ENABLED==="true" &&
    process.env.MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED==="true";
}
export function validTaxRefund(gross:unknown,refunded:unknown,full:boolean):boolean {
  return cents(gross)&&cents(refunded)&&refunded>0&&(full?refunded===gross:refunded<gross);
}
export type OrdinaryTax = { subtotalCents: number; discountCents: number; taxCents: number };
type TaxSession = Partial<Pick<Stripe.Checkout.Session, "automatic_tax" | "amount_subtotal" | "amount_total" | "total_details" | "currency" | "payment_status" | "payment_intent" | "status" | "mode" | "shipping_cost" | "collected_information" | "metadata">>;
const cents = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 2_000_000_000;

/** Only the provider's final amounts; no client-supplied or locally computed percentage. */
export function ordinaryTaxAmounts(s: TaxSession): OrdinaryTax | null {
  const subtotal = s.amount_subtotal, total = s.amount_total;
  const tax = s.total_details?.amount_tax, discount = s.total_details?.amount_discount;
  const address = s.collected_information?.shipping_details?.address;
  if (s.metadata?.taxContract !== ORDINARY_TAX_CONTRACT ||
      s.automatic_tax?.enabled !== true || s.automatic_tax.status !== "complete" ||
      s.currency !== "usd" || s.status !== "complete" || s.mode !== "payment" || address?.country !== "US" || !address.postal_code || !address.state ||
      !cents(subtotal) || !cents(total) || !cents(tax) || !cents(discount) ||
      discount > subtotal || s.total_details?.amount_shipping !== 0 || s.shipping_cost != null ||
      subtotal - discount + tax !== total || (subtotal === discount && tax !== 0) ||
      (s.payment_status === "paid" ? total <= 0 || !s.payment_intent : s.payment_status !== "no_payment_required" || total !== 0 || s.payment_intent !== null)) return null;
  return { subtotalCents: subtotal, discountCents: discount, taxCents: tax };
}
export function validStoredTax(t: OrdinaryTax, gross: number): boolean {
  return cents(t.subtotalCents) && cents(t.discountCents) && cents(t.taxCents) && cents(gross) &&
    t.discountCents <= t.subtotalCents && t.subtotalCents - t.discountCents + t.taxCents === gross &&
    (t.subtotalCents !== t.discountCents || t.taxCents === 0);
}
/** Do not guess a refund tax allocation from gross cash or a rounded percentage. */
export function taxRefundState(tax: number | null, full: boolean, refundedGross: number | null): "unknown" | "none" | "fully-refunded" | "review-partial" {
  if (tax === null) return "unknown";
  if (full) return "fully-refunded";
  return refundedGross && refundedGross > 0 ? "review-partial" : "none";
}

/** A coupon may discount the recognized frame or shipping products but never the gift.
 * Validate the actual complete provider item list, not metadata or the aggregate discount alone. */
export function ordinaryDiscountedGiftMatches(t: OrdinaryTax, gross: number, giftCents: number,
  list:{has_more:boolean;data:Stripe.LineItem[]}, products:{frame:string;shipping:string}):boolean {
  if(list.has_more||list.data.length!==3||!cents(giftCents)||giftCents===0)return false;
  const id=(l:Stripe.LineItem)=>typeof l.price?.product==="string"?l.price.product:l.price?.product?.id;
  const rows=list.data;
  const frame=rows.filter(l=>id(l)===products.frame),shipping=rows.filter(l=>id(l)===products.shipping);
  const gift=rows.filter(l=>!!id(l)&&id(l)!==products.frame&&id(l)!==products.shipping);
  if(frame.length!==1||shipping.length!==1||gift.length!==1||gift[0].amount_subtotal!==giftCents||gift[0].amount_discount!==0)return false;
  return rows.every(l=>l.quantity===1&&l.currency==="usd"&&l.price?.tax_behavior==="exclusive"&&
    cents(l.amount_subtotal)&&cents(l.amount_discount)&&cents(l.amount_tax)&&cents(l.amount_total)&&
    l.amount_discount<=l.amount_subtotal&&l.amount_total===l.amount_subtotal-l.amount_discount+l.amount_tax)
    &&rows.reduce((s,l)=>s+l.amount_subtotal,0)===t.subtotalCents
    &&rows.reduce((s,l)=>s+l.amount_discount,0)===t.discountCents
    &&rows.reduce((s,l)=>s+l.amount_tax,0)===t.taxCents
    &&rows.reduce((s,l)=>s+l.amount_total,0)===gross;
}
