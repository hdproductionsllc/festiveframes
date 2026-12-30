import {NextResponse} from "next/server";
import {sameOrigin} from "@/lib/dashboard/origin";
import {redeemLivePilot} from "@/lib/live-pilot/store";
import {msfOrigin} from "@/lib/msf-origin";
export const runtime="nodejs";
export async function POST(req:Request){
 if(!sameOrigin(req)||Number(req.headers.get("content-length")||0)>4096)return new NextResponse(null,{status:403});
 try{const f=await req.formData();if(!await redeemLivePilot(f.get("invite"),f.get("placement")))return new NextResponse("Pilot invitation unavailable.",{status:403});
 // No public funnel placement or share prompt for this controlled test. Exact QR
 // attribution remains on the redeemed invite and pilot order.
 return NextResponse.redirect(msfOrigin()+"/s/msf-internal-test?via="+encodeURIComponent(String(f.get("placement"))),{status:303});
 }catch{return new NextResponse("Pilot invitation unavailable.",{status:403});}
}
