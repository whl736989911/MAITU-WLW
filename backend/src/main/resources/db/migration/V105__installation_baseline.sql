-- A snapshot is not evidence of an installation time. Never coalesce equal descriptions.
INSERT INTO installation_points(id,tenant_id,place_id,address)
SELECT d.id,d.tenant_id,d.place_id,d.address FROM devices d
JOIN places p ON p.id=d.place_id AND p.tenant_id=d.tenant_id AND p.archived_at IS NULL
WHERE d.archived_at IS NULL AND d.is_simulated=FALSE AND TRIM(d.address)<>''
-- Older imports fell back to the tree label or device name when the address was missing.
AND TRIM(d.address)<>TRIM(p.name) AND TRIM(d.address)<>TRIM(d.name);

INSERT INTO device_assignments(id,tenant_id,device_id,kind,point_id,place_id,address,action,operation_id)
SELECT d.id,d.tenant_id,d.id,CASE WHEN p.id IS NULL THEN 'UNKNOWN' ELSE 'POINT' END,
       p.id,d.place_id,d.address,'BASELINE',d.id
FROM devices d LEFT JOIN installation_points p ON p.id=d.id AND p.tenant_id=d.tenant_id
WHERE d.archived_at IS NULL AND d.is_simulated=FALSE;
UPDATE devices SET assignment_kind='UNKNOWN' WHERE id IN (SELECT device_id FROM device_assignments WHERE kind='UNKNOWN');

INSERT INTO user_permissions(user_id,permission)
SELECT u.id,k.permission FROM app_users u CROSS JOIN (VALUES ('installation:lock'),('installation:unlock'),('installation:maintenance'),('installation:archive')) AS k(permission)
WHERE u.user_type='PLATFORM' AND u.is_protected=TRUE
AND NOT EXISTS (SELECT 1 FROM user_permissions p WHERE p.user_id=u.id AND p.permission=k.permission);
