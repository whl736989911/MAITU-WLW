-- V116: platform defaults and per-unit overrides for alarm merge/review/reminder policy.
-- Existing alarm_merge_policies stays as the rule-flow-compatible unit projection. Existing open alarm groups
-- are never rewritten by a configuration change; effective values are captured by newly created groups only.

CREATE TABLE alarm_merge_platform_defaults (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    mode VARCHAR(16) NOT NULL DEFAULT 'GAP' CHECK (mode IN ('GAP', 'FIXED')),
    gap_seconds INTEGER NOT NULL DEFAULT 300 CHECK (gap_seconds BETWEEN 1 AND 604800),
    fixed_seconds INTEGER NOT NULL DEFAULT 600 CHECK (fixed_seconds BETWEEN 1 AND 604800),
    repeat_seconds INTEGER NOT NULL DEFAULT 600 CHECK (repeat_seconds BETWEEN 1 AND 604800),
    review_seconds INTEGER NOT NULL DEFAULT 1800 CHECK (review_seconds BETWEEN 1 AND 604800),
    revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
    updated_by VARCHAR(64),
    updated_at TIMESTAMP WITH TIME ZONE
);
INSERT INTO alarm_merge_platform_defaults(id) VALUES (1);

CREATE TABLE alarm_merge_unit_overrides (
    tenant_id VARCHAR(64) PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    mode VARCHAR(16) CHECK (mode IS NULL OR mode IN ('GAP', 'FIXED')),
    gap_seconds INTEGER CHECK (gap_seconds IS NULL OR gap_seconds BETWEEN 1 AND 604800),
    fixed_seconds INTEGER CHECK (fixed_seconds IS NULL OR fixed_seconds BETWEEN 1 AND 604800),
    repeat_seconds INTEGER CHECK (repeat_seconds IS NULL OR repeat_seconds BETWEEN 1 AND 604800),
    review_seconds INTEGER CHECK (review_seconds IS NULL OR review_seconds BETWEEN 1 AND 604800),
    revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
    updated_by VARCHAR(64) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE alarm_merge_policy_state (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1)
);
INSERT INTO alarm_merge_policy_state(id) VALUES (1);

CREATE TABLE alarm_merge_policy_changes (
    id VARCHAR(64) PRIMARY KEY,
    scope VARCHAR(16) NOT NULL CHECK (scope IN ('PLATFORM', 'UNIT')),
    tenant_id VARCHAR(64),
    scope_revision BIGINT NOT NULL CHECK (scope_revision >= 0),
    effective_revision BIGINT NOT NULL CHECK (effective_revision >= 1),
    mode VARCHAR(16) NOT NULL CHECK (mode IN ('GAP', 'FIXED')),
    gap_seconds INTEGER NOT NULL CHECK (gap_seconds BETWEEN 1 AND 604800),
    fixed_seconds INTEGER NOT NULL CHECK (fixed_seconds BETWEEN 1 AND 604800),
    repeat_seconds INTEGER NOT NULL CHECK (repeat_seconds BETWEEN 1 AND 604800),
    review_seconds INTEGER NOT NULL CHECK (review_seconds BETWEEN 1 AND 604800),
    reason VARCHAR(1000) NOT NULL,
    updated_by VARCHAR(64) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    CHECK ((scope = 'PLATFORM' AND tenant_id IS NULL) OR (scope = 'UNIT' AND tenant_id IS NOT NULL))
);
CREATE INDEX idx_alarm_merge_changes_time ON alarm_merge_policy_changes(scope, tenant_id, updated_at DESC);
CREATE INDEX idx_alarm_merge_changes_tenant ON alarm_merge_policy_changes(tenant_id, updated_at DESC);

-- Preserve existing explicit per-unit grouping windows as unit overrides (the old model only captured interval grouping).
INSERT INTO alarm_merge_unit_overrides(tenant_id, mode, gap_seconds, revision, updated_by, updated_at)
SELECT tenant_id, 'GAP', window_seconds, 1, updated_by, updated_at
FROM alarm_merge_policies
WHERE enabled = TRUE AND window_seconds IS NOT NULL;
