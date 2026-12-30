import {PILOT_PROOF_APPROVAL_VERSION} from "@/content/proof-approval";
import {sendControlledCustomerReceipt} from "@/lib/email-production";

import {orderFacts,shippingLines} from "@/lib/order/fulfill";
import type {PartsList} from "@/lib/order/parts-list";
import {artifactDataUrl} from "@/lib/school-designs/store";
import type Stripe from "stripe";
import {Resend} from "resend";
import {sendOrThrow} from "@/lib/resend-send";
import {isMsfAddress,msfFrom} from "@/lib/email-msf";
import {PILOT_KIND,matchesPilotZero,internalInvite,type PilotInvite,type PilotOrder} from "./policy";
import {pilotByOrder,holdPilot,claimPilotReceipt,markPilotReceipt} from "./store";
import {getRevision,sha256Of,getArtifact} from "@/lib/school-designs/store";
import {validPurchaseProof} from "@/lib/school-designs/purchase-proof";

// No production email helper, attachment, BCC, normal order/credit/funnel/ship
// mutation or customer/student linking. Dedicated receipt only to the invite email.
export async function settleLivePilot(stripe:Stripe,eventSession:Stripe.Checkout.Session):Promise<boolean>{
 const m=eventSession.metadata??{};
 if((m.kind!==PILOT_KIND&&m.kind!=="school-frame")||!m.orderId||eventSession.livemode!==true)return false;
 const p=await pilotByOrder(m.pilotOrderId??m.orderId);if(!p||!internalInvite(p.invite)||!p.order.ordinary_order_id||!p.order.session_id||p.order.session_id!==eventSession.id)return false;
 if(p.order.status==="exception_held"||(p.order.status==="zero_held"&&(p.invite.revoked_at||["sent","manual_review"].includes(p.order.receipt_state))))return true;
 const full=await stripe.checkout.sessions.retrieve(eventSession.id,{expand:["discounts.promotion_code"]});
 const lines=await stripe.checkout.sessions.listLineItems(eventSession.id,{limit:10});
 const rev=await getRevision(p.order.design_id,p.order.revision);
 // Exact immutable proof + stored artwork manifest revalidated. A changed/revoked
 // or nonzero payment is exclusively held for a human; never turned into an order.
 let valid=!p.invite.revoked_at&&!lines.has_more&&matchesPilotZero(p.invite,p.order,full,lines.data)&&
   !!rev&&rev.school===p.invite.school_slug&&rev.proof.sha256===p.order.proof_sha256&&rev.approval?.wordingVersion===PILOT_PROOF_APPROVAL_VERSION;
 if(valid&&rev){
   valid=await validPurchaseProof(rev);
   const artifact=await getArtifact(rev.proof.sha256);
   valid=valid&&!!artifact&&sha256Of(artifact.bytes)===rev.proof.sha256;
 }
 await holdPilot(p.order.id,typeof full.amount_total==="number"?full.amount_total:null,valid);
 if(!valid)return true; // exception remains held; no auto-refund, manufacturing or receipt
 const claim=await claimPilotReceipt(p.order.id);
 if(claim==="already"||claim==="manual_review")return true;
 if(claim!=="claimed")return false; // provider retry; stale lease handled by store
 try{if(p.order.ordinary_order_id&&rev){const a=await getArtifact(rev.proof.sha256);if(!a)throw Error("Missing proof");await sendControlledCustomerReceipt({orderId:p.order.ordinary_order_id,orderRef:rev.code,sessionId:full.id,customerEmail:p.invite.email,customerName:full.customer_details?.name??null,amountTotalCents:0,shippingLines:shippingLines(full),parts:rev.parts as PartsList,proof:{name:"test-proof",dataUrl:artifactDataUrl(a)},printSheets:[],banners:[],brand:"myschoolframe",order:{...orderFacts(full),school:null,donationCents:0,giftCents:0}},p.invite.email);}
 else return false;await markPilotReceipt(p.order.id);return true;}
 catch{return false;}
}
