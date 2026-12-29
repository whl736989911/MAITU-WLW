-- No backfill: a normalized legacy row alone does not prove when application finished.
ALTER TABLE alarms ADD COLUMN received_at TIMESTAMP(6) WITH TIME ZONE;
ALTER TABLE legacy_ingest_messages ADD COLUMN applied_at TIMESTAMP(6) WITH TIME ZONE;
ALTER TABLE legacy_ingest_events ADD COLUMN heartbeat_day DATE;
ALTER TABLE legacy_ingest_events ADD COLUMN superseded_heartbeat BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE legacy_ingest_events ADD COLUMN history_only BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX idx_event_heartbeat_day ON legacy_ingest_events(tenant_id,device_id,heartbeat_day,superseded_heartbeat,observed_at);
