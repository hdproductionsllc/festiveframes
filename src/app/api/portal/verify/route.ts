import { sameOrigin } from "@/lib/dashboard/origin";
import { NextResponse } from "next/server";
import { exchange, COOKIE, SESSION_AGE } from "@/lib/dashboard/auth";
import { portalEnabled } from "@/lib/dashboard/db";
import { msfOrigin } from "@/lib/msf-origin";
export const runtime="nodejs";
export async function POST(req:Request){
 if(!portalEnabled())return new NextResponse(null,{status:404});
 if(!sameOrigin(req))return new NextResponse(null,{status:403});
 try{
 const t=(await req.formData()).get("t"); const session=await exchange(t);
 if(!session)return NextResponse.redirect(msfOrigin()+"/portal?invalid=1",{status:303});
 const res=NextResponse.redirect(msfOrigin()+"/portal",{status:303});
 res.cookies.set(COOKIE,session,{httpOnly:true,secure:process.env.NODE_ENV==="production",sameSite:"strict",path:"/",maxAge:SESSION_AGE});res.headers.set("Cache-Control","no-store");return res;
 }catch{return new NextResponse(null,{status:503});}
}
