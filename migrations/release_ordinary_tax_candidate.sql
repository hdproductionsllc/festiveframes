-- PRIVATE REVIEWED MIGRATION REQUIRED BEFORE DEPLOYING APP CHANGES. No live execution here.
BEGIN;
ALTER TABLE msf_checkout_intents ADD COLUMN IF NOT EXISTS tax_contract text;
ALTER TABLE msf_checkout_intents ADD CONSTRAINT msf_checkout_tax_contract_v1 CHECK(
 tax_contract IS NULL OR (tax_contract='exclusive-v1' AND internal_pilot_id IS NULL));
ALTER TABLE school_orders ADD COLUMN IF NOT EXISTS subtotal_cents int;
ALTER TABLE school_orders ADD COLUMN IF NOT EXISTS discount_cents int;
ALTER TABLE school_orders ADD COLUMN IF NOT EXISTS tax_cents int;
ALTER TABLE school_orders ADD CONSTRAINT msf_exclusive_tax_amounts CHECK(
 (subtotal_cents IS NULL AND discount_cents IS NULL AND tax_cents IS NULL) OR
 (NOT controlled_test AND subtotal_cents IS NOT NULL AND discount_cents IS NOT NULL AND tax_cents IS NOT NULL
  AND amount_cents IS NOT NULL AND subtotal_cents>=0 AND discount_cents>=0 AND tax_cents>=0
  AND discount_cents<=subtotal_cents AND subtotal_cents::bigint-discount_cents+tax_cents=amount_cents
  AND (subtotal_cents<>discount_cents OR tax_cents=0)));
-- Original payment evidence is write-once. Later refund/dispute facts are separate.
CREATE FUNCTION msf_tax_evidence_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='school_orders' THEN
   IF NEW.payment_status IN ('paid','no_payment_required') AND NEW.tax_cents IS NULL
     AND EXISTS(SELECT 1 FROM msf_checkout_intents i WHERE i.order_id=NEW.order_id AND i.tax_contract='exclusive-v1') THEN
      RAISE EXCEPTION 'Tax-contract payment needs complete tax evidence';
   END IF;
   IF OLD.tax_cents IS NOT NULL AND (NEW.subtotal_cents IS DISTINCT FROM OLD.subtotal_cents
      OR NEW.discount_cents IS DISTINCT FROM OLD.discount_cents OR NEW.tax_cents IS DISTINCT FROM OLD.tax_cents
      OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents OR NEW.session_id IS DISTINCT FROM OLD.session_id
      OR NEW.payment_status IS DISTINCT FROM OLD.payment_status) THEN
     RAISE EXCEPTION 'Settled tax evidence is immutable';
   END IF;
 ELSE
   IF NEW.tax_contract IS DISTINCT FROM OLD.tax_contract THEN RAISE EXCEPTION 'Tax contract is immutable'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER msf_tax_evidence_immutable BEFORE UPDATE ON school_orders FOR EACH ROW EXECUTE FUNCTION msf_tax_evidence_immutable();
CREATE TRIGGER msf_tax_contract_immutable BEFORE UPDATE ON msf_checkout_intents FOR EACH ROW EXECUTE FUNCTION msf_tax_evidence_immutable();
-- A school entitlement may never be backed by collected sales tax.
CREATE OR REPLACE FUNCTION msf_refresh_order_credit(order_key uuid, why text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE target int; actual int;
BEGIN
 PERFORM 1 FROM school_orders WHERE order_id=order_key FOR UPDATE;
 SELECT CASE WHEN o.paid_at IS NOT NULL AND o.payment_status='paid' AND (o.amount_cents-coalesce(o.tax_cents,0))>0 AND o.refunded_at IS NULL
 AND (o.tax_cents IS NOT NULL OR NOT EXISTS(SELECT 1 FROM msf_checkout_intents i WHERE i.order_id=o.order_id AND i.tax_contract='exclusive-v1'))
 AND EXISTS(SELECT 1 FROM msf_order_agreement WHERE order_id=o.order_id)
 AND (SELECT kind FROM msf_delivery_facts WHERE order_id=o.order_id AND kind IN ('verified','revoked') ORDER BY created_at DESC,id DESC LIMIT 1)='verified'
 AND NOT EXISTS(SELECT 1 FROM msf_payment_facts WHERE order_id=o.order_id AND kind IN ('partial_refund','full_refund'))
 AND coalesce((SELECT kind FROM msf_payment_facts WHERE order_id=o.order_id AND kind LIKE 'dispute_%' ORDER BY occurred_at DESC,created_at DESC LIMIT 1),'') NOT IN ('dispute_open','dispute_lost')
 THEN least(o.amount_cents-coalesce(o.tax_cents,0),coalesce((SELECT sum(donation_cents+gift_cents) FROM msf_order_items WHERE order_id=o.order_id),0)) ELSE 0 END
 INTO target FROM school_orders o WHERE order_id=order_key;
 IF target IS NULL THEN RETURN; END IF;
 -- More promised than paid is not an eligible item, never cap into an invented partial payout.
 IF EXISTS(SELECT 1 FROM school_orders o WHERE o.order_id=order_key AND coalesce((SELECT sum(donation_cents+gift_cents) FROM msf_order_items WHERE order_id=order_key),0)>(o.amount_cents-coalesce(o.tax_cents,0))) THEN target:=0; END IF;
 SELECT coalesce(sum(delta_cents),0) INTO actual FROM msf_credit_events WHERE order_id=order_key;
 IF target<>actual THEN INSERT INTO msf_credit_events(order_id,delta_cents,source) VALUES(order_key,target-actual,why); END IF;
END $$;
COMMIT;
