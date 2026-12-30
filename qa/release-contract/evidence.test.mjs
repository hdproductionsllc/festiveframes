import {test} from "node:test";
import assert from "node:assert/strict";
import {evaluateVitest,evaluateHTTP,REQUIRED_RISKS,REQUIRED_POSTGRES,REQUIRED_HTTP} from "./evidence.mjs";
function report(ids,status="passed"){
 const assertionResults=ids.map(fullName=>({fullName,status}));
 return {numTotalTests:ids.length,numPassedTests:status==="passed"?ids.length:0,numFailedTests:0,numTodoTests:0,testResults:[{name:"tests",assertionResults}]};
}
test("certificate fails on absent, empty, skipped and malformed reports",()=>{
 assert.equal(evaluateVitest(null),false);assert.equal(evaluateVitest(report([])),false);
 assert.equal(evaluateVitest(report(REQUIRED_RISKS,"pending"),{required:REQUIRED_RISKS}),false);
 assert.equal(evaluateVitest({...report(REQUIRED_RISKS),numPassedTests:0},{required:REQUIRED_RISKS}),false);
});
test("certificate rejects missing required risk IDs, duplicate IDs, fake unit subset",()=>{
 assert.equal(evaluateVitest(report(REQUIRED_RISKS.slice(1)),{required:REQUIRED_RISKS}),false);
 assert.equal(evaluateVitest(report([...REQUIRED_RISKS,REQUIRED_RISKS[0]]),{required:REQUIRED_RISKS}),false);
 assert.equal(evaluateVitest(report(["unit"]),{unit:true}),false);
});
test("certificate allows only complete passing named test inventories",()=>{
 assert(evaluateVitest(report(REQUIRED_RISKS),{required:REQUIRED_RISKS}));
 assert(evaluateVitest(report(REQUIRED_POSTGRES),{required:REQUIRED_POSTGRES}));
});
function fullHTTP(){
 const rows=REQUIRED_HTTP.map(name=>({name,status:"PASS",details:{}}));
 const set=(prefix,details)=>{rows.find(r=>r.name.startsWith(prefix)).details=details};
 set("QR decode:",{school:"marquette-mustangs",decodedPath:"/q/marquette-mustangs/newsletter"});
 set("Real Chromium",{metrics:["desktop","mobile"].map(view=>({view,qrPlacement:"newsletter",reloadPreserved:true,otherSchoolIsolated:true,proof:{width:4650,height:2025,chars:200000},usableMs:900})),capturedPayloadBytes:8000000});
 set("Real HTTP save",{school:"marquette-mustangs",revision:1,reopened:true,wrongToken:404});
 set("Approved proof",{school:"marquette-mustangs"});
 set("Shared school",{accepted:20,rejected:0});
 set("25 browser-sized",{total:25,approved:25,reopened:25,dbRows:25,payloadBytes:8000000,p95Ms:700,proofSha256:"a".repeat(64)});
 set("500-family QR arrivals",{total:500,passed:500,shortened:false,durationMs:300001,p95Ms:2000,coreP95Ms:900,scanCount:500,openDistinct:500,engageDistinct:500,correctlyAttributed:true,exactOracle:true,statuses:{200:500},beacons:{204:1000}});
 set("No real paid orders",{initialSyntheticOrders:2,finalSyntheticOrders:2});
 return rows;
}
test("missing/failed, duplicate, bare metrics, wrong school, shortened or under-capacity HTTP evidence cannot pass",()=>{
 assert(!evaluateHTTP([]));const rows=fullHTTP();
 assert(evaluateHTTP(rows));assert(!evaluateHTTP(rows.slice(1)));
 assert(!evaluateHTTP([...rows,rows[0]]));assert(!evaluateHTTP(rows.map((r,i)=>i===0?{...r,status:"FAIL"}:r)));
 assert(!evaluateHTTP(REQUIRED_HTTP.map(name=>({name,status:"PASS"}))));
 const load=rows.find(r=>r.name.startsWith("500-family"));
 assert(!evaluateHTTP(rows.map(r=>r===load?{...r,details:{...r.details,shortened:true,total:1,passed:1}}:r)));
 const qr=rows.find(r=>r.name.startsWith("QR decode"));
 assert(!evaluateHTTP(rows.map(r=>r===qr?{...r,details:{...r.details,school:"wrong-school"}}:r)));
});