ALTER TABLE sessions ADD COLUMN client_kind VARCHAR(24);

CREATE TABLE system_performance_samples (
    node_name VARCHAR(255) NOT NULL,
    sampled_at TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY(node_name,sampled_at),
    cpu_percent DOUBLE PRECISION,
    memory_percent DOUBLE PRECISION
);

CREATE INDEX idx_performance_expiry ON system_performance_samples(sampled_at);

CREATE TABLE system_storage_daily (
    node_name VARCHAR(255) NOT NULL,
    sample_day DATE NOT NULL,
    PRIMARY KEY(node_name,sample_day),
    sampled_at TIMESTAMP WITH TIME ZONE NOT NULL,
    database_bytes BIGINT,
    data_used_bytes BIGINT,
    backup_used_bytes BIGINT
);
