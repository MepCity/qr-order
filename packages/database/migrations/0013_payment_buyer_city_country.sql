-- Two more buyer fields, city and country (docs/tahsilat.md "G4a"): iyzico's Checkout Form
-- requires them of the buyer and of the billing address. The rule of 0011_payments.sql is
-- replaced, not loosened otherwise: still a subset of the known names, without NULLs, now at most
-- eight. Mirrors BUYER_FIELDS in @qr/payments.
--
-- Idempotent for a database that already ran 0011: the old rule is dropped if present and the
-- new one added under the same name (error mapping and tests keep referring to it). Rows written
-- under the old rule satisfy the new one, so validating them cannot fail.

ALTER TABLE ledger.payment_accounts
  DROP CONSTRAINT IF EXISTS payment_accounts_buyer_fields;
ALTER TABLE ledger.payment_accounts
  ADD CONSTRAINT payment_accounts_buyer_fields
    CHECK (buyer_fields <@ ARRAY['name', 'surname', 'email', 'phone', 'identityNumber',
      'address', 'city', 'country'] AND cardinality(buyer_fields) <= 8
      AND array_position(buyer_fields, NULL) IS NULL);
