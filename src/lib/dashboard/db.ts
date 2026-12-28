import { Pool, type PoolClient } from "pg";
let pool: Pool | undefined;
export function portalActionsEnabled() { return portalEnabled() && process.env.MSF_DASHBOARD_PREVIEW !== "true" && process.env.MSF_DASHBOARD_ACTIONS_ENABLED === "true" && process.env.MSF_DASHBOARD_FINANCE_ENABLED === "true"; }
export function portalEnabled() { return process.env.MSF_DASHBOARDS_ENABLED === "true" && !!process.env.DATABASE_URL; }
export function portalPool(): Pool {
 if (!portalEnabled()) throw new Error("Dashboard unavailable");
 const url = new URL(process.env.DATABASE_URL!);
 const local = ["127.0.0.1","localhost","::1"].includes(url.hostname);
 const localDev=local && process.env.NODE_ENV !== "production";
 if (!localDev) url.searchParams.set("sslmode","verify-full");
 if (!pool) pool = new Pool({connectionString: url.toString(), ssl: localDev ? false : {rejectUnauthorized: true}});
 return pool;
}
export async function tx<T>(fn: (client:PoolClient)=>Promise<T>):Promise<T>{
 const c=await portalPool().connect();
 try { await c.query("BEGIN ISOLATION LEVEL SERIALIZABLE"); const result=await fn(c); await c.query("COMMIT"); return result; }
 catch(e){await c.query("ROLLBACK"); throw e;} finally{c.release();}
}
export const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
