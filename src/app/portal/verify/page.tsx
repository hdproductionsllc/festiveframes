import { notFound } from "next/navigation";
import { portalEnabled } from "@/lib/dashboard/db";
export default async function Verify({searchParams}:{searchParams:Promise<{t?:string}>}){
 if(!portalEnabled())notFound();
 const {t}=await searchParams;
 if(!t||!/^[A-Za-z0-9_-]{43}$/.test(t))return <p>Invalid or expired link. <a href="/portal">Request a new link</a>.</p>;
 return <div className="max-w-md rounded-2xl bg-white p-8 shadow"><h1 className="text-2xl font-bold">Confirm sign-in</h1><p className="my-4">This one-time link opens your private MySchoolFrame account.</p><form method="post" action="/api/portal/verify"><input type="hidden" name="t" value={t}/><button className="rounded bg-slate-900 p-3 text-white">Sign in</button></form></div>;
}
