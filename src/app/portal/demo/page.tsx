import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { actorFor, COOKIE } from "@/lib/dashboard/auth";
import { portalEnabled } from "@/lib/dashboard/db";
import { allowedView, campaigns, orders, payouts, credit, payoutAmount, totals, stages, type DemoOrder, type View } from "./fixtures";
import { stateFor, stateQuery, stateLink, nextSort, sortRows, visibleOrders, visiblePayouts, matchesDate, matchesSearch, periodMetrics, getPeriod, schoolStatement, familyStatement, reportStarts, type DemoParams, type DemoState, type Period, type Table } from "./reporting";
import "./spreadsheet.css";

const money=(n:number)=>new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(n/100);
const date=(value:string|null|undefined)=>value?new Intl.DateTimeFormat("en-US",{month:"short",day:"2-digit",year:"numeric",timeZone:"UTC"}).format(new Date(value+"T00:00:00Z")):"-";
const views:readonly {id:View;title:string}[]=[{id:"family",title:"Family account"},{id:"school",title:"School / booster"},{id:"operator",title:"MySchoolFrame"}];
type School="A"|"B";
const campaign=(school:School)=>campaigns.find(c=>c.id===school)!;
const campaignRows=(state:DemoState)=>campaigns.filter(c=>state.scope==="all"||c.id===state.scope);
function Tag({children,tone="neutral"}:{children:React.ReactNode;tone?:"neutral"|"green"|"hold"|"red"}){
  return <span className={"sheet-tag sheet-tag-"+tone}>{children}</span>;
}
function OrderTag({o}:{o:DemoOrder}){
  return <Tag tone={o.stage==="delivered"?"green":o.stage==="refund"?"neutral":"hold"}>{stages[o.stage]}</Tag>;
}
function Sheet({id,title,subtitle,children,extra}:{id?:string;title:string;subtitle?:string;children:React.ReactNode;extra?:React.ReactNode}){
  return <section className="sheet-panel" id={id}><header className="sheet-panel-head"><div><h3>{title}</h3>{subtitle&&<p>{subtitle}</p>}</div>{extra}</header>{children}</section>;
}
function Scroll({label,children}:{label:string;children:React.ReactNode}){
  return <><p className="sheet-mobile-hint">Swipe horizontally to see all columns →</p><div className="sheet-scroll" tabIndex={0} role="region" aria-label={label}>{children}</div></>;
}
function MoneyCell({value,emphasis=false}:{value:number;emphasis?:boolean}){
  return <td className={"sheet-num"+(emphasis?" sheet-emphasis":"")}>{money(value)}</td>;
}
function SortHeader({state,table,field,label,num=false}:{state:DemoState;table:Table;field:string;label:string;num?:boolean}){
  const active=state.sort[table]?.key===field?state.sort[table]?.dir:null;
  return <th scope="col" aria-sort={active==="asc"?"ascending":active==="desc"?"descending":"none"} className={num?"sheet-num":undefined}>
    <a className="sheet-sort" href={stateLink(state,nextSort(state,table,field),table)}
      aria-label={label+", sort "+(active==="asc"?"descending":"ascending")}><span>{label}</span><span aria-hidden="true" className={active?"sheet-sort-active":"sheet-sort-idle"}>{active==="asc"?"▲":active==="desc"?"▼":"↕"}</span></a>
  </th>;
}
function HeaderRow({state,table,columns}:{state:DemoState;table:Table;columns:readonly (readonly [string,string,boolean?])[]}){
  return <thead><tr>{columns.map(([field,label,num])=><SortHeader key={field} state={state} table={table} field={field} label={label} num={num}/>)}</tr></thead>;
}
function Hidden({state,except}:{state:DemoState;except:string[]}){
  return <>{Object.entries(stateQuery(state)).filter(([key])=>!except.includes(key)).map(([key,value])=><input key={key} type="hidden" name={key} value={value}/>)}</>;
}
function Filters({state}:{state:DemoState}){
  return <section className="sheet-panel" id="filters">
    <form method="get" action="/portal/demo#filters" className="sheet-filter-form">
      <Hidden state={state} except={["school","filter","q","from","to"]}/>
      {state.view==="operator"&&<label>Campaign<select name="school" defaultValue={state.scope}><option value="all">All campuses</option><option value="A">Campus A</option><option value="B">Campus B</option></select></label>}
      <label>Order credit<select name="filter" defaultValue={state.filter}><option value="all">All rows</option><option value="eligible">Eligible</option><option value="held">No credit</option></select></label>
      <label className="sheet-search">Find a record<input type="search" name="q" maxLength={100} defaultValue={state.search} placeholder="Search visible fields"/></label>
      <label>From<input name="from" type="date" defaultValue={state.from||undefined}/></label>
      <label>Through<input name="to" type="date" defaultValue={state.to||undefined}/></label>
      <div className="sheet-filter-buttons"><button className="sheet-button sheet-primary" type="submit">Apply filters</button><a className="sheet-button" href={stateLink(state,{school:undefined,filter:undefined,q:undefined,from:undefined,to:undefined},"filters")}>Clear filters</a></div>
    </form>
    <p className="sheet-note">Search uses only fields visible to this role. Dates filter orders by placement and payouts by preparation; order-credit selection affects orders only. Campaign balances remain all-time. Month/quarter statements below are separate complete accounting periods, calculated from event dates.</p>
  </section>;
}
function CampaignTable({state}:{state:DemoState}){
  const rows=sortRows(campaignRows(state).map(c=>({c,t:totals(c.id)})),state,"campaign",{
    name:r=>r.c.name,orders:r=>r.t.orders,earned:r=>r.t.earned,settled:r=>r.t.settled,reserved:r=>r.t.reserved,net:r=>r.t.net,status:r=>r.t.held?"Hold":"No hold"
  });
  const summed=rows.reduce((acc,{t})=>({earned:acc.earned+t.earned,settled:acc.settled+t.settled,reserved:acc.reserved+t.reserved,net:acc.net+t.net,orders:acc.orders+t.orders}),{earned:0,settled:0,reserved:0,net:0,orders:0});
  return <Sheet id="campaign" title="Campaign balances" subtitle="All-time totals. Paid orders with verified delivery earn credit. Settled and reserved amounts are deducted from earned credit.">
    <Scroll label="Campaign balances spreadsheet">
      <table className="sheet-table sheet-campaigns"><caption className="sheet-sr">Fictional campaign balances in US dollars, sortable columns</caption>
        <HeaderRow state={state} table="campaign" columns={[["name","Campaign / agreement"],["orders","Orders",true],["earned","Verified earned",true],["settled","Recorded settled",true],["reserved","Reserved",true],["net","Net carry-forward",true],["status","Payout status"]]}/>
        <tbody>{rows.map(({c,t})=><tr key={c.id}><th scope="row"><strong>{c.name}</strong><small>{c.mascot} · {c.agreement}</small><small>{money(c.contribution)} per eligible frame · illustrative {c.cadence}-day cadence</small></th><td className="sheet-num">{t.orders}</td><MoneyCell value={t.earned}/><MoneyCell value={t.settled}/><MoneyCell value={t.reserved}/><MoneyCell value={t.net} emphasis/><td><Tag tone={t.held?"red":"green"}>{t.held?"Reconciliation hold":"No school-wide hold"}</Tag>{t.held&&<small>Unreserved balance held</small>}</td></tr>)}</tbody>
        <tfoot><tr><th scope="row">{rows.length===1?"Campaign total":"Combined sample total"}</th><td className="sheet-num">{summed.orders}</td><MoneyCell value={summed.earned}/><MoneyCell value={summed.settled}/><MoneyCell value={summed.reserved}/><MoneyCell value={summed.net} emphasis/><td>{rows.some(({t})=>t.held)?"Includes held balance":"Unreserved balance"}</td></tr></tfoot>
      </table>
    </Scroll>
    {rows.some(({t})=>t.held)&&<div className="sheet-warning"><strong>Campus B receipt discrepancy:</strong> bank evidence records {money(1000)}; school acknowledges {money(500)}. The recorded bank disbursement stays deducted and the next payout remains held until independent reconciliation.</div>}
  </Sheet>;
}
function Ledger({state}:{state:DemoState}){
  const operator=state.view==="operator";
  const data=sortRows(visibleOrders(state),state,"orders",({id:o=>o.id,school:o=>o.school,ordered:o=>o.ordered,payment:o=>o.payment,stage:o=>stages[o.stage],eligible:credit,payout:o=>o.payout,...(operator?{tracking:(o:DemoOrder)=>o.tracking,agreement:(o:DemoOrder)=>o.agreement}:{})}));
  const columns:Array<[string,string,boolean?]>=[["id","Order ID"],...(operator?[["school","Campus"] as [string,string]]:[]),["ordered","Placed"],["payment","Payment"],["stage","Delivery status / date"],["eligible","Eligible",true],["payout","Payout reference"],...(operator?[["tracking","Parcel / verified proof"] as [string,string],["agreement","Agreement"] as [string,string]]:[])];
  const sum=data.reduce((v,o)=>v+credit(o),0);
  return <Sheet id="orders" title={state.scope==="all"?"Order ledger":"Order ledger · Campus "+state.scope} subtitle={operator?"Fictional parcel, verification and order-linked agreement references. School ledgers do not include individual parcel or delivery proof.":"Private school ledger: buyer details, addresses and parcel tracking are not visible."} extra={<span className="sheet-count">{data.length} rows</span>}>
    <Scroll label="Order ledger spreadsheet">
      <table className={"sheet-table "+(operator?"sheet-orders-operator":"sheet-orders")}><caption className="sheet-sr">Fictional order ledger, eligible contributions and payout allocation</caption>
        <HeaderRow state={state} table="orders" columns={columns}/>
        <tbody>{data.map(o=><tr key={o.id}><th scope="row" className="sheet-id">{o.id}</th>{operator&&<td>{o.school}</td>}<td>{date(o.ordered)}</td><td><Tag tone={o.payment==="paid"?"green":o.payment==="refunded"?"neutral":"hold"}>{o.payment}</Tag></td><td><OrderTag o={o}/>{o.delivered&&<small>{date(o.delivered)}</small>}</td><MoneyCell value={credit(o)} emphasis={credit(o)>0}/><td className="sheet-id">{o.payout??"Not allocated"}</td>{operator&&<><td className="sheet-id">{o.tracking}<small>{o.proof??"No verified proof"}</small></td><td className="sheet-id">{o.agreement}</td></>}</tr>)}
          {data.length===0&&<tr><td colSpan={columns.length}>No orders match this fictional filter.</td></tr>}
        </tbody>
        <tfoot><tr><th scope="row" colSpan={operator?5:4}>Visible rows · {data.length}</th><MoneyCell value={sum} emphasis/><td colSpan={operator?3:1}>Only paid, verified orders earn credit.</td></tr></tfoot>
      </table>
    </Scroll>
  </Sheet>;
}
function PayoutLedger({state}:{state:DemoState}){
  const operator=state.view==="operator";
  const rows=sortRows(visiblePayouts(state),state,"payouts",{id:p=>p.id,school:p=>p.school,amount:p=>payoutAmount(p.id),prepared:p=>p.prepared,reviewed:p=>p.reviewed,settled:p=>p.settled,received:p=>p.received,status:p=>p.status});
  const columns:Array<[string,string,boolean?]>=[["id","Payout ID"],...(operator?[["school","Campus"] as [string,string]]:[]),["amount","Batch amount",true],["prepared","Prepared"],["reviewed","Reviewed"],["settled","Bank settlement"],["received","School receipt"],["status","Final match"]];
  return <Sheet id="payouts" title={state.scope==="all"?"Payout reconciliation":"Payout ledger · Campus "+state.scope} subtitle="Preparation, independent review, bank settlement, school receipt and final match are separate stages." extra={<span className="sheet-count">{rows.length} batches</span>}>
    <Scroll label="Payout history spreadsheet">
      <table className="sheet-table sheet-payouts"><caption className="sheet-sr">Fictional payout history and receipt reconciliation</caption>
        <HeaderRow state={state} table="payouts" columns={columns}/>
        <tbody>{rows.map(p=><tr key={p.id}><th scope="row" className="sheet-id">{p.id}</th>{operator&&<td>{p.school}</td>}<MoneyCell value={payoutAmount(p.id)} emphasis/><td>{date(p.prepared)}</td><td>{date(p.reviewed)}</td><td>{p.settled?<>{date(p.settled)}<small className="sheet-emphasis">{money(p.bankCents!)}</small></>:"Not recorded"}</td><td>{p.received?<>{date(p.received)}<small className="sheet-emphasis">{money(p.receiptCents!)}</small></>:"Not received / not due"}</td><td><Tag tone={p.status==="reconciled"?"green":p.status==="discrepancy"?"red":"hold"}>{p.status==="reconciled"?"Reconciled":p.status==="discrepancy"?"Receipt discrepancy":"Reviewed · unpaid"}</Tag><small>{p.status==="reconciled"?"Independent evidence matched":p.status==="discrepancy"?"Independent adjudication pending":"Awaiting bank settlement"}</small>{operator&&<details className="sheet-evidence"><summary>Fictional evidence</summary><div>{p.id}-PREP<br/>{p.id}-REVIEW<br/>{p.settled?p.id+"-BANK":"No settlement"}<br/>{p.received?p.id+"-RECEIPT":"No acknowledgement"}</div></details>}</td></tr>)}
        {rows.length===0&&<tr><td colSpan={columns.length}>No payouts match this fictional filter.</td></tr>}</tbody>
        <tfoot><tr><th scope="row" colSpan={operator?2:1}>Visible batch total</th><MoneyCell value={rows.reduce((sum,p)=>sum+payoutAmount(p.id),0)} emphasis/><td colSpan={5}>Recorded batches include reserved and settled amounts; no transfers initiated.</td></tr></tfoot>
      </table>
    </Scroll>
  </Sheet>;
}
function ReportLink({school,period}:{school?:School;period:Period}){
 const data=school?schoolStatement(school,period):familyStatement(period);
 return <a download={"MSF-FICTIONAL-"+(school?"CAMPUS-"+school:"FAMILY")+"-"+period.start+"-"+period.kind+".csv"} href={"data:text/csv;charset=utf-8,"+encodeURIComponent("\uFEFF"+data)} className="sheet-button sheet-primary">↓ Download {school?"Campus "+school:"family"} {period.label} CSV</a>;
}
function Reports({state}:{state:DemoState}){
  const period=state.period;
  const options=[...reportStarts.quarter.map(s=>getPeriod("quarter",s)),...reportStarts.month.map(s=>getPeriod("month",s))];
  const rows=state.view==="family"?[]:sortRows(campaignRows(state).map(c=>({c,t:periodMetrics(c.id,period)})),state,"statement",{name:r=>r.c.name,placed:r=>r.t.placed,opening:r=>r.t.opening,earned:r=>r.t.earned,settled:r=>r.t.settled,ending:r=>r.t.ending,reserved:r=>r.t.reserved,available:r=>r.t.available,held:r=>r.t.held});
  const own=orders.filter(o=>o.family);
  const ownPlaced=own.filter(o=>o.ordered>=period.start&&o.ordered<period.end).length;
  const ownEarned=own.filter(o=>o.delivered&&o.delivered>=period.start&&o.delivered<period.end).reduce((n,o)=>n+credit(o),0);
  return <Sheet id="reports" title="Statements & reporting" subtitle="Quarterly statements are standard; monthly statements are available on request. Payout timing is separate and follows the signed agreement.">
    <form className="sheet-filter-form sheet-period-form" action="/portal/demo#reports"><Hidden state={state} except={["period","start"]}/><label>Statement period<select name="statement" defaultValue={period.kind+":"+period.start}>{options.map(p=><option key={p.kind+":"+p.start} value={p.kind+":"+p.start}>{p.label} ({p.kind==="quarter"?"quarterly":"monthly"})</option>)}</select></label><button type="submit" className="sheet-button sheet-primary">View statement</button></form>
    <p className="sheet-note"><strong>{period.label}:</strong> {date(period.start)} through {date(new Date(Date.parse(period.end+"T00:00:00Z")-86400000).toISOString().slice(0,10))}. Statements use the entire selected period, independent of ledger search. Verified credit is recognized at delivery and settlements on the recorded bank date. Export detail rows show current status and links, which may include events after a historical statement period.</p>
    {state.view==="family"?<div className="sheet-mini"><div><span>Orders placed in period</span><strong>{ownPlaced}</strong></div><div><span>Your eligible contribution earned in period</span><strong>{money(ownEarned)}</strong></div><div><ReportLink period={period}/></div></div>:<Scroll label="Selected period summary">
      <table id="statement" className="sheet-table sheet-report"><caption className="sheet-sr">Fictional selected period accounting summary</caption><HeaderRow state={state} table="statement" columns={[["name","Campaign"],["placed","Placed / verified",true],["opening","Opening net",true],["earned","Earned",true],["settled","Settled",true],["ending","Ending net",true],["reserved","Reserved",true],["available","Unreserved",true],["held","Receipt hold"]]}/><tbody>{rows.map(({c,t})=><tr key={c.id}><th scope="row">{c.name}</th><td className="sheet-num">{t.placed} / {t.verified}</td><MoneyCell value={t.opening}/><MoneyCell value={t.earned}/><MoneyCell value={t.settled}/><MoneyCell value={t.ending}/><MoneyCell value={t.reserved}/><MoneyCell value={t.available} emphasis/><td><Tag tone={t.held?"red":"green"}>{t.held?"Hold":"None"}</Tag></td></tr>)}</tbody></table>
    </Scroll>}{state.view!=="family"&&<div className="sheet-actions">{rows.map(({c})=><ReportLink key={c.id} school={c.id} period={period}/>)}</div>}
    <p className="sheet-note">Generated sample only. CSV opens in Excel; amounts in the file are integer USD cents and the period end is exclusive. No customer identity or school-private tracking numbers are exported.</p>
  </Sheet>;
}
const shipped=(o:DemoOrder)=>o.payment==="paid"&&o.tracking.startsWith("DEMO-PARCEL-");
function Family({state}:{state:DemoState}){
 const all=visibleOrders(state);
 const rows=sortRows(all,state,"family",{id:o=>o.id,ordered:o=>o.ordered,payment:o=>o.payment,tracking:o=>o.tracking,stage:o=>stages[o.stage],promised:o=>campaign(o.school).contribution,eligible:credit});
 const progress=sortRows(all,state,"progress",{id:o=>o.id,placed:()=>true,payment:o=>o.payment==="paid",shipped,verified:o=>credit(o)>0});
 return <><div className="sheet-context"><div><p className="sheet-kicker">Simulated family account</p><h2>Family F-01 · 2 orders</h2><p>Your own fictional orders, parcel progress and school contribution. No other families or school financial records.</p></div></div><Filters state={state}/>
 <Sheet id="family" title="Order overview" subtitle="The promised contribution becomes eligible only after qualifying payment and independent delivery verification." extra={<span className="sheet-count">{rows.length} rows</span>}>
  <Scroll label="Family order spreadsheet"><table className="sheet-table sheet-family"><caption className="sheet-sr">Sample family orders</caption><HeaderRow state={state} table="family" columns={[["id","Order ID / product"],["ordered","Placed"],["payment","Payment"],["tracking","Parcel tracking"],["stage","Delivery"],["promised","Promised",true],["eligible","Eligible",true]]}/><tbody>{rows.map(o=><tr key={o.id}><th scope="row" className="sheet-id">{o.id}<small>Personalized school frame</small><small>{campaign(o.school).name} · {campaign(o.school).mascot}</small></th><td>{date(o.ordered)}</td><td><Tag tone="green">{o.payment}</Tag></td><td className="sheet-id">{o.tracking}<small>Fictional, not a carrier link</small></td><td><OrderTag o={o}/>{o.delivered&&<small>{date(o.delivered)}</small>}</td><MoneyCell value={campaign(o.school).contribution}/><MoneyCell value={credit(o)} emphasis/></tr>)}{!rows.length&&<tr><td colSpan={7}>No family orders match this filter.</td></tr>}</tbody><tfoot><tr><th scope="row" colSpan={5}>Visible family total · {rows.length} orders</th><MoneyCell value={rows.reduce((s,o)=>s+campaign(o.school).contribution,0)}/><MoneyCell value={rows.reduce((s,o)=>s+credit(o),0)} emphasis/></tr></tfoot></table></Scroll>
 </Sheet>
 <Sheet id="progress" title="Parcel progress" subtitle="Each step is calculated from the fictional order record."><Scroll label="Parcel progress spreadsheet"><table className="sheet-table sheet-progress"><caption className="sheet-sr">Fictional parcel progress</caption><HeaderRow state={state} table="progress" columns={[["id","Order"],["placed","Placed"],["payment","Payment recorded"],["shipped","Parcel shipped"],["verified","Verified delivery"]]}/><tbody>{progress.map(o=><tr key={o.id}><th scope="row" className="sheet-id">{o.id}</th>{[true,o.payment==="paid",shipped(o),credit(o)>0].map((done,i)=><td key={i}><Tag tone={done?"green":"hold"}>{done?"Complete":"Pending"}</Tag></td>)}</tr>)}{!progress.length&&<tr><td colSpan={5}>No parcel progress matches this filter.</td></tr>}</tbody></table></Scroll></Sheet><Reports state={state}/>
 </>;
}
function SchoolView({state}:{state:DemoState}){
 const t=totals("A");
 return <><div className="sheet-context"><div><p className="sheet-kicker">Simulated booster account</p><h2>Campus A campaign treasurer</h2><p>School-level contributions and payout history only. Buyer identities and individual tracking are hidden.</p></div><a href="#reports" className="sheet-button">↓ View statements</a></div><CampaignTable state={state}/><Filters state={state}/><Ledger state={state}/><PayoutLedger state={state}/><Sheet title="Example buyer-facing campaign card · not published" subtitle="Only aggregate figures could be shared publicly if the school approves. No family names, order IDs or tracking information."><div className="sheet-mini"><div><span>Verified contributions earned</span><strong>{money(t.earned)}</strong></div><div><span>Recorded paid to school</span><strong>{money(t.settled)}</strong></div><div><span>Campaign</span><strong>Silverleaf Comets</strong></div></div></Sheet><Reports state={state}/></>;
}
const exceptions=[{id:"DEMO-A-1007",school:"A",date:"2026-12-15",reason:"In transit",control:"No credit until independently verified delivery.",tone:"hold"},{id:"DEMO-A-1008",school:"A",date:"2026-12-09",reason:"Refund",control:"Excluded from eligible contribution.",tone:"neutral"},{id:"DEMO-A-1009",school:"A",date:"2026-12-18",reason:"Delivery review",control:"Delivery not independently verified; $0 eligible.",tone:"hold"},{id:"DEMO-PAY-B-01",school:"B",date:"2026-11-02",reason:"Receipt mismatch",control:"Hold next payout until independent bank and school evidence reconcile.",tone:"red"}] as const;
function OperatorView({state}:{state:DemoState}){
 const rows=sortRows(exceptions.filter(e=>(state.scope==="all"||state.scope===e.school)&&matchesDate(e.date,state)&&matchesSearch([e.id,e.reason,e.control],state.search)),state,"exceptions",{id:e=>e.id,reason:e=>e.reason,control:e=>e.control});
 return <><div className="sheet-context"><div><p className="sheet-kicker">Simulated company operator</p><h2>Campaign control &amp; reconciliation</h2><p>Two fictional campaigns, {orders.length} sample orders and one receipt hold. No operational actions are enabled.</p></div><a href="#reports" className="sheet-button">↓ View statements</a></div><CampaignTable state={state}/>
 <Filters state={state}/><Ledger state={state}/><PayoutLedger state={state}/>
 <Sheet id="exceptions" title="Exceptions requiring review" subtitle="A clear hold reason prevents incorrect credit or payment. Exception dates follow the applicable order or receipt event."><Scroll label="Reconciliation exception spreadsheet"><table className="sheet-table sheet-exceptions"><caption className="sheet-sr">Fictional exceptions across campaigns</caption><HeaderRow state={state} table="exceptions" columns={[["id","Record"],["reason","Exception"],["control","Required control"]]}/><tbody>{rows.map(e=><tr key={e.id}><th scope="row" className="sheet-id">{e.id}</th><td><Tag tone={e.tone}>{e.reason}</Tag></td><td>{e.control}</td></tr>)}{!rows.length&&<tr><td colSpan={3}>No exceptions match this filter.</td></tr>}</tbody></table></Scroll></Sheet><Reports state={state}/></>;
}
export default async function Demo({searchParams}:{searchParams:Promise<DemoParams>}){
 if(!portalEnabled())notFound();
 const a=await actorFor((await cookies()).get(COOKIE)?.value);
 if(!a)redirect("/portal?demo=1");
 if(!a.operatorId)return <section className="mx-auto max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><p className="text-xs font-semibold uppercase tracking-widest text-slate-500">MySchoolFrame</p><h1 className="mt-2 text-2xl font-bold">This presentation is restricted</h1><p className="mt-3">This account does not have permission to open the private presentation. You can return to your own dashboard.</p><a href="/portal" className="mt-5 inline-flex rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Back to my dashboard</a></section>;
 const params=await searchParams; const view=allowedView(params.view);
 const statement=typeof params.statement==="string"?params.statement.split(":"):[];
 const state=stateFor(view,statement.length===2?{...params,period:statement[0],start:statement[1]}:params);
 return <div className="sheet-workspace">
  <header className="sheet-topbar"><div><p className="sheet-kicker">MySchoolFrame / Private operator access</p><h1>Transparency demo workspace</h1></div><a href="/portal" className="sheet-button">← Live dashboard</a></header>
  <aside className="sheet-demo-notice"><strong>FICTIONAL DEMONSTRATION ONLY — NO LIVE DATA</strong><span>Sample orders, tracking, agreements and bank/receipt evidence. No checkout, carrier connection, credit, payout or database changes.</span></aside>
  <nav aria-label="Demo role views" className="sheet-tabs">{views.map(v=><a key={v.id} href={"/portal/demo?view="+v.id} aria-current={view===v.id?"page":undefined} className={view===v.id?"active":""}>{v.title}</a>)}</nav>
  {view==="family"?<Family state={state}/>:view==="school"?<SchoolView state={state}/>:<OperatorView state={state}/>}
  <footer className="sheet-footer">Prototype only. Real dashboard is read-only; live financial actions and actual carrier verification remain disabled pending separate authorization and testing.</footer>
 </div>;
}