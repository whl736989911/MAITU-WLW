-- Forward only. Existing manual snapshots remain immutable; a released card must not fall back to them.
CREATE TABLE device_iccids (
    device_id VARCHAR(64) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL,
    iccid VARCHAR(64),
    source VARCHAR(12) CHECK (source IN ('MANUAL','REPORTED')),
    reported VARCHAR(20),
    observed_at TIMESTAMP(6) WITH TIME ZONE,
    message_id VARCHAR(64),
    watermark TIMESTAMP(6) WITH TIME ZONE NOT NULL,
    revision BIGINT NOT NULL CHECK (revision > 0),
    FOREIGN KEY (device_id,tenant_id) REFERENCES devices(id,tenant_id),
    CHECK ((iccid IS NULL) = (source IS NULL)),
    CHECK ((reported IS NULL) = (observed_at IS NULL) AND (reported IS NULL) = (message_id IS NULL))
);
CREATE INDEX idx_device_iccid_owner ON device_iccids(iccid);
CREATE INDEX idx_manual_iccid_lookup ON sim_embedded_profiles(iccid);
CREATE TABLE device_iccid_changes (
    device_id VARCHAR(64) NOT NULL,
    tenant_id VARCHAR(64) NOT NULL,
    revision BIGINT NOT NULL,
    action VARCHAR(12) NOT NULL CHECK (action IN ('REPORT','ACCEPT','RELEASE','SUPPLEMENT')),
    before_iccid VARCHAR(64),
    after_iccid VARCHAR(64),
    reported VARCHAR(20),
    observed_at TIMESTAMP(6) WITH TIME ZONE,
    message_id VARCHAR(64),
    actor_user_id VARCHAR(64),
    recorded_at TIMESTAMP(6) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (device_id,revision),
    FOREIGN KEY (device_id) REFERENCES device_iccids(device_id)
);
