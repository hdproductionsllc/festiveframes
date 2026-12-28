import { sameOrigin } from "@/lib/dashboard/origin";
import { NextResponse } from "next/server";
import { Resend } from "resend";
import { requestToken } from "@/lib/dashboard/auth";
import { portalEnabled } from "@/lib/dashboard/db";
import { sendOrThrow } from "@/lib/resend-send";
import { msfOrigin } from "@/lib/msf-origin";
export const runtime="nodejs";
export async function POST(req:Request){
 if(!portalEnabled())return new NextResponse(null,{status:404});
 if(!sameOrigin(req))return NextResponse.json({error:"Invalid origin"},{status:403});
 if(Number(req.headers.get("content-length")||0)>4096)return new NextResponse(null,{status:413});
 try{
 const {email}=await req.json(); const t=await requestToken(email);
 const message="If your account is eligible, a sign-in link is on its way.";
 if(t){
 const url=msfOrigin()+"/portal/verify?t="+encodeURIComponent(t.token);
 const local=process.env.NODE_ENV!=="production"&&process.env.MSF_DASHBOARD_TEST_MODE==="true"&&/^http:\/\/127\.0\.0\.1:\d+$/.test(msfOrigin())&&/^postgres(?:ql)?:\/\/[^/]*@127\.0\.0\.1:55438\/msf_dashboard_(test|preview)$/.test(process.env.DATABASE_URL??"");
 if(local)return NextResponse.json({message,testLink:url},{headers:{"Cache-Control":"no-store"}});
 if(!process.env.RESEND_API_KEY||!process.env.MSF_EMAIL_FROM)return NextResponse.json({message},{headers:{"Cache-Control":"no-store"}});
 try{await sendOrThrow(new Resend(process.env.RESEND_API_KEY),{from:process.env.MSF_EMAIL_FROM,to:t.email,subject:"MySchoolFrame sign-in — "+new Date().toISOString().slice(0,19).replace("T"," ")+" UTC",text:"Sign in to your MySchoolFrame dashboard: "+url+"\nThis link expires in 15 minutes and works once. If you did not request it, ignore this email."});}catch{console.error("[portal/login] sign-in message not delivered");}
 }
 return NextResponse.json({message},{headers:{"Cache-Control":"no-store"}});
 }catch{return NextResponse.json({error:"Sign-in service unavailable. Please try again later."},{status:503});}
}
