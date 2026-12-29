-- Anomaly events are derived on read (010/066); maintenance work can associate multiple anomaly events
-- without changing their recovery facts or physical/device state. No anomaly status is stored or cleared here.
CREATE TABLE maintenance_record_anomalies (
    record_id VARCHAR(36) NOT NULL REFERENCES field_maintenance_records(id),
    tenant_id VARCHAR(64) NOT NULL,
    anomaly_id VARCHAR(64) NOT NULL,
    linked_by VARCHAR(64) REFERENCES app_users(id),
    linked_at TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (record_id, anomaly_id)
);
CREATE INDEX idx_maintenance_anomaly_record ON maintenance_record_anomalies(tenant_id, record_id);
CREATE INDEX idx_maintenance_anomaly_anomaly ON maintenance_record_anomalies(tenant_id, anomaly_id);
