package com.fireplatform.device;

import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.DataTransferPayloadCipher;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/** Read-side relations and encrypted photo content for maintenance records. Authorization stays with callers. */
@Service
public class MaintenanceRecordReader {
    private final JdbcTemplate jdbc;
    private final DataTransferPayloadCipher cipher;

    public MaintenanceRecordReader(JdbcTemplate jdbc, DataTransferPayloadCipher cipher) {
        this.jdbc = jdbc; this.cipher = cipher;
    }

    public static final String ENTRY_COLUMNS =
        "m.id,m.occurred_at,m.actual_at,m.username,m.actor_name,m.kind,m.tenant_name,m.place_name,m.serial,"
        + "m.next_serial,m.device_name,m.note,m.event_id,m.point_id,m.location_address,m.tenant_id,m.device_id,"
        + "m.next_device_id,m.operation_id,m.reason_id,m.reason_name";

    public static MaintenanceRecordModels.Entry baseEntry(ResultSet rs) throws SQLException {
        return new MaintenanceRecordModels.Entry(rs.getString(1), rs.getObject(2, OffsetDateTime.class),
            rs.getObject(3, OffsetDateTime.class), rs.getString(4), rs.getString(5), rs.getString(6),
            rs.getString(7), rs.getString(8), rs.getString(9), rs.getString(10), rs.getString(11), rs.getString(12),
            rs.getString(13), rs.getString(14), rs.getString(15), rs.getString(16), rs.getString(17),
            rs.getString(18), rs.getString(19), rs.getString(20), rs.getString(21), List.of(), List.of(), List.of());
    }

    /** Attach item and photo metadata in two batched queries; anomalies already present are preserved. */
    public List<MaintenanceRecordModels.Entry> withRelations(List<MaintenanceRecordModels.Entry> entries) {
        if (entries == null || entries.isEmpty()) return List.of();
        List<String> ids = entries.stream().map(MaintenanceRecordModels.Entry::id).toList();
        Map<String, List<MaintenanceRecordModels.Item>> items = items(ids);
        Map<String, List<MaintenanceRecordModels.Photo>> photos = photos(ids);
        return entries.stream().map(entry -> new MaintenanceRecordModels.Entry(entry.id(), entry.occurredAt(),
            entry.actualAt(), entry.username(), entry.actorName(), entry.kind(), entry.tenantName(), entry.placeName(),
            entry.serial(), entry.nextSerial(), entry.deviceName(), entry.note(), entry.eventId(), entry.pointId(),
            entry.locationAddress(), entry.tenantId(), entry.deviceId(), entry.nextDeviceId(), entry.operationId(),
            entry.reasonId(), entry.reasonName(), items.getOrDefault(entry.id(), List.of()),
            photos.getOrDefault(entry.id(), List.of()), entry.anomalies())).toList();
    }

    public Map<String, List<MaintenanceRecordModels.Item>> items(Collection<String> recordIds) {
        if (recordIds == null || recordIds.isEmpty()) return Map.of();
        List<String> ids = List.copyOf(new LinkedHashSet<>(recordIds));
        String marks = String.join(",", Collections.nCopies(ids.size(), "?"));
        Map<String, List<MaintenanceRecordModels.Item>> result = new HashMap<>();
        jdbc.query("SELECT record_id,option_id,option_name,requires_note FROM maintenance_record_items"
                + " WHERE record_id IN (" + marks + ") ORDER BY record_id,sort_order,option_id",
            rs -> {
                result.computeIfAbsent(rs.getString(1), ignored -> new ArrayList<>())
                    .add(new MaintenanceRecordModels.Item(rs.getString(2), rs.getString(3), rs.getBoolean(4)));
            }, ids.toArray());
        return result;
    }

    public Map<String, List<MaintenanceRecordModels.Photo>> photos(Collection<String> recordIds) {
        if (recordIds == null || recordIds.isEmpty()) return Map.of();
        List<String> ids = List.copyOf(new LinkedHashSet<>(recordIds));
        String marks = String.join(",", Collections.nCopies(ids.size(), "?"));
        Map<String, List<MaintenanceRecordModels.Photo>> result = new HashMap<>();
        jdbc.query("SELECT id,record_id,filename,mime_type,byte_size,uploaded_at FROM maintenance_record_photos"
                + " WHERE record_id IN (" + marks + ") ORDER BY record_id,uploaded_at,id",
            rs -> {
                result.computeIfAbsent(rs.getString(2), ignored -> new ArrayList<>())
                    .add(new MaintenanceRecordModels.Photo(rs.getString(1), rs.getString(3), rs.getString(4),
                        rs.getInt(5), rs.getObject(6, OffsetDateTime.class)));
            }, ids.toArray());
        return result;
    }

    public MaintenanceRecordModels.PhotoContent photo(String tenant, String recordId, String photoId) {
        if (photoId == null || photoId.isBlank() || photoId.length() > 64) throw ApiError.missing();
        var rows = jdbc.query("""
                SELECT p.id,p.record_id,p.tenant_id,p.filename,p.mime_type,p.byte_size,p.content_sha256,
                    p.ciphertext,p.nonce,r.device_id
                FROM maintenance_record_photos p
                JOIN field_maintenance_records r ON r.id=p.record_id
                WHERE p.tenant_id=? AND p.record_id=? AND p.id=?
                """, (rs, n) -> new Object[]{rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4),
                rs.getString(5), rs.getInt(6), rs.getString(7), rs.getString(8), rs.getString(9), rs.getString(10)},
            tenant, recordId, photoId);
        if (rows.isEmpty()) throw ApiError.missing();
        Object[] row = rows.getFirst();
        if (!cipher.ready()) throw new ApiError(503, "ATTACHMENT_ENCRYPTION_UNAVAILABLE", "未配置附件加密，无法读取照片");
        byte[] content;
        try {
            content = cipher.decryptScopeBytes(scope((String) row[2], (String) row[1], (String) row[0]),
                (String) row[7], (String) row[8]);
        } catch (RuntimeException failure) {
            throw new ApiError(503, "ATTACHMENT_UNREADABLE", "照片无法解密或完整性校验失败");
        }
        if (content.length != (Integer) row[5] || !MessageDigest.isEqual(
            sha256(content).getBytes(StandardCharsets.US_ASCII), ((String) row[6]).getBytes(StandardCharsets.US_ASCII)))
            throw new ApiError(503, "ATTACHMENT_UNREADABLE", "照片完整性校验失败");
        return new MaintenanceRecordModels.PhotoContent((String) row[0], (String) row[1], (String) row[2],
            (String) row[9], (String) row[3], (String) row[4], (Integer) row[5], (String) row[6], content);
    }

    public static String photoScope(String tenant, String recordId, String photoId) {
        return scope(tenant, recordId, photoId);
    }

    private static String scope(String tenant, String recordId, String photoId) {
        return "maintenance-record-photo-v1\0" + tenant + "\0" + recordId + "\0" + photoId;
    }

    public static String sha256(byte[] content) {
        try {
            return java.util.HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(content));
        } catch (java.security.NoSuchAlgorithmException failure) {
            throw new IllegalStateException("SHA-256 unavailable");
        }
    }
}
