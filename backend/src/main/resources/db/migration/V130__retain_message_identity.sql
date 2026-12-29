ALTER TABLE raw_messages ALTER COLUMN payload_utf8 DROP NOT NULL;
ALTER TABLE raw_messages ADD CONSTRAINT ck_removed_message_body CHECK (
    payload_utf8 IS NOT NULL OR (capture_provenance='AUTHENTICATED_SOURCE' AND binding_state='BOUND'
        AND application_state='APPLIED' AND latest_preview_id IS NULL AND parse_status='NOT_PREVIEWED')
);
CREATE INDEX idx_raw_device_received ON raw_messages(tenant_id,device_id,received_at);
CREATE INDEX idx_raw_device_occurred ON raw_messages(tenant_id,device_id,occurred_at);
