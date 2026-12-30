import Link from "next/link";
import {notFound} from "next/navigation";
import {MsfPageShell,msfMetadata} from "@/components/school/MsfPageShell";
import {operatorContext,pilotReport} from "@/lib/live-pilot/store";
export const dynamic="force-dynamic";
export const metadata=msfMetadata({title:"Internal checkout test result",description:"No printing or shipment",path:"/school/live-pilot/thanks",index:false});
export default async function PilotThanks({searchParams}:{searchParams:Promise<{order?:string}>}){
 const a=await operatorContext(),id=(await searchParams).order;
 if(!a||!id)notFound();const p=await pilotReport(a,id);if(!p)notFound();
 return <MsfPageShell title="Internal live checkout test"><p>DO NOT PRINT. This is not a production order.</p><p>Reference: {p.order.id}</p><p>Scope: internal nonfundraising test. QR placement: {p.invite.placement}</p><p>Status: {p.order.status==="zero_held"?"Zero-dollar completion verified; held":p.order.status==="exception_held"?"Exception held for review":"Waiting for signed processor confirmation"}</p><p>Test receipt: {p.order.receipt_state}</p><Link href={"/api/live-pilot/report?order="+p.order.id}>Download private pilot CSV</Link></MsfPageShell>;
}
