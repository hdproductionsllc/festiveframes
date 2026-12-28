/** Fictional, deterministic sales walkthrough only. Never import production DB code here. */
export type View = "family" | "school" | "operator";
export type Stage = "delivered" | "in-transit" | "refund" | "delivery-review";
export type DemoOrder = {
  id: string; school: "A" | "B"; ordered: string; delivered?: string;
  stage: Stage; payment: "paid" | "refunded" | "pending"; agreement: string; proof?: string; tracking: string; payout?: string; family?: boolean;
};
export const campaigns = [
  { id:"A", name:"Demo Campus A", mascot:"Silverleaf Comets", agreement:"DEMO-AGR-A-V1", contribution:500, cadence:30 },
  { id:"B", name:"Demo Campus B", mascot:"Lantern Oaks Foxes", agreement:"DEMO-AGR-B-V1", contribution:500, cadence:30 },
] as const;
export const orders: readonly DemoOrder[] = [
  {id:"DEMO-A-1001",school:"A",ordered:"2026-10-02",delivered:"2026-10-09",stage:"delivered",payment:"paid",agreement:"DEMO-AGR-A-V1",proof:"DEMO-VER-A-1001",tracking:"DEMO-PARCEL-A-001",payout:"DEMO-PAY-A-01",family:true},
  {id:"DEMO-A-1002",school:"A",ordered:"2026-10-03",delivered:"2026-10-10",stage:"delivered",payment:"paid",agreement:"DEMO-AGR-A-V1",proof:"DEMO-VER-A-1002",tracking:"DEMO-PARCEL-A-002",payout:"DEMO-PAY-A-01"},
  {id:"DEMO-A-1003",school:"A",ordered:"2026-10-04",delivered:"2026-10-11",stage:"delivered",payment:"paid",agreement:"DEMO-AGR-A-V1",proof:"DEMO-VER-A-1003",tracking:"DEMO-PARCEL-A-003",payout:"DEMO-PAY-A-01"},
  {id:"DEMO-A-1004",school:"A",ordered:"2026-11-24",delivered:"2026-12-01",stage:"delivered",payment:"paid",agreement:"DEMO-AGR-A-V1",proof:"DEMO-VER-A-1004",tracking:"DEMO-PARCEL-A-004",payout:"DEMO-PAY-A-02"},
  {id:"DEMO-A-1005",school:"A",ordered:"2026-11-25",delivered:"2026-12-02",stage:"delivered",payment:"paid",agreement:"DEMO-AGR-A-V1",proof:"DEMO-VER-A-1005",tracking:"DEMO-PARCEL-A-005",payout:"DEMO-PAY-A-02"},
  {id:"DEMO-A-1006",school:"A",ordered:"2026-12-08",delivered:"2026-12-15",stage:"delivered",payment:"paid",agreement:"DEMO-AGR-A-V1",proof:"DEMO-VER-A-1006",tracking:"DEMO-PARCEL-A-006"},
  {id:"DEMO-A-1007",school:"A",ordered:"2026-12-15",stage:"in-transit",payment:"paid",agreement:"DEMO-AGR-A-V1",tracking:"DEMO-PARCEL-A-007",family:true},
  {id:"DEMO-A-1008",school:"A",ordered:"2026-12-09",stage:"refund",payment:"refunded",agreement:"DEMO-AGR-A-V1",tracking:"DEMO-NOT-SHIPPED"},
  {id:"DEMO-A-1009",school:"A",ordered:"2026-12-18",stage:"delivery-review",payment:"paid",agreement:"DEMO-AGR-A-V1",tracking:"DEMO-PARCEL-A-009"},
  {id:"DEMO-B-1001",school:"B",ordered:"2026-10-04",delivered:"2026-10-11",stage:"delivered",payment:"paid",agreement:"DEMO-AGR-B-V1",proof:"DEMO-VER-B-1001",tracking:"DEMO-PARCEL-B-001",payout:"DEMO-PAY-B-01"},
  {id:"DEMO-B-1002",school:"B",ordered:"2026-10-05",delivered:"2026-10-12",stage:"delivered",payment:"paid",agreement:"DEMO-AGR-B-V1",proof:"DEMO-VER-B-1002",tracking:"DEMO-PARCEL-B-002",payout:"DEMO-PAY-B-01"},
  {id:"DEMO-B-1003",school:"B",ordered:"2026-12-07",delivered:"2026-12-14",stage:"delivered",payment:"paid",agreement:"DEMO-AGR-B-V1",proof:"DEMO-VER-B-1003",tracking:"DEMO-PARCEL-B-003"},
];
export const payouts = [
  {id:"DEMO-PAY-A-01",school:"A",status:"reconciled",prepared:"2026-10-29",reviewed:"2026-10-30",settled:"2026-11-01",received:"2026-11-02",receiptCents:1500,bankCents:1500},
  {id:"DEMO-PAY-A-02",school:"A",status:"reviewed",prepared:"2026-12-22",reviewed:"2026-12-23",settled:null,received:null,receiptCents:null,bankCents:null},
  {id:"DEMO-PAY-B-01",school:"B",status:"discrepancy",prepared:"2026-10-29",reviewed:"2026-10-30",settled:"2026-11-01",received:"2026-11-02",receiptCents:500,bankCents:1000},
] as const;
export const allowedView=(value:unknown):View => value==="family"||value==="school"||value==="operator"?value:"operator";
export function credit(o:DemoOrder) {
  const c=campaigns.find(c=>c.id===o.school)!;return o.stage==="delivered"&&o.delivered&&o.payment==="paid"&&o.agreement===c.agreement&&o.proof?.startsWith("DEMO-VER-")?c.contribution:0;
}
export function payoutAmount(id:string){return orders.filter(o=>o.payout===id).reduce((sum,o)=>sum+credit(o),0);}
export function totals(school:"A"|"B"){
  const ledger=orders.filter(o=>o.school===school);
  const earned=ledger.reduce((sum,o)=>sum+credit(o),0);
  const settled=payouts.filter(p=>p.school===school&&p.settled).reduce((sum,p)=>sum+payoutAmount(p.id),0);
  const reserved=payouts.filter(p=>p.school===school&&!p.settled).reduce((sum,p)=>sum+payoutAmount(p.id),0);
  return {earned,settled,reserved,net:earned-settled-reserved,held:payouts.some(p=>p.school===school&&p.status==="discrepancy"),orders:ledger.length};
}
export const stages:Record<Stage,string>={"delivered":"Delivery verified","in-transit":"In transit · credit held","refund":"Refunded · excluded","delivery-review":"Delivery reported · review pending"};
export function reportCSV(school:"A"|"B"){
  const t=totals(school);
  return ["FICTIONAL DEMONSTRATION ONLY - NOT A REAL ACCOUNTING STATEMENT","Reporting period,2026 Q4","School,Demo Campus "+school,"Order ID,Stage,Verified delivery,Eligible cents,Payout reference",
    ...orders.filter(o=>o.school===school).map(o=>[o.id,stages[o.stage],o.delivered??"",credit(o),o.payout??""].join(",")),
    "Verified earned cents,"+t.earned,"Settled cents,"+t.settled,"Reserved cents,"+t.reserved,"Net carry-forward cents,"+t.net,"Payout hold,"+(t.held?"YES":"NO")].join("\r\n");
}
