CREATE TABLE asset_service_history (
    device_id VARCHAR(64) NOT NULL,
    tenant_id VARCHAR(64) NOT NULL,
    revision BIGINT NOT NULL,
    action VARCHAR(20) NOT NULL,
    actor_id VARCHAR(64) NOT NULL,
    recorded_at TIMESTAMP WITH TIME ZONE NOT NULL,
    installed_on DATE NOT NULL,
    installer VARCHAR(100) NOT NULL,
    interval_days INTEGER NOT NULL,
    expires_on DATE NOT NULL,
    next_check DATE NOT NULL,
    phase VARCHAR(20) NOT NULL,
    accepted_report TIMESTAMP WITH TIME ZONE,
    note VARCHAR(500) NOT NULL,
    PRIMARY KEY(device_id,revision),
    FOREIGN KEY (device_id,tenant_id) REFERENCES devices(id,tenant_id) ON DELETE CASCADE
);
