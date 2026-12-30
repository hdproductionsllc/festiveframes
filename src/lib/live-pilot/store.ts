import {PILOT_PROOF_APPROVAL_VERSION} from "@/content/proof-approval";
import {randomUUID} from "node:crypto";
import {cookies} from "next/headers";
import {actorFor,COOKIE,digest} from "@/lib/dashboard/auth";
import {getPool,storageMode} from "@/lib/school-designs/db";
import {portalPool} from "@/lib/dashboard/db";
import {enabled,validInviteToken,validPlacement,PILOT_SCHOOL,intendedPilotEmail,internalInvite,type PilotInvite,type PilotOrder} from "./policy";
import type {RevisionRecord} from "@/lib/school-designs/store";
import {SCHOOL_CHECKOUT_OPEN} from "@/config/school-checkout";
export async function operatorContext(){
 const raw=(await cookies()).get(COOKIE)?.value;
 const actor=await actorFor(raw);
 return raw&&actor?.operatorId&&actor.email===intendedPilotEmail() ? {email:actor.email,operator:actor.operatorId,session:digest(raw)} : null;
}
export async function currentLivePilot():Promise<PilotInvite|null>{
 if(!enabled()||SCHOOL_CHECKOUT_OPEN)return null;
 try {
 const a=await operatorContext();if(!a)return null;
 const q=await portalPool().query("SELECT * FROM msf_live_pilot_invites WHERE scope='internal_nonfundraising' AND school_slug='msf-internal-test' AND email=$1 AND operator_id=$2 AND portal_session_digest=$3 AND redeemed_at IS NOT NULL AND revoked_at IS NULL AND expires_at>now() AND NOT EXISTS(SELECT 1 FROM msf_live_pilot_orders o WHERE o.invite_id=msf_live_pilot_invites.id AND o.status IN('zero_held','exception_held'))",[a.email,a.operator,a.session]);
 return q.rows[0]??null;
 }catch{return null;}
}
export async function redeemLivePilot(token:unknown,placement:unknown):Promise<boolean>{
 if(!enabled()||SCHOOL_CHECKOUT_OPEN||!validInviteToken(token)||!validPlacement(placement))return false;
 const a=await operatorContext();if(!a)return false;
 const r=await portalPool().query("UPDATE msf_live_pilot_invites SET redeemed_at=now(),portal_session_digest=$1 WHERE token_digest=$2 AND placement=$3 AND email=$4 AND operator_id=$5 AND school_slug=$6 AND scope='internal_nonfundraising' AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at>now()+interval '32 minutes' RETURNING id",[a.session,digest(token),placement,a.email,a.operator,PILOT_SCHOOL]);
 return r.rowCount===1;
}
export async function reservePilot(i:PilotInvite,rev:RevisionRecord):Promise<PilotOrder>{
 const c=await portalPool().connect();
 try{
  await c.query("BEGIN");
  const inv=(await c.query("SELECT id FROM msf_live_pilot_invites WHERE id=$1 AND scope='internal_nonfundraising' AND school_slug='msf-internal-test' AND email=$2 AND redeemed_at IS NOT NULL AND revoked_at IS NULL AND expires_at>now()+interval '32 minutes' FOR UPDATE",[i.id,i.email])).rows[0];
  if(!inv||!internalInvite(i)||rev.school!==PILOT_SCHOOL||rev.approval?.wordingVersion!==PILOT_PROOF_APPROVAL_VERSION)throw Error("Pilot invite or proof invalid");
  const proof=(await c.query("SELECT r.proof,r.approved_at,r.approval_wording_version,d.school_slug FROM school_design_revisions r JOIN school_designs d ON d.id=r.design_id WHERE r.design_id=$1 AND r.n=$2 AND EXISTS(SELECT 1 FROM msf_live_pilot_designs t WHERE t.design_id=r.design_id AND t.revision=r.n AND t.invite_id=$3) FOR UPDATE OF r",[rev.designId,rev.n,i.id])).rows[0];
  if(!proof||!proof.approved_at||proof.approval_wording_version!==PILOT_PROOF_APPROVAL_VERSION||proof.school_slug!==PILOT_SCHOOL||proof.proof?.sha256!==rev.proof.sha256)throw Error("Pilot proof changed");
  const old=(await c.query("SELECT * FROM msf_live_pilot_orders WHERE invite_id=$1",[i.id])).rows[0];
  if(old){
   if(old.design_id!==rev.designId||old.revision!==rev.n||old.proof_sha256!==rev.proof.sha256||old.campaign_id!==null||!["reserved","checkout_bound"].includes(old.status))throw Error("Pilot invite already used");
   await c.query("COMMIT");return old;
  }
  const r=await c.query("INSERT INTO msf_live_pilot_orders(id,invite_id,campaign_id,design_id,revision,proof_sha256,scope) VALUES($1,$2,NULL,$3,$4,$5,'internal_nonfundraising') RETURNING *",[randomUUID(),i.id,rev.designId,rev.n,rev.proof.sha256]);
  await c.query("COMMIT");return r.rows[0];
 }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
export async function bindPilot(o:PilotOrder,sessionId:string,url:string){
 if(!/^cs_live_[A-Za-z0-9]+$/.test(sessionId)||!url.startsWith("https://checkout.stripe.com/"))throw Error("Pilot session identity invalid");
 const r=await portalPool().query("UPDATE msf_live_pilot_orders SET session_id=$2,session_url=$3,status='checkout_bound' WHERE id=$1 AND status IN('reserved','checkout_bound') AND (session_id IS NULL OR session_id=$2 AND session_url=$3) RETURNING id",[o.id,sessionId,url]);
 if(r.rowCount!==1)throw Error("Pilot binding conflict");
}
export async function pilotByOrder(orderId:string):Promise<{invite:PilotInvite,order:PilotOrder}|null>{
 if(!/^[a-f0-9-]{36}$/i.test(orderId))return null;
 const p=portalPool();const r=await p.query('SELECT row_to_json(i) invite,row_to_json(o) "order" FROM msf_live_pilot_orders o JOIN msf_live_pilot_invites i ON i.id=o.invite_id WHERE o.id=$1',[orderId]);
 return r.rows[0]??null;
}
export async function holdPilot(id:string,amount:number|null,valid:boolean){
 if(valid&&amount!==0)throw Error("Verified controlled checkout must be zero");
 const c=await portalPool().connect();
 try{
  await c.query("BEGIN");
  const p=(await c.query("SELECT * FROM msf_live_pilot_orders WHERE id=$1 FOR UPDATE",[id])).rows[0];
  const target=valid?"zero_held":"exception_held";
  if(!p||!["checkout_bound",target].includes(p.status))throw Error("Pilot hold state conflict");
  if(p.ordinary_order_id){
   const o=(await c.query("SELECT * FROM school_orders WHERE order_id=$1 AND controlled_test FOR UPDATE",[p.ordinary_order_id])).rows[0];
   if(!o||!p.session_id||o.session_id!==p.session_id||o.design_id!==p.design_id||o.revision!==p.revision||o.proof_sha256!==p.proof_sha256)throw Error("Controlled ordinary order binding conflict");
   if(o.status==="awaiting_payment"){
    const held=await c.query("UPDATE school_orders SET status='held',payment_status=CASE WHEN $2 THEN 'no_payment_required' ELSE NULL END,amount_cents=CASE WHEN $2 THEN 0 ELSE NULL END,paid_at=CASE WHEN $2 THEN now() ELSE NULL END,last_error=CASE WHEN $2 THEN 'Controlled $0 live test - DO NOT PRINT OR SHIP' ELSE 'Controlled pilot exception - DO NOT PRINT OR SHIP' END WHERE order_id=$1 AND controlled_test AND status='awaiting_payment' RETURNING order_id",[p.ordinary_order_id,valid]);
    if(held.rowCount!==1)throw Error("Controlled ordinary order transition conflict");
   }else if(o.status!=="held"||(valid?(o.payment_status!=="no_payment_required"||o.amount_cents!==0||!o.paid_at):(o.payment_status!==null||o.amount_cents!==null||o.paid_at!==null)))throw Error("Held controlled order facts conflict");
  }
  const r=await c.query("UPDATE msf_live_pilot_orders SET status=$2,stripe_amount_cents=$3,completed_at=COALESCE(completed_at,now()),receipt_state=CASE WHEN $2='exception_held' THEN 'manual_review' ELSE receipt_state END WHERE id=$1 RETURNING id",[id,target,amount]);
  if(r.rowCount!==1)throw Error("Pilot hold state conflict");
  await c.query("COMMIT");
 }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
export async function claimPilotReceipt(orderId:string):Promise<"claimed"|"already"|"hold"|"manual_review">{
 const p=portalPool();
 const r=await p.query("UPDATE msf_live_pilot_orders SET receipt_state='sending',receipt_started_at=COALESCE(receipt_started_at,now()),receipt_attempt_at=now() WHERE id=$1 AND status='zero_held' AND (receipt_state='pending' OR receipt_state='sending' AND receipt_attempt_at<now()-interval '5 minutes' AND receipt_started_at>now()-interval '20 hours') RETURNING id",[orderId]);
 if(r.rowCount===1)return "claimed";
 const o=(await p.query("SELECT receipt_state FROM msf_live_pilot_orders WHERE id=$1",[orderId])).rows[0];
 if(o?.receipt_state==="sent")return "already";
 const stale=await p.query("UPDATE msf_live_pilot_orders SET receipt_state='manual_review' WHERE id=$1 AND receipt_state='sending' AND receipt_started_at<=now()-interval '20 hours' RETURNING id",[orderId]);
 return stale.rowCount===1||o?.receipt_state==="manual_review"?"manual_review":"hold";
}
export async function markPilotReceipt(orderId:string){
 const r=await portalPool().query("UPDATE msf_live_pilot_orders SET receipt_state='sent',receipt_sent_at=now() WHERE id=$1 AND status='zero_held' AND receipt_state='sending' RETURNING id",[orderId]);
 if(r.rowCount!==1)throw Error("Pilot receipt claim conflict");
}
export async function pilotReport(a:{operator:string,email:string},orderId:string){
 const p=await pilotByOrder(orderId);
 if(!p||p.invite.email!==a.email)return null;
 // Operator ID, not merely email, must still match the invite.
 const q=await portalPool().query("SELECT id FROM msf_live_pilot_invites WHERE id=$1 AND operator_id=$2 AND email=$3",[p.invite.id,a.operator,a.email]);
 return q.rowCount===1?p:null;
}

export async function tagPilotDesign(inviteId:string,designId:string,revision:number){
 const r=await portalPool().query("INSERT INTO msf_live_pilot_designs(design_id,revision,invite_id) VALUES($1,$2,$3) RETURNING design_id",[designId,revision,inviteId]);if(r.rowCount!==1)throw Error("Pilot design tag failed");
}
export async function isPilotDesign(designId:string,inviteId?:string,revision?:number){
 if(!/^[a-f0-9-]{36}$/i.test(designId))return false;
 if(storageMode()==="memory"&&!enabled())return false;
 const q=await getPool().query("SELECT design_id FROM msf_live_pilot_designs WHERE design_id=$1 AND ($2::uuid IS NULL OR invite_id=$2) AND ($3::integer IS NULL OR revision=$3)",[designId,inviteId??null,revision??null]);return q.rowCount===1;
}
export async function pilotForOrdinaryOrder(orderId:string){
 if(storageMode()==="memory")return null;
 const r=await getPool().query("SELECT id FROM msf_live_pilot_orders WHERE ordinary_order_id=$1",[orderId]);
 return r.rows[0]?pilotByOrder(r.rows[0].id):null;
}