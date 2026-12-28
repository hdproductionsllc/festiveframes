import { NextResponse } from "next/server";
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
 const period=q.get("period")||"quarter";
 if(!["quarter","month"].includes(period))return new NextResponse(null,{status:400});
 const now=new Date();const start=q.get("start")||iso(new Date(Date.UTC(now.getUTCFullYear(),Math.floor(now.getUTCMonth()/3)*3,1)));
 const from=new Date(start+"T00:00:00Z");
 if(isNaN(from.getTime())||iso(from)!==start||from.getUTCDate()!==1||from>now||period==="quarter"&&from.getUTCMonth()%3!==0)return new NextResponse(null,{status:400});
 const end=iso(new Date(Date.UTC(from.getUTCFullYear(),from.getUTCMonth()+(period==="month"?1:3),1)));
 const p=portalPool();
 if(period==="month"&&!(await p.query("SELECT 1 FROM msf_statement_requests WHERE school_slug=$1 AND period_start=$2",[school,start])).rowCount)return NextResponse.json({error:"Monthly statements are available on request from an authorized school account."},{status:403});
 const args=[school,start,end];
 const credit=await p.query(`SELECT e.id,e.order_id,e.delta_cents,e.source,e.created_at FROM msf_credit_events e JOIN school_orders o ON o.order_id=e.order_id WHERE o.school_slug=$1 AND e.created_at >= $2::date AND e.created_at < $3::date ORDER BY e.id`,args);
 const opening=await p.query(`SELECT coalesce(sum(e.delta_cents),0)::text AS value FROM msf_credit_events e JOIN school_orders o ON o.order_id=e.order_id WHERE o.school_slug=$1 AND e.created_at < $2::date`,args.slice(0,2));
 const priorPaid=await p.query(`SELECT coalesce(sum(i.amount_cents),0)::text AS value FROM msf_payout_items i JOIN msf_payout_batches b ON b.id=i.batch_id WHERE b.school_slug=$1 AND b.state='settled' AND b.settled_at<$2::date`,args.slice(0,2));
 const payout=await p.query(`SELECT e.id,e.batch_id,e.kind,e.occurred_at,e.amount_cents,e.on_date,e.confirms_id FROM msf_payout_events e JOIN msf_payout_batches b ON b.id=e.batch_id WHERE b.school_slug=$1 AND e.occurred_at >= $2::date AND e.occurred_at < $3::date AND e.kind<>'bank_evidence' ORDER BY e.occurred_at,e.id`,args);
 const delta=credit.rows.reduce((n,r)=>n+Number(r.delta_cents),0);
 const paid=payout.rows.filter(r=>r.kind==="settled").reduce((n,r)=>n+Number(r.amount_cents),0);
 const rows:unknown[][]=[["MySchoolFrame financial statement",school,period,start,end,"End exclusive; amounts are integer USD cents"],["reporting","Quarterly by default, monthly upon request","Payout timing is governed by a signed agreement"],["opening net",Number(opening.rows[0].value)-Number(priorPaid.rows[0].value)],["period earned/adjustments",delta],["period recorded settlements",paid],["period ending net",Number(opening.rows[0].value)-Number(priorPaid.rows[0].value)+delta-paid],[],["credit event","order reference","delta cents","fact category","recorded at"],...credit.rows.map(r=>[r.id,r.order_id,r.delta_cents,r.source,new Date(r.created_at).toISOString()]),[],["payout event","payout reference","event","amount cents","recorded at","reported date","related event"],...payout.rows.map(r=>[r.id,r.batch_id,r.kind,r.amount_cents,new Date(r.occurred_at).toISOString(),r.on_date?iso(new Date(r.on_date)):"",r.kind.startsWith("adjudicated")?"":r.confirms_id])];
 return new NextResponse(csv(rows),{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":`attachment; filename="myschoolframe-${period}-${start}.csv"`,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}
