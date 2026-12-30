/**
 * Private synthetic provider-pause contract. No API client, database, environment,
 * network, or execution of the recommended actions. The actual Stripe sandbox
 * evidence gate remains blocked pending separately approved provider validation.
 */
const money = n => Number.isSafeInteger(n) && n >= 0;
const integer = n => Number.isSafeInteger(n) && n > 0;
const fake = (x, prefix) => typeof x === "string" && x.startsWith("fixture_" + prefix + "_");
const eq = (a,b) => a === b;
function lineMath(order, observed) {
  // Fixture adapters must provide a COMPLETE, itemized provider receipt. The
  // checkout route sells shipping as a product; no second shipping charge.
  if (observed.currency !== "usd" || observed.mode !== "payment" ||
      !money(observed.amountSubtotal) || !money(observed.amountTotal) ||
      !money(observed.amountDiscount) || !money(observed.amountTax) ||
      observed.extraShipping !== 0 || !Array.isArray(observed.lines) ||
      observed.linesComplete !== true) return "incomplete-provider-receipt";
  const expected = [
    {kind:"frame", product:order.frameProduct, cents:order.priceCents},
    {kind:"shipping", product:order.shippingProduct,cents:order.shippingCents},
    ...(order.giftCents ? [{kind:"gift", product:order.giftProduct,cents:order.giftCents}] : [])
  ];
  if (observed.lines.length !== expected.length) return "unexpected-line-count";
  let subtotal=0, discount=0, tax=0, total=0;
  for (const e of expected) {
    const matches=observed.lines.filter(l=>l.kind===e.kind);
    if(matches.length!==1) return "duplicate-or-missing-line";
    const l=matches[0];
    if(l.product!==e.product || l.quantity!==1 || l.subtotal!==e.cents ||
        ![l.subtotal,l.discount,l.tax,l.total].every(money) || l.discount>l.subtotal ||
        l.total!==l.subtotal-l.discount+l.tax) return "line-amount-mismatch";
    if(e.kind==="gift" && l.discount!==0) return "gift-discounted";
    if(e.kind==="gift" && l.tax!==0) return "gift-tax-unexpected";
    if(l.discount>0 && (!Array.isArray(observed.couponEligibleProducts) ||
        !observed.couponEligibleProducts.includes(e.product))) return "coupon-product-scope-mismatch";
    subtotal+=l.subtotal;discount+=l.discount;tax+=l.tax;total+=l.total;
  }
  if(discount>0 && (!Array.isArray(observed.couponEligibleProducts) || observed.couponEligibleProducts.length===0 || observed.couponEligibleProducts.some(p=>![order.frameProduct,order.shippingProduct].includes(p)))) return "coupon-scope-not-exclusive-to-msf";
  if(subtotal!==order.requestedTotalCents || subtotal!==observed.amountSubtotal ||
      discount!==observed.amountDiscount || tax!==observed.amountTax ||
      total!==observed.amountTotal) return "receipt-total-mismatch";
  return null;
}
function classify(order, observations, campaign, observedNow) {
  const row=(state,reason)=>({orderId:order.orderId,state,reason});
  // Only synthetic identifiers are intentionally accepted by this offline contract.
  if (!fake(order.orderId,"order") || !fake(order.school,"school") ||
      !fake(order.campaignId,"campaign") || order.school!==campaign.school ||
      order.campaignId!==campaign.id || order.expectedLivemode!==false ||
      !integer(order.revision) || !/^[a-f0-9]{64}$/.test(order.proofSha256) ||
      ![order.priceCents,order.shippingCents,order.giftCents,order.donationCents,order.requestedTotalCents].every(money) ||
      !fake(order.frameProduct,"product") || !fake(order.shippingProduct,"product") ||
      order.frameProduct===order.shippingProduct ||
      (order.giftCents>0 && (!fake(order.giftProduct,"product") || [order.frameProduct,order.shippingProduct].includes(order.giftProduct))) ||
      order.requestedTotalCents!==order.priceCents+order.shippingCents+order.giftCents)
    return row("hold","local-snapshot-mismatch");
  if(!order.sessionId) return row("hold","unbound-reservation-needs-reconciliation");
  if(!fake(order.sessionId,"session")) return row("hold","nonfixture-session");
  const matched=observations.filter(p=>p.id===order.sessionId);
  if(matched.length!==1) return row("hold","missing-or-duplicate-provider-observation");
  const s=matched[0],m=s.metadata??{};
  if(s.livemode!==false || s.id!==order.sessionId || s.recoveredFrom!==null ||
     m.kind!=="school-frame" || !eq(m.orderId,order.orderId) || !eq(m.school,order.school) ||
     !eq(m.proofSha256,order.proofSha256) || m.revision!==String(order.revision) ||
     m.donationCents!==String(order.donationCents) || m.giftCents!==String(order.giftCents))
    return row("hold","provider-identity-mode-or-recovery-mismatch");
  if(!integer(s.observedAt)||s.observedAt<campaign.pausedAt||
      s.observedAt>observedNow||observedNow-s.observedAt>5*60*1000)
    return row("hold","stale-or-prepause-provider-observation");
  const math=lineMath(order,s);if(math)return row("hold",math);
  if(s.status==="open" && s.paymentStatus==="unpaid" && order.localStatus==="awaiting_payment")
    return row("expiry-verification-required","open-unpaid-checkout-can-still-be-completed");
  if(s.status==="expired" && s.paymentStatus==="unpaid" && order.localStatus==="awaiting_payment" && s.recoveryEnabled===false)
    return row("verified-expired-in-fixture","post-pause-expiry-observed");
  if(s.status==="complete" && (s.paymentStatus==="paid" || s.paymentStatus==="no_payment_required"))
    return row("money-reconciliation-required","completed-session-is-not-expirable");
  if(s.status==="complete" && s.paymentStatus==="unpaid")
    return row("money-reconciliation-required","async-payment-may-still-settle");
  return row("hold","unexpected-provider-or-local-state");
}
export function evaluateProviderPause({campaign,orders,observations,observedNow,inventoryComplete}) {
  const preconditions=campaign?.active===false&&fake(campaign?.school,"school")&&fake(campaign?.id,"campaign")&&
    integer(campaign?.pausedAt)&&integer(observedNow)&&campaign.pausedAt<=observedNow&&
    inventoryComplete===true&&Array.isArray(orders)&&Array.isArray(observations);
  if(!preconditions)return {state:"blocked",reason:"incomplete-fixture-inventory-or-pause",rows:[],providerCalls:0,actualSandboxVerified:false,realSchoolReady:false};
  if(new Set(orders.map(x=>x.orderId)).size!==orders.length||
     new Set(orders.filter(x=>x.sessionId).map(x=>x.sessionId)).size!==orders.filter(x=>x.sessionId).length)
    return {state:"blocked",reason:"duplicate-local-snapshot",rows:[],providerCalls:0,actualSandboxVerified:false,realSchoolReady:false};
  // An account might be shared with another store. Do not process out-of-scope observations;
  // block inventory evidence instead of recommending action on an unrelated session.
  const known=new Set(orders.map(o=>o.sessionId).filter(Boolean));
  if(observations.some(s=>!known.has(s.id)))
    return {state:"blocked",reason:"out-of-scope-provider-observation",rows:[],providerCalls:0,actualSandboxVerified:false,realSchoolReady:false};
  const rows=orders.map(o=>classify(o,observations,campaign,observedNow));
  const done=rows.every(r=>r.state==="verified-expired-in-fixture");
  return {state:done?"offline-fixture-verified":"blocked",reason:done?"synthetic-inventory-closed":"unsettled-provider-or-local-state",rows,providerCalls:0,actualSandboxVerified:false,realSchoolReady:false};
}
