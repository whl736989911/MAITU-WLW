-- Forward only. Special storage is a live assignment, not a local deletion.
ALTER TABLE devices ADD COLUMN assignment_kind VARCHAR(16) DEFAULT 'POINT' NOT NULL
    CHECK (assignment_kind IN ('POINT','MAINTENANCE','ARCHIVE','UNKNOWN'));
CREATE INDEX idx_device_stock ON devices(tenant_id,assignment_kind,archived_at,device_eui);

CREATE TABLE installation_points (
    id VARCHAR(64) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL,
    place_id VARCHAR(64) NOT NULL,
    address VARCHAR(500) NOT NULL,
    locked BOOLEAN DEFAULT FALSE NOT NULL,
    revision BIGINT DEFAULT 0 NOT NULL,
    retired_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
    UNIQUE(id,tenant_id),
    FOREIGN KEY(place_id,tenant_id) REFERENCES places(id,tenant_id)
);
CREATE INDEX idx_installation_place ON installation_points(tenant_id,place_id,retired_at,id);

CREATE TABLE installation_point_revisions (
    point_id VARCHAR(64) NOT NULL REFERENCES installation_points(id),
    revision BIGINT NOT NULL,
    address_before VARCHAR(500) NOT NULL,
    address_after VARCHAR(500) NOT NULL,
    actor_id VARCHAR(64),
    occurred_at TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY(point_id,revision)
);

CREATE TABLE device_assignments (
    id VARCHAR(64) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL,
    device_id VARCHAR(64) NOT NULL,
    kind VARCHAR(16) NOT NULL CHECK(kind IN ('POINT','MAINTENANCE','ARCHIVE','UNKNOWN')),
    point_id VARCHAR(64),
    place_id VARCHAR(64),
    address VARCHAR(500),
    started_at TIMESTAMP WITH TIME ZONE,
    ended_at TIMESTAMP WITH TIME ZONE,
    current_slot SMALLINT DEFAULT 1,
    action VARCHAR(32) NOT NULL,
    actor_id VARCHAR(64),
    operation_id VARCHAR(64) NOT NULL,
    reason VARCHAR(1000),
    FOREIGN KEY(device_id,tenant_id) REFERENCES devices(id,tenant_id),
    FOREIGN KEY(point_id,tenant_id) REFERENCES installation_points(id,tenant_id),
    CHECK ((kind='POINT' AND point_id IS NOT NULL AND place_id IS NOT NULL AND address IS NOT NULL)
        OR (kind<>'POINT' AND point_id IS NULL)),
    CHECK ((ended_at IS NULL AND current_slot IS NOT NULL AND current_slot=1)
        OR (ended_at IS NOT NULL AND current_slot IS NULL)),
    CHECK (ended_at IS NULL OR started_at IS NULL OR ended_at>=started_at),
    UNIQUE(device_id,current_slot)
);
CREATE INDEX idx_assignment_device_time ON device_assignments(tenant_id,device_id,started_at,ended_at);
CREATE INDEX idx_assignment_point ON device_assignments(point_id,ended_at,device_id);
CREATE INDEX idx_assignment_operation ON device_assignments(operation_id);

ALTER TABLE field_maintenance_records ADD COLUMN point_id VARCHAR(64);
ALTER TABLE field_maintenance_records ADD COLUMN location_address VARCHAR(500);
CREATE INDEX idx_maintenance_point ON field_maintenance_records(tenant_id,point_id,occurred_at);
