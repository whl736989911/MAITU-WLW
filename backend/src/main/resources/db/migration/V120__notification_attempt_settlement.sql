ALTER TABLE tenants ADD COLUMN notification_top_down BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tenants ADD COLUMN notification_fallback BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE tenants ADD COLUMN notification_debit_revision BIGINT NOT NULL DEFAULT 0;

-- Old ledger references are device IDs, not proof of a particular attempt.
ALTER TABLE notification_provider_attempts ADD COLUMN place_id VARCHAR(64);
ALTER TABLE notification_provider_attempts ADD COLUMN point_id VARCHAR(64);
ALTER TABLE notification_provider_attempts ADD COLUMN location_kind VARCHAR(32);
ALTER TABLE notification_provider_attempts ADD COLUMN installation_address TEXT;
UPDATE notification_provider_attempts a SET (place_id,point_id,location_kind,installation_address) =
    (SELECT b.place_id,b.point_id,b.location_kind,b.address FROM alarms b WHERE b.tenant_id=a.tenant_id AND b.id=a.alarm_id)
WHERE a.event_kind='FIRE' AND a.alarm_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM alarms b WHERE b.tenant_id=a.tenant_id AND b.id=a.alarm_id);
ALTER TABLE notification_provider_attempts ADD COLUMN resource_account_id VARCHAR(64);
ALTER TABLE notification_provider_attempts ADD COLUMN settlement_state VARCHAR(16);
ALTER TABLE notification_provider_attempts ADD CONSTRAINT notification_settlement_check CHECK (
    (settlement_state IS NULL AND resource_account_id IS NULL) OR
    (settlement_state IS NOT NULL AND settlement_state IN ('RESERVED','CHARGED','RETURNED') AND resource_account_id IS NOT NULL AND channel IN ('SMS','VOICE'))
);
CREATE INDEX idx_notification_resource_attempt ON notification_provider_attempts(tenant_id,resource_account_id,settlement_state);
CREATE INDEX idx_notification_claim_contact ON alarm_notification_claims(session_id,occurrence_key,channel,level,contact_id);
