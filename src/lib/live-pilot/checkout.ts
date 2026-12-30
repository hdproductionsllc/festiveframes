import {PILOT_PROOF_APPROVAL_VERSION} from "@/content/proof-approval";
import {NextResponse} from "next/server";
import {getStripe} from "@/lib/stripe";
import {stripeLiveMode,reserveSchoolCheckout,bindSchoolCheckoutSession} from "@/lib/school-designs/checkout-intent";
import {getRevisionByToken} from "@/lib/school-designs/store";
import {validPurchaseProof} from "@/lib/school-designs/purchase-proof";
import {msfOrigin} from "@/lib/msf-origin";
import {currentLivePilot,reservePilot,bindPilot,holdPilot} from "./store";
import {verifyPilotProvider,pilotSessionParams,PILOT_SCHOOL,hasPilotZeroTotals,internalInvite} from "./policy";

const blocked=()=>NextResponse.json({error:"This controlled live pilot is not available or needs reconciliation."},{status:409});
export async function startLivePilot(body:Record<string,unknown>){
 try{
  const invite=await currentLivePilot();
  if(!invite||stripeLiveMode()!==true||!internalInvite(invite)||
     (body.giftCents!==undefined&&body.giftCents!==null&&body.giftCents!==0))return blocked();
  const rev=await getRevisionByToken(String(body.token??""),Number(body.revision));
  if(!rev||rev.school!==PILOT_SCHOOL||rev.approval?.wordingVersion!==PILOT_PROOF_APPROVAL_VERSION||!await validPurchaseProof(rev))return blocked();
  const stripe=getStripe();
  const o=await reservePilot(invite,rev);
  const ordinary=await reserveSchoolCheckout({rev,donationCents:0,giftCents:0,priceCents:2495,shippingCents:500,anonId:null,placement:invite.placement,pilot:{orderId:o.id,inviteId:invite.id}});
  if(o.session_id&&o.session_url){
   const session=await stripe.checkout.sessions.retrieve(o.session_id);
   if(session.status!=="open"||session.livemode!==true||!hasPilotZeroTotals(session)||
     session.url!==o.session_url||session.expires_at>Math.floor(new Date(invite.expires_at).getTime()/1000))return blocked();
   if(!await currentLivePilot())return blocked();
   await bindSchoolCheckoutSession(ordinary.orderId,{id:session.id,url:session.url,livemode:session.livemode});
   return NextResponse.json({url:o.session_url});
  }
  await verifyPilotProvider(stripe,invite);
  if(!await currentLivePilot())return blocked();
  const params=pilotSessionParams(invite,o,msfOrigin(),ordinary.orderId);
  const session=await stripe.checkout.sessions.create(params,{idempotencyKey:ordinary.idempotencyKey});
  if(!session.url||session.livemode!==true)return blocked();
  await bindPilot(o,session.id,session.url);
  await bindSchoolCheckoutSession(ordinary.orderId,{id:session.id,url:session.url,livemode:session.livemode});
  if(!hasPilotZeroTotals(session)||session.status!=="open"){
    await holdPilot(o.id,typeof session.amount_total==="number"?session.amount_total:null,false);
    return blocked(); // no URL, preserve external session identity for operator reconciliation
  }
  if(!await currentLivePilot())return blocked();
  return NextResponse.json({url:session.url});
 }catch{return blocked();}
}
