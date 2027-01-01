import fs from "node:fs";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";
import net from "node:net";
import { createHash } from "node:crypto";
import { httpChecks } from "./http.mjs";
import { releaseDiagnostics } from "./diagnostics.mjs";
import { evaluateVitest, evaluateHTTP, REQUIRED_RISKS, REQUIRED_POSTGRES } from "./evidence.mjs";
const root = process.cwd();
const args = process.argv.slice(2);
const shortened = args.includes("--diagnostic");
if(args.some(x=>x!=="--diagnostic"))throw Error("Unknown option");
const dbURL = process.env.MSF_RELEASE_DATABASE_URL || "";
const db = new URL(dbURL);
assert.equal(db.protocol,"postgresql:");
assert.equal(db.hostname,"127.0.0.1");
assert.equal(db.username,"msf_test");
assert(["5432","55438","55439"].includes(db.port));
const tlsCA=process.env.MSF_RELEASE_TLS_CA || "";
if(tlsCA){assert.equal(db.port,"55439","TLS fixture must be dedicated port");assert(path.isAbsolute(tlsCA)&&fs.statSync(tlsCA).isFile(),"Explicit local fixture CA required");}
assert.match(db.pathname,/^\/msf_release_test(?:_[a-z0-9]+)?$/);
assert(!db.search&&!db.hash,"No connection options allowed");
assert(!(db.password&&db.password!=="msf_fixture_only"),"Use synthetic DB credentials only");
const port=Number(process.env.MSF_RELEASE_PORT||8831);
assert(Number.isInteger(port)&&port>=8800&&port<=8899,"Port must be in isolated QA range");
const base="http://127.0.0.1:"+port;
assert(!fs.readdirSync(root).some(x=>/^\.env(?:\.|$)/.test(x)&&x!==".env.example"),"Refuse worktree with potential provider env files");
const git = (...a) => { const r=spawnSync("git",a,{encoding:"utf8",cwd:root});assert.equal(r.status,0,"Git identity unavailable");return r.stdout.trim(); };
const sha=git("rev-parse","HEAD");
assert.match(sha,/^[0-9a-f]{40}$/);
const clean=git("status","--porcelain","--untracked-files=normal")==="";
assert(clean,"Commit the candidate and keep output in ignored QA directory before testing");
const runId=new Date().toISOString().replace(/[:.]/g,"-");
const out=path.join(root,"qa","release-evidence",sha,runId);
await mkdir(out,{recursive:true});
const env={};
for(const k of ["PATH","Path","SystemRoot","SYSTEMROOT","ComSpec","PATHEXT","TEMP","TMP","HOME","USERPROFILE","APPDATA","LOCALAPPDATA","SYSTEMDRIVE","WINDIR","USER","USERNAME","LANG","LC_ALL","CI"]){if(process.env[k])env[k]=process.env[k];}
Object.assign(env,{
  SITE_URL:base,MSF_SITE_URL:base,NODE_ENV:"test",MSF_RELEASE_CONTRACT:"fixture-only",
  STRIPE_SECRET_KEY:"",STRIPE_WEBHOOK_SECRET:"",RESEND_API_KEY:"",EMAIL_FROM:"",MSF_EMAIL_FROM:"",
  MSF_ORDER_EMAIL:"",ADMIN_ORDER_EMAIL:"",PRODUCTION_EMAILS:"",MSF_DASHBOARDS_ENABLED:"true",
  MSF_DASHBOARD_PREVIEW:"false",MSF_DASHBOARD_ACTIONS_ENABLED:"false",MSF_DASHBOARD_FINANCE_ENABLED:"false",
  MSF_DASHBOARD_PAYMENT_EVENTS_ENABLED:"false",NEXT_TELEMETRY_DISABLED:"1",RAILWAY_GIT_COMMIT_SHA:sha,
});
const unitEnv={...env};delete unitEnv.SITE_URL;delete unitEnv.MSF_SITE_URL;
const dbEnv={...env,DATABASE_URL:dbURL};
const checks=[];
const record=(name,status,details={})=>checks.push({name,status,details});
async function run(name,binArgs,childEnv=env,reportFile=null,timeLimitMs=300000,options={}){
  const log=path.join(out,name+".log");
  const fd=fs.openSync(log,"w");
  const started=Date.now();
  const child=spawn(process.execPath,binArgs,{cwd:root,env:childEnv,stdio:["ignore",fd,fd],windowsHide:true});
  let killed=false;const timer=setTimeout(()=>{killed=true;child.kill();},timeLimitMs);
  let exitCode=await new Promise(resolve=>{child.once("error",()=>resolve(-1));child.once("close",code=>resolve(code));});
  clearTimeout(timer);fs.closeSync(fd);
  let report=null;
  if(reportFile){try{report=JSON.parse(await readFile(reportFile,"utf8"));}catch{}}
  const ok=!killed&&exitCode===0&&(!reportFile||evaluateVitest(report,options));
  record(name,ok?"PASS":"FAIL",{exitCode,timedOut:killed,ms:Date.now()-started,log:path.basename(log),report:reportFile?path.basename(reportFile):null,counts:report?{total:report.numTotalTests,passed:report.numPassedTests,failed:report.numFailedTests,pending:report.numPendingTests,todo:report.numTodoTests}:null});
  return ok;
}
const vitest=path.join(root,"node_modules","vitest","vitest.mjs");
const next=path.join(root,"node_modules","next","dist","bin","next");
const unitReport=path.join(out,"unit.json");
const riskReport=path.join(out,"risks.json");
const dbReport=path.join(out,"postgres.json");
let server=null,serverLog=null;
try{
  if(tlsCA)assert(await run("trusted-pg-fixture",["qa/release-contract/tls-verify.mjs"],{...dbEnv,MSF_RELEASE_TLS_CA:tlsCA,MSF_RELEASE_PG_IMAGE_ID:process.env.MSF_RELEASE_PG_IMAGE_ID||""}),"Certificate and live TLS verification failed");
  await run("certificate-negative-controls",["--test","qa/release-contract/evidence.test.mjs"]);
  await run("unit-suite",[vitest,"run","--reporter=json","--outputFile="+unitReport],unitEnv,unitReport,300000,{unit:true});
  const built=await run("build",[next,"build","--webpack"],{...env,NODE_ENV:"production"},null,300000);
  await run("adversarial-route-regressions",[vitest,"run","--config","qa/release-contract/vitest.config.ts","risk.spec.ts","webhook.spec.ts","availability.spec.ts","--reporter=json","--outputFile="+riskReport],env,riskReport,300000,{required:REQUIRED_RISKS});
  // Seed only brand-new isolated database and run real PG integration.
  await run("postgres-oracle",[vitest,"run","--config","qa/release-contract/vitest.config.ts","db.spec.ts","--reporter=json","--outputFile="+dbReport],dbEnv,dbReport,300000,{required:REQUIRED_POSTGRES});
  let report=null;try{report=JSON.parse(await readFile(dbReport,"utf8"));}catch{}
  // Fixture setup may pass even if expected critical negative regressions are red. If DB setup failed, don't serve arbitrary data.
  const fixturePassed=report?.testResults?.some(f=>f.assertionResults.some(a=>a.fullName.startsWith("DB-01:")&&a.status==="passed"));
  if(tlsCA&&!built)record("http-browser-load","BLOCKED",{reason:"Compiled production artifact build failed"});
  else if(!fixturePassed)record("http-browser-load","BLOCKED",{reason:"Fixture database not verified; no server launched"});
  else {
    // Bind-test the exact loopback port; a timeout is not proof of vacancy.
    await new Promise((resolve,reject)=>{
      const probe=net.createServer();
      probe.once("error",reject);
      probe.listen(port,"127.0.0.1",()=>probe.close(e=>e?reject(e):resolve()));
    });
    serverLog=fs.openSync(path.join(out,"staging-server.log"),"w");
    const serverEnv=tlsCA?{...dbEnv,NODE_ENV:"production",NODE_EXTRA_CA_CERTS:tlsCA}:{...dbEnv,NODE_ENV:"development"};
    const launch=tlsCA?[next,"start","-H","127.0.0.1","-p",String(port)]:[next,"dev","--webpack","-H","127.0.0.1","-p",String(port)];
    if(tlsCA){const buildId=fs.readFileSync(path.join(root,".next","BUILD_ID"),"utf8").trim();assert(buildId);await writeFile(path.join(out,"compiled-artifact.json"),JSON.stringify({sha,buildId,buildManifestSHA256:createHash("sha256").update(fs.readFileSync(path.join(root,".next","build-manifest.json"))).digest("hex")},null,2));}
    server=spawn(process.execPath,launch,{cwd:root,env:serverEnv,stdio:["ignore",serverLog,serverLog],windowsHide:true});
    let live=false;
    for(let i=0;i<100&&server.exitCode===null;i++){try{const r=await fetch(base+"/s/marquette-mustangs",{signal:AbortSignal.timeout(120000)});if(r.status===200){await r.arrayBuffer();live=true;break;}}catch{}await new Promise(r=>setTimeout(r,1000));}
    if(!live)record("http-browser-load","BLOCKED",{reason:"Local candidate server did not become ready"});
    else{
      const evidenceFile=path.join(out,"http.json");
      const http=await httpChecks({base,databaseURL:dbURL,evidenceFile,chromePath:process.env.MSF_RELEASE_CHROME,shortened});
      for(const e of http)record(e.name,e.status,e); record("HTTP named inventory",evaluateHTTP(http)?"PASS":"FAIL");
    }
  }
}catch(e){record("harness-execution","FAIL",{error:String(e.message).slice(0,1500)});}
finally{
 if(server && server.exitCode===null){const stopped=new Promise(r=>server.once("close",r));if(process.platform==="win32")spawnSync("taskkill",["/PID",String(server.pid),"/T","/F"],{windowsHide:true,stdio:"ignore"});else server.kill();await Promise.race([stopped,new Promise(r=>setTimeout(r,5000))]);}
 if(serverLog!==null)fs.closeSync(serverLog);
 // External and irreversible preconditions cannot be marked PASS by a local simulated run.
 for(const item of [
  "Production-identical deployed staging artifact/schema, trusted reverse-proxy IP/streaming byte limits, distributed rate limiting and required branch protection; candidate-bound evidence",
  "Actual Stripe sandbox callbacks, failure/retry/refund, expiry of existing checkout sessions on campaign pause and merchant reconciliation",
  "Actual carrier test provider, split-parcel tracking, and verified physical item/parcel delivery",
  "Signed approved school campaign, school-specific pause switch, immutable approved QR",
  "Bill's verified COGS, manufacturing fit/durability, capacity, packaging and support",
  "Printed QR and physical iPhone Safari / Android Chrome acceptance",
  "Legitimately paid/delivered/reconciled controlled first order and 5–10 adult testers",
  "Independent business authorization for 500-family distribution; production monitor/rollback rehearsal",
 ])record(item,"BLOCKED",{reason:"External evidence not established by this fixture-only harness"});
 const changed=git("rev-parse","HEAD")!==sha||git("status","--porcelain","--untracked-files=normal")!=="";
 if(changed)record("source-integrity","FAIL",{reason:"Candidate changed while tests were running"});
 else record("source-integrity","PASS",{sha});
 const automated=checks.filter(c=>c.status!=="BLOCKED");
 const automatedPassed=Boolean(tlsCA)&&automated.length>0&&automated.every(c=>c.status==="PASS")&&!checks.some(c=>c.name==="http-browser-load"&&c.status==="BLOCKED");
 const f=fs.readdirSync(out).filter(n=>n.endsWith(".json")||n.endsWith(".log"));
 const evidence=Object.fromEntries(f.map(n=>[n,createHash("sha256").update(fs.readFileSync(path.join(out,n))).digest("hex")]));
 const cert={schema:1,sha,runId,preparedAt:new Date().toISOString(),mode:tlsCA?"local compiled production-mode artifact on isolated TLS fixture; not hosted deployment":"local fixture-only diagnostic; dev server not deployment",scope:"MySchoolFrame, synthetic Marquette/Ladue pilot route tests only",automatedPassed,readyFor500FamilyQR:false,checks,evidence};
 await writeFile(path.join(out,"release-certificate.json"),JSON.stringify(cert,null,2));
 // Public CI artifacts contain only safe status, counts and evidence hashes. Full test
 // reports and diagnostics are evaluated above and retained within the isolated runner.
 const publicChecks=checks.filter(c=>c.status!=="BLOCKED").map(c=>({name:c.name,status:c.status,...(c.details?.counts?{counts:c.details.counts}:{})}));
 const readDiagnosticReport=name=>{try{return JSON.parse(fs.readFileSync(path.join(out,name),"utf8"));}catch{return null;}};
 const diagnosticInventory=JSON.parse(fs.readFileSync(new URL("./unit-inventory.json",import.meta.url),"utf8"));
 const diagnostics=releaseDiagnostics({unit:readDiagnosticReport("unit.json"),inventory:diagnosticInventory,root,print:readDiagnosticReport("http-print.json"),load:readDiagnosticReport("http-load.json")});
 const publicSummary={schema:1,sha,runId,automatedPassed,readyFor500FamilyQR:false,diagnostics,checks:publicChecks,blockedCount:checks.filter(c=>c.status==="BLOCKED").length,evidenceSHA256:{...evidence,"release-certificate.json":createHash("sha256").update(fs.readFileSync(path.join(out,"release-certificate.json"))).digest("hex")}};
 await writeFile(path.join(out,"public-release-summary.json"),JSON.stringify(publicSummary,null,2));
 console.log(JSON.stringify({directory:out,sha,automatedPassed,readyFor500FamilyQR:false,results:checks.map(c=>({name:c.name,status:c.status,counts:c.details?.counts}))},null,2));
 if(!automatedPassed)process.exitCode=1;
}