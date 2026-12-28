import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { actorFor, COOKIE } from "@/lib/dashboard/auth";
import { portalEnabled } from "@/lib/dashboard/db";
import { allowedView, campaigns, orders, payouts, credit, payoutAmount, totals, stages, reportCSV, type DemoOrder, type View } from "./fixtures";

const money=(n:number)=>new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(n/100);
const date=(value:string)=>new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"}).format(new Date(value+"T00:00:00Z"));
const card="rounded-2xl border border-slate-200 bg-white p-5 md:p-6 shadow-sm";
const overline="text-xs font-semibold uppercase tracking-widest text-slate-500";
const h2="text-xl md:text-2xl font-bold tracking-tight";
const views:readonly {id:View;title:string;sub:string}[]=[
 {id:"family",title:"Family account",sub:"Order & parcel progress"},
 {id:"school",title:"School / booster",sub:"Campaign & payout statement"},
 {id:"operator",title:"MySchoolFrame",sub:"All campaigns & reconciliation"},
];

function Badge({stage}:{stage:DemoOrder["stage"]}) {
 const color=stage==="delivered"?"bg-emerald-100 text-emerald-900":stage==="refund"?"bg-slate-200 text-slate-800":"bg-amber-100 text-amber-950";
 return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${color}`}>{stages[stage]}</span>;
}
function Metric({label,value,sub}:{label:string;value:string;sub:string}){
 return <div className="rounded-xl bg-slate-50 p-4"><p className={overline}>{label}</p><p className="mt-1 text-2xl font-bold tabular-nums">{value}</p><p className="mt-1 text-xs text-slate-600">{sub}</p></div>;
}
function FlowOrder({o}:{o:DemoOrder}){
 const done=credit(o)>0; const progress=[true,o.payment==="paid",o.payment==="paid"&&o.tracking.startsWith("DEMO-PARCEL-"),done];
 return <article className={card}>
  <div className="flex flex-wrap items-center justify-between gap-3"><div><p className={overline}>{o.id}</p><h3 className="text-lg font-bold">Personalized school frame</h3><p className="text-sm text-slate-600">Demo Campus A · Silverleaf Comets</p></div><Badge stage={o.stage}/></div>
  <ol aria-label="Order progress" className="my-5 grid grid-cols-2 md:grid-cols-4 gap-3">
   {["Order placed","Payment recorded","Parcel shipped","Delivery verified"].map((step,i)=><li key={step} className={`rounded-xl p-3 ${progress[i]?"bg-emerald-50 text-emerald-900":"bg-slate-100 text-slate-600"}`}><span className="text-xs font-bold">{progress[i]?"COMPLETE":"PENDING"}</span><p className="mt-1 text-sm font-semibold">{step}</p></li>)}
  </ol>
  <div className="grid gap-3 md:grid-cols-2"><div className="rounded-xl bg-slate-50 p-4"><p className={overline}>Parcel tracking</p><p className="mt-1 break-all font-mono text-sm">{o.tracking}</p><p className="mt-1 text-xs text-slate-600">Fictional reference, not a real carrier link.</p></div><div className="rounded-xl bg-slate-50 p-4"><p className={overline}>School contribution</p><p className="mt-1 text-lg font-bold">{money(500)} promised · {money(credit(o))} eligible</p><p className="text-xs text-slate-600">{done?"Verified delivery: "+date(o.delivered!):"Held until delivery is independently verified."}</p></div></div>
  <details className="mt-4 border-t border-slate-200 pt-3"><summary className="cursor-pointer font-semibold text-sm">View order details and timeline</summary><dl className="mt-3 grid grid-cols-[auto_1fr] gap-2 text-sm"><dt>Order placed</dt><dd>{date(o.ordered)}</dd><dt>Payment</dt><dd>Recorded in this fictional example</dd><dt>Delivery</dt><dd>{done?date(o.delivered!):"Awaiting verified delivery"}</dd><dt>Contribution</dt><dd>{done?"Credit earned; payout tracked by school":"Pending, not yet payable"}</dd></dl></details>
 </article>;
}
function CampaignSummary({school}:{school:"A"|"B"}){
 const c=campaigns.find(c=>c.id===school)!;const t=totals(school);
 return <section className={card}>
  <div className="flex flex-wrap items-start justify-between gap-3"><div><p className={overline}>Fictional campaign</p><h2 className={h2}>{c.name} <span className="font-normal text-slate-500">· {c.mascot}</span></h2><p className="mt-1 text-sm text-slate-600">Illustrative agreement {c.agreement} · {money(c.contribution)} per eligible frame · {c.cadence}-day example payout cadence</p></div><span className={`rounded-full px-3 py-1 text-xs font-bold ${t.held?"bg-amber-100 text-amber-950":"bg-emerald-100 text-emerald-900"}`}>{t.held?"RECONCILIATION HOLD":"NO SCHOOL-WIDE HOLD"}</span></div>
  <div className="mt-5 grid grid-cols-2 lg:grid-cols-4 gap-3"><Metric label="Verified earned" value={money(t.earned)} sub="Paid + verified deliveries"/><Metric label="Recorded settled" value={money(t.settled)} sub="Bank disbursement recorded"/><Metric label="Reserved" value={money(t.reserved)} sub="Reviewed, not paid"/><Metric label="Net carry-forward" value={money(t.net)} sub={t.held?"Held pending discrepancy":"Unreserved eligible balance"}/></div>
  {t.held&&<p role="note" className="mt-4 rounded-xl bg-amber-50 p-4 text-sm text-amber-950"><strong>Receipt discrepancy:</strong> bank evidence records {money(1000)}, school acknowledges {money(500)}. No new payout can proceed until independently reconciled. The recorded bank disbursement remains deducted.</p>}
 </section>;
}
function Ledger({school,operator=false}:{school:"A"|"B";operator?:boolean}){
 const data=orders.filter(o=>o.school===school);
 return <section className={card}><h3 className={h2}>Order activity · Campus {school}</h3><p className="mt-1 mb-4 text-sm text-slate-600">School view protects family details and parcel references. Order IDs and contribution status support reconciliation.</p>
 <div className="space-y-2">{data.map(o=><details key={o.id} className="rounded-xl border border-slate-200 p-3"><summary className="cursor-pointer list-none"><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-mono text-sm font-semibold break-all">{o.id}</span><Badge stage={o.stage}/><span className="font-bold tabular-nums">{money(credit(o))}</span><span aria-hidden="true" className="text-slate-500">+</span></div></summary><dl className="mt-3 pt-3 border-t border-slate-200 grid grid-cols-[auto_1fr] gap-2 text-sm"><dt>Ordered</dt><dd>{date(o.ordered)}</dd><dt>Verified delivery</dt><dd>{o.delivered?date(o.delivered):"None"}</dd><dt>Recorded payment</dt><dd>{o.payment}</dd><dt>Eligible credit</dt><dd>{money(credit(o))}</dd><dt>Payout reference</dt><dd className="break-all">{o.payout??"Not allocated"}</dd>{operator&&<><dt>Parcel reference</dt><dd className="break-all">{o.tracking} (fictional)</dd><dt>Verified proof</dt><dd className="break-all">{o.proof??"Pending / none"}</dd><dt>Agreement</dt><dd className="break-all">{o.agreement}</dd></>}</dl></details>)}</div>
 </section>;
}
function PayoutHistory({school,operator=false}:{school:"A"|"B";operator?:boolean}){
 return <section className={card}><h3 className={h2}>Payout ledger · Campus {school}</h3><p className="mt-1 mb-4 text-sm text-slate-600">Preparation, independent review, bank recording and school receipt are distinct steps.</p>
 {payouts.filter(p=>p.school===school).map(p=><article key={p.id} className="mb-4 rounded-xl border border-slate-200 p-4"><div className="flex flex-wrap justify-between items-start gap-2"><div><p className="font-mono text-xs text-slate-600 break-all">{p.id}</p><p className="text-xl font-bold">{money(payoutAmount(p.id))}</p></div><span className={`rounded-full px-3 py-1 text-xs font-bold ${p.status==="reconciled"?"bg-emerald-100 text-emerald-900":"bg-amber-100 text-amber-950"}`}>{p.status==="reconciled"?"RECONCILED":p.status==="reviewed"?"REVIEWED · UNPAID":"RECEIPT DISCREPANCY"}</span></div>
 <ol className="mt-4 space-y-2 border-l-2 border-slate-200 pl-4 text-sm">
 <li><strong>Prepared</strong> · {date(p.prepared)}</li><li><strong>Independent review</strong> · {date(p.reviewed)}</li>
 <li><strong>Bank settlement</strong> · {p.settled?date(p.settled)+" · "+money(p.bankCents!):"Not recorded"}</li>
 <li><strong>School receipt</strong> · {p.received?date(p.received)+" · "+money(p.receiptCents!):"Not received / not due"}</li>
 <li><strong>Final match</strong> · {p.status==="reconciled"?"Confirmed against independent evidence":p.status==="discrepancy"?"Pending independent adjudication":"Awaiting actual bank settlement"}</li></ol>
 {operator&&<details className="mt-4 border-t pt-3 text-sm"><summary className="cursor-pointer font-semibold">Inspect fictional reconciliation evidence</summary><p className="mt-2 break-all">Preparation: {p.id}-PREP · review: {p.id}-REVIEW</p><p className="mt-1 break-all">Bank evidence: {p.settled?p.id+"-BANK":"Not recorded"} · school receipt: {p.received?p.id+"-RECEIPT":"Not recorded"}</p><p className="mt-1">All references are synthetic; no transfer initiated.</p></details>}
 </article>)}
 </section>;
}
function Report({school}:{school:"A"|"B"}){
 return <section className={card}><h3 className={h2}>Statements & reporting</h3><p className="mt-2 text-sm">Quarterly statements are standard; monthly statements are available on request. Payout timing follows the signed campaign agreement, separately from report frequency.</p><a download={`MSF-FICTIONAL-CAMPUS-${school}-2026-Q4.csv`} href={`data:text/csv;charset=utf-8,${encodeURIComponent(reportCSV(school))}`} className="mt-4 inline-flex rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold hover:bg-slate-50">Download fictional Q4 statement (CSV)</a><p className="mt-2 text-xs text-slate-600">This downloads only a generated sample. It is not a live accounting record.</p></section>;
}
export default async function Demo({searchParams}:{searchParams:Promise<{view?:string}>}){
 if(!portalEnabled())notFound();
 const a=await actorFor((await cookies()).get(COOKIE)?.value);
 if(!a)redirect("/portal?demo=1");
 if(!a.operatorId)return <section className="mx-auto max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><p className={overline}>MySchoolFrame</p><h1 className="mt-2 text-2xl font-bold">This presentation is restricted</h1><p className="mt-3">This account does not have permission to open the private presentation. You can return to your own dashboard.</p><a href="/portal" className="mt-5 inline-flex rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Back to my dashboard</a></section>;
 const view=allowedView((await searchParams).view);
 return <div className="space-y-6">
  <header className="flex flex-wrap justify-between items-center gap-3"><div><p className={overline}>MySchoolFrame · private operator access</p><h1 className="text-3xl md:text-4xl font-bold tracking-tight">Transparency demo workspace</h1></div><a href="/portal" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold hover:bg-slate-100">← Back to live dashboard</a></header>
  <aside className="rounded-2xl border border-amber-300 bg-amber-50 p-4 md:p-5 text-amber-950"><p className="font-bold">FICTIONAL DEMONSTRATION ONLY · NO LIVE DATA</p><p className="mt-1 text-sm">Everything below, including campaigns, orders, tracking, agreements and bank/receipt references, is invented. These role views simulate how the existing read-only portal and planned operational workflow fit together. No checkout, actual carrier connection, payment, credit or payout is enabled. Nothing here changes the live database.</p></aside>
  <nav aria-label="Demo role views" className="grid gap-2 sm:grid-cols-3">{views.map(v=><a key={v.id} href={`/portal/demo?view=${v.id}`} aria-current={view===v.id?"page":undefined} className={`rounded-xl border p-4 ${view===v.id?"border-slate-900 bg-slate-900 text-white":"border-slate-200 bg-white hover:bg-slate-100"}`}><div className="font-bold">{v.title}</div><div className="mt-1 text-xs opacity-80">{v.sub}</div></a>)}</nav>
  {view==="family"&&<><section><p className={overline}>Simulated family account</p><h2 className={h2}>Family F-01 · two orders</h2><p className="mt-1 text-sm text-slate-600">A family sees only its own orders, tracking and the promised contribution, never the school’s private financial ledger or anyone else’s orders.</p></section>{orders.filter(o=>o.family).map(o=><FlowOrder key={o.id} o={o}/>)}</>}
  {view==="school"&&<><section><p className={overline}>Simulated booster account</p><h2 className={h2}>Campus A campaign treasurer</h2><p className="mt-1 text-sm text-slate-600">The school sees only its campaign totals, eligible credits and payout history, never buyer identities, delivery addresses or individual tracking references.</p></section><CampaignSummary school="A"/><section className={card}><p className={overline}>Example of a buyer-facing campaign card · not published</p><h3 className={h2}>Silverleaf Comets school support</h3><p className="mt-3 text-sm">Verified contributions earned: <strong>{money(totals("A").earned)}</strong> · Recorded paid to the school: <strong>{money(totals("A").settled)}</strong>.</p><p className="mt-2 text-xs text-slate-600">Only aggregate values would be public, if the school authorizes publishing them. No family names, order IDs or tracking data. This is a fictional display, not a live scoreboard.</p></section><Ledger school="A"/><PayoutHistory school="A"/><Report school="A"/></>}
  {view==="operator"&&<><section><p className={overline}>Simulated company operator</p><h2 className={h2}>Campaign control & reconciliation</h2><p className="mt-1 text-sm text-slate-600">Two fictional campaigns demonstrate the difference between a clean ledger and an unresolved school receipt. No operational changes can be made in this demonstration.</p></section><div className="grid md:grid-cols-3 gap-3"><Metric label="Sample campaigns" value="2" sub="Fictional only"/><Metric label="Sample orders" value={String(orders.length)} sub="All stages"/><Metric label="Receipt holds" value="1" sub="Campus B needs review"/></div><CampaignSummary school="A"/><CampaignSummary school="B"/><section className={card}><h3 className={h2}>Exceptions requiring review</h3><ul className="mt-3 space-y-3 text-sm"><li className="rounded-xl bg-amber-50 p-3"><strong>DEMO-A-1007:</strong> In transit; no credit until verified delivery.</li><li className="rounded-xl bg-slate-100 p-3"><strong>DEMO-A-1008:</strong> Refund; excluded from eligible contribution.</li><li className="rounded-xl bg-amber-50 p-3"><strong>DEMO-A-1009:</strong> Delivery reported but not independently verified; $0 eligible.</li><li className="rounded-xl bg-amber-50 p-3"><strong>DEMO-PAY-B-01:</strong> School receipt and bank evidence disagree; next payout held.</li></ul></section>{campaigns.map(c=><details key={c.id} className="rounded-2xl bg-slate-100 p-4"><summary className="cursor-pointer font-bold">Explore Campus {c.id} order activity, payout evidence & statements</summary><div className="mt-4 space-y-4"><Ledger school={c.id} operator/><PayoutHistory school={c.id} operator/><Report school={c.id}/></div></details>)}</>}
  <footer className="rounded-xl border border-slate-200 p-4 text-xs text-slate-600">Prototype walkthrough only. The current live launch is read-only. Production accounting, actual carrier verification, payment capture and disbursement remain disabled until separately authorized and tested. Return to the live dashboard to see real records.</footer>
 </div>;
}
