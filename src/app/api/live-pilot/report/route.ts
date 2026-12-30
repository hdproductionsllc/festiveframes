import {NextResponse} from "next/server";
import {operatorContext,pilotReport} from "@/lib/live-pilot/store";
export const runtime="nodejs";export const dynamic="force-dynamic";
const cell=(x:unknown)=>'"'+String(x??"").replace(/"/g,'""')+'"';
export async function GET(req:Request){
 try{const a=await operatorContext(),id=new URL(req.url).searchParams.get("order");if(!a||!id)return new NextResponse(null,{status:403});
 const p=await pilotReport(a,id);if(!p)return new NextResponse(null,{status:404});
 const row=[p.order.id,p.invite.school_slug,p.invite.placement,p.order.revision,p.order.status,p.order.stripe_amount_cents??"UNVERIFIED",0,"NO PRINT",p.order.receipt_state];
 return new NextResponse([["test_order","school","qr_placement","proof_revision","status","stripe_amount_cents","school_credit_cents","fulfillment","receipt"],row].map(r=>r.map(cell).join(",")).join("\r\n"),{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=myschoolframe-private-live-pilot.csv","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
 }catch{return new NextResponse(null,{status:503});}
}
