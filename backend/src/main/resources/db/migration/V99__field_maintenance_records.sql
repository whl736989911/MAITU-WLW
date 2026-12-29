CREATE TABLE field_maintenance_records (
    id VARCHAR(36) PRIMARY KEY,
    occurred_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    tenant_id VARCHAR(64) NOT NULL,
    tenant_name TEXT NOT NULL,
    place_id VARCHAR(64),
    place_name TEXT,
    actor_id VARCHAR(64),
    username TEXT,
    actor_type VARCHAR(32),
    kind VARCHAR(16) NOT NULL CHECK (kind IN ('ADD','REPLACE','ARCHIVE','FAULT')),
    device_id VARCHAR(64) NOT NULL,
    device_name TEXT,
    serial TEXT,
    next_device_id VARCHAR(64),
    next_serial TEXT,
    event_id VARCHAR(64),
    note TEXT,
    CHECK ((kind='REPLACE') = (next_device_id IS NOT NULL)),
    CHECK ((kind='FAULT') = (event_id IS NOT NULL))
);
CREATE INDEX field_maintenance_by_unit ON field_maintenance_records(tenant_id,occurred_at DESC,id);
CREATE INDEX field_maintenance_by_actor ON field_maintenance_records(actor_id,occurred_at DESC);
