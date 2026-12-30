BEGIN;
ALTER TABLE msf_live_pilot_invites ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'school';
ALTER TABLE msf_live_pilot_invites DROP CONSTRAINT IF EXISTS msf_live_pilot_invites_school_slug_check;
ALTER TABLE msf_live_pilot_invites ADD CONSTRAINT msf_internal_invite_scope CHECK(
 (scope='school' AND school_slug<>'msf-internal-test') OR
 (scope='internal_nonfundraising' AND school_slug='msf-internal-test'));
ALTER TABLE msf_live_pilot_orders ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'school';
ALTER TABLE msf_live_pilot_orders ALTER COLUMN campaign_id DROP NOT NULL;
ALTER TABLE msf_live_pilot_orders ADD CONSTRAINT msf_internal_pilot_order_scope CHECK(
 (scope='school' AND campaign_id IS NOT NULL) OR (scope='internal_nonfundraising' AND campaign_id IS NULL));
ALTER TABLE msf_checkout_intents ADD COLUMN IF NOT EXISTS internal_pilot_id uuid UNIQUE REFERENCES msf_live_pilot_orders(id);
ALTER TABLE msf_checkout_intents ALTER COLUMN campaign_id DROP NOT NULL;
ALTER TABLE msf_checkout_intents ALTER COLUMN agreement_id DROP NOT NULL;
ALTER TABLE msf_checkout_intents ADD CONSTRAINT msf_checkout_authorization_xor CHECK(
 (internal_pilot_id IS NULL AND campaign_id IS NOT NULL AND agreement_id IS NOT NULL)
 OR (internal_pilot_id IS NOT NULL AND campaign_id IS NULL AND agreement_id IS NULL));
ALTER TABLE school_orders ADD CONSTRAINT msf_internal_order_nonfundraising CHECK(
 school_slug IS DISTINCT FROM 'msf-internal-test' OR (controlled_test AND donation_cents=0 AND gift_cents=0));
CREATE OR REPLACE FUNCTION msf_internal_no_school_terms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='msf_order_agreement' THEN
   IF EXISTS(SELECT 1 FROM school_orders WHERE order_id=NEW.order_id AND school_slug='msf-internal-test') THEN
     RAISE EXCEPTION 'Internal test cannot link school agreement';
   END IF;
 ELSE
   IF NEW.school_slug='msf-internal-test' THEN RAISE EXCEPTION 'Internal test cannot be school program'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER msf_internal_no_agreement BEFORE INSERT OR UPDATE ON msf_school_agreements FOR EACH ROW EXECUTE FUNCTION msf_internal_no_school_terms();
CREATE TRIGGER msf_internal_no_campaign BEFORE INSERT OR UPDATE ON msf_purchase_campaigns FOR EACH ROW EXECUTE FUNCTION msf_internal_no_school_terms();
CREATE TRIGGER msf_internal_no_snapshot BEFORE INSERT OR UPDATE ON msf_order_agreement FOR EACH ROW EXECUTE FUNCTION msf_internal_no_school_terms();
-- The association must agree across immutable order, intent and authorization.
CREATE FUNCTION msf_internal_scope_consistent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='msf_live_pilot_orders' THEN
   IF NOT EXISTS(SELECT 1 FROM msf_live_pilot_invites WHERE id=NEW.invite_id AND scope=NEW.scope) THEN
     RAISE EXCEPTION 'Pilot scope mismatch';
   END IF;
 ELSIF TG_TABLE_NAME='msf_checkout_intents' THEN
   IF NEW.internal_pilot_id IS NOT NULL THEN
    IF NOT EXISTS(SELECT 1 FROM msf_live_pilot_orders p JOIN school_orders o ON o.order_id=NEW.order_id
      WHERE p.id=NEW.internal_pilot_id AND p.scope='internal_nonfundraising' AND p.campaign_id IS NULL
      AND p.design_id=NEW.design_id AND p.revision=NEW.revision AND o.design_id=p.design_id AND o.revision=p.revision
      AND o.proof_sha256=p.proof_sha256 AND o.controlled_test AND o.school_slug='msf-internal-test') THEN
       RAISE EXCEPTION 'Internal intent scope mismatch';
    END IF;
   ELSIF EXISTS(SELECT 1 FROM school_orders WHERE order_id=NEW.order_id AND school_slug='msf-internal-test') THEN
    RAISE EXCEPTION 'Internal order cannot use school agreement';
   END IF;
 ELSE
   IF EXISTS(SELECT 1 FROM school_orders WHERE order_id=NEW.order_id AND school_slug='msf-internal-test')
       AND (NEW.donation_cents<>0 OR NEW.gift_cents<>0) THEN
    RAISE EXCEPTION 'Internal order items cannot credit a school';
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER msf_pilot_scope_consistent BEFORE INSERT OR UPDATE ON msf_live_pilot_orders FOR EACH ROW EXECUTE FUNCTION msf_internal_scope_consistent();
CREATE TRIGGER msf_intent_scope_consistent BEFORE INSERT OR UPDATE ON msf_checkout_intents FOR EACH ROW EXECUTE FUNCTION msf_internal_scope_consistent();
CREATE TRIGGER msf_internal_items_no_credit BEFORE INSERT OR UPDATE ON msf_order_items FOR EACH ROW EXECUTE FUNCTION msf_internal_scope_consistent();
COMMIT;
