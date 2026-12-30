import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { writeFile } from "node:fs/promises";
import { Pool } from "pg";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import puppeteer from "puppeteer-core";

export async function httpChecks({base, databaseURL, evidenceFile, chromePath, shortened = false}) {
  const origin = new URL(base);
  assert.equal(origin.hostname,"127.0.0.1");
  assert.equal(origin.protocol,"http:");
  assert.equal(origin.pathname,"/");
  const db = new URL(databaseURL);
  assert.equal(db.hostname,"127.0.0.1");
  assert.match(db.pathname,/^\/msf_release_test(?:_[a-z0-9]+)?$/);
  assert.equal(db.username,"msf_test");
  const p = new Pool({connectionString:databaseURL, ssl:false});
  const school = "marquette-mustangs", other = "ladue-rams";
  const path = "/s/" + school;
  const qrPath="/q/"+school+"/newsletter"; const target=base+qrPath;
  const checks = []; let representativePayload=null;
  const check = async (name, fn) => {
    const started=performance.now();
    try{const details=await fn();checks.push({name,status:"PASS",ms:Math.round(performance.now()-started),details});}
    catch(e){checks.push({name,status:"FAIL",ms:Math.round(performance.now()-started),error:String(e.message).slice(0,1500)});}
  };
  const req = (route, options={}) => {
    const url = new URL(route,base);
    if(url.origin!==origin.origin) throw Error("Nonlocal URL refused");
    return fetch(url,{redirect:"manual",signal:AbortSignal.timeout(30000),...options});
  };
  const post = (route, data, fixtureIP) => req(route,{method:"POST",headers:{"content-type":"application/json",origin:base,...(fixtureIP?{"x-forwarded-for":fixtureIP}:{})},body:JSON.stringify(data)});
  const PNG="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
  const fixture=(n)=>({school,designName:"Synthetic family "+n,variant:"flush",printPng:PNG,design:{designName:"Synthetic family "+n,slots:{}},partsList:{rows:[{pieceId:"panel:top",qty:1,size:"11.00 x 0.75"}]}});
  const startCounts=(await p.query("select count(*)::int n from school_orders")).rows[0].n;
  try {
    await check("QR decode: generated QR image points to exact local school builder, not preview",async()=>{
      const image=await loadImage(await QRCode.toBuffer(target,{errorCorrectionLevel:"M",width:350,margin:4}));
      const canvas=createCanvas(image.width,image.height);const ctx=canvas.getContext("2d");ctx.drawImage(image,0,0);
      const decoded=jsQR(ctx.getImageData(0,0,image.width,image.height).data,image.width,image.height);
      assert.equal(decoded?.data,target);
      const redirect=await req(qrPath);assert.equal(redirect.status,302);const dest=new URL(redirect.headers.get("location"),base);assert.equal(dest.origin,base);assert.equal(dest.pathname,path);assert.equal(dest.searchParams.get("via"),"newsletter");assert.match(redirect.headers.get("cache-control")||"",/no-store/i);const res=await req(dest.toString());assert.equal(res.status,200);
      const html=await res.text();assert.match(html,/Marquette/i);assert.match(html,/msf-kit-hero/);
      return {school,decodedPath:new URL(decoded.data).pathname,mode:"digital QR roundtrip only; physical print not proven"};
    });
    await check("Unknown school route must not display another school's builder",async()=>{
      const qr=await req("/q/fixture-nonexistent-987654321/newsletter");assert.equal(qr.status,302);assert.match(qr.headers.get("cache-control")||"",/no-store/i);const fallback=new URL(qr.headers.get("location"),base);assert.equal(fallback.origin,base);assert.equal(fallback.pathname,"/school");
      const res=await req("/s/fixture-nonexistent-987654321");assert.equal(res.status,404);
      const html=await res.text();assert.doesNotMatch(html,/msf-kit-hero/);
    });
    await check("Real Chromium independent desktop and mobile browser contexts: preset selection and school routing",async()=>{
      if(!chromePath) throw Error("Chromium executable unavailable; provide MSF_RELEASE_CHROME");
      const browser=await puppeteer.launch({executablePath:chromePath,headless:true,args:["--disable-gpu","--no-default-browser-check","--no-first-run","--disable-background-networking","--no-sandbox"]});
      const metrics=[];
      try {
        for(const [name,width,height] of [["desktop",1440,960],["mobile",390,844]]){
          const c=await browser.createBrowserContext();const page=await c.newPage();
          const errors=[], blocked=[];
          page.on("pageerror",e=>errors.push(e.message));
          await page.setViewport({width,height,isMobile:name==="mobile",hasTouch:name==="mobile",deviceScaleFactor:name==="mobile"?3:1});
          if(name==="mobile")await page.setUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1");
          await page.setRequestInterception(true);
          let captured=null;
          page.on("request",r=>{
            // Intercept real browser-generated production-sized synthetic design. Never allow a submission email.
            if(r.url()===base+"/api/school/submit"){
              try{captured=JSON.parse(r.postData());for(const k of ["contact","email","phone","emailLink","student","studentRef","link","track"])delete captured[k];}catch{}
              r.abort();return;
            }
            let local=false;try {local=new URL(r.url()).origin===origin.origin||r.url().startsWith("data:")||r.url().startsWith("blob:");}catch{};
            if(local)r.continue();else{blocked.push(new URL(r.url()).hostname);r.abort();}
          });
          const t=performance.now();const response=await page.goto(target,{waitUntil:"networkidle2",timeout:120000});assert.equal(response?.status(),200);
          await page.waitForSelector(".school-skin",{visible:true,timeout:60000});const usableMs=Math.round(performance.now()-t);
          const key="festive-frames-school-v1:flush:"+school;
          const saved=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)||"null"),key);
          assert.equal(await page.evaluate(k=>localStorage.getItem(k),"msf_via:"+school),"newsletter");
          const button=async label=>{const h=await page.evaluateHandle(s=>[...document.querySelectorAll("button")].find(b=>b.innerText.trim()===s),label);const el=h.asElement();assert(el,"Missing button "+label);await el.click();await new Promise(r=>setTimeout(r,300));};
          const before=await saved();
          await button("I went here");if(name==="mobile")await button("COLORS AND PLATE optional");
          await page.click('button[aria-label="Matte black"]');await new Promise(r=>setTimeout(r,600));
          const after=await saved();assert.notDeepEqual(before,after);assert.notEqual(before?.state?.frameColor,after?.state?.frameColor);
          await page.reload({waitUntil:"networkidle2"});await page.waitForSelector(".school-skin");const restored=await saved();
          assert.deepEqual(restored?.state?.intake,after?.state?.intake);assert.deepEqual(restored?.state?.frameConfig,after?.state?.frameConfig);assert.equal(restored?.state?.frameColor,after?.state?.frameColor);
          await page.goto(base+"/q/"+other+"/newsletter",{waitUntil:"networkidle2"});assert.match(await page.title(),/Ladue/i);assert.equal(await page.evaluate(k=>localStorage.getItem(k),"msf_via:"+other),"newsletter");
          await page.goBack({waitUntil:"networkidle2"});await page.waitForSelector(".school-skin");assert.match(await page.title(),/Marquette/i);assert.deepEqual((await saved())?.state?.intake,after?.state?.intake);
          await button("Send my design");await page.waitForSelector('img[alt="Your frame, as it will be sent"]',{timeout:60000});
          const proof=await page.$eval('img[alt="Your frame, as it will be sent"]',e=>({width:e.naturalWidth,height:e.naturalHeight,chars:e.src.length}));
          assert.equal(proof.width,4650);assert.equal(proof.height,2025);assert(proof.chars>100000);
          // Only desktop submits because one captured production-sized payload is sufficient. Interception aborts BEFORE network.
          if(name==="desktop"){
            await page.waitForSelector('[role=dialog] input[type=email]');await page.type('[role=dialog] input[type=email]','synthetic-family@fixture.invalid');
            await page.click('[role=dialog] button[type=submit]');
            for(let i=0;i<200&&!captured;i++)await new Promise(r=>setTimeout(r,200));
            assert(captured,"Browser production payload was not captured");
            assert.equal(captured.school,school);assert.equal(captured.panels?.length,4);assert(captured.partsList?.rows?.length>0);
            assert(JSON.stringify(captured).length>1000000,"Representative payload too small");
            representativePayload=captured;
          }
          const v=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,title:document.title}));
          assert(v.scrollWidth<=width+3,"Unexpected horizontal overflow");assert.deepEqual(errors,[]);
          metrics.push({view:name,usableMs,title:v.title,proof,qrPlacement:"newsletter",reloadPreserved:true,otherSchoolIsolated:true,blockedExternalHosts:[...new Set(blocked)]});
          await c.close();
        }
      } finally{await browser.close();}
      return {metrics,engine:"Chromium desktop/mobile emulation, not physical Safari/Android",capturedPayloadBytes:Buffer.byteLength(JSON.stringify(representativePayload))};
    });
    await check("Real HTTP save, proof approve, token reopen, hostile token denied",async()=>{
      let r=await post("/api/school/designs/save",fixture("api"));assert.equal(r.status,200);
      const data=await r.json();assert(data.ok && data.saved?.id && data.saved?.token);
      assert.equal(new URL(data.saved.url).pathname,path);
      const {token,revision,id}=data.saved;
      r=await post("/api/school/designs/approve",{token,revision});assert.equal(r.status,200);
      r=await post("/api/school/designs/open",{token});assert.equal(r.status,200);
      const opened=await r.json();assert.equal(opened.id,id);assert.equal(opened.school,school);
      assert.equal(opened.design.designName,"Synthetic family api");
      r=await post("/api/school/designs/open",{token:"Z".repeat(43)});assert.equal(r.status,404);
      const dbRow=(await p.query("select d.school_slug,r.approved_at from school_designs d join school_design_revisions r on r.design_id=d.id where d.id=$1 and r.n=$2",[id,revision])).rows[0];
      assert.equal(dbRow.school_slug,school);assert(dbRow.approved_at);
      return {school,revision,reopened:true,wrongToken:404};
    });
    await check("Approved proof school attribution cannot change via reused link",async()=>{
      const payload=fixture("school-immutability");let r=await post("/api/school/designs/save",payload);assert.equal(r.status,200);
      const saved=(await r.json()).saved;assert(saved.token);
      r=await post("/api/school/designs/approve",{token:saved.token,revision:saved.revision});assert.equal(r.status,200);
      r=await post("/api/school/designs/save",{...payload,school:other,link:{id:saved.id,token:saved.token}});
      const response=await r.json();
      const q=(await p.query("select d.school_slug,r.approved_at from school_designs d join school_design_revisions r on r.design_id=d.id where d.id=$1 and r.n=$2",[saved.id,saved.revision])).rows[0];
      assert.equal(q.school_slug,school,"Approved design school was reassigned");
      assert(q.approved_at);
      assert(r.status>=400||response.saved?.id!==saved.id,"Reassignment reused the same approved design");
      return {status:r.status,school:q.school_slug};
    });
    await check("Unauthenticated report and actions fail closed",async()=>{
      assert.equal((await req("/api/portal/report?school="+school)).status,401);
      const r=await post("/api/portal/action",{kind:"prepare",school,key:randomUUID()});
      assert([401,403,404].includes(r.status),"Expected disabled write or unauthorized: "+r.status);
      return {actionStatus:r.status};
    });
    await check("Shared school network burst: 20 distinct legitimate design saves without spoofing forwarded IPs",async()=>{
      // Run sequentially because this measures legitimate distinct families sharing one address, not an attack.
      const outcomes=[];
      for(let i=0;i<20;i++){let r=await post("/api/school/designs/save",fixture("nat-"+i),"192.0.2.250");const b=await r.json();outcomes.push({status:r.status,ok:b.ok===true});}
      const accepted=outcomes.filter(x=>x.status===200&&x.ok).length;
      const rejected=outcomes.filter(x=>x.status===429).length;
      if(accepted!==20)throw Error("Only "+accepted+"/20 legitimate saves accepted; "+rejected+" returned 429 (shared-address pilot blocker)");
      return {accepted,rejected};
    });
    await check("25 browser-sized production print payloads save, approve, reopen and persist exact proof",async()=>{
      assert(representativePayload,"No captured real builder payload; this gate is not waived");
      const payloadBytes=Buffer.byteLength(JSON.stringify(representativePayload));
      assert(payloadBytes>1000000);
      const times=[], created=[];
      const make=async i=>{
        const ip="203.0.113."+(i+1); // reserved TEST-NET fixture identity, never sent off localhost
        const body={...representativePayload,designName:"Synthetic print "+i,design:{...representativePayload.design,designName:"Synthetic print "+i}};
        let t=performance.now(),r=await post("/api/school/designs/save",body,ip);times.push(performance.now()-t);assert.equal(r.status,200);
        const saved=(await r.json()).saved;assert(saved?.token);created.push(saved.id);
        t=performance.now();r=await post("/api/school/designs/approve",{token:saved.token,revision:saved.revision},ip);times.push(performance.now()-t);assert.equal(r.status,200);
        t=performance.now();r=await post("/api/school/designs/open",{token:saved.token},ip);times.push(performance.now()-t);assert.equal(r.status,200);
        const opened=await r.json();assert.equal(opened.id,saved.id);assert.equal(opened.school,school);
      };
      for(let i=0;i<25;i+=5)await Promise.all(Array.from({length:5},(_,j)=>make(i+j)));
      assert.equal(new Set(created).size,25);
      const rows=(await p.query("select d.id,d.school_slug,r.approved_at,r.proof,r.panels from school_designs d join school_design_revisions r on r.design_id=d.id where d.id=any($1::uuid[])",[created])).rows;
      assert.equal(rows.length,25);
      for(const r of rows){assert.equal(r.school_slug,school);assert(r.approved_at);assert(r.proof.sha256);assert.equal(r.panels.length,4);}
      const sameProof=new Set(rows.map(r=>r.proof.sha256));assert.equal(sameProof.size,1);
      const sorted=times.map(Math.round).sort((a,b)=>a-b);const p95Ms=sorted[Math.ceil(.95*sorted.length)-1];
      const details={total:25,approved:25,reopened:25,dbRows:rows.length,payloadBytes,p95Ms,proofSha256:[...sameProof][0],scope:"actual browser-decoded representative payload, same proof art; simulated, no provider calls"};
      await writeFile(evidenceFile.replace(".json","-print.json"),JSON.stringify(details,null,2));
      assert(p95Ms<=1000,JSON.stringify(details));return details;
    });
    await check("500-family QR arrivals and funnel DB oracle; 50-concurrent and 100-concurrent bursts",async()=>{
      // Reserved TEST-NET fixture IPs simulate distinct households through the local proxy. The separate NAT test deliberately shares one fixture IP.
      const jobs=Array.from({length:500},(_,i)=>({id:i,at:i<50?0:i<150?60000:60000+Math.round((i-150)*240000/349)}));
      const run="qa-"+randomUUID().replaceAll("-","").slice(0,16),anchor=performance.now(),results=[];
      const task=async({id,at})=>{
        const delay=shortened?Math.min(250,at):Math.max(0,at-(performance.now()-anchor));if(delay>0)await new Promise(r=>setTimeout(r,delay));
        const t=performance.now(),slug=id%2?other:school,ip=(id<250?"192.0.2.":"198.51.100.")+((id%250)+1),anon=run+"-"+id;
        try {
          const q=await req("/q/"+slug+"/"+run,{headers:{"x-forwarded-for":ip}});
          const dest=new URL(q.headers.get("location"),base);
          assert.equal(q.status,302);assert.equal(dest.origin,base);assert.equal(dest.pathname,"/s/"+slug);assert.equal(dest.searchParams.get("via"),run);
          const r=await req(dest.toString(),{headers:{"x-forwarded-for":ip}});
          const html=await r.text();
          const matches=html.includes("msf-kit-hero")&&(slug===school?/Marquette/i:/Ladue/i).test(html);
          const ms=Math.round(performance.now()-t),core=[];
          for(const k of ["open","engage"]){
            const start=performance.now();const e=await post("/api/t",{k,s:slug,p:run,a:anon},ip);
            core.push({status:e.status,ms:Math.round(performance.now()-start)});
          }
          results.push({id,status:r.status,schoolOK:matches,ms,core});
        }catch(e){results.push({id,status:0,schoolOK:false,ms:Math.round(performance.now()-t),error:String(e.message).slice(0,150),core:[]});}
      };
      await Promise.all(jobs.map(task));
      const passed=results.filter(r=>r.status===200&&r.schoolOK&&r.core.length===2&&r.core.every(e=>e.status===204)).length;
      const values=results.map(r=>r.ms).sort((a,b)=>a-b),core=results.flatMap(r=>r.core.map(e=>e.ms)).sort((a,b)=>a-b);
      const p95Ms=values[Math.ceil(values.length*.95)-1],coreP95Ms=core[Math.ceil(core.length*.95)-1];
      const statuses={},beacons={};for(const r of results){statuses[r.status]=(statuses[r.status]??0)+1;for(const e of r.core)beacons[e.status]=(beacons[e.status]??0)+1;}
      const oracle=(await p.query("select school_slug,kind,count(*)::int n,count(distinct anon_id)::int distinct_n from events where placement=$1 group by school_slug,kind order by school_slug,kind",[run])).rows;
      const scanCount=oracle.filter(r=>r.kind==="scan").reduce((n,r)=>n+r.n,0);
      const eventCount=(kind)=>oracle.filter(r=>r.kind===kind).reduce((n,r)=>n+r.distinct_n,0);
      const correctlyAttributed=oracle.length===6&&oracle.every(r=>[school,other].includes(r.school_slug)&&r.n===250&&(r.kind==="scan"||r.distinct_n===250));
      const exact=(await p.query("select anon_id,school_slug,kind from events where placement=$1 and kind in ('open','engage')",[run])).rows;
      const expected=new Set(jobs.flatMap(({id})=>["open","engage"].map(kind=>run+"-"+id+"|"+(id%2?other:school)+"|"+kind)));
      const seen=new Set(exact.map(r=>r.anon_id+"|"+r.school_slug+"|"+r.kind));
      const exactOracle=exact.length===1000&&[...expected].every(v=>seen.has(v))&&seen.size===expected.size;
      const details={total:results.length,passed,statuses,beacons,p95Ms,coreP95Ms,p99Ms:values[Math.ceil(values.length*.99)-1],maxMs:values.at(-1),durationMs:Math.round(performance.now()-anchor),scanCount,openDistinct:eventCount("open"),engageDistinct:eventCount("engage"),correctlyAttributed,exactOracle,oracle,scope:"500 QR+HTML HTTP and app funnel sessions; not 500 payment/real browser/device sessions",shortened};
      await writeFile(evidenceFile.replace(".json","-load.json"),JSON.stringify(details,null,2));
      assert.equal(shortened,false,"Shortened diagnostic run is not a full five-minute test");
      assert.equal(passed,500,JSON.stringify(details));assert.equal(scanCount,500);assert.equal(details.openDistinct,500);assert.equal(details.engageDistinct,500);assert(correctlyAttributed&&exactOracle);
      assert(p95Ms<=3000&&coreP95Ms<=1000,JSON.stringify(details));
      return details;
    });
    await check("No real paid orders generated during staging rehearsal",async()=>{
      const end=(await p.query("select count(*)::int n from school_orders")).rows[0].n;
      assert.equal(end,startCounts);return {initialSyntheticOrders:startCounts,finalSyntheticOrders:end};
    });
  } finally {
    await p.end();
    await writeFile(evidenceFile,JSON.stringify({checks,passed:checks.every(x=>x.status==="PASS")},null,2));
  }
  return checks;
}