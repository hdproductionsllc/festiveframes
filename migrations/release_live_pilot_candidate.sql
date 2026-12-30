-- Separate, private candidate migration. NOT production-authorized.
-- Apply only after review. No invite, customer, school agreement or coupon is seeded.
CREATE TABLE IF NOT EXISTS msf_live_pilot_invites (
 id uuid PRIMARY KEY,
 token_digest text NOT NULL UNIQUE CHECK(token_digest ~ '^[a-f0-9]{64}$'),
 operator_id uuid NOT NULL REFERENCES msf_portal_members(id),
 email text NOT NULL CHECK(email=lower(email)),
 school_slug text NOT NULL CHECK(school_slug='marquette-mustangs'),
 placement text NOT NULL UNIQUE CHECK(placement ~ '^bill-live-pilot-[a-z0-9]{4,20}$'),
 authorization_evidence_ref text NOT NULL CHECK(length(authorization_evidence_ref)>0),
 stripe_account_id text NOT NULL CHECK(stripe_account_id ~ '^acct_[A-Za-z0-9]+$'),
 stripe_customer_id text NOT NULL UNIQUE CHECK(stripe_customer_id ~ '^cus_[A-Za-z0-9]+$'),
 stripe_coupon_id text NOT NULL UNIQUE CHECK(length(stripe_coupon_id)>0),
 stripe_promotion_id text NOT NULL UNIQUE CHECK(stripe_promotion_id ~ '^promo_[A-Za-z0-9]+$'),
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 redeemed_at timestamptz, portal_session_digest text UNIQUE CHECK(portal_session_digest ~ '^[a-f0-9]{64}$'),
 revoked_at timestamptz,
 CHECK(expires_at>created_at AND expires_at<=created_at+interval '60 minutes'),
 CHECK((redeemed_at IS NULL)=(portal_session_digest IS NULL))
);
CREATE TABLE IF NOT EXISTS msf_live_pilot_orders (
 id uuid PRIMARY KEY, invite_id uuid NOT NULL UNIQUE REFERENCES msf_live_pilot_invites(id),
 campaign_id uuid NOT NULL REFERENCES msf_purchase_campaigns(id),
 design_id uuid NOT NULL, revision integer NOT NULL, proof_sha256 text NOT NULL CHECK(proof_sha256 ~ '^[a-f0-9]{64}$'),
 session_id text UNIQUE, session_url text,
 created_at timestamptz NOT NULL DEFAULT now(),
 status text NOT NULL DEFAULT 'reserved' CHECK(status IN('reserved','checkout_bound','zero_held','exception_held')),
 receipt_state text NOT NULL DEFAULT 'pending' CHECK(receipt_state IN('pending','sending','sent','manual_review')),
 receipt_started_at timestamptz, receipt_attempt_at timestamptz, receipt_sent_at timestamptz,
 completed_at timestamptz, stripe_amount_cents integer,
 FOREIGN KEY(design_id,revision) REFERENCES school_design_revisions(design_id,n),
 CHECK((session_id IS NULL)=(session_url IS NULL))
);

CREATE TABLE IF NOT EXISTS msf_live_pilot_designs (
 design_id uuid PRIMARY KEY, revision integer NOT NULL, invite_id uuid NOT NULL REFERENCES msf_live_pilot_invites(id),
 FOREIGN KEY(design_id,revision) REFERENCES school_design_revisions(design_id,n)
);
-- Link the protected pilot to the actual ordinary order in the same reservation transaction.
ALTER TABLE msf_live_pilot_orders ADD COLUMN IF NOT EXISTS ordinary_order_id uuid UNIQUE REFERENCES school_orders(order_id);
-- Permanent storage-level quarantine. Existing ordinary rows are unaffected.
ALTER TABLE school_orders ADD COLUMN IF NOT EXISTS controlled_test boolean NOT NULL DEFAULT false;
-- A previously staged ordinary pilot cannot be silently normalized; fail migration
-- if historical rows violate the new held-only invariant.
UPDATE school_orders o SET controlled_test=true WHERE EXISTS(SELECT 1 FROM msf_live_pilot_orders p WHERE p.ordinary_order_id=o.order_id) AND NOT o.controlled_test;
ALTER TABLE school_orders DROP CONSTRAINT IF EXISTS msf_controlled_test_held_only;
ALTER TABLE school_orders ADD CONSTRAINT msf_controlled_test_held_only CHECK(
 NOT controlled_test OR (
  status IN ('awaiting_payment','held') AND customer_id IS NULL AND claim_until IS NULL AND attempts=0 AND
  sent_at IS NULL AND refunded_at IS NULL AND gift_cents=0 AND
  ((payment_status IS NULL AND amount_cents IS NULL AND paid_at IS NULL)
   OR (status='held' AND payment_status IS NOT NULL AND payment_status='no_payment_required'
       AND amount_cents IS NOT NULL AND amount_cents=0 AND paid_at IS NOT NULL))
 )
);
CREATE OR REPLACE FUNCTION msf_controlled_order_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.controlled_test THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Controlled test order is permanent evidence'; END IF;
  IF NOT NEW.controlled_test OR NEW.order_id IS DISTINCT FROM OLD.order_id OR
     NEW.design_id IS DISTINCT FROM OLD.design_id OR NEW.revision IS DISTINCT FROM OLD.revision OR
     NEW.proof_sha256 IS DISTINCT FROM OLD.proof_sha256 OR NEW.school_slug IS DISTINCT FROM OLD.school_slug OR
     NEW.placement IS DISTINCT FROM OLD.placement OR NEW.donation_cents IS DISTINCT FROM OLD.donation_cents OR
     (OLD.session_id IS NOT NULL AND NEW.session_id IS DISTINCT FROM OLD.session_id) OR
     (OLD.status='held' AND NEW.status IS DISTINCT FROM OLD.status) OR
     (OLD.status='held' AND (NEW.payment_status IS DISTINCT FROM OLD.payment_status OR
       NEW.amount_cents IS DISTINCT FROM OLD.amount_cents OR NEW.paid_at IS DISTINCT FROM OLD.paid_at)) THEN
    RAISE EXCEPTION 'Controlled test order is permanently quarantined';
  END IF;
 ELSIF TG_OP='UPDATE' AND NEW.controlled_test THEN
  RAISE EXCEPTION 'Ordinary order cannot be converted to a controlled test';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS msf_controlled_order_immutable ON school_orders;
CREATE TRIGGER msf_controlled_order_immutable BEFORE UPDATE OR DELETE ON school_orders
 FOR EACH ROW EXECUTE FUNCTION msf_controlled_order_immutable();
CREATE OR REPLACE FUNCTION msf_controlled_order_no_side_effect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM school_orders WHERE order_id=NEW.order_id AND controlled_test) THEN
  RAISE EXCEPTION 'Controlled test order cannot create production or financial facts';
 END IF;
 RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['msf_delivery_facts','msf_shipments','msf_payment_facts','msf_credit_events','msf_payout_items','msf_payout_claims','events'] LOOP
  EXECUTE format('DROP TRIGGER IF EXISTS msf_controlled_order_no_side_effect ON %I',t);
  EXECUTE format('CREATE TRIGGER msf_controlled_order_no_side_effect BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION msf_controlled_order_no_side_effect()',t);
 END LOOP;
END $$;
-- A linked pilot reference may never be exchanged or removed.
CREATE OR REPLACE FUNCTION msf_controlled_pilot_link_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP<>'INSERT' AND OLD.ordinary_order_id IS NOT NULL AND (TG_OP='DELETE' OR NEW.ordinary_order_id IS DISTINCT FROM OLD.ordinary_order_id) THEN
  RAISE EXCEPTION 'Controlled ordinary order link is permanent';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF NEW.ordinary_order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM school_orders WHERE order_id=NEW.ordinary_order_id AND controlled_test) THEN
  RAISE EXCEPTION 'Controlled pilot requires a permanently quarantined order';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS msf_controlled_pilot_link_immutable ON msf_live_pilot_orders;
CREATE TRIGGER msf_controlled_pilot_link_immutable BEFORE INSERT OR UPDATE OR DELETE ON msf_live_pilot_orders
 FOR EACH ROW EXECUTE FUNCTION msf_controlled_pilot_link_immutable();