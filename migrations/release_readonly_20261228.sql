-- PRODUCTION READ-ONLY RELEASE. Creates new tables and immutable evidence guards only.
-- No school_orders trigger, financial write trigger, or reconciliation backfill.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
-- Additive. Run explicitly in staging, after the existing school schema. No public feature enable.
CREATE TABLE IF NOT EXISTS msf_portal_members (
 id uuid PRIMARY KEY, email text NOT NULL CHECK (email=lower(email)),
 role text NOT NULL CHECK(role IN ('operator','booster')), school_slug text,
 active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((role='operator' AND school_slug IS NULL) OR (role='booster' AND school_slug IS NOT NULL)),
 UNIQUE NULLS NOT DISTINCT(email,role,school_slug)
);
CREATE TABLE IF NOT EXISTS msf_portal_tokens (
 digest text PRIMARY KEY, email text NOT NULL, purpose text NOT NULL CHECK(purpose IN ('login','session')),
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, used_at timestamptz
);
CREATE INDEX IF NOT EXISTS msf_portal_tokens_email_idx ON msf_portal_tokens(email,created_at);
CREATE TABLE IF NOT EXISTS msf_portal_login_limits (
 key text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), count int NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS msf_school_agreements (
 id uuid PRIMARY KEY, school_slug text NOT NULL, version integer NOT NULL CHECK(version>0),
 donation_cents integer NOT NULL CHECK(donation_cents>=0), payout_days integer NOT NULL CHECK(payout_days BETWEEN 1 AND 365),
 effective_at timestamptz NOT NULL, approved_at timestamptz NOT NULL, evidence_ref text NOT NULL CHECK(length(evidence_ref) BETWEEN 1 AND 180),
 UNIQUE(school_slug,version), UNIQUE(school_slug,effective_at)
);
CREATE TABLE IF NOT EXISTS msf_order_agreement (
 order_id uuid PRIMARY KEY REFERENCES school_orders(order_id),
 agreement_id uuid NOT NULL REFERENCES msf_school_agreements(id),
 linked_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS msf_order_items (
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES school_orders(order_id), sku text NOT NULL,
 quantity integer NOT NULL CHECK(quantity>0), donation_cents integer NOT NULL CHECK(donation_cents>=0),
 gift_cents integer NOT NULL CHECK(gift_cents>=0), UNIQUE(order_id,sku)
);
CREATE TABLE IF NOT EXISTS msf_delivery_facts (
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES school_orders(order_id),
 kind text NOT NULL CHECK(kind IN ('tracking','delivered','verified','rejected','revoked')),
 carrier text NOT NULL CHECK(length(carrier) BETWEEN 1 AND 40), tracking_number text NOT NULL CHECK(length(tracking_number) BETWEEN 4 AND 100),
 evidence_ref text NOT NULL CHECK(length(evidence_ref) BETWEEN 1 AND 180),
 occurred_at timestamptz NOT NULL, actor_id uuid NOT NULL REFERENCES msf_portal_members(id),
 confirms_id uuid REFERENCES msf_delivery_facts(id),
 event_key text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((kind IN ('verified','rejected','revoked') AND confirms_id IS NOT NULL) OR (kind IN ('tracking','delivered') AND confirms_id IS NULL))
);
CREATE INDEX IF NOT EXISTS msf_delivery_facts_order_idx ON msf_delivery_facts(order_id,created_at);
CREATE TABLE IF NOT EXISTS msf_payout_batches (
 id uuid PRIMARY KEY, school_slug text NOT NULL, state text NOT NULL CHECK(state IN ('prepared','reviewed','settled','void')),
 prepared_by uuid NOT NULL REFERENCES msf_portal_members(id), reviewed_by uuid REFERENCES msf_portal_members(id),
 created_at timestamptz NOT NULL DEFAULT now(), reviewed_at timestamptz, settled_at timestamptz,
 CHECK (reviewed_by IS NULL OR reviewed_by<>prepared_by)
);
CREATE TABLE IF NOT EXISTS msf_payout_items (
 batch_id uuid NOT NULL REFERENCES msf_payout_batches(id), order_id uuid NOT NULL REFERENCES school_orders(order_id),
 delivery_fact_id uuid NOT NULL REFERENCES msf_delivery_facts(id), agreement_id uuid NOT NULL REFERENCES msf_school_agreements(id),
 amount_cents integer NOT NULL CHECK(amount_cents>0), PRIMARY KEY(batch_id,order_id)
);
CREATE TABLE IF NOT EXISTS msf_payout_claims (
 order_id uuid PRIMARY KEY REFERENCES school_orders(order_id), batch_id uuid NOT NULL REFERENCES msf_payout_batches(id)
);
CREATE TABLE IF NOT EXISTS msf_payout_events (
 id uuid PRIMARY KEY, batch_id uuid NOT NULL REFERENCES msf_payout_batches(id),
 kind text NOT NULL CHECK(kind IN ('prepared','reviewed','settled','void','receipt_match','receipt_discrepancy','bank_evidence','adjudicated_match','adjudicated_hold')),
 actor_id uuid NOT NULL REFERENCES msf_portal_members(id), occurred_at timestamptz NOT NULL DEFAULT now(),
 amount_cents integer, reference text, on_date date, confirms_id uuid REFERENCES msf_payout_events(id),
 UNIQUE(kind,reference) DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS msf_payout_events_batch_idx ON msf_payout_events(batch_id,occurred_at);
CREATE TABLE IF NOT EXISTS msf_portal_actions (
 actor_id uuid NOT NULL REFERENCES msf_portal_members(id), action_key uuid NOT NULL,
 body_hash text NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_id,action_key)
);
-- Accounting and delivery evidence is append-only. Draft state and claims can change only alongside event records.
CREATE OR REPLACE FUNCTION msf_dashboard_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Dashboard evidence is immutable'; END $$;
DO $$ DECLARE t text; BEGIN
 FOR t IN SELECT unnest(ARRAY['msf_school_agreements','msf_order_agreement','msf_order_items','msf_delivery_facts','msf_payout_items','msf_payout_events','msf_portal_actions'])
 LOOP EXECUTE format('DROP TRIGGER IF EXISTS msf_immutable ON %I',t);
 EXECUTE format('CREATE TRIGGER msf_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION msf_dashboard_immutable()',t); END LOOP;
END $$;

-- New checkout orders inherit the exact matching, signed terms. Older unbound orders remain held.
CREATE OR REPLACE FUNCTION msf_capture_order_terms() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ag uuid;
BEGIN
 SELECT id INTO ag FROM msf_school_agreements
 WHERE school_slug=NEW.school_slug AND effective_at<=NEW.created_at AND approved_at<=NEW.created_at
 ORDER BY effective_at DESC LIMIT 1;
 IF ag IS NOT NULL AND EXISTS(SELECT 1 FROM msf_school_agreements WHERE id=ag AND donation_cents=NEW.donation_cents) THEN
  INSERT INTO msf_order_agreement(order_id,agreement_id) VALUES(NEW.order_id,ag);
  INSERT INTO msf_order_items(id,order_id,sku,quantity,donation_cents,gift_cents)
  VALUES(gen_random_uuid(),NEW.order_id,'school-frame',1,NEW.donation_cents,NEW.gift_cents);
 END IF;
 RETURN NEW;
END $$;
CREATE TABLE IF NOT EXISTS msf_payment_facts (
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES school_orders(order_id),
 event_key text NOT NULL UNIQUE, kind text NOT NULL CHECK(kind IN ('partial_refund','full_refund','dispute_open','dispute_won','dispute_lost')),
 amount_cents integer NOT NULL CHECK(amount_cents>=0), occurred_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS msf_immutable ON msf_payment_facts;
CREATE TRIGGER msf_immutable BEFORE UPDATE OR DELETE ON msf_payment_facts FOR EACH ROW EXECUTE FUNCTION msf_dashboard_immutable();

ALTER TABLE msf_portal_members ADD COLUMN IF NOT EXISTS person_id uuid NOT NULL DEFAULT gen_random_uuid();
-- Provisioning administrator must assign same person_id to every alias of a person.
CREATE INDEX IF NOT EXISTS msf_members_person_idx ON msf_portal_members(person_id);
CREATE TABLE IF NOT EXISTS msf_statement_requests(
 id uuid PRIMARY KEY,school_slug text NOT NULL,period_start date NOT NULL,
 requested_by uuid NOT NULL REFERENCES msf_portal_members(id),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(school_slug,period_start)
);
DROP TRIGGER IF EXISTS msf_immutable ON msf_statement_requests;
CREATE TRIGGER msf_immutable BEFORE UPDATE OR DELETE ON msf_statement_requests FOR EACH ROW EXECUTE FUNCTION msf_dashboard_immutable();
CREATE TABLE IF NOT EXISTS msf_credit_events(
 id bigserial PRIMARY KEY,order_id uuid NOT NULL REFERENCES school_orders(order_id),
 delta_cents integer NOT NULL CHECK(delta_cents<>0),source text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS msf_immutable ON msf_credit_events;
CREATE TRIGGER msf_immutable BEFORE UPDATE OR DELETE ON msf_credit_events FOR EACH ROW EXECUTE FUNCTION msf_dashboard_immutable();
CREATE INDEX IF NOT EXISTS msf_credit_order_idx ON msf_credit_events(order_id,id);
-- Append compensating credit entries when payment/delivery state material changes.
-- The lock means concurrent payment and delivery cannot double-credit an order.
CREATE OR REPLACE FUNCTION msf_refresh_order_credit(order_key uuid, why text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE target int; actual int;
BEGIN
 PERFORM 1 FROM school_orders WHERE order_id=order_key FOR UPDATE;
 SELECT CASE WHEN o.paid_at IS NOT NULL AND o.payment_status='paid' AND o.amount_cents>0 AND o.refunded_at IS NULL
 AND EXISTS(SELECT 1 FROM msf_order_agreement WHERE order_id=o.order_id)
 AND (SELECT kind FROM msf_delivery_facts WHERE order_id=o.order_id AND kind IN ('verified','revoked') ORDER BY created_at DESC,id DESC LIMIT 1)='verified'
 AND NOT EXISTS(SELECT 1 FROM msf_payment_facts WHERE order_id=o.order_id AND kind IN ('partial_refund','full_refund'))
 AND coalesce((SELECT kind FROM msf_payment_facts WHERE order_id=o.order_id AND kind LIKE 'dispute_%' ORDER BY occurred_at DESC,created_at DESC LIMIT 1),'') NOT IN ('dispute_open','dispute_lost')
 THEN least(o.amount_cents,coalesce((SELECT sum(donation_cents+gift_cents) FROM msf_order_items WHERE order_id=o.order_id),0)) ELSE 0 END
 INTO target FROM school_orders o WHERE order_id=order_key;
 IF target IS NULL THEN RETURN; END IF;
 -- More promised than paid is not an eligible item, never cap into an invented partial payout.
 IF EXISTS(SELECT 1 FROM school_orders o WHERE o.order_id=order_key AND coalesce((SELECT sum(donation_cents+gift_cents) FROM msf_order_items WHERE order_id=order_key),0)>o.amount_cents) THEN target:=0; END IF;
 SELECT coalesce(sum(delta_cents),0) INTO actual FROM msf_credit_events WHERE order_id=order_key;
 IF target<>actual THEN INSERT INTO msf_credit_events(order_id,delta_cents,source) VALUES(order_key,target-actual,why); END IF;
END $$;
CREATE OR REPLACE FUNCTION msf_credit_after_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM msf_refresh_order_credit(NEW.order_id,'payment/order status'); RETURN NEW; END $$;
CREATE OR REPLACE FUNCTION msf_credit_after_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM msf_refresh_order_credit(NEW.order_id,'delivery fact'); RETURN NEW; END $$;
CREATE OR REPLACE FUNCTION msf_credit_after_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM msf_refresh_order_credit(NEW.order_id,'processor event'); RETURN NEW; END $$;
-- Only previously bound, verified deliveries can accrue credits; historical unbound orders remain held.
ALTER TABLE msf_payout_events DROP CONSTRAINT IF EXISTS msf_payout_events_kind_check;
ALTER TABLE msf_payout_events ADD CONSTRAINT msf_payout_events_kind_check CHECK(kind IN ('prepared','reviewed','settled','void','receipt_match','receipt_discrepancy','receipt_missing','bank_evidence','adjudicated_match','adjudicated_hold'));
CREATE TABLE IF NOT EXISTS msf_shipments (
 id uuid PRIMARY KEY,order_id uuid NOT NULL REFERENCES school_orders(order_id),
 carrier text NOT NULL,tracking_number text NOT NULL,recorded_by uuid NOT NULL REFERENCES msf_portal_members(id),
 recorded_at timestamptz NOT NULL DEFAULT now(),UNIQUE(carrier,tracking_number)
);
ALTER TABLE msf_delivery_facts ADD COLUMN IF NOT EXISTS shipment_id uuid REFERENCES msf_shipments(id);
CREATE INDEX IF NOT EXISTS msf_shipment_order_idx ON msf_shipments(order_id);
DROP TRIGGER IF EXISTS msf_immutable ON msf_shipments;
CREATE TRIGGER msf_immutable BEFORE UPDATE OR DELETE ON msf_shipments FOR EACH ROW EXECUTE FUNCTION msf_dashboard_immutable();
-- Existing fixture delivery facts lack legacy shipment IDs; do not overwrite evidence.
-- New cases use the immutable parcel identity and one order per tracking number.
COMMIT;
