import Link from "next/link";
import {notFound} from "next/navigation";
import {MsfPageShell,msfMetadata} from "@/components/school/MsfPageShell";
import {currentLivePilot,operatorContext} from "@/lib/live-pilot/store";
import {enabled,validPlacement} from "@/lib/live-pilot/policy";
import {SCHOOL_CHECKOUT_OPEN} from "@/config/school-checkout";
export const dynamic="force-dynamic";
export const metadata=msfMetadata({title:"Internal checkout pilot",description:"Private controlled test only",path:"/school/live-pilot",index:false});
export default async function PilotPage({searchParams}:{searchParams:Promise<{placement?:string}>}){
 if(!enabled()||SCHOOL_CHECKOUT_OPEN)notFound();
 const actor=await operatorContext(),p=(await searchParams).placement;
 if(!actor)return <MsfPageShell title="Internal checkout pilot"><p>Sign in with your authorized operator account first, then reopen your invitation link.</p><Link href="/portal">Sign in</Link></MsfPageShell>;
 const active=await currentLivePilot();
 if(active)return <MsfPageShell title="Internal checkout pilot"><p>LIVE test only. No frame will print or ship, no funds or donations. The authorization is limited to one private internal proof. No school affiliation.</p><Link href="/s/msf-internal-test">Open internal test builder</Link></MsfPageShell>;
 if(!validPlacement(p))return <MsfPageShell title="Internal checkout pilot"><p>A valid private QR placement and separately provided invite code are required.</p></MsfPageShell>;
 return <MsfPageShell title="Internal checkout pilot"><p>Authorized operators only. One use. No printing, shipment or real payment. Enter the separately supplied invitation code.</p><form method="POST" action="/api/live-pilot/redeem"><input type="hidden" name="placement" value={p}/><label>One-time invitation code <input name="invite" required autoComplete="off"/></label><button type="submit">Redeem invitation</button></form></MsfPageShell>;
}
