import { expect, test, vi } from "vitest";
vi.mock("@/lib/school-designs/db",()=>({storageMode:()=>"db",ensureSchema:async()=>{throw new Error("Fixture DB unavailable");},getPool:()=>{throw new Error("Fixture DB unavailable");}}));
test("AVAILABILITY-RISK-11: public school balance unavailable must not silently claim a $0 total",async()=>{
  const {schoolTotals}=await import("@/lib/school-designs/orders");
  await expect(schoolTotals("marquette-mustangs")).rejects.toThrow(/unavailable/i);
});