import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const OPTIONAL_UNIT_RENDERS=[
  ["src/lib/email-previews.preview.test.ts","email previews renders every email to files"],
  ["src/lib/utils/banner-logo.render.test.ts","banner crest — print render writes the top bar and bottom panel, light and dark field"],
  ["src/lib/utils/pilot-samples.test.ts","pilot sample set renders Bill's six frames per pilot school to PILOT_SAMPLES_DIR"],
];
export const REQUIRED_RISKS=["RISK-01:","RISK-02:","RISK-03:","RISK-04:","RISK-09:","RISK-10:","AVAILABILITY-RISK-11:","WEBHOOK-01:","WEBHOOK-02:","WEBHOOK-RISK-07:","WEBHOOK-RISK-08:"];
export const REQUIRED_POSTGRES=["DB-01:","DB-02:","DB-RISK-05:","DB-RISK-06:","DB-03:","DB-04:","DB-LIFECYCLE-01:","DB-RISK-12:","DB-LIFECYCLE-02:","DB-END-TO-END-01:","DB-TAX-CAP:","DB-TAX-GIFT:"];
export const REQUIRED_HTTP=[
 "QR decode: generated QR image points to exact local school builder, not preview",
 "Unknown school route must not display another school's builder",
 "Real Chromium independent desktop and mobile browser contexts: preset selection and school routing",
 "Real HTTP save, proof approve, token reopen, hostile token denied",
 "Approved proof school attribution cannot change via reused link",
 "Unauthenticated report and actions fail closed",
 "Shared school network burst: 20 distinct legitimate design saves without spoofing forwarded IPs",
 "25 browser-sized production print payloads save, approve, reopen and persist exact proof",
 "500-family QR arrivals and funnel DB oracle; 50-concurrent and 100-concurrent bursts",
 "No real paid orders generated during staging rehearsal"
];
export function evaluateVitest(report,{unit=false,required=[]}={}){
  if(!report||!Array.isArray(report.testResults)||!Number.isInteger(report.numTotalTests)||report.numTotalTests<=0||report.numFailedTests!==0||report.numTodoTests!==0||!Number.isInteger(report.numPassedTests)||report.numPassedTests<=0)return false;
  if(unit&&report.numTotalTests<3918)return false;
  const rows=report.testResults.flatMap(f=>Array.isArray(f.assertionResults)?f.assertionResults.map(a=>({file:f.name,name:a.fullName,status:a.status})):[]);
  if(rows.length!==report.numTotalTests)return false;
  if(unit){
    // Baseline test identities bind the report; replacing the entire suite with repeated fake names is not a pass.
    const inventory=JSON.parse(readFileSync(new URL("./unit-inventory.json",import.meta.url),"utf8"));
    for(const [file,expected] of Object.entries(inventory)){
      const names=rows.filter(r=>typeof r.file==="string"&&r.file.replaceAll(String.fromCharCode(92),"/").endsWith("/"+file)).map(r=>r.name).sort();
      if(names.length!==expected.count||createHash("sha256").update(JSON.stringify(names)).digest("hex")!==expected.sha256)return false;
    }
  }
  const passed=rows.filter(t=>t.status==="passed");
  const skipped=rows.filter(t=>["pending","skipped","todo","disabled"].includes(t.status));
  if(passed.length!==report.numPassedTests||passed.length+skipped.length!==rows.length)return false;
  const missing=skipped.filter(t=>!unit||!OPTIONAL_UNIT_RENDERS.some(([file,name])=>typeof t.file==="string"&&t.file.replaceAll("\\","/").endsWith(file)&&t.name===name));
  if(missing.length)return false;
  return required.every(id=>{
    const matching=rows.filter(t=>typeof t.name==="string"&&t.name.startsWith(id));
    return matching.length===1&&matching[0].status==="passed";
  });
}
export function evaluateHTTP(rows){
  if(!Array.isArray(rows)||!REQUIRED_HTTP.every(name=>{
    const matching=rows.filter(t=>t.name===name);
    return matching.length===1&&matching[0].status==="PASS";
  })||!rows.every(t=>t.status==="PASS"))return false;
  const get=(prefix)=>rows.find(t=>t.name.startsWith(prefix))?.details;
  const qr=get("QR decode:");
  if(qr?.school!=="marquette-mustangs"||qr?.decodedPath!=="/q/marquette-mustangs/newsletter")return false;
  const browse=get("Real Chromium");
  if(!Array.isArray(browse?.metrics)||browse.metrics.length!==2||!["desktop","mobile"].every(view=>browse.metrics.some(m=>m.view===view&&m.qrPlacement==="newsletter"&&m.reloadPreserved===true&&m.otherSchoolIsolated===true&&m.proof?.width===4650&&m.proof?.height===2025&&m.proof?.chars>100000&&Number.isFinite(m.usableMs)))||!(browse.capturedPayloadBytes>1000000))return false;
  const save=get("Real HTTP save"),immutable=get("Approved proof"),nat=get("Shared school"),print=get("25 browser-sized");
  if(save?.school!=="marquette-mustangs"||!Number.isInteger(save.revision)||save.reopened!==true||save.wrongToken!==404||immutable?.school!=="marquette-mustangs"||nat?.accepted!==20||nat.rejected!==0)return false;
  if(print?.total!==25||print.approved!==25||print.reopened!==25||print.dbRows!==25||!(print.payloadBytes>1000000)||!Number.isFinite(print.p95Ms)||print.p95Ms>1000||!(/^[0-9a-f]{64}$/i.test(print.proofSha256||"")))return false;
  const load=get("500-family QR arrivals");
  if(load?.total!==500||load.passed!==500||load.shortened!==false||!Number.isFinite(load.durationMs)||load.durationMs<300000||!Number.isFinite(load.p95Ms)||load.p95Ms>3000||!Number.isFinite(load.coreP95Ms)||load.coreP95Ms>1000||load.scanCount!==500||load.openDistinct!==500||load.engageDistinct!==500||load.correctlyAttributed!==true||load.exactOracle!==true||load.statuses?.[200]!==500||load.beacons?.[204]!==1000)return false;
  const noOrders=get("No real paid orders");
  if(!Number.isInteger(noOrders?.initialSyntheticOrders)||noOrders.initialSyntheticOrders!==noOrders.finalSyntheticOrders)return false;
  return true;
}