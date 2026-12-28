import type { Metadata } from "next";
export const metadata:Metadata={title:"MySchoolFrame dashboard",robots:{index:false,follow:false,nocache:true},referrer:"no-referrer"};
export const dynamic="force-dynamic";
export default function Layout({children}:{children:React.ReactNode}){return <main className="min-h-screen bg-slate-50 p-5 md:p-12 text-slate-900"><div className="mx-auto max-w-6xl">{children}</div></main>;}
