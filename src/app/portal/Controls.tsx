"use client";
import { useState } from "react";
export function Login(){
 const [message,setMessage]=useState("");const [link,setLink]=useState("");
 async function submit(form:FormData){setMessage("Requesting link…");try{const r=await fetch("/api/portal/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:form.get("email")})});const j=await r.json();setMessage(j.message||j.error);setLink(j.testLink||"");}catch{setMessage("Sign-in unavailable.");}}
 return <form action={submit} className="max-w-md rounded-xl bg-white p-8 shadow"><h1 className="text-2xl font-bold mb-4">MySchoolFrame account</h1><p className="mb-4">Use the email address associated with your order, school or staff account.</p><label className="block">Email<input name="email" type="email" required className="block border p-3 rounded w-full mb-4"/></label><button className="rounded bg-slate-900 p-3 text-white">Email sign-in link</button><p className="mt-3" role="status">{message}</p>{link&&<a className="underline" href={link}>Local test sign-in link</a>}</form>;
}
type Field={key:string;label:string;type?:string;value?:string};
export function ActionForm({kind,fields,base,label}:{kind:string;fields:Field[];base:Record<string,string>;label:string}){
 const [status,setStatus]=useState("");const [busy,setBusy]=useState(false);const [requestKey,setRequestKey]=useState("");
 async function submit(form:FormData){setBusy(true);setStatus("");const key=requestKey||crypto.randomUUID();setRequestKey(key);const body:Record<string,unknown>={key,kind,...base};for(const f of fields){const v=form.get(f.key);body[f.key]=f.type==="number"?Number(v):String(v);}
 try{const r=await fetch("/api/portal/action",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const j=await r.json();setStatus(r.ok?"Recorded. Refreshing…":j.error||"Not recorded.");if(r.ok)window.location.reload();else if(r.status<500)setRequestKey("");}catch{setStatus("Connection failed; retry the same action.");}finally{setBusy(false);}}
 return <details className="border rounded-md p-3 my-2"><summary className="font-medium cursor-pointer">{label}</summary><form action={submit} className="grid gap-2 mt-2">{fields.map(f=><label key={f.key}>{f.label}<input required name={f.key} type={f.type||"text"} defaultValue={f.value} className="block w-full rounded border p-2"/></label>)}<button disabled={busy} className="bg-slate-900 text-white rounded py-2">{busy?"Processing…":"Record"}</button><p role="status">{status}</p></form></details>;
}
