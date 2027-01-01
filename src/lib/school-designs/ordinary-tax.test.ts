import {describe,it,expect} from "vitest";
import {ordinaryTaxAmounts, ordinaryDiscountedGiftMatches, ORDINARY_TAX_CONTRACT, validStoredTax, taxRefundState, validTaxRefund} from "./ordinary-tax";
import type Stripe from "stripe";
type Session=Parameters<typeof ordinaryTaxAmounts>[0];
function sample(overrides:Partial<Session>={}):Session {
 return {metadata:{taxContract:ORDINARY_TAX_CONTRACT},automatic_tax:{enabled:true,status:"complete"} as Stripe.Checkout.Session["automatic_tax"],
  currency:"usd",status:"complete",mode:"payment",payment_intent:"pi_fixture",amount_subtotal:2995,amount_total:3232,payment_status:"paid",total_details:{amount_discount:0,amount_tax:237,amount_shipping:0},
  collected_information:{shipping_details:{address:{country:"US",postal_code:"63144",state:"MO"}}} as Stripe.Checkout.Session["collected_information"],
  shipping_cost:null,...overrides};
}
describe("ordinary automatic exclusive tax",()=>{
 it("preserves exact provider rounded tax cents, shipping already separately stated as a line",()=>{
  expect(ordinaryTaxAmounts(sample())).toEqual({subtotalCents:2995,discountCents:0,taxCents:237});
 });
 it("uses actual rounded postdiscount tax, no local tax rate",()=>{
  expect(ordinaryTaxAmounts(sample({amount_total:1642,total_details:{amount_discount:1497,amount_tax:144,amount_shipping:0}}))).toEqual({subtotalCents:2995,discountCents:1497,taxCents:144});
 });
 it("accepts fully discounted zero only with completed automatic tax",()=>{
  expect(ordinaryTaxAmounts(sample({amount_total:0,payment_status:"no_payment_required",payment_intent:null,total_details:{amount_discount:2995,amount_shipping:0,amount_tax:0}}))).toEqual({subtotalCents:2995,discountCents:2995,taxCents:0});
 });
 it("accepts legitimate zero-tax provider result without claiming registration",()=>{
  expect(ordinaryTaxAmounts(sample({amount_total:2995,total_details:{amount_discount:0,amount_shipping:0,amount_tax:0}}))?.taxCents).toBe(0);
 });
 it.each([
  {automatic_tax:{enabled:false,status:"complete"} as Stripe.Checkout.Session["automatic_tax"]},
  {automatic_tax:{enabled:true,status:"requires_location_inputs"} as Stripe.Checkout.Session["automatic_tax"]},
  {amount_total:3233},{amount_total:3231},{currency:"cad"},{payment_status:"unpaid"},{payment_intent:null},{mode:"subscription"},{status:"open"},{metadata:{}},
  {total_details:{amount_discount:0,amount_shipping:1,amount_tax:237}},
  {total_details:{amount_discount:0,amount_shipping:0,amount_tax:237.01}},
  {total_details:{amount_discount:2996,amount_shipping:0,amount_tax:237}},
  {collected_information:null},
  {amount_total:1,payment_status:"paid",total_details:{amount_discount:2995,amount_shipping:0,amount_tax:1}},
  {amount_total:0,payment_status:"paid",total_details:{amount_discount:2995,amount_shipping:0,amount_tax:0}},
  {collected_information:{shipping_details:{address:{country:"CA",postal_code:"X0X0X0",state:"ON"}}} as Stripe.Checkout.Session["collected_information"]}
 ])("rejects incomplete, wrong-currency, unexplained fee/duty, noninteger or invalid settlement: %j",overrides=>{
  expect(ordinaryTaxAmounts(sample(overrides as Partial<Session>))).toBeNull();
 });
 it("validates persisted split and never invents partial tax reversal",()=>{
  const t=ordinaryTaxAmounts(sample())!;
  expect(validStoredTax(t,3232)).toBe(true);expect(validStoredTax(t,3233)).toBe(false);
  expect(taxRefundState(237,false,100)).toBe("review-partial");
  expect(taxRefundState(237,true,3232)).toBe("fully-refunded");
  expect(taxRefundState(237,false,null)).toBe("none");
  expect(taxRefundState(null,false,333)).toBe("unknown");
  expect(validTaxRefund(3232,100,false)).toBe(true);
  expect(validTaxRefund(3232,3232,true)).toBe(true);
  for(const [total,refund,full] of [[3232,3233,true],[3232,3232,false],[3232,100,true],[3232,-1,false],[3232,0,false],[3232,1.1,false]] as const)expect(validTaxRefund(total,refund,full)).toBe(false);
 });
});

describe("gift plus scoped promotion settled line evidence",()=>{
 const products={frame:"frame-fixture",shipping:"shipping-fixture"};
 const line=(product:string,subtotal:number,discount:number,tax:number)=>({price:{product,tax_behavior:"exclusive"},quantity:1,currency:"usd",amount_subtotal:subtotal,amount_discount:discount,amount_tax:tax,amount_total:subtotal-discount+tax}) as Stripe.LineItem;
 const actual=()=>({has_more:false,data:[line(products.frame,2495,2495,0),line(products.shipping,500,500,0),line("gift-fixture",500,0,0)]});
 const totals={subtotalCents:3495,discountCents:2995,taxCents:0};
 it("accepts existing gift with 100% product-scoped frame and shipping discount",()=>{
  expect(ordinaryDiscountedGiftMatches(totals,500,500,actual(),products)).toBe(true);
 });
 it("rejects a discounted gift, incomplete list, wrong product, or unexplained extra amounts",()=>{
  expect(ordinaryDiscountedGiftMatches(totals,500,500,{...actual(),has_more:true},products)).toBe(false);
  const wrong=actual();wrong.data[2]=line("gift-fixture",500,100,0);wrong.data[0]=line(products.frame,2495,2395,0);
  expect(ordinaryDiscountedGiftMatches(totals,500,500,wrong,products)).toBe(false);
  const wrongProduct=actual();wrongProduct.data[0]=line("other-brand",2495,2495,0);
  expect(ordinaryDiscountedGiftMatches(totals,500,500,wrongProduct,products)).toBe(false);
  expect(ordinaryDiscountedGiftMatches(totals,501,500,actual(),products)).toBe(false);
 });
});
