import { sameOrigin } from "@/lib/dashboard/origin";
import {NextResponse} from "next/server";
import {cookies} from "next/headers";
import {COOKIE,signOut} from "@/lib/dashboard/auth";
import {portalEnabled} from "@/lib/dashboard/db";
import {msfOrigin} from "@/lib/msf-origin";
export async function POST(req:Request){
 if(!portalEnabled())return new NextResponse(null,{status:404});
 if(!sameOrigin(req))return new NextResponse(null,{status:403});
 await signOut((await cookies()).get(COOKIE)?.value);
 const res=NextResponse.redirect(msfOrigin()+"/portal",{status:303});res.cookies.delete(COOKIE);return res;
}
