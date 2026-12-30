import {it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({event:vi.fn()}));
vi.mock("@/lib/school-designs/funnel",()=>({recordEvent:m.event,isPlacement:()=>true}));
vi.mock("@/lib/msf-origin",()=>({msfOrigin:()=>"http://127.0.0.1:8843"}));
import {GET as qr} from "@/app/q/[school]/[placement]/route";
import {POST as beacon} from "@/app/api/t/route";
it("private test placement stays out of public analytics and becomes unavailable when flag closes",async()=>{
 const old=process.env.MSF_LIVE_PILOT_ENABLED,placement="bill-live-pilot-abcd",school="msf-internal-test",req=new Request("http://127.0.0.1:8843/q/"+school+"/"+placement);
 try{process.env.MSF_LIVE_PILOT_ENABLED="true";const open=await qr(req,{params:Promise.resolve({school,placement})});expect(open.status).toBe(302);expect(open.headers.get("location")).toContain("/school/live-pilot?placement="+placement);
 expect((await beacon(new Request("http://127.0.0.1:8843/api/t",{method:"POST",body:JSON.stringify({k:"open",s:school,p:placement})}))).status).toBe(204);expect(m.event).not.toHaveBeenCalled();expect((await beacon(new Request("http://127.0.0.1:8843/api/t",{method:"POST",body:JSON.stringify({k:"open",s:school,p:"direct"})}))).status).toBe(204);expect(m.event).not.toHaveBeenCalled();
 process.env.MSF_LIVE_PILOT_ENABLED="false";expect((await qr(req,{params:Promise.resolve({school,placement})})).status).toBe(404);expect(m.event).not.toHaveBeenCalled();
 const ordinarySchool="eureka-wildcats";const ordinary=await qr(req,{params:Promise.resolve({school:ordinarySchool,placement:"newsletter"})});expect(ordinary.status).toBe(302);expect(ordinary.headers.get("location")).toContain("/s/"+ordinarySchool+"?via=newsletter");expect(m.event).toHaveBeenCalledWith({kind:"scan",school:ordinarySchool,placement:"newsletter"});}
 finally{if(old===undefined)delete process.env.MSF_LIVE_PILOT_ENABLED;else process.env.MSF_LIVE_PILOT_ENABLED=old;}
});