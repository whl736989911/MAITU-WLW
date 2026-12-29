-- V114: reminder rounds replace the legacy timer occurrence key; keep historical attempts and claims idempotent.
UPDATE alarm_notification_claims SET occurrence_key='ROUND:1' WHERE occurrence_key='INITIAL';
UPDATE notification_provider_attempts SET occurrence_key='ROUND:1' WHERE occurrence_key='INITIAL' AND event_kind='FIRE' AND source_kind='ALARM';
CREATE INDEX idx_alarms_notification_due ON alarms(event_type,reminder_due,history_only,occurred_at,id);
