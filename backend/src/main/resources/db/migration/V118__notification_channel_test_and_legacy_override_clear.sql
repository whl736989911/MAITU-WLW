-- 029-1/2/5: formal sends never read the historical test recipient override.
-- Keep stored credentials and historical test recipient columns for audit; only record the explicit clear boundary once.
ALTER TABLE notification_provider_config ADD COLUMN legacy_override_cleared_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE notification_provider_config ADD COLUMN legacy_override_cleared_by VARCHAR(64);

-- Platform-paid manual SMS/VOICE channel tests are independent from customer resource accounts and alarm attempts.
CREATE TABLE notification_channel_test_attempts (
    id VARCHAR(64) PRIMARY KEY,
    idempotency_key VARCHAR(128) NOT NULL,
    actor_id VARCHAR(64) NOT NULL,
    actor_username VARCHAR(128) NOT NULL,
    channel VARCHAR(8) NOT NULL CHECK (channel IN ('SMS','VOICE')),
    destination_cipher TEXT NOT NULL,
    destination_nonce TEXT NOT NULL,
    destination_masked VARCHAR(64) NOT NULL,
    provider_config_revision BIGINT NOT NULL,
    account_fingerprint VARCHAR(64),
    out_id VARCHAR(15),
    snapshot_send_date DATE,
    acceptance VARCHAR(16) NOT NULL CHECK (acceptance IN ('PENDING','ACCEPTED','REJECTED','UNKNOWN')),
    receipt_state VARCHAR(24) NOT NULL DEFAULT 'UNCONFIRMED'
        CHECK (receipt_state IN ('UNCONFIRMED','WAITING','DELIVERED','FAILED','HEARD_FULL','CONNECTED_PARTIAL','NOT_CONNECTED')),
    final_result VARCHAR(24) NOT NULL DEFAULT 'UNCONFIRMED'
        CHECK (final_result IN ('UNCONFIRMED','FAILED','DELIVERED','HEARD_FULL','CONNECTED_PARTIAL','NOT_CONNECTED')),
    receipt_reason VARCHAR(64),
    receipt_checked_at TIMESTAMP WITH TIME ZONE,
    receipt_queries INTEGER NOT NULL DEFAULT 0 CHECK (receipt_queries >= 0),
    provider_code VARCHAR(64),
    provider_id VARCHAR(128),
    provider_message VARCHAR(500),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    finished_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT uq_notification_channel_test_attempt_key UNIQUE (idempotency_key)
);
CREATE INDEX idx_notification_channel_test_attempt_created ON notification_channel_test_attempts(created_at DESC, id DESC);

CREATE TABLE notification_channel_test_receipt_observations (
    id VARCHAR(64) PRIMARY KEY,
    attempt_id VARCHAR(64) NOT NULL REFERENCES notification_channel_test_attempts(id) ON DELETE CASCADE,
    state VARCHAR(24) NOT NULL
        CHECK (state IN ('UNCONFIRMED','WAITING','DELIVERED','FAILED','HEARD_FULL','CONNECTED_PARTIAL','NOT_CONNECTED')),
    reason VARCHAR(64),
    provider_status VARCHAR(32),
    provider_code VARCHAR(64),
    provider_message VARCHAR(500),
    provider_biz_id VARCHAR(128),
    provider_phone_masked VARCHAR(64),
    provider_send_at VARCHAR(40),
    provider_receive_at VARCHAR(40),
    provider_created_at VARCHAR(40),
    duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
    query_request_id VARCHAR(128),
    evidence_digest VARCHAR(64) NOT NULL,
    actor_id VARCHAR(64) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CONSTRAINT uq_notification_channel_test_receipt_digest UNIQUE (attempt_id, evidence_digest)
);
CREATE INDEX idx_notification_channel_test_receipt_attempt ON notification_channel_test_receipt_observations(attempt_id, created_at DESC);
