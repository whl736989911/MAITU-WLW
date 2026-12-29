package com.fireplatform.deviceservice;

import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.ManagementGuard;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.AuditService;
import com.fireplatform.shared.IdempotencyStore;
import jakarta.validation.constraints.*;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Management configuration for Hikvision cloud-add defaults. The unified cloud unit is shared by every
 * local unit but never grants local ownership; model parameters are verified registration prefill only.
 * No vendor credentials live in this table.
 */
@Service
public class HikvisionRegistrationConfigService {
    public record Model(String id, String model, int deviceType, int communicationType,
                        Integer accessMode, Integer producterId, Integer productModelId,
                        boolean isDefault, long revision) { }
    public record ConfigView(String vendorUnitId, String defaultModelId, long revision) { }
    public record ModelList(List<Model> items, String defaultId) { }
    public record ModelInput(@NotBlank @Size(max=100) String model,
                             @NotNull @Min(1) Integer deviceType,
                             @NotNull @Min(1) Integer communicationType,
                             @Min(1) Integer accessMode,
                             @Min(1) Integer producterId,
                             @Min(1) Integer productModelId,
                             Boolean isDefault) { }
    public record UpdateModelInput(@NotBlank @Size(max=100) String model,
                                   @NotNull @Min(1) Integer deviceType,
                                   @NotNull @Min(1) Integer communicationType,
                                   @Min(1) Integer accessMode,
                                   @Min(1) Integer producterId,
                                   @Min(1) Integer productModelId,
                                   Boolean isDefault,
                                   @NotNull @Min(0) Long expectedRevision) { }
    public record UpdateConfigInput(@NotNull @Min(0) Long expectedRevision, @Size(max=64) String vendorUnitId) { }
    public record DeleteInput(@NotNull @Min(0) Long expectedRevision) { }

    private static final String MODEL_CREATE = "hikvision-model-create";
    private static final String MODEL_UPDATE = "hikvision-model-update";
    private static final String MODEL_DELETE = "hikvision-model-delete";
    private final JdbcTemplate jdbc;
    private final ManagementGuard guard;
    private final IdempotencyStore idem;
    private final AuditService audit;
    private final Clock clock;

    public HikvisionRegistrationConfigService(JdbcTemplate jdbc, ManagementGuard guard, IdempotencyStore idem,
                                              AuditService audit, Clock clock) {
        this.jdbc = jdbc; this.guard = guard; this.idem = idem; this.audit = audit; this.clock = clock;
    }

    @Transactional(readOnly = true)
    public ConfigView config() {
        var rows = jdbc.query("SELECT vendor_unit_id,revision FROM hikvision_registration_config WHERE id=1",
            (rs, n) -> new ConfigView(rs.getString(1), defaultModelId(), rs.getLong(2)));
        if (rows.isEmpty()) return new ConfigView(null, defaultModelId(), 0);
        return rows.getFirst();
    }

    private String defaultModelId() {
        return jdbc.queryForList("SELECT id FROM hikvision_registration_models WHERE is_default=TRUE ORDER BY id", String.class)
            .stream().findFirst().orElse(null);
    }

    @Transactional
    public ConfigView updateConfig(AuthService.Identity actor, String key, UpdateConfigInput input, String requestId) {
        guard.begin(actor, "integrations:write", null, "management");
        idem.validateKey(key);
        String unit = input.vendorUnitId() == null ? null : input.vendorUnitId().trim();
        if (unit != null && unit.isEmpty()) unit = null;
        if (unit != null && (unit.length() > 64 || unit.codePoints().anyMatch(Character::isISOControl)))
            throw ApiError.bad("统一海康云单位标识无效");
        String hash = idem.fingerprint(List.of(input.expectedRevision(), unit == null ? "" : unit));
        var replay = idem.replay(actor.user().id(), "hikvision-registration-config", key, hash, ConfigView.class);
        if (replay != null) return replay;
        var rows = jdbc.query("SELECT revision FROM hikvision_registration_config WHERE id=1 FOR UPDATE", (rs, n) -> rs.getLong(1));
        long revision = rows.isEmpty() ? 0 : rows.getFirst();
        if (input.expectedRevision() != revision) throw ApiError.conflict("REVISION_CONFLICT", "登记配置已更新，请刷新后重试");
        OffsetDateTime now = OffsetDateTime.now(clock);
        if (rows.isEmpty())
            jdbc.update("INSERT INTO hikvision_registration_config(id,vendor_unit_id,revision,updated_at,updated_by) VALUES(1,?,1,?,?)", unit, now, actor.user().id());
        else
            jdbc.update("UPDATE hikvision_registration_config SET vendor_unit_id=?,revision=revision+1,updated_at=?,updated_by=? WHERE id=1", unit, now, actor.user().id());
        var view = new ConfigView(unit, defaultModelId(), revision + 1);
        audit.record(actor.user().id(), null, "HIKVISION_REGISTRATION_CONFIG_UPDATE", "hikvision-registration-config", "SUCCESS", requestId);
        idem.save(actor.user().id(), "hikvision-registration-config", key, hash, view);
        return view;
    }

    @Transactional(readOnly = true)
    public ModelList models() {
        var items = jdbc.query("SELECT * FROM hikvision_registration_models ORDER BY is_default DESC,model,device_type,communication_type,id",
            (rs, n) -> model(rs));
        return new ModelList(items, items.stream().filter(Model::isDefault).map(Model::id).findFirst().orElse(null));
    }

    public List<Model> modelsForOptions() { return models().items(); }

    @Transactional
    public Model createModel(AuthService.Identity actor, String key, ModelInput input, String requestId) {
        guard.begin(actor, "integrations:write", null, "management");
        idem.validateKey(key);
        String model = normalized(input.model());
        boolean makeDefault = Boolean.TRUE.equals(input.isDefault());
        String hash = idem.fingerprint(List.of(model, input.deviceType(), input.communicationType(),
            String.valueOf(input.accessMode()), String.valueOf(input.producterId()), String.valueOf(input.productModelId()), makeDefault));
        var replay = idem.replay(actor.user().id(), MODEL_CREATE, key, hash, Model.class);
        if (replay != null) return replay;
        String id = UUID.randomUUID().toString();
        OffsetDateTime now = OffsetDateTime.now(clock);
        if (makeDefault) clearDefault(null);
        jdbc.update("INSERT INTO hikvision_registration_models(id,model,device_type,communication_type,access_mode,producter_id,product_model_id,is_default,revision,created_at,updated_at,updated_by) VALUES(?,?,?,?,?,?,?,?,0,?,?,?)",
            id, model, input.deviceType(), input.communicationType(), input.accessMode(), input.producterId(),
            input.productModelId(), makeDefault, now, now, actor.user().id());
        var result = load(id);
        audit.record(actor.user().id(), null, "HIKVISION_REGISTRATION_MODEL_CREATE", id, "SUCCESS", requestId);
        idem.save(actor.user().id(), MODEL_CREATE, key, hash, result);
        return result;
    }

    @Transactional
    public Model updateModel(AuthService.Identity actor, String id, String key, UpdateModelInput input, String requestId) {
        guard.begin(actor, "integrations:write", null, "management");
        idem.validateKey(key);
        String model = normalized(input.model());
        boolean makeDefault = Boolean.TRUE.equals(input.isDefault());
        String hash = idem.fingerprint(List.of(id, model, input.deviceType(), input.communicationType(),
            String.valueOf(input.accessMode()), String.valueOf(input.producterId()), String.valueOf(input.productModelId()),
            makeDefault, input.expectedRevision()));
        var replay = idem.replay(actor.user().id(), MODEL_UPDATE, key, hash, Model.class);
        if (replay != null) return replay;
        var rows = jdbc.query("SELECT revision,is_default FROM hikvision_registration_models WHERE id=? FOR UPDATE",
            (rs, n) -> new Object[]{rs.getLong(1), rs.getBoolean(2)}, id);
        if (rows.isEmpty()) throw ApiError.missing();
        long revision = (Long) rows.getFirst()[0];
        if (revision != input.expectedRevision()) throw ApiError.conflict("REVISION_CONFLICT", "型号配置已更新，请刷新后重试");
        if (makeDefault) clearDefault(id);
        jdbc.update("UPDATE hikvision_registration_models SET model=?,device_type=?,communication_type=?,access_mode=?,producter_id=?,product_model_id=?,is_default=?,revision=revision+1,updated_at=?,updated_by=? WHERE id=? AND revision=?",
            model, input.deviceType(), input.communicationType(), input.accessMode(), input.producterId(),
            input.productModelId(), makeDefault, OffsetDateTime.now(clock), actor.user().id(), id, revision);
        var result = load(id);
        audit.record(actor.user().id(), null, "HIKVISION_REGISTRATION_MODEL_UPDATE", id, "SUCCESS", requestId);
        idem.save(actor.user().id(), MODEL_UPDATE, key, hash, result);
        return result;
    }

    @Transactional
    public DeviceServiceModels.IdResult deleteModel(AuthService.Identity actor, String id, String key, DeleteInput input, String requestId) {
        guard.begin(actor, "integrations:write", null, "management");
        idem.validateKey(key);
        String hash = idem.fingerprint(List.of(id, input.expectedRevision()));
        var replay = idem.replay(actor.user().id(), MODEL_DELETE, key, hash, DeviceServiceModels.IdResult.class);
        if (replay != null) return replay;
        int changed = jdbc.update("DELETE FROM hikvision_registration_models WHERE id=? AND revision=?", id, input.expectedRevision());
        if (changed != 1) {
            if (jdbc.queryForObject("SELECT COUNT(*) FROM hikvision_registration_models WHERE id=?", Long.class, id) == 0)
                throw ApiError.missing();
            throw ApiError.conflict("REVISION_CONFLICT", "型号配置已更新，请刷新后重试");
        }
        var result = new DeviceServiceModels.IdResult(id);
        audit.record(actor.user().id(), null, "HIKVISION_REGISTRATION_MODEL_DELETE", id, "SUCCESS", requestId);
        idem.save(actor.user().id(), MODEL_DELETE, key, hash, result);
        return result;
    }

    private void clearDefault(String exceptId) {
        if (exceptId == null)
            jdbc.update("UPDATE hikvision_registration_models SET is_default=FALSE,revision=revision+1 WHERE is_default=TRUE");
        else
            jdbc.update("UPDATE hikvision_registration_models SET is_default=FALSE,revision=revision+1 WHERE is_default=TRUE AND id<>?", exceptId);
    }

    private Model load(String id) {
        return jdbc.query("SELECT * FROM hikvision_registration_models WHERE id=?", (rs, n) -> model(rs), id)
            .stream().findFirst().orElseThrow(ApiError::missing);
    }

    private static Model model(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new Model(rs.getString("id"), rs.getString("model"), rs.getInt("device_type"), rs.getInt("communication_type"),
            rs.getObject("access_mode", Integer.class), rs.getObject("producter_id", Integer.class),
            rs.getObject("product_model_id", Integer.class), rs.getBoolean("is_default"), rs.getLong("revision"));
    }

    private static String normalized(String raw) {
        if (raw == null) throw ApiError.bad("海康型号不能为空");
        String value = raw.trim();
        if (value.isEmpty() || value.length() > 100 || value.codePoints().anyMatch(Character::isISOControl))
            throw ApiError.bad("海康型号格式无效");
        return value;
    }
}
