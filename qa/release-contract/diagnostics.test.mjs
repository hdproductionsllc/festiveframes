import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createHash } from "node:crypto";
import { releaseDiagnostics } from "./diagnostics.mjs";
const root = path.resolve("fixture-root");
const rel = "src/lib/fixture.test.ts";
const inventory = { [rel]: { count: 2, sha256: "fixture-only" } };
const report = { testResults: [
  { name: path.join(root,rel), assertionResults: [
    { status:"failed", fullName:"fixture private test title", failureMessages:["DO NOT EXPORT"] },
    { status:"passed", fullName:"passed hidden title" }
  ]},
  { name: path.join(root,"src/unknown.test.ts"), assertionResults: [{status:"failed",fullName:"unknown title"}] },
  { name: path.resolve(root,"../outside.test.ts"), assertionResults: [{status:"failed",fullName:"outside title"}] },
  { name: path.join(root,rel), assertionResults: [{status:"failed",fullName:{private:"wrong type"}}] }
] };
test("public diagnostics contain only allowlisted path and one-way test-name hash", () => {
  const out = releaseDiagnostics({unit:report,inventory,root});
  assert.deepEqual(out.unit,{failures:[{file:rel,nameSHA256:createHash("sha256").update("fixture private test title").digest("hex")}],omitted:3});
  const json=JSON.stringify(out);
  for(const privateText of ["fixture private test title","passed hidden title","unknown title","outside title","DO NOT EXPORT","fixture-root","unknown.test.ts","outside.test.ts"]) assert(!json.includes(privateText));
});
test("HTTP diagnostics include only fixed finite nonnegative numeric and boolean fields", () => {
  const out=releaseDiagnostics({root,inventory,print:{total:25,approved:24,p95Ms:1150,dbRows:Infinity,payloadBytes:123,proofSha256:"no",error:"private"},load:{total:500,passed:498,p95Ms:3300,coreP95Ms:1100,exactOracle:false,correctlyAttributed:"false",shortened:false,maxMs:-1,oracle:[{private:"secret"}],statuses:{200:498,500:2,private:987,429:"wrong"},beacons:{204:998,500:2,private:"secret"}}});
  assert.deepEqual(out.print,{total:25,approved:24,p95Ms:1150});
  assert.deepEqual(out.load,{total:500,passed:498,p95Ms:3300,coreP95Ms:1100,shortened:false,exactOracle:false,statuses:{200:498,500:2},beacons:{204:998,500:2}});
  assert.deepEqual(out.unit,{failures:[],omitted:0});
});
test("missing and malformed reports are empty, never printed",()=>{
 assert.deepEqual(releaseDiagnostics({root,inventory,unit:{testResults:"bad"}}),{unit:{failures:[],omitted:0},print:{},load:{statuses:{},beacons:{}}});
});

test("only the specifically tracked extra path has diagnostics-only identity",()=>{
 const extra="src/lib/pg-pool-options.test.ts";
 const unit={testResults:[
   {name:path.join(root,extra),assertionResults:[{status:"failed",fullName:"fixture TLS test"}]},
   {name:path.join(root,"src/lib/pg-pool-options-extra.test.ts"),assertionResults:[{status:"failed",fullName:"unapproved"}]},
   {name:path.join(root,"other",extra),assertionResults:[{status:"failed",fullName:"wrong root"}]}
 ]};
 assert.deepEqual(releaseDiagnostics({root,inventory,unit}).unit,{failures:[{file:extra,nameSHA256:createHash("sha256").update("fixture TLS test").digest("hex")}],omitted:2});
});