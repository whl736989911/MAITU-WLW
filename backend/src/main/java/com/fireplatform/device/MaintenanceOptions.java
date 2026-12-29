package com.fireplatform.device;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.WriteAuthorization;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.AuditService;
import com.fireplatform.shared.IdempotencyStore;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Platform-wide replacement reason and ordinary maintenance content catalogs. The two groups never
 * share options or note rules; record rows keep independent snapshots so renaming/deleting an option
 * never rewrites history.
 */
@Service
public class MaintenanceOptions {
    public static final String KIND_REPLACE = "REPLACE";
    public static final String KIND_MAINTENANCE = "MAINTENANCE";
    private static final List<String> KINDS = List.of(KIND_REPLACE, KIND_MAINTENANCE);
    private static final int MAX_SORT = 100000;

    public record Option(String id, String name, long revision, boolean isDefault, boolean requiresNote,
                         boolean enabled, int sortOrder) { }

    /** Replacement-only view: the caller needs the snapshot name and whether this reason requires a note. */
    public record ReplacementOption(String id, String name, boolean requiresNote) { }

    public record Selection(String id, Long revision) { }

    public record Snapshot(String id, String name, boolean requiresNote, int sortOrder) { }

    public record NewOption(String kind, String name, Boolean requiresNote, Boolean enabled,
                            Boolean isDefault, Integer sortOrder) { }

    public record ChangeOption(Long expectedRevision, String name, Boolean requiresNote,
                               Boolean enabled, Boolean isDefault) { }

    public record ReorderEntry(String id, Long expectedRevision) { }

    private record Row(String id, String kind, String name, long revision, boolean isDefault,
                       boolean requiresNote, boolean enabled, int sortOrder) { }

    private final JdbcTemplate jdbc;
    private final WriteAuthorization auth;
    private final IdempotencyStore idem;
    private final AuditService audit;
    private final DatabaseTime time;

    public MaintenanceOptions(JdbcTemplate jdbc, WriteAuthorization auth, IdempotencyStore idem,
                              AuditService audit, DatabaseTime time) {
        this.jdbc = jdbc; this.auth = auth; this.idem = idem; this.audit = audit; this.time = time;
    }

    @Transactional(readOnly = true)
    public List<Option> catalog(String kindRaw, boolean enabledOnly) {
        String kind = kind(kindRaw);
        return jdbc.query("SELECT id,kind,name,revision,is_default,requires_note,enabled,sort_order FROM maintenance_options"
                + " WHERE kind=? AND deleted=FALSE" + (enabledOnly ? " AND enabled=TRUE" : "")
                + " ORDER BY sort_order,id",
            (rs, n) -> option(new Row(rs.getString(1), rs.getString(2), rs.getString(3), rs.getLong(4),
                rs.getBoolean(5), rs.getBoolean(6), rs.getBoolean(7), rs.getInt(8))), kind);
    }

    @Transactional
    public Option create(AuthService.Identity identity, String key, NewOption input, String requestId) {
        auth.lockAndAuthorize(identity, "settings:write", null, "management");
        String operation = "maintenance-option-create";
        String hash = null;
        if (key != null) {
            idem.validateKey(key);
            hash = idem.fingerprint(List.of(input));
            var replay = idem.replay(identity.user().id(), operation, key, hash, Option.class);
            if (replay != null) return replay;
        }
        if (input == null) throw ApiError.bad("选项请求无效");
        String kind = kind(input.kind());
        String name = name(input.name());
        boolean requiresNote = Boolean.TRUE.equals(input.requiresNote());
        boolean enabled = input.enabled() == null || input.enabled();
        boolean isDefault = Boolean.TRUE.equals(input.isDefault());
        if (isDefault && !kind.equals(KIND_REPLACE)) throw ApiError.bad("仅更换原因可设置默认项");
        if (isDefault && !enabled) throw ApiError.bad("默认选项必须启用");
        requireUniqueName(kind, name, null);
        int sortOrder = input.sortOrder() == null ? nextSort(kind) : sort(input.sortOrder());
        String id = UUID.randomUUID().toString();
        OffsetDateTime now = time.now();
        if (isDefault) clearDefaults(kind, null, identity.user().id(), now);
        jdbc.update("""
            INSERT INTO maintenance_options(id,kind,name,revision,is_default,requires_note,enabled,sort_order,
                built_in,deleted,created_at,updated_at,updated_by)
            VALUES (?,?,?,1,?,?,?,?,FALSE,FALSE,?,?,?)
            """, id, kind, name, isDefault, requiresNote, enabled, sortOrder, now, now, identity.user().id());
        audit.record(identity.user().id(), null, "MAINTENANCE_OPTION_CREATED", id, "SUCCESS", requestId);
        Option result = get(id);
        if (key != null) idem.save(identity.user().id(), operation, key, hash, result);
        return result;
    }

    @Transactional
    public Option update(AuthService.Identity identity, String id, String key, ChangeOption input, String requestId) {
        auth.lockAndAuthorize(identity, "settings:write", null, "management");
        String operation = "maintenance-option-update";
        String hash = null;
        if (key != null) {
            idem.validateKey(key);
            hash = idem.fingerprint(List.of(id, input));
            var replay = idem.replay(identity.user().id(), operation, key, hash, Option.class);
            if (replay != null) return replay;
        }
        if (input == null) throw ApiError.bad("选项请求无效");
        if (input.expectedRevision() == null) throw ApiError.bad("预期版本不能为空");
        Row current = lock(id);
        if (current == null) throw ApiError.missing();
        if (current.revision() != input.expectedRevision())
            throw ApiError.conflict("REVISION_CONFLICT", "选项已变化，请刷新后重试");
        String name = input.name() == null ? current.name() : name(input.name());
        boolean requiresNote = input.requiresNote() == null ? current.requiresNote() : input.requiresNote();
        boolean enabled = input.enabled() == null ? current.enabled() : input.enabled();
        boolean isDefault = input.isDefault() == null ? current.isDefault() : input.isDefault();
        if (current.kind().equals(KIND_MAINTENANCE) && isDefault)
            throw ApiError.bad("仅更换原因可设置默认项");
        if (isDefault && !enabled && !(input.isDefault() == null && current.isDefault())) {
            throw ApiError.bad("默认选项必须启用");
        }
        requireUniqueName(current.kind(), name, id);
        OffsetDateTime now = time.now();
        String actor = identity.user().id();
        if (current.kind().equals(KIND_REPLACE)) {
            if (!enabled && current.isDefault()) isDefault = false;
            if (isDefault && !current.isDefault()) clearDefaults(current.kind(), id, actor, now);
            else if (!isDefault && current.isDefault()) promoteDefault(current.kind(), id, actor, now);
        } else {
            isDefault = false;
        }
        if (jdbc.update("""
            UPDATE maintenance_options SET name=?,requires_note=?,enabled=?,is_default=?,revision=revision+1,
                updated_at=?,updated_by=? WHERE id=? AND deleted=FALSE AND revision=?
            """, name, requiresNote, enabled, isDefault, now, actor, id, input.expectedRevision()) != 1)
            throw ApiError.conflict("REVISION_CONFLICT", "选项已变化，请刷新后重试");
        audit.record(actor, null, "MAINTENANCE_OPTION_UPDATED", id, "SUCCESS", requestId);
        Option result = get(id);
        if (key != null) idem.save(actor, operation, key, hash, result);
        return result;
    }

    @Transactional
    public void delete(AuthService.Identity identity, String id, Long expectedRevision, String requestId) {
        auth.lockAndAuthorize(identity, "settings:write", null, "management");
        if (expectedRevision == null) throw ApiError.bad("预期版本不能为空");
        Row current = lock(id);
        if (current == null) throw ApiError.missing();
        if (current.revision() != expectedRevision)
            throw ApiError.conflict("REVISION_CONFLICT", "选项已变化，请刷新后重试");
        OffsetDateTime now = time.now();
        String actor = identity.user().id();
        if (current.kind().equals(KIND_REPLACE)) {
            Long remaining = jdbc.queryForObject("SELECT COUNT(*) FROM maintenance_options WHERE kind=? AND deleted=FALSE"
                + " AND enabled=TRUE AND id<>?", Long.class, current.kind(), id);
            if (remaining == null || remaining == 0L) throw ApiError.bad("至少保留一个可用的更换原因");
            if (current.isDefault()) promoteDefault(current.kind(), id, actor, now);
        }
        if (jdbc.update("""
            UPDATE maintenance_options SET deleted=TRUE,enabled=FALSE,is_default=FALSE,deleted_at=?,deleted_by=?,
                revision=revision+1,updated_at=?,updated_by=? WHERE id=? AND deleted=FALSE AND revision=?
            """, now, actor, now, actor, id, expectedRevision) != 1)
            throw ApiError.conflict("REVISION_CONFLICT", "选项已变化，请刷新后重试");
        audit.record(actor, null, "MAINTENANCE_OPTION_DELETED", id, "SUCCESS", requestId);
    }

    @Transactional
    public List<Option> reorder(AuthService.Identity identity, String key, String kindRaw,
                                List<ReorderEntry> entries, String requestId) {
        auth.lockAndAuthorize(identity, "settings:write", null, "management");
        String operation = "maintenance-option-reorder";
        String hash = null;
        if (key != null) {
            idem.validateKey(key);
            hash = idem.fingerprint(List.of(kindRaw, entries == null ? List.of() : entries));
            var replay = idem.replay(identity.user().id(), operation, key, hash, Option[].class);
            if (replay != null) return List.of(replay);
        }
        String kind = kind(kindRaw);
        if (entries == null || entries.isEmpty() || entries.size() > 200)
            throw ApiError.bad("排序列表无效");
        List<Row> rows = jdbc.query("SELECT id,kind,name,revision,is_default,requires_note,enabled,sort_order"
                + " FROM maintenance_options WHERE kind=? AND deleted=FALSE ORDER BY id FOR UPDATE",
            (rs, n) -> new Row(rs.getString(1), rs.getString(2), rs.getString(3), rs.getLong(4),
                rs.getBoolean(5), rs.getBoolean(6), rs.getBoolean(7), rs.getInt(8)), kind);
        if (rows.size() != entries.size()) throw ApiError.bad("排序列表必须包含该组全部选项");
        Map<String, Row> byId = new HashMap<>();
        for (Row row : rows) byId.put(row.id(), row);
        Set<String> seen = new LinkedHashSet<>();
        OffsetDateTime now = time.now();
        String actor = identity.user().id();
        int position = 0;
        for (ReorderEntry entry : entries) {
            if (entry == null || entry.id() == null || entry.expectedRevision() == null)
                throw ApiError.bad("排序列表包含无效项");
            Row row = byId.get(entry.id());
            if (row == null || !seen.add(entry.id())) throw ApiError.bad("排序列表必须包含该组全部选项且不能重复");
            if (row.revision() != entry.expectedRevision())
                throw ApiError.conflict("REVISION_CONFLICT", "选项已变化，请刷新后重试");
            position++;
            int sortOrder = sort(position * 10);
            if (jdbc.update("UPDATE maintenance_options SET sort_order=?,revision=revision+1,updated_at=?,updated_by=?"
                + " WHERE id=? AND revision=?", sortOrder, now, actor, row.id(), row.revision()) != 1)
                throw ApiError.conflict("REVISION_CONFLICT", "选项已变化，请刷新后重试");
        }
        audit.record(actor, null, "MAINTENANCE_OPTION_REORDERED", kind, "SUCCESS", requestId);
        Option[] result = catalog(kind, false).toArray(Option[]::new);
        if (key != null) idem.save(actor, operation, key, hash, result);
        return List.of(result);
    }

    /**
     * Replacement reason used by the replacement transaction. Disabled, deleted or revised-away
     * options are refused rather than silently substituted with a different reason.
     */
    @Transactional(readOnly = true)
    public String replacementReason(String id, long revision) {
        return replacementOption(id, revision).name();
    }

    @Transactional(readOnly = true)
    public ReplacementOption replacementOption(String id, long revision) {
        if (id == null || id.isBlank()) throw new ApiError(400, "REASON_REQUIRED", "请选择更换原因");
        if (id.length() > 64) throw new ApiError(400, "REASON_REQUIRED", "请选择更换原因");
        record ReplacedRow(String id, String name, boolean requiresNote, long revision) { }
        var rows = jdbc.query("SELECT id,name,requires_note,revision FROM maintenance_options"
                + " WHERE id=? AND kind='REPLACE' AND deleted=FALSE AND enabled=TRUE",
            (rs, n) -> new ReplacedRow(rs.getString(1), rs.getString(2), rs.getBoolean(3), rs.getLong(4)), id);
        if (rows.isEmpty() || rows.getFirst().revision() != revision) throw unavailable();
        var row = rows.getFirst();
        return new ReplacementOption(row.id(), row.name(), row.requiresNote());
    }

    /** Validate selected maintenance contents and return immutable name/note snapshots. */
    @Transactional(readOnly = true)
    public List<Snapshot> maintenanceSelections(List<Selection> selections) {
        if (selections == null || selections.isEmpty()) throw new ApiError(400, "MAINTENANCE_ITEMS_REQUIRED", "至少选择一项维护内容");
        if (selections.size() > 50) throw ApiError.bad("单次最多选择 50 项维护内容");
        Map<String, Long> requested = new java.util.LinkedHashMap<>();
        for (Selection selection : selections) {
            if (selection == null || selection.id() == null || selection.id().isBlank() || selection.id().length() > 64)
                throw ApiError.bad("维护内容无效");
            if (selection.revision() == null || selection.revision() < 0)
                throw ApiError.bad("维护内容版本无效");
            if (requested.put(selection.id(), selection.revision()) != null)
                throw ApiError.bad("维护内容不能重复");
        }
        List<String> ids = requested.keySet().stream().sorted().toList();
        String marks = String.join(",", java.util.Collections.nCopies(ids.size(), "?"));
        List<Snapshot> found = jdbc.query("SELECT id,name,requires_note,sort_order FROM maintenance_options"
                + " WHERE kind='MAINTENANCE' AND deleted=FALSE AND enabled=TRUE AND id IN (" + marks + ")",
            (rs, n) -> new Snapshot(rs.getString(1), rs.getString(2), rs.getBoolean(3), rs.getInt(4)),
            ids.toArray());
        if (found.size() != ids.size())
            throw ApiError.conflict("OPTION_UNAVAILABLE", "所选维护内容已停用或变更，请刷新后重试");
        Map<String, Long> revisions = new HashMap<>();
        jdbc.query("SELECT id,revision FROM maintenance_options WHERE id IN (" + marks + ")",
            rs -> { revisions.put(rs.getString(1), rs.getLong(2)); }, ids.toArray());
        for (Snapshot snapshot : found) {
            if (!requested.get(snapshot.id()).equals(revisions.get(snapshot.id())))
                throw ApiError.conflict("OPTION_UNAVAILABLE", "所选维护内容已变更，请刷新后重试");
        }
        return found.stream().sorted(Comparator.comparingInt(Snapshot::sortOrder).thenComparing(Snapshot::id)).toList();
    }

    private ApiError unavailable() {
        return ApiError.conflict("REASON_UNAVAILABLE", "更换原因已停用或已变化，请重新选择");
    }

    private void requireUniqueName(String kind, String name, String excludeId) {
        String sql = "SELECT COUNT(*) FROM maintenance_options WHERE kind=? AND deleted=FALSE AND LOWER(name)=LOWER(?)"
            + (excludeId == null ? "" : " AND id<>?");
        Object[] args = excludeId == null ? new Object[]{kind, name} : new Object[]{kind, name, excludeId};
        Long count = jdbc.queryForObject(sql, Long.class, args);
        if (count != null && count > 0) throw ApiError.conflict("OPTION_NAME_CONFLICT", "该组已存在同名选项");
    }

    private void clearDefaults(String kind, String exceptId, String actor, OffsetDateTime now) {
        jdbc.update("UPDATE maintenance_options SET is_default=FALSE,revision=revision+1,updated_at=?,updated_by=?"
                + " WHERE kind=? AND deleted=FALSE AND is_default=TRUE" + (exceptId == null ? "" : " AND id<>?"),
            exceptId == null ? new Object[]{now, actor, kind} : new Object[]{now, actor, kind, exceptId});
    }

    private void promoteDefault(String kind, String excludeId, String actor, OffsetDateTime now) {
        Row next = jdbc.query("SELECT id,kind,name,revision,is_default,requires_note,enabled,sort_order"
                + " FROM maintenance_options WHERE kind=? AND deleted=FALSE AND enabled=TRUE AND id<>?"
                + " ORDER BY sort_order,id LIMIT 1",
            (rs, n) -> new Row(rs.getString(1), rs.getString(2), rs.getString(3), rs.getLong(4),
                rs.getBoolean(5), rs.getBoolean(6), rs.getBoolean(7), rs.getInt(8)), kind, excludeId)
            .stream().findFirst().orElse(null);
        if (next == null) throw ApiError.bad("至少保留一个有效默认更换原因");
        if (jdbc.update("UPDATE maintenance_options SET is_default=TRUE,revision=revision+1,updated_at=?,updated_by=?"
            + " WHERE id=? AND revision=?", now, actor, next.id(), next.revision()) != 1)
            throw ApiError.conflict("REVISION_CONFLICT", "选项已变化，请刷新后重试");
    }

    private Row lock(String id) {
        if (id == null || id.isBlank() || id.length() > 64) throw ApiError.missing();
        return jdbc.query("SELECT id,kind,name,revision,is_default,requires_note,enabled,sort_order FROM maintenance_options"
                + " WHERE id=? AND deleted=FALSE FOR UPDATE",
            (rs, n) -> new Row(rs.getString(1), rs.getString(2), rs.getString(3), rs.getLong(4),
                rs.getBoolean(5), rs.getBoolean(6), rs.getBoolean(7), rs.getInt(8)), id)
            .stream().findFirst().orElse(null);
    }

    private Option get(String id) {
        return jdbc.queryForObject("SELECT id,kind,name,revision,is_default,requires_note,enabled,sort_order"
                + " FROM maintenance_options WHERE id=?",
            (rs, n) -> option(new Row(rs.getString(1), rs.getString(2), rs.getString(3), rs.getLong(4),
                rs.getBoolean(5), rs.getBoolean(6), rs.getBoolean(7), rs.getInt(8))), id);
    }

    private int nextSort(String kind) {
        Integer max = jdbc.queryForObject("SELECT COALESCE(MAX(sort_order),0) FROM maintenance_options WHERE kind=?",
            Integer.class, kind);
        int next = (max == null ? 0 : max) + 10;
        if (next > MAX_SORT) throw ApiError.bad("选项顺序超过上限");
        return next;
    }

    private static int sort(Integer value) {
        if (value == null || value < 0 || value > MAX_SORT) throw ApiError.bad("选项顺序必须在0至100000之间");
        return value;
    }

    private static Option option(Row row) {
        return new Option(row.id(), row.name(), row.revision(), row.isDefault(), row.requiresNote(),
            row.enabled(), row.sortOrder());
    }

    private static String kind(String value) {
        if (value == null || !KINDS.contains(value)) throw ApiError.bad("选项分组必须为 REPLACE 或 MAINTENANCE");
        return value;
    }

    private static String name(String value) {
        if (value == null) throw ApiError.bad("选项名称不能为空");
        if (malformed(value) || controls(value)) throw ApiError.bad("选项名称包含无效字符");
        String normalized = value.trim();
        if (normalized.isEmpty() || normalized.length() > 100) throw ApiError.bad("选项名称必须为1至100个字符");
        return normalized;
    }

    private static boolean controls(String value) {
        for (int i = 0; i < value.length(); i++) if (Character.isISOControl(value.charAt(i))) return true;
        return false;
    }

    private static boolean malformed(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (Character.isHighSurrogate(c)) {
                if (i + 1 >= value.length() || !Character.isLowSurrogate(value.charAt(i + 1))) return true;
                i++;
            } else if (Character.isLowSurrogate(c)) return true;
        }
        return false;
    }
}
