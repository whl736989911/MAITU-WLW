package com.fireplatform.deviceservice;

import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.CoordinationFence;
import com.fireplatform.identity.FieldAccess;
import com.fireplatform.identity.ManagementGuard;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.DeviceAccessScope;
import com.fireplatform.shared.IdempotencyStore;
import com.fireplatform.shared.InstallationHistory;
import com.fireplatform.shared.TransactionRequirements;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Orchestrates field/management Hikvision new-machine registration on top of the existing registration
 * tables and transactions. A replacement registration is landed as a unit-local MAINTENANCE spare without
 * touching the original installation point or appending an ordinary maintenance fact; the existing
 * spare/replace operation performs the same-point replacement afterwards.
 */
@Service
public class HikvisionDeviceRegistrationWorkflow {
    public record OriginalView(String deviceId, String tenantId, String tenantName, String name, String deviceEui,
                               String placeId, String placeName, String pointId, String address, long revision) { }
    public record Options(String vendorUnitId, HikvisionRegistrationConfigService.Model defaultModel,
                          List<HikvisionRegistrationConfigService.Model> models, OriginalView original) { }
    private record Target(String tenantId, String placeId, String originalId, String originalSerial, boolean stock,
                          String pointId, Long pointRevision, Boolean confirmAdd, Long expectedRevision,
                          OriginalView original) { }
    private record Existing(String id, String tenantId, String placeId, String landingKind,
                            String replacementDeviceId) { }
    private record OriginalInfo(String deviceId, String tenantId, String placeId, String pointId,
                                String address, long revision, String serial) { }

    private enum Mode { FIELD, MANAGEMENT }

    private final JdbcTemplate jdbc;
    private final DeviceRegistrationService registrations;
    private final HikvisionRegistrationConfigService configs;
    private final FieldAccess fieldAccess;
    private final DeviceAccessScope scopes;
    private final ManagementGuard guard;
    private final CoordinationFence coordination;
    private final IdempotencyStore idem;
    private final TransactionTemplate transactions;

    public HikvisionDeviceRegistrationWorkflow(JdbcTemplate jdbc, DeviceRegistrationService registrations,
                                               HikvisionRegistrationConfigService configs, FieldAccess fieldAccess,
                                               DeviceAccessScope scopes, ManagementGuard guard,
                                               CoordinationFence coordination, IdempotencyStore idem,
                                               TransactionTemplate transactions) {
        this.jdbc = jdbc; this.registrations = registrations; this.configs = configs; this.fieldAccess = fieldAccess;
        this.scopes = scopes; this.guard = guard; this.coordination = coordination; this.idem = idem;
        this.transactions = transactions;
    }

    // ---------------- reads / defaults ----------------

    @Transactional(readOnly = true)
    public Options fieldOptions(AuthService.Identity actor, String deviceId) {
        fieldAccess.require(actor, "device:read");
        OriginalView original = null;
        String id = blank(deviceId);
        if (id != null) {
            String tenant = fieldAccess.tenant(id);
            fieldAccess.requireDevice(actor, tenant, id);
            var current = InstallationHistory.current(jdbc, tenant, id);
            if (current != null && current.placeId() != null)
                fieldAccess.requirePlace(actor, tenant, current.placeId());
            original = originalView(tenant, id, current);
        }
        return options(original);
    }

    @Transactional(readOnly = true)
    public Options managementOptions(AuthService.Identity actor, String tenantHeader, String deviceId) {
        OriginalView original = null;
        String id = blank(deviceId);
        if (id != null) {
            var rows = jdbc.query("SELECT tenant_id FROM devices WHERE id=?", (rs, n) -> rs.getString(1), id);
            if (rows.isEmpty()) throw ApiError.missing();
            String tenant = rows.getFirst();
            if (blank(tenantHeader) != null && !tenantHeader.equals(tenant))
                throw ApiError.bad("单位必须取自原设备实际归属");
            scopes.requireDevice(actor.user().id(), tenant, id);
            var current = InstallationHistory.current(jdbc, tenant, id);
            if (current != null && current.placeId() != null)
                scopes.requirePlace(actor.user().id(), tenant, current.placeId());
            original = originalView(tenant, id, current);
        }
        return options(original);
    }

    private Options options(OriginalView original) {
        var config = configs.config();
        var list = configs.models();
        var defaultModel = list.items().stream().filter(item -> item.id().equals(config.defaultModelId()))
            .findFirst().orElse(null);
        return new Options(config.vendorUnitId(), defaultModel, list.items(), original);
    }

    private OriginalView originalView(String tenant, String deviceId, InstallationHistory.Current current) {
        var rows = jdbc.query("SELECT d.name,d.device_eui,d.tenant_id,t.name,d.place_id,p.name,d.revision "
                + "FROM devices d JOIN tenants t ON t.id=d.tenant_id "
                + "LEFT JOIN places p ON p.id=d.place_id AND p.tenant_id=d.tenant_id WHERE d.id=? AND d.tenant_id=?",
            (rs, n) -> new Object[]{rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4),
                rs.getString(5), rs.getString(6), rs.getLong(7)}, deviceId, tenant);
        if (rows.isEmpty()) throw ApiError.missing();
        Object[] row = rows.getFirst();
        String pointId = null, address = current == null ? null : current.address();
        if (current != null && current.pointId() != null) {
            var points = jdbc.query("SELECT address FROM installation_points WHERE id=? AND tenant_id=?",
                (rs, n) -> rs.getString(1), current.pointId(), tenant);
            if (!points.isEmpty()) {
                pointId = current.pointId();
                address = points.getFirst();
            }
        }
        String placeId = current != null && current.placeId() != null ? current.placeId() : (String) row[4];
        String placeName = (String) row[5];
        if (placeId != null) {
            var names = jdbc.query("SELECT name FROM places WHERE id=? AND tenant_id=?", (rs, n) -> rs.getString(1), placeId, tenant);
            if (!names.isEmpty()) placeName = names.getFirst();
        }
        return new OriginalView(deviceId, tenant, (String) row[3], (String) row[0], (String) row[1],
            placeId, placeName, pointId, address, ((Number) row[6]).longValue());
    }

    // ---------------- registration submit ----------------

    public DeviceServiceModels.RegistrationDetail submitField(AuthService.Identity actor, String key,
                                                              DeviceServiceInputs.CreateRegistration input, String requestId) {
        return submit(actor, Mode.FIELD, null, key, input, requestId);
    }

    public DeviceServiceModels.RegistrationDetail submitManagement(AuthService.Identity actor, String tenantHeader,
                                                                   String key,
                                                                   DeviceServiceInputs.CreateRegistration input, String requestId) {
        if (tenantHeader == null || tenantHeader.isBlank()) throw ApiError.bad("管理端必须明确选择单位");
        return submit(actor, Mode.MANAGEMENT, tenantHeader, key, input, requestId);
    }

    private DeviceServiceModels.RegistrationDetail submit(AuthService.Identity actor, Mode mode, String tenantHeader,
                                                          String key, DeviceServiceInputs.CreateRegistration input,
                                                          String requestId) {
        idem.validateKey(key);
        String fingerprint = idem.fingerprint(List.of(mode.name(), tenantHeader == null ? "" : tenantHeader, input));
        String operation = submitOperation(mode);
        var replay = idem.replay(actor.user().id(), operation, key, fingerprint, DeviceServiceModels.IdResult.class);
        if (replay != null) return replaySubmit(actor, mode, replay.id(), key, requestId);
        Target target = resolveTarget(actor, mode, tenantHeader, input);
        DeviceServiceInputs.CreateRegistration normalized = normalize(input, mode == Mode.FIELD, target);
        String id = findOrCreate(actor, mode, tenantHeader, key, normalized, target, requestId);
        DeviceServiceModels.RegistrationDetail detail = drive(actor, mode, id, key, normalized, target, requestId);
        saveIdem(actor, mode, operation, key, fingerprint, id);
        return detail;
    }

    private DeviceServiceModels.RegistrationDetail replaySubmit(AuthService.Identity actor, Mode mode, String id,
                                                                String key, String requestId) {
        DeviceServiceModels.RegistrationDetail detail = readDetail(actor, mode, id);
        String status = detail.registration().status();
        String cloud = detail.registration().cloudState();
        if ("COMMISSIONED".equals(status)) return detail;
        if ("SUCCEEDED".equals(cloud) || "CLOUD_REGISTERED".equals(status)) {
            return landExisting(actor, mode, id, key, requestId);
        }
        if (isCloudUncertain(status, cloud)) {
            try {
                detail = reconcileInternal(actor, mode, id, requestId);
            } catch (ApiError failure) {
                if ("REGISTRATION_IN_FLIGHT".equals(failure.code)) return readDetail(actor, mode, id);
                throw failure;
            }
            if ("SUCCEEDED".equals(detail.registration().cloudState())
                || "CLOUD_REGISTERED".equals(detail.registration().status()))
                return landExisting(actor, mode, id, key, requestId);
            return detail;
        }
        return detail;
    }

    private DeviceServiceModels.RegistrationDetail drive(AuthService.Identity actor, Mode mode, String id,
                                                         String key, DeviceServiceInputs.CreateRegistration normalized,
                                                         Target target, String requestId) {
        DeviceServiceModels.RegistrationDetail detail = readDetail(actor, mode, id);
        String status = detail.registration().status();
        String cloud = detail.registration().cloudState();
        if ("COMMISSIONED".equals(status)) return detail;
        if ("SUCCEEDED".equals(cloud) || "CLOUD_REGISTERED".equals(status)) {
            return land(actor, mode, id, key, normalized, target, detail.acceptanceNote(), requestId);
        }
        if (isCloudUncertain(status, cloud)) {
            try {
                detail = reconcileInternal(actor, mode, id, requestId);
            } catch (ApiError failure) {
                if ("REGISTRATION_IN_FLIGHT".equals(failure.code)) return readDetail(actor, mode, id);
                throw failure;
            }
            if ("SUCCEEDED".equals(detail.registration().cloudState())
                || "CLOUD_REGISTERED".equals(detail.registration().status()))
                return land(actor, mode, id, key, normalized, target, detail.acceptanceNote(), requestId);
            return detail;
        }
        if ("DRAFT".equals(status) || "FAILED".equals(status)
            || "NOT_ATTEMPTED".equals(cloud) || "FAILED".equals(cloud)) {
            detail = mode == Mode.FIELD
                ? registrations.resumeForField(actor, id, requestId)
                : registrations.resume(actor, id, requestId);
            if ("SUCCEEDED".equals(detail.registration().cloudState())
                || "CLOUD_REGISTERED".equals(detail.registration().status()))
                return land(actor, mode, id, key, normalized, target, detail.acceptanceNote(), requestId);
            return detail;
        }
        return detail;
    }

    private boolean isCloudUncertain(String status, String cloud) {
        return "UNKNOWN".equals(cloud) || "IN_FLIGHT".equals(cloud)
            || "UNKNOWN".equals(status) || "CLOUD_PENDING".equals(status);
    }

    private Target resolveTarget(AuthService.Identity actor, Mode mode, String tenantHeader,
                                 DeviceServiceInputs.CreateRegistration input) {
        if (!"NEW_VENDOR".equals(input.mode()) || !"HIKVISION_FIRECLOUD".equals(input.driverKey()))
            throw ApiError.bad("仅支持海康云新增新机登记");
        if (mode == Mode.FIELD) {
            if (input.vendorPayload() != null && !input.vendorPayload().isNull())
                throw ApiError.bad("现场登记不能提交厂商原始载荷");
            if (blank(input.verificationCode()) != null)
                throw ApiError.bad("现场登记不接受或透传验证码");
            if (blank(input.externalDeviceId()) != null)
                throw ApiError.bad("现场登记不能指定厂商设备标识");
            if (blank(input.productVersionId()) != null)
                throw ApiError.bad("现场登记不能自行指定产品版本");
            if (input.autoAddChannel() != null)
                throw ApiError.bad("现场登记不能自定义厂商通道参数");
        }
        String serial = input.externalSerial();
        if (serial == null || !serial.matches(mode == Mode.FIELD ? "[\\x21-\\x7e]{1,64}" : "[\\x21-\\x7e]{1,200}"))
            throw ApiError.bad("设备编号格式无效");
        return transactions.execute(status -> {
            coordination.lock();
            if (mode == Mode.FIELD) fieldAccess.begin(actor, "device:write");
            else guard.begin(actor, "device:write", tenantHeader, "management");
            boolean stock = blank(input.originalDeviceId()) != null;
            if (Boolean.TRUE.equals(input.intoMaintenance()) != stock)
                throw ApiError.bad("换机登记必须同时明确原设备和维护备机落地");
            if (stock) {
                String originalId = blank(input.originalDeviceId());
                String actualTenant;
                if (mode == Mode.FIELD) {
                    actualTenant = fieldAccess.tenant(originalId);
                    fieldAccess.requireDevice(actor, actualTenant, originalId);
                } else {
                    var rows = jdbc.query("SELECT tenant_id FROM devices WHERE id=?", (rs, n) -> rs.getString(1), originalId);
                    if (rows.isEmpty()) throw ApiError.missing();
                    actualTenant = rows.getFirst();
                    if (!actualTenant.equals(tenantHeader))
                        throw ApiError.bad("单位必须取自原设备实际归属");
                    scopes.requireDevice(actor.user().id(), actualTenant, originalId);
                }
                String providedTenant = blank(input.tenantId());
                if (providedTenant != null && !providedTenant.equals(actualTenant))
                    throw ApiError.bad("单位必须取自原设备实际归属");
                OriginalInfo original = loadOriginal(actor, mode, originalId, input.expectedRevision());
                String providedPlace = blank(input.placeId());
                if (providedPlace != null && !providedPlace.equals(original.placeId()))
                    throw ApiError.conflict("ORIGINAL_POINT_CHANGED", "安装点必须取自原设备实际安装点，请重新核对");
                if (blank(input.pointId()) != null || input.pointRevision() != null || input.confirmAdd() != null)
                    throw ApiError.bad("换机备机登记不能指定普通安装点");
                OriginalView view = originalView(actualTenant, originalId, InstallationHistory.current(jdbc, actualTenant, originalId));
                return new Target(actualTenant, original.placeId(), originalId, original.serial(), true,
                    null, null, null, input.expectedRevision(), view);
            }
            String tenant = mode == Mode.FIELD ? blank(input.tenantId()) : tenantHeader;
            if (tenant == null) throw ApiError.bad("必须明确归属单位");
            if (mode == Mode.FIELD) {
                fieldAccess.requireTenant(actor, tenant);
            } else {
                String provided = blank(input.tenantId());
                if (provided != null && !provided.equals(tenant))
                    throw ApiError.bad("请求单位与请求头单位不一致");
            }
            String placeId = blank(input.placeId());
            if (placeId == null) throw ApiError.bad("必须明确归属位置");
            if (placeName(tenant, placeId) == null)
                throw ApiError.bad("位置不存在、不属于当前单位或已归档");
            if (mode == Mode.FIELD) fieldAccess.requirePlace(actor, tenant, placeId);
            else scopes.requirePlace(actor.user().id(), tenant, placeId);
            String pointId = blank(input.pointId());
            if (pointId != null || input.pointRevision() != null || input.confirmAdd() != null) {
                if (pointId == null) throw ApiError.bad("提供点位版本或增装确认时必须选择安装点");
                validatePointTarget(tenant, placeId, pointId, input.pointRevision(), input.confirmAdd(), input.location());
            }
            return new Target(tenant, placeId, null, null, false, pointId, input.pointRevision(),
                input.confirmAdd(), null, null);
        });
    }

    private OriginalInfo loadOriginal(AuthService.Identity actor, Mode mode, String deviceId, Long expectedRevision) {
        var rows = jdbc.query("SELECT id,tenant_id,revision,archived_at,is_simulated,device_eui FROM devices WHERE id=?",
            (rs, n) -> new Object[]{rs.getString(1), rs.getString(2), rs.getLong(3),
                rs.getObject(4, OffsetDateTime.class), rs.getBoolean(5), rs.getString(6)}, deviceId);
        if (rows.isEmpty()) throw ApiError.missing();
        Object[] row = rows.getFirst();
        String tenant = (String) row[1];
        if (row[3] != null || Boolean.TRUE.equals(row[4]))
            throw ApiError.conflict("ORIGINAL_DEVICE_UNAVAILABLE", "原设备已归档或不是可用真实设备");
        if (expectedRevision != null && ((Number) row[2]).longValue() != expectedRevision)
            throw ApiError.conflict("REVISION_CONFLICT", "原设备已变化，请重新核对");
        var current = InstallationHistory.current(jdbc, tenant, deviceId);
        if (current == null || current.pointId() == null)
            throw ApiError.conflict("POINT_REQUIRED", "原设备安装点未确认，不能登记换机备机");
        var point = InstallationHistory.point(jdbc, tenant, current.pointId(), false);
        if (point.retiredAt() != null)
            throw ApiError.conflict("ORIGINAL_POINT_CHANGED", "原设备安装点已撤销，请重新核对");
        if (mode == Mode.FIELD) fieldAccess.requirePlace(actor, tenant, point.placeId());
        else scopes.requirePlace(actor.user().id(), tenant, point.placeId());
        return new OriginalInfo(deviceId, tenant, point.placeId(), point.id(), point.address(),
            ((Number) row[2]).longValue(), (String) row[5]);
    }

    private void validatePointTarget(String tenant, String placeId, String pointId, Long pointRevision,
                                     Boolean confirmAdd, String address) {
        var point = InstallationHistory.point(jdbc, tenant, pointId, false);
        if (point.retiredAt() != null) throw ApiError.missing();
        if (!point.placeId().equals(placeId)) throw ApiError.bad("安装点不属于所选位置");
        if (address != null && !address.isBlank() && !address.trim().equals(point.address()))
            throw ApiError.bad("安装地址与所选安装点不一致");
        if (point.locked()) throw ApiError.conflict("POINT_LOCKED", "安装点已锁定，只允许原点等量换机");
        if (point.activeCount() > 0 && !Boolean.TRUE.equals(confirmAdd))
            throw ApiError.conflict("POINT_OCCUPIED", "已有在用设备，请确认增装");
        if (pointRevision == null) throw ApiError.bad("选择已有安装点必须提供点位版本");
        if (point.revision() != pointRevision)
            throw ApiError.conflict("REVISION_CONFLICT", "安装点已变化，请重新核对");
    }

    private DeviceServiceInputs.CreateRegistration normalize(DeviceServiceInputs.CreateRegistration input,
                                                             boolean field, Target target) {
        var config = configs.config();
        var list = configs.models();
        String unit = config.vendorUnitId();
        if (unit == null || unit.isBlank())
            throw ApiError.bad("未配置统一海康云单位，不能发起云端新增");
        String inputUnit = blank(input.vendorUnitId());
        if (inputUnit != null && !inputUnit.equals(unit))
            throw ApiError.bad("海康云目标单位必须使用统一配置");
        String model = blank(input.deviceModel());
        Integer type = input.deviceType();
        Integer communication = input.communicationType();
        Integer access = input.accessMode();
        Integer producer = input.producterId();
        Integer productModel = input.productModelId();
        HikvisionRegistrationConfigService.Model selected = null;
        if (model == null) {
            selected = list.items().stream().filter(item -> item.id().equals(config.defaultModelId()))
                .findFirst().orElse(null);
            if (selected == null) throw ApiError.bad("未配置默认海康型号，不能发起云端新增");
        } else {
            List<HikvisionRegistrationConfigService.Model> candidates = new ArrayList<>();
            for (var item : list.items()) {
                if (!item.model().equals(model)) continue;
                if (type != null && item.deviceType() != type) continue;
                if (communication != null && item.communicationType() != communication) continue;
                candidates.add(item);
            }
            if (candidates.size() > 1)
                throw ApiError.conflict("HIKVISION_MODEL_AMBIGUOUS", "海康型号登记参数不唯一，请明确选择型号");
            if (!candidates.isEmpty()) selected = candidates.getFirst();
            if (selected == null && field)
                throw ApiError.bad("所选海康型号未配置登记参数，请从可用型号选择");
        }
        if (selected != null) {
            if (input.accessMode() != null && !input.accessMode().equals(selected.accessMode()))
                throw ApiError.bad("海康型号接入方式与已配置型号不符");
            if (input.producterId() != null && !input.producterId().equals(selected.producterId()))
                throw ApiError.bad("海康型号厂商ID与已配置型号不符");
            if (input.productModelId() != null && !input.productModelId().equals(selected.productModelId()))
                throw ApiError.bad("海康型号产品型号ID与已配置型号不符");
            model = selected.model();
            if (type == null) type = selected.deviceType();
            if (communication == null) communication = selected.communicationType();
            if (access == null) access = selected.accessMode();
            if (producer == null) producer = selected.producterId();
            if (productModel == null) productModel = selected.productModelId();
        }
        if (model == null || type == null || communication == null)
            throw ApiError.bad("海康型号登记参数不完整");
        if (field) {
            int finalType = type, finalCommunication = communication;
            String finalModel = model;
            boolean exact = list.items().stream().anyMatch(item -> item.model().equals(finalModel)
                && item.deviceType() == finalType && item.communicationType() == finalCommunication);
            if (!exact) throw ApiError.bad("所选海康型号登记参数未配置");
        }
        String name = blank(input.deviceName());
        if (name == null) name = input.externalSerial();
        return new DeviceServiceInputs.CreateRegistration(input.mode(), input.driverKey(), input.externalSerial(),
            name, model, type, communication, access, producer, productModel, unit, input.verificationCode(),
            input.location(), input.latitude(), input.longitude(), input.autoAddChannel(), input.externalDeviceId(),
            input.vendorPayload(), target.tenantId(), target.placeId(), input.productVersionId(),
            target.originalId(), target.expectedRevision(), target.stock(), target.pointId(),
            target.pointRevision(), target.confirmAdd());
    }

    private String findOrCreate(AuthService.Identity actor, Mode mode, String tenantHeader, String key,
                                DeviceServiceInputs.CreateRegistration input, Target target, String requestId) {
        String serial = input.externalSerial();
        if (target.stock()) {
            var committed = jdbc.query("SELECT r.id FROM device_registrations r JOIN devices d ON d.id=r.device_id "
                    + "WHERE r.driver_key='HIKVISION_FIRECLOUD' AND r.external_serial=? AND r.status='COMMISSIONED' "
                    + "AND r.landing_kind='MAINTENANCE' AND r.tenant_id=? AND r.replacement_device_id=? "
                    + "AND d.tenant_id=? AND d.assignment_kind='MAINTENANCE' AND d.archived_at IS NULL AND d.identity_slot='ACTIVE' "
                    + "ORDER BY r.commissioned_at DESC,r.id DESC",
                (rs, n) -> rs.getString(1), serial, target.tenantId(), target.originalId(), target.tenantId());
            if (!committed.isEmpty()) return committed.getFirst();
        }
        long used = jdbc.queryForObject("SELECT (SELECT COUNT(*) FROM devices WHERE device_eui=?) "
            + "+ (SELECT COUNT(*) FROM device_aliases WHERE alias_value=?)", Long.class, serial, serial);
        if (used != 0) throw ApiError.conflict("DEVICE_EUI_CONFLICT", "设备编号已登记，请核对本单位维护备机或已有档案");
        Existing existing = findExisting(serial, target);
        if (existing != null) {
            alignExisting(actor, mode, tenantHeader, existing, target);
            return existing.id();
        }
        try {
            return mode == Mode.FIELD
                ? registrations.createForField(actor, key, input, requestId).registration().id()
                : registrations.create(actor, tenantHeader, key, input, requestId).registration().id();
        } catch (ApiError failure) {
            if (!"REGISTRATION_EXISTS".equals(failure.code)) throw failure;
            Existing raced = findExisting(serial, target);
            if (raced == null) throw failure;
            return raced.id();
        }
    }

    private Existing findExisting(String serial, Target target) {
        var rows = jdbc.query("SELECT id,tenant_id,place_id,landing_kind,replacement_device_id FROM device_registrations "
                + "WHERE driver_key='HIKVISION_FIRECLOUD' AND external_serial=? AND status NOT IN ('COMMISSIONED','ABANDONED') "
                + "ORDER BY created_at DESC,id DESC",
            (rs, n) -> new Existing(rs.getString(1), rs.getString(2), rs.getString(3),
                rs.getString(4), rs.getString(5)), serial);
        if (rows.isEmpty()) return null;
        if (rows.size() > 1)
            throw ApiError.conflict("REGISTRATION_AMBIGUOUS", "该编号存在多条未完成登记单，请先核对原登记单");
        Existing existing = rows.getFirst();
        if (existing.tenantId() != null && !existing.tenantId().equals(target.tenantId()))
            throw ApiError.conflict("REGISTRATION_EXISTS", "该编号已在其他单位登记，不能重复开户");
        if (existing.tenantId() == null)
            throw ApiError.conflict("REGISTRATION_EXISTS", "该编号存在未归属的原登记单，请先由管理端核对");
        if (existing.placeId() != null && !existing.placeId().equals(target.placeId()))
            throw ApiError.conflict("REGISTRATION_TARGET_CHANGED", "该编号原登记位置与本次不一致，请核对原登记单");
        boolean existingStock = "MAINTENANCE".equals(existing.landingKind());
        if (target.stock()) {
            if (existing.replacementDeviceId() != null && !existing.replacementDeviceId().equals(target.originalId()))
                throw ApiError.conflict("REGISTRATION_TARGET_CHANGED", "该编号已用于其他原设备的换机登记");
        } else if (existingStock || existing.replacementDeviceId() != null) {
            throw ApiError.conflict("REGISTRATION_TARGET_CHANGED", "该编号正在办理换机备机登记，不能按普通新增继续");
        }
        return existing;
    }

    /** Persists the replacement target on an existing unfinished registration without creating a new cloud add. */
    private void alignExisting(AuthService.Identity actor, Mode mode, String tenantHeader, Existing existing, Target target) {
        if (!target.stock()) return;
        if ("MAINTENANCE".equals(existing.landingKind()) && target.originalId().equals(existing.replacementDeviceId())
            && target.tenantId().equals(existing.tenantId()) && target.placeId().equals(existing.placeId())) return;
        transactions.executeWithoutResult(status -> {
            coordination.lock();
            if (mode == Mode.FIELD) fieldAccess.begin(actor, "device:write");
            else guard.begin(actor, "device:write", tenantHeader, "management");
            jdbc.update("UPDATE device_registrations SET landing_kind='MAINTENANCE',replacement_device_id=?,"
                    + "tenant_id=COALESCE(tenant_id,?),place_id=COALESCE(place_id,?),point_id=NULL,"
                    + "point_revision=NULL,confirm_add=NULL,revision=revision+1 WHERE id=?",
                target.originalId(), target.tenantId(), target.placeId(), existing.id());
        });
    }

    private DeviceServiceModels.RegistrationDetail land(AuthService.Identity actor, Mode mode, String id, String key,
                                                        DeviceServiceInputs.CreateRegistration input, Target target,
                                                        String acceptanceNote, String requestId) {
        String note = blank(acceptanceNote);
        if (note == null) note = target.stock()
            ? "现场登记海康新机并转入本单位维护备机"
            : "现场新增设备登记";
        DeviceServiceInputs.CommissionRegistration commission = new DeviceServiceInputs.CommissionRegistration(
            target.tenantId(), target.placeId(), input.productVersionId(), null, null, note,
            input.deviceName(), input.location(), null, null, target.originalId(), target.expectedRevision(),
            target.stock(), target.stock() ? null : target.pointId(),
            target.stock() ? null : target.pointRevision(), target.stock() ? null : target.confirmAdd());
        return mode == Mode.FIELD
            ? registrations.commissionForField(actor, id, key, commission, requestId)
            : registrations.commission(actor, id, key, commission, requestId);
    }

    private DeviceServiceModels.RegistrationDetail landExisting(AuthService.Identity actor, Mode mode, String id,
                                                                String key, String requestId) {
        // Replaying the original submit continues the same registration; its original target facts are
        // preserved on the row, so local landing uses those facts without a new cloud write.
        var rows = jdbc.query("SELECT tenant_id,place_id,landing_kind,replacement_device_id,point_id,point_revision,confirm_add,product_version_id,device_name,location FROM device_registrations WHERE id=?",
            (rs, n) -> new Object[]{rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4),
                rs.getString(5), rs.getObject(6, Long.class), rs.getObject(7, Boolean.class),
                rs.getString(8), rs.getString(9), rs.getString(10)}, id);
        if (rows.isEmpty()) throw ApiError.missing();
        Object[] row = rows.getFirst();
        boolean stock = "MAINTENANCE".equals(row[2]);
        var commission = new DeviceServiceInputs.CommissionRegistration(
            (String) row[0], row[1] == null ? "" : (String) row[1], (String) row[7], null, null,
            stock ? "现场登记海康新机并转入本单位维护备机" : "现场新增设备登记",
            (String) row[8], (String) row[9], null, null, stock ? (String) row[3] : null, null,
            stock, stock ? null : (String) row[4], stock ? null : (Long) row[5],
            stock ? null : (Boolean) row[6]);
        return mode == Mode.FIELD
            ? registrations.commissionForField(actor, id, key, commission, requestId)
            : registrations.commission(actor, id, key, commission, requestId);
    }

    // ---------------- resume / reconcile / commission ----------------

    public DeviceServiceModels.RegistrationDetail resumeField(AuthService.Identity actor, String id, String key, String requestId) {
        return resume(actor, Mode.FIELD, id, key, requestId);
    }

    public DeviceServiceModels.RegistrationDetail resumeManagement(AuthService.Identity actor, String id, String key, String requestId) {
        return resume(actor, Mode.MANAGEMENT, id, key, requestId);
    }

    private DeviceServiceModels.RegistrationDetail resume(AuthService.Identity actor, Mode mode, String id,
                                                          String key, String requestId) {
        idem.validateKey(key);
        String operation = mode == Mode.FIELD ? "field-hikvision-resume" : "management-hikvision-resume";
        String fingerprint = idem.fingerprint(List.of(mode.name(), id));
        var replay = idem.replay(actor.user().id(), operation, key, fingerprint, DeviceServiceModels.IdResult.class);
        if (replay != null) {
            var detail = readDetail(actor, mode, replay.id());
            if (isCloudUncertain(detail.registration().status(), detail.registration().cloudState())) {
                try {
                    return reconcileInternal(actor, mode, replay.id(), requestId);
                } catch (ApiError failure) {
                    if ("REGISTRATION_IN_FLIGHT".equals(failure.code)) return detail;
                    throw failure;
                }
            }
            return detail;
        }
        var detail = mode == Mode.FIELD
            ? registrations.resumeForField(actor, id, requestId)
            : registrations.resume(actor, id, requestId);
        saveIdem(actor, mode, operation, key, fingerprint, id);
        return detail;
    }

    public DeviceServiceModels.RegistrationDetail reconcileField(AuthService.Identity actor, String id, String key, String requestId) {
        return reconcile(actor, Mode.FIELD, id, key, requestId);
    }

    public DeviceServiceModels.RegistrationDetail reconcileManagement(AuthService.Identity actor, String id, String key, String requestId) {
        return reconcile(actor, Mode.MANAGEMENT, id, key, requestId);
    }

    private DeviceServiceModels.RegistrationDetail reconcile(AuthService.Identity actor, Mode mode, String id,
                                                             String key, String requestId) {
        idem.validateKey(key);
        String operation = mode == Mode.FIELD ? "field-hikvision-reconcile" : "management-hikvision-reconcile";
        String fingerprint = idem.fingerprint(List.of(mode.name(), id));
        var replay = idem.replay(actor.user().id(), operation, key, fingerprint, DeviceServiceModels.IdResult.class);
        if (replay != null) return readDetail(actor, mode, replay.id());
        var detail = reconcileInternal(actor, mode, id, requestId);
        saveIdem(actor, mode, operation, key, fingerprint, id);
        return detail;
    }

    private DeviceServiceModels.RegistrationDetail reconcileInternal(AuthService.Identity actor, Mode mode, String id,
                                                                     String requestId) {
        return mode == Mode.FIELD
            ? registrations.reconcileForField(actor, id, requestId)
            : registrations.reconcile(actor, id, requestId);
    }

    public DeviceServiceModels.RegistrationDetail commissionField(AuthService.Identity actor, String id, String key,
                                                                  DeviceServiceInputs.CommissionRegistration input,
                                                                  String requestId) {
        return commission(actor, Mode.FIELD, id, key, input, requestId);
    }

    public DeviceServiceModels.RegistrationDetail commissionManagement(AuthService.Identity actor, String id, String key,
                                                                       DeviceServiceInputs.CommissionRegistration input,
                                                                       String requestId) {
        return commission(actor, Mode.MANAGEMENT, id, key, input, requestId);
    }

    private DeviceServiceModels.RegistrationDetail commission(AuthService.Identity actor, Mode mode, String id,
                                                              String key, DeviceServiceInputs.CommissionRegistration input,
                                                              String requestId) {
        idem.validateKey(key);
        String operation = mode == Mode.FIELD ? "field-hikvision-commission" : "management-hikvision-commission";
        String fingerprint = idem.fingerprint(List.of(mode.name(), id, input));
        var replay = idem.replay(actor.user().id(), operation, key, fingerprint, DeviceServiceModels.IdResult.class);
        if (replay != null) return readDetail(actor, mode, replay.id());
        var detail = mode == Mode.FIELD
            ? registrations.commissionForField(actor, id, key, input, requestId)
            : registrations.commission(actor, id, key, input, requestId);
        saveIdem(actor, mode, operation, key, fingerprint, id);
        return detail;
    }

    // ---------------- reads and helpers ----------------

    public DeviceServiceModels.RegistrationDetail detailField(AuthService.Identity actor, String id) {
        return registrations.detailForField(actor, id);
    }

    public DeviceServiceModels.RegistrationDetail detailManagement(AuthService.Identity actor, String id) {
        return registrations.detail(actor, id, false);
    }

    private DeviceServiceModels.RegistrationDetail readDetail(AuthService.Identity actor, Mode mode, String id) {
        return mode == Mode.FIELD ? registrations.detailForField(actor, id) : registrations.detail(actor, id, false);
    }

    private void saveIdem(AuthService.Identity actor, Mode mode, String operation, String key, String fingerprint, String id) {
        transactions.executeWithoutResult(status -> {
            coordination.lock();
            if (mode == Mode.FIELD) fieldAccess.begin(actor, "device:write");
            else guard.begin(actor, "device:write", null, "management");
            idem.save(actor.user().id(), operation, key, fingerprint, new DeviceServiceModels.IdResult(id));
        });
    }

    private String submitOperation(Mode mode) {
        return mode == Mode.FIELD ? "field-hikvision-registration" : "mgmt-hikvision-registration";
    }

    private String placeName(String tenant, String placeId) {
        var names = jdbc.query("SELECT name FROM places WHERE id=? AND tenant_id=? AND archived_at IS NULL",
            (rs, n) -> rs.getString(1), placeId, tenant);
        return names.isEmpty() ? null : names.getFirst();
    }

    private static String blank(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }
}
