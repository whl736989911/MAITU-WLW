package com.fireplatform.device;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.duty.AnomalyModels;
import com.fireplatform.duty.AnomalyQueries;
import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.FieldAccess;
import com.fireplatform.identity.ManagementGuard;
import com.fireplatform.maintenance.MaintenanceRecordAnomalies;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.AuditService;
import com.fireplatform.shared.DataTransferPayloadCipher;
import com.fireplatform.shared.DeviceAccessScope;
import com.fireplatform.shared.FieldMaintenance;
import com.fireplatform.shared.IdempotencyStore;
import com.fireplatform.shared.Page;
import com.fireplatform.shared.Pagination;
import com.fireplatform.shared.ScopeFilter;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.DateTimeException;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Ordinary maintenance registration and field/management history reads. A record snapshots the
 * device, point/address, actor and selected option names in the same transaction as its encrypted
 * photos; it never clears anomalies or changes device/assignment facts.
 */
@Service
public class DeviceMaintenanceService {
    public record OptionRef(@NotBlank @Size(max = 64) String id, @NotNull @Min(0) Long revision) { }

    public record PhotoBody(@NotBlank @Size(max = 200) String name, @NotBlank @Size(max = 120) String content_type,
                            @NotBlank @Size(max = 1_500_000) String data_base64) { }

    public record CreateBody(@NotNull @Min(0) Long expected_revision, @NotBlank String actual_time,
                             @jakarta.validation.constraints.NotEmpty @Size(max = 50) List<@Valid OptionRef> items,
                             @Size(max = 1000) String note,
                             @Size(max = 100) List<@NotBlank @Size(max = 64) String> anomaly_ids,
                             List<@Valid PhotoBody> photos) { }

    private record DeviceAsset(String id, String deviceEui, String name, long revision, String assignmentKind,
                               String placeId, String address, boolean archived) { }

    private record ParsedPhoto(String name, String mimeType, byte[] bytes, String sha256) { }

    private record FieldVisibility(String sql, List<Object> args) { }

    private static final Map<String, String> KINDS = Map.of("ADD", "新增设备", "REPLACE", "更换设备",
        "ARCHIVE", "删除设备（归档）", "FAULT", "复核故障", "MAINTENANCE", "普通维护");
    private static final Set<String> IMAGE_TYPES = Set.of("image/jpeg", "image/png", "image/webp");
    private static final int MAX_PHOTO_BYTES = 1_048_576;
    // Four photos keep the base64 request below the shared 2MiB JSON body limit at normal camera compression.
    private static final int MAX_PHOTOS = 4;

    private final JdbcTemplate jdbc;
    private final ManagementGuard guard;
    private final FieldAccess fieldAccess;
    private final DeviceAccessScope access;
    private final ScopeFilter scopes;
    private final MaintenanceOptions options;
    private final MaintenanceRecordAnomalies links;
    private final AnomalyQueries anomalies;
    private final MaintenanceRecordReader reader;
    private final IdempotencyStore idem;
    private final AuditService audit;
    private final DataTransferPayloadCipher cipher;
    private final DatabaseTime time;

    public DeviceMaintenanceService(JdbcTemplate jdbc, ManagementGuard guard, FieldAccess fieldAccess,
                                    DeviceAccessScope access, ScopeFilter scopes, MaintenanceOptions options,
                                    MaintenanceRecordAnomalies links, AnomalyQueries anomalies,
                                    MaintenanceRecordReader reader, IdempotencyStore idem, AuditService audit,
                                    DataTransferPayloadCipher cipher, DatabaseTime time) {
        this.jdbc = jdbc; this.guard = guard; this.fieldAccess = fieldAccess; this.access = access;
        this.scopes = scopes; this.options = options; this.links = links; this.anomalies = anomalies;
        this.reader = reader; this.idem = idem; this.audit = audit; this.cipher = cipher; this.time = time;
    }

    @Transactional
    public MaintenanceRecordModels.Entry create(AuthService.Identity actor, String audience, String tenantOrNull,
            String deviceId, String key, CreateBody body, String requestId, ScopeFilter.Selection selection) {
        if (deviceId == null || deviceId.isBlank() || deviceId.length() > 64) throw ApiError.missing();
        boolean field = "field".equals(audience);
        if (!field && !"management".equals(audience)) throw ApiError.bad("无效操作端");
        String tenant;
        if (field) {
            fieldAccess.begin(actor, "maintenance:write");
            tenant = null;
        } else {
            if (tenantOrNull == null || tenantOrNull.isBlank()) throw ApiError.bad("管理租户业务必须选择已授权的X-Tenant-Id");
            guard.begin(actor, "maintenance:write", tenantOrNull, "management");
            tenant = tenantOrNull;
        }
        idem.validateKey(key);
        Object fingerprint = field ? List.of(audience, deviceId, body) : List.of(audience, tenant, deviceId, body);
        String hash = idem.fingerprint(fingerprint);
        var replay = idem.replay(actor.user().id(), "device-maintenance", key, hash, MaintenanceRecordModels.Entry.class);
        if (replay != null) {
            requireReplayReadable(actor, audience, tenant, selection, replay.id());
            if (!field && !replay.anomalies().isEmpty())
                return withAnomalySummaries(actor, tenant, ScopeFilter.Selection.all(), replay);
            return replay;
        }
        if (body == null) throw ApiError.bad("维护请求无效");
        if (body.items() == null || body.items().isEmpty())
            throw new ApiError(400, "MAINTENANCE_ITEMS_REQUIRED", "至少选择一项维护内容");
        OffsetDateTime actualAt = parseTime(body.actual_time(), "实际维护时间");
        String note = normalizeNote(body.note());
        List<ParsedPhoto> photos = parsePhotos(body.photos());
        if (!photos.isEmpty() && !cipher.ready())
            throw new ApiError(503, "ATTACHMENT_ENCRYPTION_UNAVAILABLE", "未配置附件加密，未保存维护记录及照片");
        List<String> anomalyIds = body.anomaly_ids() == null ? List.of() : body.anomaly_ids();
        if (field && !anomalyIds.isEmpty()) throw ApiError.bad("现场维护不支持关联异常");
        if (field) {
            tenant = fieldAccess.tenant(deviceId);
        }
        DeviceAsset device = lockDevice(tenant, deviceId);
        if (field) fieldAccess.requireDevice(actor, tenant, deviceId);
        else if (!managementDeviceAllowed(actor, tenant, device)) throw ApiError.missing();
        if (device.archived()) throw ApiError.conflict("DEVICE_ARCHIVED", "设备已归档或移交，请刷新后重试");
        if (device.revision() != body.expected_revision())
            throw ApiError.conflict("REVISION_CONFLICT", "设备已变化，请重新核对");
        List<MaintenanceOptions.Selection> selections = body.items().stream()
            .map(item -> new MaintenanceOptions.Selection(item.id(), item.revision())).toList();
        List<MaintenanceOptions.Snapshot> snapshots = options.maintenanceSelections(selections);
        if (note == null && snapshots.stream().anyMatch(MaintenanceOptions.Snapshot::requiresNote))
            throw new ApiError(400, "NOTE_REQUIRED", "所选维护内容要求填写备注");
        OffsetDateTime submittedAt = time.now();
        String recordId = UUID.randomUUID().toString();
        String operation = recordId;
        FieldMaintenance.maintained(jdbc, recordId, actor.user().id(), tenant, deviceId, submittedAt, actualAt,
            note, operation);
        for (MaintenanceOptions.Snapshot snapshot : snapshots) {
            jdbc.update("INSERT INTO maintenance_record_items(record_id,tenant_id,option_id,option_name,"
                    + "requires_note,sort_order) VALUES(?,?,?,?,?,?)",
                recordId, tenant, snapshot.id(), snapshot.name(), snapshot.requiresNote(), snapshot.sortOrder());
        }
        for (ParsedPhoto photo : photos) {
            String photoId = UUID.randomUUID().toString();
            var encrypted = cipher.encryptScope(MaintenanceRecordReader.photoScope(tenant, recordId, photoId),
                photo.bytes());
            jdbc.update("""
                INSERT INTO maintenance_record_photos(id,tenant_id,record_id,filename,mime_type,byte_size,
                    content_sha256,ciphertext,nonce,uploaded_by,uploaded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)
                """, photoId, tenant, recordId, photo.name(), photo.mimeType(), photo.bytes().length,
                photo.sha256(), encrypted.ciphertext(), encrypted.nonce(), actor.user().id(), submittedAt);
        }
        if (!field && !anomalyIds.isEmpty()) links.link(actor, tenant, selection, recordId, anomalyIds);
        audit.record(actor.user().id(), tenant, "DEVICE_MAINTENANCE", recordId, "SUCCESS", requestId);
        MaintenanceRecordModels.Entry result = loadEntry(tenant, recordId);
        if (!field && !anomalyIds.isEmpty()) result = withAnomalySummaries(actor, tenant, selection, result);
        idem.save(actor.user().id(), "device-maintenance", key, hash, result);
        return result;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public MaintenanceRecordModels.PhotoContent managementPhoto(AuthService.Identity actor, String tenant,
            ScopeFilter.Selection selection, String recordId, String photoId) {
        String resolvedTenant = requireManagementRecord(actor, tenant, selection, recordId);
        return reader.photo(resolvedTenant, recordId, photoId);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Page<MaintenanceRecordModels.Entry> fieldRecords(AuthService.Identity actor, int page, Integer size,
            String mine, String tenantId, String placeId, String deviceId, String pointId, String kind,
            String from, String to) {
        return fieldRecords(actor, page, size, mine, tenantId, placeId, deviceId, null, pointId, kind, from, to);
    }

    private Page<MaintenanceRecordModels.Entry> fieldRecords(AuthService.Identity actor, int page, Integer size,
            String mine, String tenantId, String placeId, String deviceId, String fixedDeviceId, String pointId,
            String kind, String from, String to) {
        fieldAccess.require(actor, "maintenance:read");
        FieldVisibility visibility = fieldVisibility(actor);
        StringBuilder where = new StringBuilder(" FROM field_maintenance_records m WHERE (").append(visibility.sql()).append(')');
        List<Object> args = new ArrayList<>(visibility.args());
        String resolvedDevice = fixedDeviceId != null ? fixedDeviceId : deviceId;
        if (fixedDeviceId != null && deviceId != null && !fixedDeviceId.equals(deviceId))
            throw ApiError.bad("设备编号不一致");
        if (resolvedDevice != null && !resolvedDevice.isBlank()) {
            if (resolvedDevice.length() > 64) throw ApiError.bad("设备编号无效");
            where.append(" AND (m.device_id=? OR m.next_device_id=?)");
            args.add(resolvedDevice); args.add(resolvedDevice);
        }
        String resolvedTenant = tenantId == null || tenantId.isBlank() ? null : fieldAccess.requireTenant(actor, tenantId);
        if (resolvedTenant != null) { where.append(" AND m.tenant_id=?"); args.add(resolvedTenant); }
        if (placeId != null && !placeId.isBlank()) {
            if (placeId.length() > 64) throw ApiError.bad("安装点编号无效");
            String placeTenant = jdbc.queryForList("SELECT tenant_id FROM places WHERE id=?", String.class, placeId)
                .stream().findFirst().orElse(null);
            if (placeTenant == null) throw ApiError.missing();
            if (resolvedTenant != null && !resolvedTenant.equals(placeTenant)) throw ApiError.bad("所选位置不属于所选单位");
            fieldAccess.requirePlace(actor, placeTenant, placeId);
            where.append(" AND EXISTS (SELECT 1 FROM (WITH RECURSIVE __field_hist_place(id,tenant_id) AS ("
                + "SELECT p.id,p.tenant_id FROM places p WHERE p.id=? AND p.tenant_id=? AND p.archived_at IS NULL "
                + "UNION ALL SELECT c.id,c.tenant_id FROM places c JOIN __field_hist_place h ON c.parent_place_id=h.id "
                + "AND c.tenant_id=h.tenant_id WHERE c.archived_at IS NULL) SELECT id,tenant_id FROM __field_hist_place) "
                + "__field_hist_tree WHERE __field_hist_tree.tenant_id=m.tenant_id AND __field_hist_tree.id=m.place_id)");
            args.add(placeId); args.add(placeTenant);
        }
        if (pointId != null && !pointId.isBlank()) {
            if (pointId.length() > 64) throw ApiError.bad("安装点编号无效");
            where.append(" AND m.point_id=?"); args.add(pointId);
        }
        if (kind != null && !kind.isBlank()) {
            if (!KINDS.containsKey(kind)) throw ApiError.bad("无效维护类型");
            where.append(" AND m.kind=?"); args.add(kind);
        }
        if (mine != null && !mine.isBlank()) {
            if (!mine.equals("true") && !mine.equals("false")) throw ApiError.bad("本人标记无效");
            if (mine.equals("true")) { where.append(" AND m.actor_id=?"); args.add(actor.user().id()); }
        }
        OffsetDateTime fromTime = parseOptionalTime(from, "开始时间");
        OffsetDateTime toTime = parseOptionalTime(to, "结束时间");
        if (fromTime != null && toTime != null && !fromTime.isBefore(toTime))
            throw ApiError.bad("开始时间必须早于结束时间");
        if (fromTime != null) { where.append(" AND m.occurred_at>=?"); args.add(fromTime); }
        if (toTime != null) { where.append(" AND m.occurred_at<?"); args.add(toTime); }
        var pagination = Pagination.of(page, size, 20);
        long total = jdbc.queryForObject("SELECT COUNT(*)" + where, Long.class, args.toArray());
        List<Object> pageArgs = new ArrayList<>(args);
        pageArgs.add(pagination.size()); pageArgs.add(pagination.offset());
        List<MaintenanceRecordModels.Entry> rows = jdbc.query("SELECT " + MaintenanceRecordReader.ENTRY_COLUMNS
                + where + " ORDER BY m.occurred_at DESC,m.id LIMIT ? OFFSET ?",
            (rs, n) -> MaintenanceRecordReader.baseEntry(rs), pageArgs.toArray());
        return new Page<>(reader.withRelations(rows), total, page, pagination.size());
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Page<MaintenanceRecordModels.Entry> fieldDeviceRecords(AuthService.Identity actor, String deviceId,
            int page, Integer size) {
        if (deviceId == null || deviceId.isBlank() || deviceId.length() > 64) throw ApiError.missing();
        return fieldRecords(actor, page, size, null, null, null, null, deviceId, null, null, null, null);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public MaintenanceRecordModels.Entry fieldRecord(AuthService.Identity actor, String recordId) {
        fieldAccess.require(actor, "maintenance:read");
        if (recordId == null || recordId.isBlank() || recordId.length() > 64) throw ApiError.missing();
        FieldVisibility visibility = fieldVisibility(actor);
        List<MaintenanceRecordModels.Entry> rows = jdbc.query("SELECT " + MaintenanceRecordReader.ENTRY_COLUMNS
                + " FROM field_maintenance_records m WHERE m.id=? AND (" + visibility.sql() + ")",
            (rs, n) -> MaintenanceRecordReader.baseEntry(rs), append(recordId, visibility.args()).toArray());
        if (rows.isEmpty()) throw ApiError.missing();
        return reader.withRelations(rows).getFirst();
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public MaintenanceRecordModels.PhotoContent fieldPhoto(AuthService.Identity actor, String recordId, String photoId) {
        fieldAccess.require(actor, "maintenance:read");
        MaintenanceRecordModels.Entry record = fieldRecord(actor, recordId);
        return reader.photo(record.tenantId(), recordId, photoId);
    }

    private MaintenanceRecordModels.Entry loadEntry(String tenant, String recordId) {
        List<MaintenanceRecordModels.Entry> rows = jdbc.query("SELECT " + MaintenanceRecordReader.ENTRY_COLUMNS
                + " FROM field_maintenance_records m WHERE m.tenant_id=? AND m.id=?",
            (rs, n) -> MaintenanceRecordReader.baseEntry(rs), tenant, recordId);
        if (rows.isEmpty()) throw ApiError.missing();
        return reader.withRelations(rows).getFirst();
    }

    private MaintenanceRecordModels.Entry withAnomalySummaries(AuthService.Identity actor, String tenant,
            ScopeFilter.Selection selection, MaintenanceRecordModels.Entry entry) {
        var linked = links.links(List.of(entry.id()));
        var ids = linked.getOrDefault(entry.id(), List.of());
        if (ids.isEmpty()) return entry;
        var visible = anomalies.linked(actor.user().id(), tenant, selection, ids, false);
        Map<String, AnomalyModels.LinkedAnomaly> byId = visible.stream().collect(Collectors.toMap(
            AnomalyModels.AnomalyEvent::id, MaintenanceRecordAnomalies::summary, (first, ignored) -> first));
        return new MaintenanceRecordModels.Entry(entry.id(), entry.occurredAt(), entry.actualAt(), entry.username(),
            entry.actorName(), entry.kind(), entry.tenantName(), entry.placeName(), entry.serial(), entry.nextSerial(),
            entry.deviceName(), entry.note(), entry.eventId(), entry.pointId(), entry.locationAddress(),
            entry.tenantId(), entry.deviceId(), entry.nextDeviceId(), entry.operationId(), entry.reasonId(),
            entry.reasonName(), entry.items(), entry.photos(), ids.stream().map(byId::get)
                .filter(Objects::nonNull).toList());
    }

    private void requireReplayReadable(AuthService.Identity actor, String audience, String tenant,
            ScopeFilter.Selection selection, String recordId) {
        if ("field".equals(audience)) {
            fieldAccess.require(actor, "maintenance:write");
            FieldVisibility visibility = fieldVisibility(actor);
            Long count = jdbc.queryForObject("SELECT COUNT(*) FROM field_maintenance_records m WHERE m.id=? AND ("
                + visibility.sql() + ")", Long.class, append(recordId, visibility.args()).toArray());
            if (count == null || count == 0) throw ApiError.missing();
            return;
        }
        requireManagementRecord(actor, tenant, ScopeFilter.Selection.all(), recordId);
    }

    private String requireManagementRecord(AuthService.Identity actor, String tenant,
            ScopeFilter.Selection selection, String recordId) {
        if (recordId == null || recordId.isBlank() || recordId.length() > 64) throw ApiError.missing();
        String user = actor.user().id();
        var tree = scopes.devices(user, "m", tenant, selection);
        var visibility = FieldMaintenance.visibility(access, user);
        List<Object> args = new ArrayList<>();
        args.add(recordId);
        args.addAll(tree.bindings()); args.addAll(visibility.bindings());
        String sql = "SELECT m.tenant_id FROM field_maintenance_records m WHERE m.id=? AND (" + tree.sql() + ")"
            + visibility.and();
        return jdbc.queryForList(sql, String.class, args.toArray()).stream().findFirst().orElseThrow(ApiError::missing);
    }

    private DeviceAsset lockDevice(String tenant, String deviceId) {
        return jdbc.query("SELECT id,device_eui,name,revision,assignment_kind,place_id,address,archived_at FROM devices"
                + " WHERE tenant_id=? AND id=? FOR UPDATE",
            (rs, n) -> new DeviceAsset(rs.getString(1), rs.getString(2), rs.getString(3), rs.getLong(4),
                rs.getString(5), rs.getString(6), rs.getString(7), rs.getObject(8, OffsetDateTime.class) != null),
            tenant, deviceId)
            .stream().findFirst().orElseThrow(ApiError::missing);
    }

    private boolean managementDeviceAllowed(AuthService.Identity actor, String tenant, DeviceAsset device) {
        if ("MAINTENANCE".equals(device.assignmentKind()) || "ARCHIVE".equals(device.assignmentKind()))
            return actor.permissions().contains(AssignmentService.stockPermission(device.assignmentKind()));
        var filter = access.historicalPredicate(actor.user().id(), "d.tenant_id", "d.id", "d.place_id");
        List<Object> args = new ArrayList<>();
        args.add(tenant); args.add(device.id()); args.addAll(filter.bindings());
        Long count = jdbc.queryForObject("SELECT COUNT(*) FROM devices d WHERE d.tenant_id=? AND d.id=?" + filter.and(),
            Long.class, args.toArray());
        return count != null && count > 0;
    }

    private FieldVisibility fieldVisibility(AuthService.Identity actor) {
        var places = fieldAccess.places(actor, "m.tenant_id", "m.place_id");
        List<Object> args = new ArrayList<>(places.bindings());
        args.add(actor.user().id());
        String sql = "((" + places.sql() + ") OR (EXISTS (SELECT 1 FROM lookup_grants __mv_dev WHERE __mv_dev.user_id=?"
            + " AND __mv_dev.audience='field' AND __mv_dev.kind='DEVICE' AND __mv_dev.tenant_id=m.tenant_id"
            + " AND (__mv_dev.device_id=m.device_id OR __mv_dev.device_id=m.next_device_id))"
            + " AND EXISTS (SELECT 1 FROM tenants __mv_tenant WHERE __mv_tenant.id=m.tenant_id AND __mv_tenant.enabled=TRUE)))";
        sql += " AND (m.location_kind IS NULL OR m.location_kind NOT IN ('MAINTENANCE','ARCHIVE') OR EXISTS ("
            + "SELECT 1 FROM lookup_grants g JOIN lookup_permissions p ON p.user_id=g.user_id AND p.audience=g.audience"
            + " WHERE g.user_id=? AND g.audience='field' AND g.tenant_id=m.tenant_id AND g.kind='TENANT'"
            + " AND p.permission=CASE m.location_kind WHEN 'ARCHIVE' THEN 'installation:archive' ELSE 'installation:maintenance' END))";
        args.add(actor.user().id());
        return new FieldVisibility(sql, List.copyOf(args));
    }

    private static List<Object> append(Object head, List<Object> tail) {
        List<Object> values = new ArrayList<>(tail.size() + 1);
        values.add(head);
        values.addAll(tail);
        return values;
    }

    private static OffsetDateTime parseTime(String value, String field) {
        if (value == null || value.isBlank()) throw ApiError.bad(field + "不能为空");
        try {
            OffsetDateTime parsed = OffsetDateTime.parse(value);
            OffsetDateTime utc = parsed.withOffsetSameInstant(ZoneOffset.UTC);
            if (parsed.getYear() < 1 || parsed.getYear() > 9999 || utc.getYear() < 1 || utc.getYear() > 9999
                || parsed.getNano() % 1000 != 0)
                throw ApiError.bad(field + "须为公元0001至9999年且不超过微秒精度");
            return parsed;
        } catch (DateTimeParseException failure) {
            throw ApiError.bad(field + "必须为带明确时区偏移的ISO-8601时间");
        } catch (DateTimeException failure) {
            throw ApiError.bad(field + "必须为带明确时区偏移的ISO-8601时间");
        }
    }

    private static OffsetDateTime parseOptionalTime(String value, String field) {
        if (value == null || value.isBlank()) return null;
        return parseTime(value, field);
    }

    private static String normalizeNote(String value) {
        if (value == null) return null;
        if (malformed(value)) throw ApiError.bad("备注包含无效字符");
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (Character.isISOControl(c) && c != '\n' && c != '\r' && c != '\t')
                throw ApiError.bad("备注包含无效字符");
        }
        String normalized = value.trim();
        if (normalized.length() > 1000) throw ApiError.bad("备注不能超过1000个字符");
        return normalized.isEmpty() ? null : normalized;
    }

    private static List<ParsedPhoto> parsePhotos(List<PhotoBody> photos) {
        if (photos == null || photos.isEmpty()) return List.of();
        if (photos.size() > MAX_PHOTOS) throw new ApiError(400, "PHOTO_LIMIT_EXCEEDED", "单次最多上传4张现场照片");
        List<ParsedPhoto> parsed = new ArrayList<>();
        for (PhotoBody photo : photos) {
            if (photo == null) throw ApiError.bad("照片请求无效");
            String name = photoName(photo.name());
            String mime = photoMime(photo.content_type());
            String encoded = photo.data_base64();
            if (encoded == null || encoded.isBlank() || encoded.length() > 1_500_000)
                throw new ApiError(400, "PHOTO_INVALID", "照片编码无效或超过大小限制");
            byte[] bytes;
            try {
                bytes = Base64.getDecoder().decode(encoded);
            } catch (IllegalArgumentException failure) {
                throw new ApiError(400, "PHOTO_INVALID", "照片必须为有效Base64编码");
            }
            if (bytes.length == 0 || bytes.length > MAX_PHOTO_BYTES)
                throw new ApiError(400, "PHOTO_INVALID", "单张照片必须为1字节至1MiB");
            if (!imageSignatureMatches(mime, bytes))
                throw new ApiError(400, "PHOTO_INVALID", "照片内容与声明的图片类型不符或不受支持");
            parsed.add(new ParsedPhoto(name, mime, bytes, MaintenanceRecordReader.sha256(bytes)));
        }
        return parsed;
    }

    private static String photoName(String value) {
        if (value == null) throw new ApiError(400, "PHOTO_INVALID", "照片文件名不能为空");
        if (malformed(value)) throw new ApiError(400, "PHOTO_INVALID", "照片文件名包含无效字符");
        for (int i = 0; i < value.length(); i++)
            if (Character.isISOControl(value.charAt(i)))
                throw new ApiError(400, "PHOTO_INVALID", "照片文件名包含无效字符");
        String normalized = value.trim();
        if (normalized.isEmpty() || normalized.length() > 200 || normalized.equals(".") || normalized.equals("..")
            || normalized.indexOf('/') >= 0 || normalized.indexOf('\\') >= 0)
            throw new ApiError(400, "PHOTO_INVALID", "照片文件名必须为不含路径的1至200字符文本");
        return normalized;
    }

    private static String photoMime(String value) {
        if (value == null) throw new ApiError(400, "PHOTO_INVALID", "照片类型不能为空");
        String normalized = value.trim().toLowerCase(java.util.Locale.ROOT);
        if (!IMAGE_TYPES.contains(normalized))
            throw new ApiError(400, "PHOTO_INVALID", "照片仅支持 JPEG、PNG 或 WebP");
        return normalized;
    }

    private static boolean imageSignatureMatches(String mime, byte[] bytes) {
        return switch (mime) {
            case "image/jpeg" -> bytes.length >= 3 && (bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xFF) == 0xD8
                && (bytes[2] & 0xFF) == 0xFF;
            case "image/png" -> bytes.length >= 8 && (bytes[0] & 0xFF) == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E
                && bytes[3] == 0x47 && bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A;
            case "image/webp" -> bytes.length >= 12 && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F'
                && bytes[3] == 'F' && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P';
            default -> false;
        };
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
