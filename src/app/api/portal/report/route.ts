import {PILOT_SCHOOL,intendedPilotEmail} from "@/lib/live-pilot/policy";
import { NextResponse } from "next/server";
import {taxRefundState} from "@/lib/school-designs/ordinary-tax";
import { cookies } from "next/headers";
import { actorFor, COOKIE } from "@/lib/dashboard/auth";
import { portalEnabled, portalPool } from "@/lib/dashboard/db";
export const runtime="nodejs";
export const dynamic="force-dynamic";
function cell(v:unknown){let s=String(v??"");if(/^[=+\-@\t\r]/.test(s)&&!/^[-]?\d+(\.\d+)?$/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
const csv=(rows:unknown[][])=>rows.map(r=>r.map(cell).join(",")).join("\r\n");
const iso=(x:Date)=>x.toISOString().slice(0,10);
export async function GET(req:Request){
 if(!portalEnabled())return new NextResponse(null,{status:404});
 const a=await actorFor((await cookies()).get(COOKIE)?.value);
 if(!a)return new NextResponse(null,{status:401});
 const q=new URL(req.url).searchParams;const school=q.get("school")||"";
 if(!/^[a-z0-9-]{1,100}$/.test(school)||!a.operatorId&&!Object.hasOwn(a.booster,school))return new NextResponse(null,{status:403});
 if(school===PILOT_SCHOOL&&(!a.operatorId||a.email!==intendedPilotEmail()))return new NextResponse(null,{status:403});
 const period=q.get("period")||"quarter";
 if(!["quarter","month"].includes(period))return new NextResponse(null,{status:400});
 const now=new Date();const start=q.get("start")||iso(new Date(Date.UTC(now.getUTCFullYear(),Math.floor(now.getUTCMonth()/3)*3,1)));
 const from=new Date(start+"T00:00:00Z");
 if(isNaN(from.getTime())||iso(from)!==start||from.getUTCDate()!==1||from>now||period==="quarter"&&from.getUTCMonth()%3!==0)return new NextResponse(null,{status:400});
 const end=iso(new Date(Date.UTC(from.getUTCFullYear(),from.getUTCMonth()+(period==="month"?1:3),1)));
 const p=portalPool();
 const args=[school,start,end];
 const pilotRows=async()=>{
  if(!a.operatorId)return [];
  const pilot=await p.query("SELECT o.order_id,o.placement,o.created_at,o.status,o.amount_cents,t.receipt_state,t.completed_at FROM school_orders o JOIN msf_live_pilot_orders t ON t.ordinary_order_id=o.order_id WHERE o.school_slug=$1 AND o.created_at >= $2::date AND o.created_at < $3::date AND ($1<>'msf-internal-test' OR EXISTS(SELECT 1 FROM msf_live_pilot_invites i WHERE i.id=t.invite_id AND i.operator_id=$4 AND i.email=$5)) ORDER BY o.created_at DESC",[...args,a.operatorId,a.email]);
  return [[],["CONTROLLED TEST ORDERS - NOT INCLUDED IN FINANCIAL TOTALS"],["order reference","QR placement","created at","checkout state","actual cents","receipt state","completed at","production"],...pilot.rows.map(r=>[r.order_id,r.placement,new Date(r.created_at).toISOString(),r.status,r.amount_cents,r.receipt_state,r.completed_at?new Date(r.completed_at).toISOString():"","NO PRINT / NO SHIP"])];
 };
 const response=(rows:unknown[][])=>new NextResponse(csv(rows),{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":`attachment; filename="myschoolframe-${period}-${start}.csv"`,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
 if(school===PILOT_SCHOOL){
  // Internal orders are not a school financial statement; do not query or show
  // school agreements, credit, balances, settlement or statement requests.
  return response([["MySchoolFrame internal nonfundraising test report",school,period,start,end,"End exclusive; amounts are integer USD cents"],["scope","No school agreement, school credit or payout."],...await pilotRows()]);
 }
 if(period==="month"&&!(await p.query("SELECT 1 FROM msf_statement_requests WHERE school_slug=$1 AND period_start=$2",[school,start])).rowCount)return NextResponse.json({error:"Monthly statements are available on request from an authorized school account."},{status:403});
 const credit=await p.query(`SELECT e.id,e.order_id,e.delta_cents,e.source,e.created_at FROM msf_credit_events e JOIN school_orders o ON o.order_id=e.order_id WHERE o.school_slug=$1 AND e.created_at >= $2::date AND e.created_at < $3::date ORDER BY e.id`,args);
 const opening=await p.query(`SELECT coalesce(sum(e.delta_cents),0)::text AS value FROM msf_credit_events e JOIN school_orders o ON o.order_id=e.order_id WHERE o.school_slug=$1 AND e.created_at < $2::date`,args.slice(0,2));
 const priorPaid=await p.query(`SELECT coalesce(sum(i.amount_cents),0)::text AS value FROM msf_payout_items i JOIN msf_payout_batches b ON b.id=i.batch_id WHERE b.school_slug=$1 AND b.state='settled' AND b.settled_at<$2::date`,args.slice(0,2));
 const payout=await p.query(`SELECT e.id,e.batch_id,e.kind,e.occurred_at,e.amount_cents,e.on_date,e.confirms_id FROM msf_payout_events e JOIN msf_payout_batches b ON b.id=e.batch_id WHERE b.school_slug=$1 AND e.occurred_at >= $2::date AND e.occurred_at < $3::date AND e.kind<>'bank_evidence' ORDER BY e.occurred_at,e.id`,args);
 const delta=credit.rows.reduce((n,r)=>n+Number(r.delta_cents),0);
 const paid=payout.rows.filter(r=>r.kind==="settled").reduce((n,r)=>n+Number(r.amount_cents),0);
 const rows:unknown[][]=[["MySchoolFrame financial statement",school,period,start,end,"End exclusive; amounts are integer USD cents"],["reporting","Quarterly by default, monthly upon request","Payout timing is governed by a signed agreement"],["opening net",Number(opening.rows[0].value)-Number(priorPaid.rows[0].value)],["period earned/adjustments",delta],["period recorded settlements",paid],["period ending net",Number(opening.rows[0].value)-Number(priorPaid.rows[0].value)+delta-paid],[],["credit event","order reference","delta cents","fact category","recorded at"],...credit.rows.map(r=>[r.id,r.order_id,r.delta_cents,r.source,new Date(r.created_at).toISOString()]),[],["payout event","payout reference","event","amount cents","recorded at","reported date","related event"],...payout.rows.map(r=>[r.id,r.batch_id,r.kind,r.amount_cents,new Date(r.occurred_at).toISOString(),r.on_date?iso(new Date(r.on_date)):"",r.kind.startsWith("adjudicated")?"":r.confirms_id])];
 if(a.operatorId){
  // Tax evidence is not a school payout field; no buyer details in this private operator-only annex.
  // Refund amounts are cumulative Charge amounts; never sum multiple partial-refund snapshots.
  const sales=await p.query("SELECT o.order_id,o.paid_at,o.amount_cents,o.subtotal_cents,o.discount_cents,o.tax_cents,o.refunded_at,(SELECT max(amount_cents) FROM msf_payment_facts WHERE order_id=o.order_id AND kind IN ('partial_refund','full_refund')) AS refunded_gross_cents FROM school_orders o WHERE o.school_slug=$1 AND o.paid_at >= $2::date AND o.paid_at < $3::date AND NOT o.controlled_test ORDER BY o.paid_at",args);
  rows.push([],["ORIGINAL SALES / TAX EVIDENCE - OPERATOR ONLY - NOT SCHOOL CREDIT OR TAX RETURN"],["Refund observations are cumulative as of export, not a period tax reversal statement."],["order reference","paid at","subtotal cents","discount cents","original sales tax cents","original gross collected cents","observed cumulative gross refund cents","tax refund review state"],...sales.rows.map(r=>[r.order_id,new Date(r.paid_at).toISOString(),r.subtotal_cents,r.discount_cents,r.tax_cents,r.amount_cents,r.refunded_at?r.amount_cents:r.refunded_gross_cents,taxRefundState(r.tax_cents,!!r.refunded_at,r.refunded_gross_cents)]));
  rows.push(...await pilotRows());
 }
 return response(rows);
}
