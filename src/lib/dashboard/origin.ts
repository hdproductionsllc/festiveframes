import { msfOrigin } from "@/lib/msf-origin";
export function sameOrigin(req:Request){
 const origin=req.headers.get("origin");
 // Privacy-protected same-origin forms can send Origin:null because referrer policy is no-referrer.
 // Browser Fetch Metadata is not settable by third-party JS; only allow null/missing with same-origin.
 return origin===msfOrigin() || ((!origin||origin==="null")&&req.headers.get("sec-fetch-site")==="same-origin");
}
