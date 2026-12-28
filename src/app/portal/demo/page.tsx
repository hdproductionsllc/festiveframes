import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { actorFor, COOKIE } from "@/lib/dashboard/auth";
import { portalEnabled } from "@/lib/dashboard/db";
import { allowedView, campaigns, orders, payouts, credit, payoutAmount, totals, stages, reportCSV, type DemoOrder, type View } from "./fixtures";
import "./spreadsheet.css";

const money=(n:number)=>new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(n/100);
const date=(value:string|null|undefined)=>value?new Intl.DateTimeFormat("en-US",{month:"short",day:"2-digit",year:"numeric",timeZone:"UTC"}).format(new Date(value+"T00:00:00Z")):"—";
const views:readonly {id:View;title:string}[]=[{id:"family",title:"Family account"},{id:"school",title:"School / booster"},{id:"operator",title:"MySchoolFrame"}];
type School="A"|"B";
type Scope="all"|School;
type Filter="all"|"eligible"|"held";
const parseScope=(v:unknown):Scope=>v==="A"||v==="B"?v:"all";
const parseFilter=(v:unknown):Filter=>v==="eligible"||v==="held"?v:"all";
const campaign=(school:School)=>campaigns.find(c=>c.id===school)!;
const orderMatches=(o:DemoOrder,filter:Filter)=>filter==="all"||(filter==="eligible"?credit(o)>0:credit(o)===0);
const link=(scope:Scope,filter:Filter)=>"/portal/demo?view=operator"+(scope==="all"?"":"&school="+scope)+(filter==="all"?"":"&filter="+filter);

function Tag({children,tone="neutral"}:{children:React.ReactNode;tone?:"neutral"|"green"|"hold"|"red"}){
  return <span className={"sheet-tag sheet-tag-"+tone}>{children}</span>;
}
function OrderTag({o}:{o:DemoOrder}){
  return <Tag tone={o.stage==="delivered"?"green":o.stage==="refund"?"neutral":"hold"}>{stages[o.stage]}</Tag>;
}
function Sheet({title,subtitle,children,extra}:{title:string;subtitle?:string;children:React.ReactNode;extra?:React.ReactNode}){
  return <section className="sheet-panel"><header className="sheet-panel-head"><div><h3>{title}</h3>{subtitle&&<p>{subtitle}</p>}</div>{extra}</header>{children}</section>;
}
function Scroll({label,children}:{label:string;children:React.ReactNode}){
  return <><p className="sheet-mobile-hint">Swipe horizontally to see all columns →</p><div className="sheet-scroll" tabIndex={0} role="region" aria-label={label}>{children}</div></>;
}
function MoneyCell({value,emphasis=false}:{value:number;emphasis?:boolean}){
 return <td className={"sheet-num"+(emphasis?" sheet-emphasis":"")}>{money(value)}</td>;
}
function CampaignTable({scope="all"}:{scope?:Scope}){
  const rows=campaigns.filter(c=>scope==="all"||c.id===scope);
  const summed=rows.reduce((acc,c)=>{const t=totals(c.id);return {earned:acc.earned+t.earned,settled:acc.settled+t.settled,reserved:acc.reserved+t.reserved,net:acc.net+t.net,orders:acc.orders+t.orders};},{earned:0,settled:0,reserved:0,net:0,orders:0});
  return <Sheet title="Campaign balances" subtitle="Paid orders with verified delivery earn credit. Settled and reserved amounts are deducted from earned credit.">
    <Scroll label="Campaign balances spreadsheet">
      <table className="sheet-table sheet-campaigns"><caption className="sheet-sr">Fictional campaign balances in US dollars</caption>
        <thead><tr><th scope="col">Campaign / agreement</th><th scope="col" className="sheet-num">Orders</th><th scope="col" className="sheet-num">Verified earned</th><th scope="col" className="sheet-num">Recorded settled</th><th scope="col" className="sheet-num">Reserved</th><th scope="col" className="sheet-num">Net carry-forward</th><th scope="col">Payout status</th></tr></thead>
        <tbody>{rows.map(c=>{const t=totals(c.id);return <tr key={c.id}><th scope="row"><strong>{c.name}</strong><small>{c.mascot} · {c.agreement}</small><small>{money(c.contribution)} per eligible frame · illustrative {c.cadence}-day cadence</small></th><td className="sheet-num">{t.orders}</td><MoneyCell value={t.earned}/><MoneyCell value={t.settled}/><MoneyCell value={t.reserved}/><MoneyCell value={t.net} emphasis/><td><Tag tone={t.held?"red":"green"}>{t.held?"Reconciliation hold":"No school-wide hold"}</Tag>{t.held&&<small>Unreserved balance held</small>}</td></tr>})}</tbody>
        <tfoot><tr><th scope="row">{rows.length===1?"Campaign total":"Combined sample total"}</th><td className="sheet-num">{summed.orders}</td><MoneyCell value={summed.earned}/><MoneyCell value={summed.settled}/><MoneyCell value={summed.reserved}/><MoneyCell value={summed.net} emphasis/><td>{rows.some(c=>totals(c.id).held)?"Includes held balance":"Unreserved balance"}</td></tr></tfoot>
      </table>
    </Scroll>
    {rows.some(c=>totals(c.id).held)&&<div className="sheet-warning"><strong>Campus B receipt discrepancy:</strong> bank evidence records {money(1000)}; school acknowledges {money(500)}. The recorded bank disbursement stays deducted and the next payout remains held until independent reconciliation.</div>}
  </Sheet>;
}
function Ledger({scope,operator=false,filter="all"}:{scope:Scope;operator?:boolean;filter?:Filter}){
  const data=orders.filter(o=>(scope==="all"||o.school===scope)&&orderMatches(o,filter));
  const sum=data.reduce((v,o)=>v+credit(o),0);
  return <Sheet title={scope==="all"?"Order ledger":"Order ledger · Campus "+scope} subtitle={operator?"Fictional parcel, agreement and verification references. School accounts cannot see these references.":"Private school ledger: buyer details, addresses and parcel tracking are not visible."} extra={<span className="sheet-count">{data.length} rows</span>}>
    <Scroll label="Order ledger spreadsheet">
      <table className={"sheet-table "+(operator?"sheet-orders-operator":"sheet-orders")}><caption className="sheet-sr">Fictional order ledger, eligible contributions and payout allocation</caption>
        <thead><tr><th scope="col">Order ID</th>{operator&&<th scope="col">Campus</th>}<th scope="col">Placed</th><th scope="col">Payment</th><th scope="col">Delivery status / date</th><th scope="col" className="sheet-num">Eligible</th><th scope="col">Payout reference</th>{operator&&<><th scope="col">Parcel / verified proof</th><th scope="col">Agreement</th></>}</tr></thead>
        <tbody>{data.map(o=><tr key={o.id}><th scope="row" className="sheet-id">{o.id}</th>{operator&&<td>{o.school}</td>}<td>{date(o.ordered)}</td><td><Tag tone={o.payment==="paid"?"green":o.payment==="refunded"?"neutral":"hold"}>{o.payment}</Tag></td><td><OrderTag o={o}/>{o.delivered&&<small>{date(o.delivered)}</small>}</td><MoneyCell value={credit(o)} emphasis={credit(o)>0}/><td className="sheet-id">{o.payout??"Not allocated"}</td>{operator&&<><td className="sheet-id">{o.tracking}<small>{o.proof??"No verified proof"}</small></td><td className="sheet-id">{o.agreement}</td></>}</tr>)}
          {data.length===0&&<tr><td colSpan={operator?9:6}>No orders match this fictional filter.</td></tr>}
        </tbody>
        <tfoot><tr><th scope="row" colSpan={operator?5:4}>Visible rows · {data.length}</th><MoneyCell value={sum} emphasis/><td colSpan={operator?3:1}>Only paid, verified orders earn credit.</td></tr></tfoot>
      </table>
    </Scroll>
  </Sheet>;
}
function PayoutLedger({scope,operator=false}:{scope:Scope;operator?:boolean}){
  const rows=payouts.filter(p=>scope==="all"||p.school===scope);
  return <Sheet title={scope==="all"?"Payout reconciliation":"Payout ledger · Campus "+scope} subtitle="Preparation, independent review, bank settlement, school receipt and final match are separate stages." extra={<span className="sheet-count">{rows.length} batches</span>}>
    <Scroll label="Payout history spreadsheet">
      <table className="sheet-table sheet-payouts"><caption className="sheet-sr">Fictional payout history and receipt reconciliation</caption>
        <thead><tr><th scope="col">Payout ID</th>{operator&&<th scope="col">Campus</th>}<th scope="col" className="sheet-num">Batch amount</th><th scope="col">Prepared</th><th scope="col">Reviewed</th><th scope="col">Bank settlement</th><th scope="col">School receipt</th><th scope="col">Final match</th></tr></thead>
        <tbody>{rows.map(p=><tr key={p.id}><th scope="row" className="sheet-id">{p.id}</th>{operator&&<td>{p.school}</td>}<MoneyCell value={payoutAmount(p.id)} emphasis/><td>{date(p.prepared)}</td><td>{date(p.reviewed)}</td><td>{p.settled?<>{date(p.settled)}<small className="sheet-emphasis">{money(p.bankCents!)}</small></>:"Not recorded"}</td><td>{p.received?<>{date(p.received)}<small className="sheet-emphasis">{money(p.receiptCents!)}</small></>:"Not received / not due"}</td><td><Tag tone={p.status==="reconciled"?"green":p.status==="discrepancy"?"red":"hold"}>{p.status==="reconciled"?"Reconciled":p.status==="discrepancy"?"Receipt discrepancy":"Reviewed · unpaid"}</Tag><small>{p.status==="reconciled"?"Independent evidence matched":p.status==="discrepancy"?"Independent adjudication pending":"Awaiting bank settlement"}</small>{operator&&<details className="sheet-evidence"><summary>Fictional evidence</summary><div>{p.id}-PREP<br/>{p.id}-REVIEW<br/>{p.settled?p.id+"-BANK":"No settlement"}<br/>{p.received?p.id+"-RECEIPT":"No acknowledgement"}</div></details>}</td></tr>)}</tbody>
        <tfoot><tr><th scope="row" colSpan={operator?2:1}>Batch total</th><MoneyCell value={rows.reduce((sum,p)=>sum+payoutAmount(p.id),0)} emphasis/><td colSpan={5}>Recorded batches include reserved and settled amounts; no transfers initiated.</td></tr></tfoot>
      </table>
    </Scroll>
  </Sheet>;
}
function Report({school}:{school:School}){
  return <a download={"MSF-FICTIONAL-CAMPUS-"+school+"-2026-Q4.csv"} href={"data:text/csv;charset=utf-8,"+encodeURIComponent(reportCSV(school))} className="sheet-button">↓ Campus {school} · fictional Q4 CSV</a>;
}
function Reports({scope}:{scope:Scope}){
  return <Sheet title="Statements & reporting" subtitle="Quarterly statements are standard; monthly statements are available on request. Payout timing is separate and follows the signed agreement.">
    <div className="sheet-actions">{campaigns.filter(c=>scope==="all"||c.id===scope).map(c=><Report key={c.id} school={c.id}/>)}</div><p className="sheet-note">Generated samples only. Not live accounting records.</p>
  </Sheet>;
}
function Family(){
 const rows=orders.filter(o=>o.family);
 return <><div className="sheet-context"><div><p className="sheet-kicker">Simulated family account</p><h2>Family F-01 · {rows.length} orders</h2><p>Your own fictional orders, parcel progress and school contribution. No other families or school financial records.</p></div></div>
 <Sheet title="Order overview" subtitle="The promised contribution becomes eligible only after qualifying payment and independent delivery verification.">
  <Scroll label="Family order spreadsheet"><table className="sheet-table sheet-family"><caption className="sheet-sr">Two sample family orders</caption><thead><tr><th scope="col">Order ID / product</th><th scope="col">Placed</th><th scope="col">Payment</th><th scope="col">Parcel tracking</th><th scope="col">Delivery</th><th scope="col" className="sheet-num">Promised</th><th scope="col" className="sheet-num">Eligible</th></tr></thead><tbody>{rows.map(o=><tr key={o.id}><th scope="row" className="sheet-id">{o.id}<small>Personalized school frame</small><small>{campaign(o.school).name} · {campaign(o.school).mascot}</small></th><td>{date(o.ordered)}</td><td><Tag tone="green">{o.payment}</Tag></td><td className="sheet-id">{o.tracking}<small>Fictional, not a carrier link</small></td><td><OrderTag o={o}/>{o.delivered&&<small>{date(o.delivered)}</small>}</td><MoneyCell value={campaign(o.school).contribution}/><MoneyCell value={credit(o)} emphasis/></tr>)}</tbody><tfoot><tr><th scope="row" colSpan={5}>Family total · {rows.length} orders</th><MoneyCell value={rows.reduce((s,o)=>s+campaign(o.school).contribution,0)}/><MoneyCell value={rows.reduce((s,o)=>s+credit(o),0)} emphasis/></tr></tfoot></table></Scroll>
 </Sheet>
 <Sheet title="Parcel progress" subtitle="Each step is calculated from the fictional order record."><Scroll label="Parcel progress spreadsheet"><table className="sheet-table sheet-progress"><caption className="sheet-sr">Fictional parcel progress</caption><thead><tr><th scope="col">Order</th><th scope="col">Placed</th><th scope="col">Payment recorded</th><th scope="col">Parcel shipped</th><th scope="col">Verified delivery</th></tr></thead><tbody>{rows.map(o=><tr key={o.id}><th scope="row" className="sheet-id">{o.id}</th>{[true,o.payment==="paid",o.payment==="paid"&&o.tracking.startsWith("DEMO-PARCEL-"),credit(o)>0].map((done,i)=><td key={i}><Tag tone={done?"green":"hold"}>{done?"Complete":"Pending"}</Tag></td>)}</tr>)}</tbody></table></Scroll></Sheet>
 </>;
}
function SchoolView(){
 const t=totals("A");
 return <><div className="sheet-context"><div><p className="sheet-kicker">Simulated booster account</p><h2>Campus A campaign treasurer</h2><p>School-level contributions and payout history only. Buyer identities and individual tracking are hidden.</p></div><Report school="A"/></div><CampaignTable scope="A"/><Ledger scope="A"/><PayoutLedger scope="A"/><Sheet title="Example buyer-facing campaign card · not published" subtitle="Only aggregate figures could be shared publicly if the school approves. No family names, order IDs or tracking information."><div className="sheet-mini"><div><span>Verified contributions earned</span><strong>{money(t.earned)}</strong></div><div><span>Recorded paid to school</span><strong>{money(t.settled)}</strong></div><div><span>Campaign</span><strong>Silverleaf Comets</strong></div></div></Sheet><Reports scope="A"/></>;
}
function OperatorView({scope,filter}:{scope:Scope;filter:Filter}){
 return <><div className="sheet-context"><div><p className="sheet-kicker">Simulated company operator</p><h2>Campaign control &amp; reconciliation</h2><p>Two fictional campaigns, {orders.length} sample orders and one receipt hold. No operational actions are enabled.</p></div></div><CampaignTable/>
 <section className="sheet-panel"><div className="sheet-filters"><div className="sheet-filter-group"><span>Campaign</span>{(["all","A","B"] as const).map(v=><a className={scope===v?"sheet-filter active":"sheet-filter"} aria-current={scope===v?"true":undefined} href={link(v,filter)} key={v}>{v==="all"?"All":"Campus "+v}</a>)}</div><div className="sheet-filter-group"><span>Order rows</span>{(["all","eligible","held"] as const).map(v=><a className={filter===v?"sheet-filter active":"sheet-filter"} aria-current={filter===v?"true":undefined} href={link(scope,v)} key={v}>{v==="all"?"All":v==="eligible"?"Eligible":"No credit"}</a>)}</div></div><p className="sheet-note">Filters affect order rows; campaign totals remain complete. Payout scope follows the campaign selection.</p></section>
 <Ledger scope={scope} filter={filter} operator/><PayoutLedger scope={scope} operator/>
 <Sheet title="Exceptions requiring review" subtitle="A clear hold reason prevents incorrect credit or payment."><Scroll label="Reconciliation exception spreadsheet"><table className="sheet-table sheet-exceptions"><caption className="sheet-sr">Fictional exceptions across campaigns</caption><thead><tr><th scope="col">Record</th><th scope="col">Exception</th><th scope="col">Required control</th></tr></thead><tbody><tr><th scope="row" className="sheet-id">DEMO-A-1007</th><td><Tag tone="hold">In transit</Tag></td><td>No credit until independently verified delivery.</td></tr><tr><th scope="row" className="sheet-id">DEMO-A-1008</th><td><Tag>Refund</Tag></td><td>Excluded from eligible contribution.</td></tr><tr><th scope="row" className="sheet-id">DEMO-A-1009</th><td><Tag tone="hold">Delivery review</Tag></td><td>Delivery not independently verified; $0 eligible.</td></tr><tr><th scope="row" className="sheet-id">DEMO-PAY-B-01</th><td><Tag tone="red">Receipt mismatch</Tag></td><td>Hold next payout until independent bank and school evidence reconcile.</td></tr></tbody></table></Scroll></Sheet><Reports scope={scope}/></>;
}
export default async function Demo({searchParams}:{searchParams:Promise<{view?:string;school?:string;filter?:string}>}){
 if(!portalEnabled())notFound();
 const a=await actorFor((await cookies()).get(COOKIE)?.value);
 if(!a)redirect("/portal?demo=1");
 if(!a.operatorId)return <section className="mx-auto max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><p className="text-xs font-semibold uppercase tracking-widest text-slate-500">MySchoolFrame</p><h1 className="mt-2 text-2xl font-bold">This presentation is restricted</h1><p className="mt-3">This account does not have permission to open the private presentation. You can return to your own dashboard.</p><a href="/portal" className="mt-5 inline-flex rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Back to my dashboard</a></section>;
 const params=await searchParams; const view=allowedView(params.view); const scope=parseScope(params.school); const filter=parseFilter(params.filter);
 return <div className="sheet-workspace">
  <header className="sheet-topbar"><div><p className="sheet-kicker">MySchoolFrame / Private operator access</p><h1>Transparency demo workspace</h1></div><a href="/portal" className="sheet-button">← Live dashboard</a></header>
  <aside className="sheet-demo-notice"><strong>FICTIONAL DEMONSTRATION ONLY · NO LIVE DATA</strong><span>Sample orders, tracking, agreements and bank/receipt evidence. No checkout, carrier connection, credit, payout or database changes.</span></aside>
  <nav aria-label="Demo role views" className="sheet-tabs">{views.map(v=><a key={v.id} href={"/portal/demo?view="+v.id} aria-current={view===v.id?"page":undefined} className={view===v.id?"active":""}>{v.title}</a>)}</nav>
  {view==="family"?<Family/>:view==="school"?<SchoolView/>:<OperatorView scope={scope} filter={filter}/>}
  <footer className="sheet-footer">Prototype only. Real dashboard is read-only; live financial actions and actual carrier verification remain disabled pending separate authorization and testing.</footer>
 </div>;
}
