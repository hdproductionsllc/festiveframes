import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { X509Certificate, createHash } from "node:crypto";
import { Client } from "pg";

const raw=process.env.DATABASE_URL||"";
const url=new URL(raw);
assert.equal(url.protocol,"postgresql:");
assert.equal(url.hostname,"127.0.0.1");
assert.equal(url.port,"55439");
assert.equal(url.username,"msf_test");
assert.match(url.pathname,/^\/msf_release_test(?:_[a-z0-9]+)?$/);
assert(!url.search&&!url.hash);
assert(!(url.password&&url.password!=="msf_fixture_only"));
assert.equal(process.env.MSF_RELEASE_CONTRACT,"fixture-only");
assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED,"0");
const fixtureImageId=process.env.MSF_RELEASE_PG_IMAGE_ID||null;
if(process.env.CI==="true")assert.match(fixtureImageId||"",/^sha256:[0-9a-f]{64}$/,"Hosted CI must record fixture image identity");
const ca=readFileSync(process.env.MSF_RELEASE_TLS_CA||"");
const x509 = new X509Certificate(ca);
const client=new Client({connectionString:raw,ssl:{ca,rejectUnauthorized:true},connectionTimeoutMillis:10000});
try{
  await client.connect();
  const result=await client.query("select current_database() as db, current_user as role, ssl, version, current_setting('server_version') as pg_version from pg_stat_ssl where pid=pg_backend_pid()");
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].db,url.pathname.slice(1));
  assert.equal(result.rows[0].role,"msf_test");
  assert.equal(result.rows[0].ssl,true,"Requires an actual encrypted trusted connection");
  assert.match(result.rows[0].version,/^TLSv1\.[23]$/);
  if(process.env.CI==="true")assert.match(result.rows[0].pg_version,/^18\.6(?:\D|$)/,"CI database does not match qualified version");
  console.log(JSON.stringify({fixtureImageId,postgresVersion:result.rows[0].pg_version,fixtureDatabase:result.rows[0].db,ssl:true,tlsVersion:result.rows[0].version,caSHA256:createHash("sha256").update(x509.raw).digest("hex")}));
}finally{await client.end();}
