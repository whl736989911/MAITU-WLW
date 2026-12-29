-- A vendor alarm/fault id is reliable only within its source resource. Keep one state row per
-- (external_device_id, source id) so another resource reporting the same id is not rejected/merged.
CREATE TABLE hikvision_alarm_state_v109 (
    source_alarm_id VARCHAR(128) NOT NULL,
    external_device_id VARCHAR(128) NOT NULL,
    local_alarm_id VARCHAR(64),
    source_code VARCHAR(64),
    source_start_time TIMESTAMP WITH TIME ZONE,
    source_stop_time TIMESTAMP WITH TIME ZONE,
    latest_raw_id VARCHAR(64) NOT NULL REFERENCES hikvision_raw_records(id),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY(external_device_id, source_alarm_id)
);
INSERT INTO hikvision_alarm_state_v109(source_alarm_id,external_device_id,local_alarm_id,source_code,source_start_time,source_stop_time,latest_raw_id,updated_at)
 SELECT source_alarm_id,external_device_id,local_alarm_id,source_code,source_start_time,source_stop_time,latest_raw_id,updated_at FROM hikvision_alarm_state;
DROP TABLE hikvision_alarm_state;
ALTER TABLE hikvision_alarm_state_v109 RENAME TO hikvision_alarm_state;

CREATE TABLE hikvision_fault_state_v109 (
    source_fault_id VARCHAR(128) NOT NULL,
    external_device_id VARCHAR(128) NOT NULL,
    normalized_event_id VARCHAR(64),
    source_code VARCHAR(64),
    source_label VARCHAR(200),
    source_start_time TIMESTAMP WITH TIME ZONE,
    source_stop_time TIMESTAMP WITH TIME ZONE,
    source_recovered BOOLEAN,
    latest_raw_id VARCHAR(64) NOT NULL REFERENCES hikvision_raw_records(id),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY(external_device_id, source_fault_id)
);
INSERT INTO hikvision_fault_state_v109(source_fault_id,external_device_id,normalized_event_id,source_code,source_label,source_start_time,source_stop_time,source_recovered,latest_raw_id,updated_at)
 SELECT source_fault_id,external_device_id,normalized_event_id,source_code,source_label,source_start_time,source_stop_time,source_recovered,latest_raw_id,updated_at FROM hikvision_fault_state;
DROP TABLE hikvision_fault_state;
ALTER TABLE hikvision_fault_state_v109 RENAME TO hikvision_fault_state;
CREATE UNIQUE INDEX idx_hikvision_fault_event ON hikvision_fault_state(normalized_event_id);
