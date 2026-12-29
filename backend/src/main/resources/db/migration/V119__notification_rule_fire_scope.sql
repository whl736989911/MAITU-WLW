-- Fire receiving rules can target a whole unit, a place subtree, or one installation point.
-- Existing real rules keep matching their whole unit; historical fault rules remain readable but are not extended.
ALTER TABLE notification_rules ADD COLUMN scope_type VARCHAR(16) DEFAULT 'UNIT' NOT NULL;
ALTER TABLE notification_rules ADD COLUMN place_id VARCHAR(64);
ALTER TABLE notification_rules ADD COLUMN point_id VARCHAR(64);
ALTER TABLE notification_rules ADD CONSTRAINT chk_notification_rules_scope CHECK (
    (scope_type='UNIT' AND place_id IS NULL AND point_id IS NULL)
    OR (scope_type='PLACE' AND place_id IS NOT NULL AND point_id IS NULL)
    OR (scope_type='POINT' AND place_id IS NOT NULL AND point_id IS NOT NULL)
);
CREATE INDEX idx_notification_rules_scope ON notification_rules(tenant_id,event_scope,scope_type,place_id,point_id);
