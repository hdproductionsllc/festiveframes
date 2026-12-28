import { sameOrigin } from "@/lib/dashboard/origin";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { actorFor, COOKIE } from "@/lib/dashboard/auth";
import { action, PortalError } from "@/lib/dashboard/service";
import { portalActionsEnabled, portalEnabled } from "@/lib/dashboard/db";

export const runtime="nodejs";
export async function POST(req:Request){
 if(!portalEnabled())return new NextResponse(null,{status:404});
 if(!sameOrigin(req))return new NextResponse(null,{status:403});
 if(Number(req.headers.get("content-length")||0)>8192)return new NextResponse(null,{status:413});
 try{
 const actor=await actorFor((await cookies()).get(COOKIE)?.value);
 if(!actor)return NextResponse.json({error:"Sign in required"},{status:401});
 if(!portalActionsEnabled())return NextResponse.json({error:"Dashboard is read-only; no financial or report-request changes are enabled."},{status:403});
 const body=await req.json(); const result=await action(actor,body);
 return NextResponse.json(result,{headers:{"Cache-Control":"no-store"}});
 }catch(e){return NextResponse.json({error:e instanceof PortalError?e.message:"Request could not be completed; refresh and retry."},{status:e instanceof PortalError?409:503});}
}
