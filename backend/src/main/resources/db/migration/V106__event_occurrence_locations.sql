-- Occurrence-time location snapshots for alarm and normalized event history.
-- Existing rows keep NULL (evidence unknown); new facts record the assignment segment and point/place/address.
ALTER TABLE alarms ADD COLUMN location_kind VARCHAR(16);
ALTER TABLE alarms ADD COLUMN assignment_id VARCHAR(64);
ALTER TABLE alarms ADD COLUMN point_id VARCHAR(64);
ALTER TABLE alarms ADD COLUMN place_id VARCHAR(64);
ALTER TABLE alarms ADD CONSTRAINT chk_alarms_location_kind
    CHECK (location_kind IS NULL OR location_kind IN ('POINT','MAINTENANCE','ARCHIVE','UNKNOWN'));

ALTER TABLE legacy_ingest_events ADD COLUMN location_kind VARCHAR(16);
ALTER TABLE legacy_ingest_events ADD COLUMN assignment_id VARCHAR(64);
ALTER TABLE legacy_ingest_events ADD COLUMN point_id VARCHAR(64);
ALTER TABLE legacy_ingest_events ADD COLUMN place_id VARCHAR(64);
ALTER TABLE legacy_ingest_events ADD COLUMN location_address VARCHAR(500);
ALTER TABLE legacy_ingest_events ADD CONSTRAINT chk_legacy_events_location_kind
    CHECK (location_kind IS NULL OR location_kind IN ('POINT','MAINTENANCE','ARCHIVE','UNKNOWN'));

CREATE INDEX idx_alarms_occurrence_location ON alarms(tenant_id, place_id, location_kind);
CREATE INDEX idx_legacy_events_occurrence_location ON legacy_ingest_events(tenant_id, place_id, location_kind);
