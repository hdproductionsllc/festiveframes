import {describe,it,expect} from "vitest";
import {allowedView,campaigns,orders,payouts,credit,payoutAmount,totals,reportCSV} from "./fixtures";
describe("isolated fictional walkthrough fixtures",()=>{
  it("keeps all order/tracking/payment references synthetic and unique",()=>{
    expect(new Set(orders.map(o=>o.id)).size).toBe(orders.length);
    for(const o of orders){expect(o.id).toMatch(/^DEMO-/);expect(o.tracking).toMatch(/^DEMO-/);}
    for(const p of payouts)expect(p.id).toMatch(/^DEMO-/);
    for(const c of campaigns)expect(c.name).toMatch(/^Demo Campus/);
  });
  it("never earns credit on refund, transit, unverified delivery",()=>{for(const o of orders.filter(o=>o.stage!=="delivered"))expect(credit(o)).toBe(0);});
  it("excludes unpaid, unlinked or unverified deliveries",()=>{const sample=orders[0];expect(credit({...sample,payment:"pending"})).toBe(0);expect(credit({...sample,agreement:"DEMO-UNLINKED"})).toBe(0);expect(credit({...sample,proof:undefined})).toBe(0);});
  it("reconciles earned minus settled and reserved, and holds discrepancy",()=>{
    expect(totals("A")).toEqual({earned:3000,settled:1500,reserved:1000,net:500,held:false,orders:9});
    expect(totals("B")).toEqual({earned:1500,settled:1000,reserved:0,net:500,held:true,orders:3});
    expect(payoutAmount("DEMO-PAY-A-01")).toBe(1500);
    expect(payoutAmount("DEMO-PAY-A-02")).toBe(1000);
    expect(payoutAmount("DEMO-PAY-B-01")).toBe(1000);
    for(const p of payouts.filter(p=>p.settled))expect(p.bankCents).toBe(payoutAmount(p.id));
  });
  it("family sees exactly two orders in one campaign, and school excludes parcel IDs from report",()=>{
    expect(orders.filter(o=>o.family).map(o=>o.id)).toEqual(["DEMO-A-1001","DEMO-A-1007"]);
    expect(reportCSV("A")).not.toMatch(/DEMO-PARCEL|DEMO-B-/);
    expect(reportCSV("A")).toMatch(/FICTIONAL DEMONSTRATION/);
  });
  it("rejects unknown roles and array/query injection",()=>{expect(allowedView("family")).toBe("family");expect(allowedView(["family"])).toBe("operator");expect(allowedView("admin")).toBe("operator");});
});
