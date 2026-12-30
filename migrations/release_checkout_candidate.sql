-- PRIVATE RELEASE CANDIDATE. Do not apply to hosting until reviewed, staged, and approved.
-- New campaigns are OFF by default. A stable school agreement, actual approved amount, and evidence are required.
BEGIN;
CREATE TABLE IF NOT EXISTS msf_purchase_campaigns(
 id uuid PRIMARY KEY,
 school_slug text NOT NULL UNIQUE CHECK(school_slug ~ '^[a-z0-9-]{1,60}$'),
 agreement_id uuid NOT NULL REFERENCES msf_school_agreements(id),
 price_cents int NOT NULL CHECK(price_cents>0),
 shipping_cents int NOT NULL CHECK(shipping_cents>=0),
 allow_gifts boolean NOT NULL DEFAULT false,
 active boolean NOT NULL DEFAULT false,
 authorized_at timestamptz,
 authorization_evidence_ref text,
 CHECK(NOT active OR (authorized_at IS NOT NULL AND length(authorization_evidence_ref) BETWEEN 1 AND 180))
);
CREATE TABLE IF NOT EXISTS msf_checkout_intents(
 order_id uuid PRIMARY KEY REFERENCES school_orders(order_id),
 design_id uuid NOT NULL,
 revision int NOT NULL,
 campaign_id uuid NOT NULL REFERENCES msf_purchase_campaigns(id),
 agreement_id uuid NOT NULL REFERENCES msf_school_agreements(id),
 request_hash text NOT NULL CHECK(length(request_hash)=64),
 requested_total_cents int NOT NULL CHECK(requested_total_cents>0),
 expected_livemode boolean NOT NULL,
 provider_session_id text UNIQUE,
 provider_session_url text,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((provider_session_id IS NULL)=(provider_session_url IS NULL)),
 UNIQUE(design_id,revision),
 FOREIGN KEY(design_id,revision) REFERENCES school_design_revisions(design_id,n)
);
COMMIT;