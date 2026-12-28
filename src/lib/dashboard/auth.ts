import { createHash, randomBytes } from "node:crypto";
import { portalPool, tx } from "./db";
export const COOKIE="msf_portal_session";
export const SESSION_AGE=7*86400;
export const digest=(v:string)=>createHash("sha256").update(v).digest("hex");
const valid=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{43}$/.test(v);
const normal=(v:unknown)=>typeof v==="string"&&v.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())?v.trim().toLowerCase():"";
export type Actor={email:string; customerId:string|null; operatorId:string|null; booster:Record<string,string>};
async function findActor(email:string):Promise<Actor|null>{ if(process.env.MSF_DASHBOARD_PREVIEW==="true"&&!((process.env.MSF_DASHBOARD_PREVIEW_EMAILS??"").split(",").map(x=>x.trim().toLowerCase()).includes(email)))return null;
 const p=portalPool();
 const [c,m]=await Promise.all([
 p.query("SELECT id FROM customers WHERE email=$1 AND verified_at IS NOT NULL",[email]),
 p.query("SELECT id,role,school_slug FROM msf_portal_members WHERE email=$1 AND active=true",[email])
 ]);
 const a:Actor={email,customerId:c.rows[0]?.id??null,operatorId:null,booster:{}};
 for(const r of m.rows){if(r.role==="operator") a.operatorId=r.id; else a.booster[r.school_slug]=r.id;}
 return a.customerId||a.operatorId||Object.keys(a.booster).length?a:null;
}
export async function requestToken(input:unknown):Promise<{email:string;token:string}|null>{
 const email=normal(input); if(!email)return null;
 // persistent per-address throttle, including unknown addresses (key hashed; never logs PII).
 const lim=await portalPool().query("INSERT INTO msf_portal_login_limits (key) VALUES($1) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN msf_portal_login_limits.window_start < now()-interval '15 minutes' THEN 1 ELSE msf_portal_login_limits.count+1 END, window_start=CASE WHEN msf_portal_login_limits.window_start < now()-interval '15 minutes' THEN now() ELSE msf_portal_login_limits.window_start END RETURNING count",[digest(email)]);
 if(Number(lim.rows[0].count)>3||!await findActor(email))return null;
 const token=randomBytes(32).toString("base64url");
 await portalPool().query("INSERT INTO msf_portal_tokens(digest,email,purpose,expires_at) VALUES($1,$2,'login',now()+interval '15 minutes')",[digest(token),email]);
 return {email,token};
}
export async function loginTokenAvailable(token:unknown):Promise<boolean>{if(!valid(token))return false;const q=await portalPool().query("SELECT EXISTS(SELECT 1 FROM msf_portal_tokens WHERE digest=$1 AND purpose='login' AND used_at IS NULL AND expires_at>now()) AS ok",[digest(token)]);return q.rows[0]?.ok===true;}
export async function exchange(token:unknown):Promise<string|null>{
 if(!valid(token))return null;
 const session=randomBytes(32).toString("base64url");
 return tx(async c=>{
 const r=await c.query("UPDATE msf_portal_tokens SET used_at=now() WHERE digest=$1 AND purpose='login' AND used_at IS NULL AND expires_at>now() RETURNING email",[digest(token)]);
 if(!r.rows[0])return null;
 const email=r.rows[0].email;
 const actor=await c.query("SELECT EXISTS(SELECT 1 FROM customers WHERE email=$1 AND verified_at IS NOT NULL UNION ALL SELECT 1 FROM msf_portal_members WHERE email=$1 AND active=true) AS ok",[email]);
 if(!actor.rows[0].ok)return null;
 await c.query("INSERT INTO msf_portal_tokens(digest,email,purpose,expires_at) VALUES($1,$2,'session',now()+interval '7 days')",[digest(session),email]);
 return session;
 });
}
export async function actorFor(token:unknown):Promise<Actor|null>{
 if(!valid(token))return null;
 const q=await portalPool().query("SELECT email FROM msf_portal_tokens WHERE digest=$1 AND purpose='session' AND used_at IS NULL AND expires_at>now()",[digest(token)]);
 return q.rows[0]?findActor(q.rows[0].email):null;
}
export async function signOut(token:unknown){if(valid(token))await portalPool().query("UPDATE msf_portal_tokens SET used_at=now() WHERE digest=$1 AND purpose='session'",[digest(token)]);}
