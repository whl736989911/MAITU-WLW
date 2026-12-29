ALTER TABLE tenants ADD COLUMN sms_price_cents BIGINT CHECK (sms_price_cents IS NULL OR sms_price_cents >= 0);
ALTER TABLE tenants ADD COLUMN voice_price_cents BIGINT CHECK (voice_price_cents IS NULL OR voice_price_cents >= 0);
ALTER TABLE tenants ADD COLUMN notification_price_revision BIGINT NOT NULL DEFAULT 0;
ALTER TABLE tenants ADD COLUMN notification_price_updated_at TIMESTAMP WITH TIME ZONE;
