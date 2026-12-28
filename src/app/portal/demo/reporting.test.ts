import {describe,it,expect} from "vitest";
import {credit,orders,payouts} from "./fixtures";
import {stateFor,visibleOrders,visiblePayouts,sortRows,getPeriod,periodMetrics,schoolStatement,familyStatement,csvCell,nextSort,stateLink} from "./reporting";
describe("interactive fictional transparency reports",()=>{
 it("scopes schools and families regardless of URL or hidden field search",()=>{
  expect(visibleOrders(stateFor("school",{school:"B"})).length).toBe(9);
  expect(visibleOrders(stateFor("school",{school:"B",q:"DEMO-PARCEL-A-001"}))).toEqual([]);
  expect(visibleOrders(stateFor("family",{school:"B"})).map(o=>o.id)).toEqual(["DEMO-A-1001","DEMO-A-1007"]);
  expect(visibleOrders(stateFor("family",{q:"$5.00"})).length).toBe(2);
  expect(visiblePayouts(stateFor("family",{}))).toEqual([]);
  expect(visiblePayouts(stateFor("school",{school:"B"})).every(p=>p.school==="A")).toBe(true);
 });
 it("validates filters and period, supports date and search matching and held credit",()=>{
  expect(visibleOrders(stateFor("operator",{school:"B",from:"2026-12-01",to:"2026-12-31"})).map(o=>o.id)).toEqual(["DEMO-B-1003"]);
  expect(visibleOrders(stateFor("operator",{q:"delivery reported",filter:"held"})).map(o=>o.id)).toEqual(["DEMO-A-1009"]);
  expect(stateFor("school",{from:"2026-02-31",to:"bad"}).from).toBe("");
  expect(visibleOrders(stateFor("operator",{q:"$5.00"})).length).toBe(9);
  expect(visibleOrders(stateFor("operator",{q:"Dec 15, 2026"})).map(o=>o.id)).toEqual(["DEMO-A-1006","DEMO-A-1007"]);
  expect(visiblePayouts(stateFor("operator",{q:"Receipt discrepancy"})).map(p=>p.id)).toEqual(["DEMO-PAY-B-01"]);
  expect(stateFor("operator",{s_orders:["id:asc"],q:["test"],start:"2026-10-02"}).sort).toEqual({});
  expect(getPeriod("quarter","2026-11-01").start).toBe("2026-10-01");
  expect(getPeriod("month","2026-12-01").end).toBe("2027-01-01");
 });
 it("sorts true numeric/date/text values stably and reverses direction, keeping blanks last",()=>{
  const s=stateFor("operator",{s_orders:"eligible:asc",s_payouts:"amount:desc"});
  expect(sortRows(orders,s,"orders",{eligible:credit}).map(credit)).toEqual([0,0,0,500,500,500,500,500,500,500,500,500]);
  expect(nextSort(s,"orders","eligible")).toEqual({s_orders:"eligible:desc"});
  expect(sortRows(orders,stateFor("operator",{s_orders:"ordered:desc"}),"orders",{ordered:o=>o.ordered})[0].id).toBe("DEMO-A-1009");
  expect(sortRows(orders,stateFor("operator",{s_orders:"id:desc"}),"orders",{id:o=>o.id})[0].id).toBe("DEMO-B-1003");
  expect(sortRows(orders,stateFor("operator",{s_orders:"payout:desc"}),"orders",{payout:o=>o.payout}).at(-1)?.payout).toBeUndefined();
  expect(stateLink(s,nextSort(s,"orders","eligible"),"orders")).toContain("s_payouts=amount%3Adesc");
 });
 it("reports October-earned, November-settled, December-reserved and correct carried balance",()=>{
  const oct=getPeriod("month","2026-10-01"),nov=getPeriod("month","2026-11-01"),dec=getPeriod("month","2026-12-01"),q4=getPeriod("quarter","2026-10-01");
  expect(periodMetrics("A",oct)).toEqual({placed:3,verified:3,opening:0,earned:1500,settled:0,reserved:1500,ending:1500,available:0,held:false});
  expect(periodMetrics("A",nov)).toEqual({placed:2,verified:0,opening:1500,earned:0,settled:1500,reserved:0,ending:0,available:0,held:false});
  expect(periodMetrics("A",dec)).toEqual({placed:4,verified:3,opening:0,earned:1500,settled:0,reserved:1000,ending:1500,available:500,held:false});
  expect(periodMetrics("A",q4).available).toBe(500);
  const mismatch=payouts.map(p=>p.id==="DEMO-PAY-A-01"?{...p,bankCents:1200}:p);
  expect(periodMetrics("A",nov,mismatch)).toMatchObject({settled:1200,ending:300});
  expect(periodMetrics("A",dec,mismatch)).toMatchObject({opening:300,available:800});
  expect(schoolStatement("A",nov,mismatch)).toContain('"Recorded settlements cents","1200"');
  expect(schoolStatement("A",nov,mismatch)).toContain('"DEMO-PAY-A-01","Recorded settlement","2026-11-01","1200"');
  expect(periodMetrics("B",oct).held).toBe(false);expect(periodMetrics("B",nov).held).toBe(true);
  expect(periodMetrics("B",q4)).toMatchObject({earned:1500,settled:1000,available:500,held:true});
 });
 it("exports real scoped period rows, credits by verified date and event references without tracking",()=>{
  const dec=getPeriod("month","2026-12-01"),nov=getPeriod("month","2026-11-01");
  const report=schoolStatement("A",dec);
  expect(report).toContain('"Verified earned cents","1500"');
  expect(report).toContain('"DEMO-A-1004","2026-11-24","2026-12-01"');
  expect(report).not.toContain("DEMO-A-1001");expect(report).not.toMatch(/DEMO-B-|DEMO-PARCEL|DEMO-VER/);
  expect(schoolStatement("A",nov)).toContain('"Recorded settlements cents","1500"');
  expect(schoolStatement("A",nov)).toContain('"Verified earned cents","0"');
  expect(schoolStatement("B",nov)).toContain('"Receipt hold at period end","YES"');
  expect(familyStatement(dec)).toContain("DEMO-A-1007");
  expect(familyStatement(dec)).not.toMatch(/DEMO-A-1001|DEMO-B-|DEMO-A-1002|DEMO-PAY|DEMO-VER|DEMO-PARCEL/);
  expect(csvCell(' =1+1')).toBe('"\' =1+1"');expect(csvCell('quote,"here"')).toBe('"quote,""here"""');
 });
});
