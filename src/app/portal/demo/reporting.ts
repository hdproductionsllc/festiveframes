import { campaigns, orders, payouts, credit, payoutAmount, type DemoOrder, type View, stages } from "./fixtures";

export type Scope="all"|"A"|"B";
export type Filter="all"|"eligible"|"held";
export type PeriodKind="month"|"quarter";
export type Table="campaign"|"orders"|"payouts"|"family"|"progress"|"exceptions"|"statement";
export type SortValue=string|number|boolean|null|undefined;
export type Sort={key:string;dir:"asc"|"desc"};
export type Period={kind:PeriodKind;start:string;end:string;label:string};
export type DemoParams=Record<string,string|string[]|undefined>;
export const reportStarts={
  quarter:["2026-10-01"], month:["2026-10-01","2026-11-01","2026-12-01"]
} as const;
export function isoDate(v:unknown):string {
  if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(v))return "";
  const d=new Date(v+"T00:00:00Z");return Number.isNaN(d.getTime())||d.toISOString().slice(0,10)!==v?"":v;
}
export function getPeriod(kind:unknown,start:unknown):Period{
  const k:PeriodKind=kind==="month"?"month":"quarter";
  const starts:readonly string[]=reportStarts[k];
  const s=typeof start==="string"&&starts.includes(start)?start:starts[0];
  const date=new Date(s+"T00:00:00Z");const m=date.getUTCMonth();const year=date.getUTCFullYear();
  const end=new Date(Date.UTC(year,m+(k==="month"?1:3),1)).toISOString().slice(0,10);
  const label=k==="month"?new Intl.DateTimeFormat("en-US",{month:"long",year:"numeric",timeZone:"UTC"}).format(date):year+" Q"+(Math.floor(m/3)+1);
  return {kind:k,start:s,end,label};
}
const fields:Record<Table,readonly string[]>={
 campaign:["name","orders","earned","settled","reserved","net","status"],
 orders:["id","school","ordered","payment","stage","eligible","payout","tracking","agreement"],
 payouts:["id","school","amount","prepared","reviewed","settled","received","status"],
 family:["id","ordered","payment","tracking","stage","promised","eligible"],
 progress:["id","placed","payment","shipped","verified"],
 exceptions:["id","reason","control"],
 statement:["name","placed","opening","earned","settled","ending","reserved","available","held"],
};
export type DemoState={view:View;scope:Scope;filter:Filter;search:string;from:string;to:string;period:Period;sort:Partial<Record<Table,Sort>>};
export function stateFor(view:View,p:DemoParams):DemoState {
  const scope:Scope=view==="operator"&&(p.school==="A"||p.school==="B")?p.school:view==="operator"?"all":"A";
  const filter:Filter=p.filter==="eligible"||p.filter==="held"?p.filter:"all";
  const from=isoDate(p.from),to=isoDate(p.to);
  const sort:DemoState["sort"]={};
  for(const table of Object.keys(fields) as Table[]){
    const v=p["s_"+table];
    if(typeof v!=="string")continue;
    const [key,dir,...extra]=v.split(":");
    if(!extra.length&&fields[table].includes(key)&&(dir==="asc"||dir==="desc"))sort[table]={key,dir};
  }
  return {view,scope,filter,search:typeof p.q==="string"?p.q.trim().slice(0,100):"",from,to:from&&to&&to<from?"":to,period:getPeriod(p.period,p.start),sort};
}
export function stateQuery(state:DemoState, patch:Record<string,string|undefined>={}){
  const params:Record<string,string>={view:state.view,period:state.period.kind,start:state.period.start};
  if(state.view==="operator"&&state.scope!=="all")params.school=state.scope;
  if(state.filter!=="all")params.filter=state.filter;
  if(state.search)params.q=state.search;if(state.from)params.from=state.from;if(state.to)params.to=state.to;
  for(const table of Object.keys(state.sort) as Table[]){const s=state.sort[table]!;params["s_"+table]=s.key+":"+s.dir;}
  for(const [k,v] of Object.entries(patch)){if(v)params[k]=v;else delete params[k];}
  return params;
}
export function stateLink(state:DemoState,patch:Record<string,string|undefined>={},anchor=""){
  return "/portal/demo?"+new URLSearchParams(stateQuery(state,patch)).toString()+(anchor?"#"+anchor:"");
}
export function nextSort(state:DemoState,table:Table,key:string){
  const prev=state.sort[table];return {[("s_"+table)]:key+":"+(prev?.key===key&&prev.dir==="asc"?"desc":"asc")};
}
export function sortRows<T>(rows:readonly T[],state:DemoState,table:Table,values:Record<string,(row:T)=>SortValue>):T[]{
  const sort=state.sort[table];if(!sort||!values[sort.key])return [...rows];
  const get=values[sort.key];const factor=sort.dir==="desc"?-1:1;
  return [...rows].sort((a,b)=>{
    const x=get(a),y=get(b);
    if(x==null&&y==null)return 0;if(x==null)return 1;if(y==null)return -1;
    const cmp=typeof x==="number"&&typeof y==="number"?x-y:typeof x==="boolean"&&typeof y==="boolean"?Number(x)-Number(y):String(x).localeCompare(String(y),"en",{numeric:true,sensitivity:"base"});
    return factor*cmp;
  });
}
export const matchesDate=(date:string,state:Pick<DemoState,"from"|"to">)=> (!state.from||date>=state.from)&&(!state.to||date<=state.to);
export const matchesSearch=(values:unknown[],q:string)=>!q||values.some(v=>String(v??"").toLocaleLowerCase("en-US").includes(q.toLocaleLowerCase("en-US")));
const searchDate=(v:string|null|undefined)=>v?new Intl.DateTimeFormat("en-US",{month:"short",day:"2-digit",year:"numeric",timeZone:"UTC"}).format(new Date(v+"T00:00:00Z")):"";
const searchMoney=(v:number)=>new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(v/100);
const displayedPayout=(p:typeof payouts[number])=>p.status==="reconciled"?"Reconciled":p.status==="discrepancy"?"Receipt discrepancy":"Reviewed · unpaid";
export function visibleOrders(state:DemoState):DemoOrder[]{
  return orders.filter(o=> (state.view==="family"?o.family:state.view==="school"?o.school==="A":state.scope==="all"||o.school===state.scope)&&
    (state.filter==="all"||(state.filter==="eligible"?credit(o)>0:credit(o)===0))&&matchesDate(o.ordered,state)&&
    matchesSearch([o.id,o.ordered,searchDate(o.ordered),o.delivered,searchDate(o.delivered),stages[o.stage],o.payment,credit(o),searchMoney(credit(o)),...(state.view==="operator"?[o.school,o.tracking,o.proof,o.agreement,o.payout]:state.view==="school"?[o.payout]:[o.tracking,campaigns.find(c=>c.id===o.school)?.name,campaigns.find(c=>c.id===o.school)?.mascot,searchMoney(campaigns.find(c=>c.id===o.school)!.contribution),"Personalized school frame"])],state.search));
}
export function visiblePayouts(state:DemoState){
  return payouts.filter(p=>(state.view==="operator"?(state.scope==="all"||p.school===state.scope):state.view==="school"&&p.school==="A")&&matchesDate(p.prepared,state)&&matchesSearch([p.id,p.prepared,searchDate(p.prepared),p.reviewed,searchDate(p.reviewed),p.settled,searchDate(p.settled),p.received,searchDate(p.received),displayedPayout(p),p.status,payoutAmount(p.id),searchMoney(payoutAmount(p.id)),p.bankCents==null?"":searchMoney(p.bankCents),p.receiptCents==null?"":searchMoney(p.receiptCents),...(state.view==="operator"?[p.school]:[])],state.search));
}
const during=(date:string|null|undefined,period:Period)=>!!date&&date>=period.start&&date<period.end;
const earlier=(date:string|null|undefined,cutoff:string)=>!!date&&date<cutoff;
type StatementBatch={id:string;school:"A"|"B";status:string;prepared:string;reviewed:string;settled:string|null;received:string|null;bankCents:number|null;receiptCents:number|null};
export function periodMetrics(school:"A"|"B",period:Period,sourceBatches:readonly StatementBatch[]=payouts){
  const scoped=orders.filter(o=>o.school===school);
  const batches=sourceBatches.filter(p=>p.school===school);
  const opening=scoped.filter(o=>earlier(o.delivered,period.start)).reduce((n,o)=>n+credit(o),0)-batches.filter(p=>earlier(p.settled,period.start)).reduce((n,p)=>n+(p.bankCents??0),0);
  const earned=scoped.filter(o=>during(o.delivered,period)).reduce((n,o)=>n+credit(o),0);
  const settled=batches.filter(p=>during(p.settled,period)).reduce((n,p)=>n+(p.bankCents??0),0);
  const reserved=batches.filter(p=>earlier(p.reviewed,period.end)&&!earlier(p.settled,period.end)).reduce((n,p)=>n+payoutAmount(p.id),0);
  const ending=opening+earned-settled;
  const held=batches.some(p=>p.status==="discrepancy"&&earlier(p.received,period.end));
  return {placed:scoped.filter(o=>during(o.ordered,period)).length,verified:scoped.filter(o=>during(o.delivered,period)&&credit(o)>0).length,opening,earned,settled,reserved,ending,available:ending-reserved,held};
}
export function csvCell(v:unknown){
  let s=String(v??"");
  if(/^\s*[=+\-@\t\r\n]/.test(s)&&!/^[-]?\d+(\.\d+)?$/.test(s))s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
}
const csv=(rows:unknown[][])=>rows.map(row=>row.map(csvCell).join(",")).join("\r\n");
export function schoolStatement(school:"A"|"B",period:Period,sourceBatches:readonly StatementBatch[]=payouts){
  const m=periodMetrics(school,period,sourceBatches);
  const scoped=orders.filter(o=>o.school===school);
  const batches=sourceBatches.filter(p=>p.school===school);
  const rows:unknown[][]=[
    ["FICTIONAL DEMONSTRATION ONLY - NOT A REAL ACCOUNTING STATEMENT"],
    ["School","Demo Campus "+school],["Reporting period",period.label],["Start inclusive",period.start],["End exclusive",period.end],["Amounts are integer USD cents; verified delivery date determines earned credit; actual recorded bank disbursements determine paid amount."],["Detail rows show current fictional status and links, including later events. Financial totals count only events in the selected period."],["Quarterly standard; monthly available on request. Payout timing is separately agreed."],
    ["Orders placed",m.placed],["Eligible deliveries verified",m.verified],["Opening net cents",m.opening],["Verified earned cents",m.earned],["Recorded settlements cents",m.settled],["Ending net cents",m.ending],["Reserved at period end cents",m.reserved],["Unreserved carry-forward cents",m.available],["Receipt hold at period end",m.held?"YES":"NO"],[],
    ["Order reference","Placed","Verified delivery (may be after period)","Current stage","Current payment","Eligible earned in period cents","Current payout reference"],
    ...scoped.filter(o=>during(o.ordered,period)||during(o.delivered,period)).map(o=>[o.id,o.ordered,o.delivered??"",stages[o.stage],o.payment,during(o.delivered,period)?credit(o):0,o.payout??""]),[],
    ["Payout reference","Event","Event date","Amount cents"],
  ];
  for(const p of batches){
    const events:Array<[string,string|null,number|null]>=[["Prepared",p.prepared,payoutAmount(p.id)],["Reviewed",p.reviewed,payoutAmount(p.id)],["Recorded settlement",p.settled,p.bankCents],["School receipt",p.received,p.receiptCents]];
    for(const [kind,day,amount] of events)if(during(day,period))rows.push([p.id,kind,day,amount]);
  }
  return csv(rows);
}
export function familyStatement(period:Period){
  const rows=orders.filter(o=>o.family&&(during(o.ordered,period)||during(o.delivered,period)));
  return csv([["FICTIONAL DEMONSTRATION ONLY - FAMILY ACCOUNT"],["Reporting period",period.label],["Start inclusive",period.start],["End exclusive",period.end],["Amounts are integer USD cents"],["Detail rows show current fictional order status, which may include later events. Contributions earned count only verified deliveries in the selected period."],["Orders placed",rows.filter(o=>during(o.ordered,period)).length],["Verified contribution earned in period cents",rows.reduce((n,o)=>n+(during(o.delivered,period)?credit(o):0),0)],[],
    ["Your order ID","Placed","Current payment","Current delivery status","Verified delivery (may be after period)","Promised cents","Eligible earned in period cents"],...rows.map(o=>[o.id,o.ordered,o.payment,stages[o.stage],o.delivered??"",campaigns.find(c=>c.id===o.school)!.contribution,during(o.delivered,period)?credit(o):0])]);
}
