CREATE TABLE tool_read_grants (
    id VARCHAR(36) PRIMARY KEY,
    creator_id VARCHAR(64) NOT NULL REFERENCES app_users(id),
    request_key VARCHAR(128) NOT NULL,
    name VARCHAR(100) NOT NULL,
    token_digest VARCHAR(64) NOT NULL UNIQUE,
    tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id),
    place_id VARCHAR(64), device_id VARCHAR(64),
    topic VARCHAR(32) NOT NULL, fields TEXT NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    status VARCHAR(12) NOT NULL CHECK(status IN ('ACTIVE','DISABLED','REVOKED')),
    revision BIGINT NOT NULL DEFAULT 0,
    UNIQUE (creator_id,request_key), CHECK(place_id IS NULL OR device_id IS NULL)
);
CREATE TABLE tool_read_log (
    id VARCHAR(36) PRIMARY KEY, grant_id VARCHAR(36) NOT NULL REFERENCES tool_read_grants(id),
    occurred_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    from_date DATE, to_date DATE, table_no INTEGER NOT NULL, page_no INTEGER NOT NULL,
    outcome VARCHAR(16) NOT NULL
);
CREATE INDEX idx_tool_log ON tool_read_log(grant_id,occurred_at);
INSERT INTO user_permissions(user_id,permission)
    SELECT id,'tool-access:write' FROM app_users WHERE is_protected=TRUE AND user_type='PLATFORM';
