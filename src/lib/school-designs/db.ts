// ─────────────────────────────────────────────────────────────
// The one database connection and schema behind saved school designs AND school
// orders (store.ts, orders.ts). One pool, one schema init, one answer to "where
// does this live".
//
// WHERE IT LIVES — `storageMode()`:
//   "db"          DATABASE_URL is set: Postgres.
//   "memory"      no DATABASE_URL in development or tests: an in-process Map.
//   "unavailable" no DATABASE_URL in PRODUCTION. Nothing is stored, and callers
//                 say so. A "saved" design held in memory would hand a parent a
//                 working link that dies at the next deploy, and a paid order held
//                 in memory is a paid order lost — so production refuses rather
//                 than pretending (review 2026-09-25, #6).
//
// SERVER ONLY — it requires `pg`.
// ─────────────────────────────────────────────────────────────

import type { Pool as PgPool } from "pg";

export type StorageMode = "db" | "memory" | "unavailable";

export function storageMode(): StorageMode {
  if (process.env.DATABASE_URL) return "db";
  return process.env.NODE_ENV === "production" ? "unavailable" : "memory";
}

let pool: PgPool | null = null;
let initPromise: Promise<void> | null = null;

export function getPool(): PgPool {
  if (!pool) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Pool } = require("pg") as typeof import("pg");
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.NODE_ENV !== "production" && /^postgres(?:ql)?:\/\/[^/]*@(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(process.env.DATABASE_URL ?? "") ? false : { rejectUnauthorized: false },
    });
  }
  return pool;
}

export function ensureSchema(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      const p = getPool();
      await p.query(`
        CREATE TABLE IF NOT EXISTS school_designs (
          id          uuid PRIMARY KEY,
          token_hash  text NOT NULL UNIQUE,
          school_slug text,
          contact     jsonb,
          created_at  timestamptz NOT NULL DEFAULT now(),
          updated_at  timestamptz NOT NULL DEFAULT now()
        )
      `);
      // A Buy saves before Stripe has the parent's email, so contact may be null.
      await p.query(`ALTER TABLE school_designs ALTER COLUMN contact DROP NOT NULL`);
      await p.query(`
        CREATE TABLE IF NOT EXISTS school_design_revisions (
          design_id      uuid NOT NULL REFERENCES school_designs(id) ON DELETE CASCADE,
          n              integer NOT NULL,
          design         jsonb NOT NULL,
          parts          jsonb,
          proof          jsonb NOT NULL,
          panels         jsonb NOT NULL,
          artifact_shas  text[] NOT NULL,
          artwork_rights jsonb,
          variant        text NOT NULL,
          created_by     text NOT NULL,
          created_at     timestamptz NOT NULL DEFAULT now(),
          approved_at              timestamptz,
          approval_wording_version text,
          approver_ip              text,
          approver_user_agent      text,
          PRIMARY KEY (design_id, n)
        )
      `);
      // Added after the first deploy (2026-09-25): the content fingerprint that
      // makes an unchanged re-send reuse its revision, and the uploaded originals.
      await p.query(`ALTER TABLE school_design_revisions ADD COLUMN IF NOT EXISTS fingerprint text`);
      await p.query(`ALTER TABLE school_design_revisions ADD COLUMN IF NOT EXISTS originals jsonb`);
      await p.query(`
        CREATE TABLE IF NOT EXISTS school_artifacts (
          sha256     text PRIMARY KEY,
          mime       text NOT NULL,
          bytes      bytea NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await p.query(
        `CREATE INDEX IF NOT EXISTS school_designs_updated_idx ON school_designs (updated_at)`,
      );
      // THE ONE RECORD OF A SCHOOL ORDER — and therefore the fundraiser ledger:
      // every school total is summed from it (orders.ts `schoolTotals`). There
      // used to be a separate ledger table, and it was ALSO named `school_orders`
      // with a different shape: whichever was created first silently won and the
      // other broke. The legacy table (live, 0 rows, checked 2026-09-26) is
      // renamed aside — never dropped — so no row can ever be lost to this.
      await p.query(`
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'school_orders')
             AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                              WHERE table_name = 'school_orders' AND column_name = 'design_id') THEN
            ALTER TABLE school_orders RENAME TO school_ledger_legacy;
          END IF;
        END $$
      `);
      // An order is a paid, approved revision. Its files are the revision's, which
      // never change — so there is nothing on an order to replace or sweep. It
      // exists from the moment checkout starts, before Stripe says anything, so a
      // refund always finds its order whatever order Stripe's events arrive in.
      await p.query(`
        CREATE TABLE IF NOT EXISTS school_orders (
          order_id       uuid PRIMARY KEY,
          design_id      uuid NOT NULL REFERENCES school_designs(id),
          revision       integer NOT NULL,
          proof_sha256   text NOT NULL,
          school_slug    text,
          donation_cents integer NOT NULL DEFAULT 0,
          status         text NOT NULL,
          session_id     text,
          payment_status text,
          amount_cents   integer,
          claim_until    timestamptz,
          attempts       integer NOT NULL DEFAULT 0,
          last_error     text,
          created_at     timestamptz NOT NULL DEFAULT now(),
          paid_at        timestamptz,
          sent_at        timestamptz,
          refunded_at    timestamptz,
          FOREIGN KEY (design_id, revision) REFERENCES school_design_revisions(design_id, n)
        )
      `);
      await p.query(
        `CREATE INDEX IF NOT EXISTS school_orders_school_paid_idx ON school_orders (school_slug, paid_at)`,
      );
      // THE PEOPLE (2026-09-27): a CUSTOMER is the adult who pays (known only by a
      // PROVEN email — a payment, later an emailed link); a STUDENT is the person a
      // design celebrates, created silently from the builder's own answers (see
      // lib/school-designs/people). Minimal on purpose: these are mostly minors.
      await p.query(`
        CREATE TABLE IF NOT EXISTS customers (
          id                  uuid PRIMARY KEY,
          email               text NOT NULL UNIQUE,
          verified_at         timestamptz,
          marketing_opt_in_at timestamptz,
          created_at          timestamptz NOT NULL DEFAULT now()
        )
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS students (
          id           uuid PRIMARY KEY,
          token_hash   text NOT NULL UNIQUE,
          customer_id  uuid REFERENCES customers(id),
          display_name text,
          school_slug  text,
          grad_year    integer,
          activity     text,
          number       text,
          relation     text,
          created_at   timestamptz NOT NULL DEFAULT now(),
          updated_at   timestamptz NOT NULL DEFAULT now()
        )
      `);
      await p.query(`ALTER TABLE school_designs ADD COLUMN IF NOT EXISTS student_id uuid REFERENCES students(id)`);
      await p.query(`ALTER TABLE school_orders ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES customers(id)`);
      // Where the buyer came from, carried from checkout to payment (the funnel).
      await p.query(`ALTER TABLE school_orders ADD COLUMN IF NOT EXISTS anon_id text`);
      await p.query(`ALTER TABLE school_orders ADD COLUMN IF NOT EXISTS placement text`);
      // A parent's optional extra gift to the school (config/offers `schoolGift`),
      // kept apart from `donation_cents`: that is a share of our price, this is the
      // parent's own money passed through. Both are fixed at checkout.
      await p.query(`ALTER TABLE school_orders ADD COLUMN IF NOT EXISTS gift_cents integer NOT NULL DEFAULT 0`);
      // THE FUNNEL (lib/school-designs/funnel): anonymous events, our own database,
      // nothing personal — a random per-browser id, the school, the QR placement.
      await p.query(`
        CREATE TABLE IF NOT EXISTS events (
          id          bigserial PRIMARY KEY,
          at          timestamptz NOT NULL DEFAULT now(),
          kind        text NOT NULL,
          anon_id     text,
          school_slug text,
          placement   text,
          design_id   uuid,
          order_id    uuid
        )
      `);
      await p.query(`CREATE INDEX IF NOT EXISTS events_at_idx ON events (at)`);
      // Staff sign-in (lib/admin/auth): one-time emailed links and the sessions
      // they start. Only sha256 of each token is stored, like a parent's link.
      await p.query(`
        CREATE TABLE IF NOT EXISTS admin_tokens (
          token_hash text PRIMARY KEY,
          kind       text NOT NULL,
          email      text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          expires_at timestamptz NOT NULL,
          used_at    timestamptz
        )
      `);
    })().catch((err) => {
      initPromise = null; // let a later call retry rather than caching the failure
      throw err;
    });
  }
  return initPromise;
}
