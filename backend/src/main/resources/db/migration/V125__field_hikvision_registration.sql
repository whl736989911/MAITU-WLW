-- Field/H5 and management Hikvision registration configuration and replacement stock landing.
-- The unified cloud unit and model registration parameters are configuration only; no credentials
-- are stored here and no verified device identity is inferred from defaults.
CREATE TABLE hikvision_registration_models (
    id VARCHAR(64) PRIMARY KEY,
    model VARCHAR(100) NOT NULL,
    device_type INTEGER NOT NULL CHECK(device_type >= 1),
    communication_type INTEGER NOT NULL CHECK(communication_type >= 1),
    access_mode INTEGER CHECK(access_mode IS NULL OR access_mode >= 1),
    producter_id INTEGER CHECK(producter_id IS NULL OR producter_id >= 1),
    product_model_id INTEGER CHECK(product_model_id IS NULL OR product_model_id >= 1),
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    revision BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_by VARCHAR(64) NOT NULL REFERENCES app_users(id)
);
CREATE INDEX idx_hikvision_registration_model_default ON hikvision_registration_models(is_default);

CREATE TABLE hikvision_registration_config (
    id INTEGER PRIMARY KEY CHECK(id=1),
    vendor_unit_id VARCHAR(64),
    revision BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_by VARCHAR(64) NOT NULL REFERENCES app_users(id),
    CHECK (vendor_unit_id IS NULL OR (LENGTH(TRIM(vendor_unit_id)) BETWEEN 1 AND 64 AND vendor_unit_id = TRIM(vendor_unit_id)))
);

ALTER TABLE device_registrations ADD COLUMN landing_kind VARCHAR(16) NOT NULL DEFAULT 'POINT'
    CHECK (landing_kind IN ('POINT','MAINTENANCE'));
ALTER TABLE device_registrations ADD COLUMN replacement_device_id VARCHAR(64) REFERENCES devices(id);
ALTER TABLE device_registrations ADD COLUMN point_id VARCHAR(64);
ALTER TABLE device_registrations ADD COLUMN point_revision BIGINT;
ALTER TABLE device_registrations ADD COLUMN confirm_add BOOLEAN;
CREATE INDEX idx_device_registrations_replacement ON device_registrations(replacement_device_id);
