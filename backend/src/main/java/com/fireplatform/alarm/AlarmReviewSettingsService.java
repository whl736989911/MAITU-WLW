package com.fireplatform.alarm;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.WriteAuthorization;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.AuditService;
import com.fireplatform.shared.IdempotencyStore;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.nio.CharBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Global (not per-unit) review conclusion catalog and immutable version counter. */
@Service
public class AlarmReviewSettingsService {
    public record ReviewReason(String code, String label, boolean requireRemark, boolean enabled,
            boolean builtIn, boolean legacy, int sortOrder) { }
    public record ReviewCatalog(long revision, List<ReviewReason> items) { }
    public record ReviewSettings(long revision, List<ReviewReason> items, OffsetDateTime updatedAt, String updatedBy) { }
    public record SaveSettingsItem(@Size(max = 32) String code, @NotBlank @Size(max = 100) String label,
            Boolean requireRemark, Boolean enabled, @Min(0) @Max(100000) Integer sortOrder) { }
    public record SaveSettings(@NotNull @Min(0) Long expectedRevision,
            @NotEmpty @Size(max = 200) List<@Valid SaveSettingsItem> items) { }

    private final JdbcTemplate jdbc;
    private final WriteAuthorization auth;
    private final IdempotencyStore idem;
    private final AuditService audit;
    private final DatabaseTime time;

    public AlarmReviewSettingsService(JdbcTemplate jdbc, WriteAuthorization auth, IdempotencyStore idem,
            AuditService audit, DatabaseTime time) {
        this.jdbc = jdbc;
        this.auth = auth;
        this.idem = idem;
        this.audit = audit;
        this.time = time;
    }

    @Transactional(readOnly = true)
    public ReviewCatalog catalog() {
        return new ReviewCatalog(revision(), items(false));
    }

    @Transactional(readOnly = true)
    public ReviewSettings settings() {
        long revision = revision();
        OffsetDateTime updatedAt = null;
        String updatedBy = null;
        var meta = jdbc.query("SELECT updated_at,updated_by FROM alarm_review_catalog WHERE id=1",
            (rs, n) -> new Object[]{rs.getObject(1, OffsetDateTime.class), rs.getString(2)});
        if (!meta.isEmpty()) {
            updatedAt = (OffsetDateTime) meta.getFirst()[0];
            updatedBy = (String) meta.getFirst()[1];
        }
        return new ReviewSettings(revision, items(true), updatedAt, updatedBy);
    }

    @Transactional
    public ReviewSettings save(AuthService.Identity identity, String key, SaveSettings body, String requestId) {
        auth.lockAndAuthorize(identity, "alarm-base:write", null, "management");
        idem.validateKey(key);
        if (body == null) throw ApiError.bad("复核设置请求无效");
        String hash = idem.fingerprint(body);
        var replay = idem.replay(identity.user().id(), "alarm-review-settings", key, hash, ReviewSettings.class);
        if (replay != null) return replay;
        if (body.items() == null || body.items().isEmpty() || body.items().size() > 200) throw ApiError.bad("复核结论列表无效");
        List<ReviewReason> existing = items(true);
        Map<String, ReviewReason> byCode = new HashMap<>();
        Map<String, ReviewReason> legacy = new HashMap<>();
        Set<String> inputCodes = new HashSet<>();
        int nextSort = existing.stream().mapToInt(ReviewReason::sortOrder).max().orElse(0) + 10;
        for (ReviewReason reason : existing) byCode.put(reason.code(), reason);
        for (ReviewReason reason : itemsAllLegacy()) legacy.put(reason.code(), reason);
        record Planned(String code, String label, boolean requireRemark, boolean enabled, int sortOrder, boolean isNew) { }
        List<Planned> planned = new ArrayList<>();
        for (SaveSettingsItem item : body.items()) {
            if (item == null) throw ApiError.bad("复核结论列表包含空项");
            String label = item.label() == null ? "" : item.label().trim();
            validateText(label, 100, "复核结论名称不能为空或过长");
            String code = item.code() == null ? "" : item.code().trim();
            boolean isNew = code.isEmpty();
            if (!isNew) {
                if (!inputCodes.add(code)) throw ApiError.bad("复核结论代码重复");
                if (legacy.containsKey(code) && !byCode.containsKey(code)) throw ApiError.bad("历史复核结论代码不可修改");
                if (!byCode.containsKey(code)) throw ApiError.bad("复核结论代码不存在");
            }
            ReviewReason current = isNew ? null : byCode.get(code);
            boolean requireRemark = item.requireRemark() == null ? current != null && current.requireRemark() : item.requireRemark();
            boolean enabled = item.enabled() == null ? current == null || current.enabled() : item.enabled();
            int sortOrder = item.sortOrder() == null ? (current != null ? current.sortOrder() : nextSort) : item.sortOrder();
            if (sortOrder < 0 || sortOrder > 100000) throw ApiError.bad("复核结论顺序必须在0至100000之间");
            if (isNew) nextSort = Math.max(nextSort, sortOrder + 10);
            planned.add(new Planned(code, label, requireRemark, enabled, sortOrder, isNew));
        }
        int enabledCount = 0;
        for (ReviewReason current : byCode.values()) {
            Planned replacement = planned.stream().filter(p -> !p.isNew() && p.code().equals(current.code())).findFirst().orElse(null);
            boolean enabled = replacement == null ? current.enabled() : replacement.enabled();
            if (enabled) enabledCount++;
        }
        for (Planned p : planned) if (p.isNew() && p.enabled()) enabledCount++;
        if (enabledCount == 0) throw ApiError.bad("至少保留一个启用的复核结论");
        long currentRevision = revision();
        if (currentRevision != body.expectedRevision()) throw ApiError.conflict("REVISION_CONFLICT", "复核设置已变化，请刷新后重试");
        OffsetDateTime now = time.now();
        Set<String> allCodes = new HashSet<>(byCode.keySet());
        allCodes.addAll(legacy.keySet());
        for (Planned p : planned) {
            String code = p.code();
            if (p.isNew()) {
                code = generateCode(allCodes);
                allCodes.add(code);
                jdbc.update("INSERT INTO alarm_review_reasons(code,label,require_remark,enabled,sort_order,built_in,legacy) VALUES (?,?,?,?,?,FALSE,FALSE)",
                    code, p.label(), p.requireRemark(), p.enabled(), p.sortOrder());
            } else {
                if (jdbc.update("UPDATE alarm_review_reasons SET label=?,require_remark=?,enabled=?,sort_order=? WHERE code=? AND legacy=FALSE",
                        p.label(), p.requireRemark(), p.enabled(), p.sortOrder(), code) != 1) {
                    throw ApiError.conflict("REVISION_CONFLICT", "复核设置已变化，请刷新后重试");
                }
            }
        }
        if (jdbc.update("UPDATE alarm_review_catalog SET revision=revision+1,updated_by=?,updated_at=? WHERE id=1 AND revision=?",
                identity.user().id(), now, currentRevision) != 1) {
            throw ApiError.conflict("REVISION_CONFLICT", "复核设置已变化，请刷新后重试");
        }
        audit.record(identity.user().id(), null, "ALARM_REVIEW_SETTINGS_UPDATED", "alarm-review-settings", "SUCCESS", requestId);
        var result = settings();
        idem.save(identity.user().id(), "alarm-review-settings", key, hash, result);
        return result;
    }

    /** Validates a review selection against the enabled non-legacy catalog. */
    @Transactional(readOnly = true)
    public ReviewReason requireEnabled(String code, String remark) {
        var rows = jdbc.query("SELECT code,label,require_remark,enabled,built_in,legacy,sort_order FROM alarm_review_reasons WHERE code=?",
            (rs, n) -> reason(rs), code);
        if (rows.isEmpty() || rows.getFirst().legacy() || !rows.getFirst().enabled()) {
            throw new ApiError(400, "REVIEW_REASON_DISABLED", "所选复核结论未启用或不存在，请刷新后重试");
        }
        if (rows.getFirst().requireRemark() && (remark == null || remark.isBlank())) {
            throw new ApiError(400, "REVIEW_REMARK_REQUIRED", "该复核结论必须填写备注");
        }
        return rows.getFirst();
    }

    private long revision() {
        var rows = jdbc.query("SELECT revision FROM alarm_review_catalog WHERE id=1", (rs, n) -> rs.getLong(1));
        return rows.isEmpty() ? 0 : rows.getFirst();
    }

    private List<ReviewReason> items(boolean excludeLegacy) {
        return jdbc.query("SELECT code,label,require_remark,enabled,built_in,legacy,sort_order FROM alarm_review_reasons"
                + (excludeLegacy ? " WHERE legacy=FALSE" : "") + " ORDER BY sort_order,code",
            (rs, n) -> reason(rs));
    }

    private List<ReviewReason> itemsAllLegacy() {
        return jdbc.query("SELECT code,label,require_remark,enabled,built_in,legacy,sort_order FROM alarm_review_reasons WHERE legacy=TRUE ORDER BY sort_order,code",
            (rs, n) -> reason(rs));
    }

    private static ReviewReason reason(ResultSet rs) throws SQLException {
        return new ReviewReason(rs.getString("code"), rs.getString("label"), rs.getBoolean("require_remark"),
            rs.getBoolean("enabled"), rs.getBoolean("built_in"), rs.getBoolean("legacy"), rs.getInt("sort_order"));
    }

    private static String generateCode(Set<String> used) {
        for (int attempt = 0; attempt < 100; attempt++) {
            String code = "C_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10).toUpperCase(Locale.ROOT);
            if (!used.contains(code)) return code;
        }
        throw new IllegalStateException("Cannot allocate review reason code");
    }

    static void validateText(String value, int maximum, String message) {
        if (value == null || value.isBlank() || value.length() > maximum || value.indexOf(0) >= 0) throw ApiError.bad(message);
        try {
            StandardCharsets.UTF_8.newEncoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .encode(CharBuffer.wrap(value));
        } catch (CharacterCodingException e) {
            throw ApiError.bad("文本编码无效");
        }
    }
}
