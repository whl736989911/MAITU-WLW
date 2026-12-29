package com.fireplatform.alarmgroup;

import com.fireplatform.shared.OccurrenceLocations;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;

/** Prefer the persisted snapshot, including for untimed alarms processed after a move. */
public final class AlarmEventEligibility {
    public record Route(String kind, String placeId) {
        public boolean specialPosition() {
            return "MAINTENANCE".equals(kind) || "ARCHIVE".equals(kind);
        }
    }

    /**
     * Notification route at the report's own occurrence segment. A legacy row without a snapshot may use the
     * current point only while no move evidence exists; an explicit UNKNOWN or a moved device without old
     * location evidence is blocked and audited by the caller instead of guessing the new point.
     */
    public record ExternalRoute(String kind, String placeId, String pointId, String assignmentId,
            boolean special, boolean blocked, String reason) {
        public boolean deliverable() { return !special && !blocked; }
    }

    private AlarmEventEligibility() { }

    public static Route fireRoute(JdbcTemplate jdbc, String tenant, Map<String,Object> alarm, OffsetDateTime now) {
        if (alarm.get("location_kind") instanceof String kind)
            return new Route(kind, (String) alarm.get("place_id"));
        OffsetDateTime at = Boolean.TRUE.equals(alarm.get("source_time_known"))
            ? (OffsetDateTime) alarm.get("occurred_at") : null;
        var location = OccurrenceLocations.resolve(jdbc, tenant, (String) alarm.get("device_id"), at, now);
        return new Route(location.kind(), location.placeId());
    }

    public static ExternalRoute externalRoute(JdbcTemplate jdbc, String tenant, Map<String,Object> alarm, OffsetDateTime now) {
        String deviceId = alarm.get("device_id") == null ? null : String.valueOf(alarm.get("device_id"));
        String assignmentId = text(alarm.get("assignment_id"));
        String pointId = text(alarm.get("point_id"));
        if (alarm.get("location_kind") instanceof String kind && !kind.isBlank()) {
            return switch (kind) {
                case "MAINTENANCE", "ARCHIVE" -> new ExternalRoute(kind, null, null, assignmentId, true, false, null);
                case "UNKNOWN" -> blocked("LOCATION_UNKNOWN", assignmentId);
                case "POINT" -> point(jdbc, tenant, text(alarm.get("place_id")), pointId, assignmentId);
                default -> blocked("LOCATION_KIND_UNSUPPORTED", assignmentId);
            };
        }
        if (tenant == null || deviceId == null) return blocked("LOCATION_UNKNOWN", assignmentId);
        OffsetDateTime at = Boolean.TRUE.equals(alarm.get("source_time_known"))
            ? alarm.get("occurred_at") instanceof OffsetDateTime value ? value : null : null;
        var snapshot = OccurrenceLocations.resolve(jdbc, tenant, deviceId, at, now);
        if ("MAINTENANCE".equals(snapshot.kind()) || "ARCHIVE".equals(snapshot.kind()))
            return new ExternalRoute(snapshot.kind(), null, null, snapshot.assignmentId(), true, false, null);
        if ("POINT".equals(snapshot.kind()))
            return point(jdbc, tenant, snapshot.placeId(), snapshot.pointId(), snapshot.assignmentId());
        return legacyFallback(jdbc, tenant, deviceId, "UNKNOWN".equals(snapshot.kind()), snapshot.assignmentId());
    }

    private static ExternalRoute legacyFallback(JdbcTemplate jdbc, String tenant, String deviceId,
            boolean resolutionUnknown, String assignmentId) {
        var rows = jdbc.query("SELECT assignment_kind,place_id FROM devices WHERE tenant_id=? AND id=?",
            (rs, n) -> new String[]{rs.getString(1), rs.getString(2)}, tenant, deviceId);
        if (rows.isEmpty()) return blocked("LOCATION_UNKNOWN", assignmentId);
        String kind = rows.getFirst()[0];
        String place = rows.getFirst()[1];
        if ("MAINTENANCE".equals(kind) || "ARCHIVE".equals(kind))
            return resolutionUnknown ? blocked("LOCATION_UNCONFIRMED", assignmentId)
                : new ExternalRoute(kind, null, null, assignmentId, true, false, null);
        if (kind != null && !"POINT".equals(kind) && !"UNKNOWN".equals(kind)) return blocked("LOCATION_UNKNOWN", assignmentId);
        long moves = count(jdbc, "SELECT COUNT(*) FROM device_place_history WHERE tenant_id=? AND device_id=? AND action='MOVE'", tenant, deviceId);
        long ended = count(jdbc, "SELECT COUNT(*) FROM device_assignments WHERE tenant_id=? AND device_id=? AND (ended_at IS NOT NULL OR current_slot IS NULL)", tenant, deviceId);
        if (moves > 0 || ended > 0) return blocked("LOCATION_UNCONFIRMED_AFTER_MOVE", assignmentId);
        if (resolutionUnknown) {
            List<Map<String,Object>> current = jdbc.queryForList("SELECT point_id,place_id FROM device_assignments WHERE tenant_id=? AND device_id=? AND current_slot=1 AND kind='POINT'", tenant, deviceId);
            if (current.size() > 1) return blocked("LOCATION_UNCONFIRMED", assignmentId);
            if (current.size() == 1) place = current.getFirst().get("place_id") instanceof String value ? value : null;
        }
        if (place != null && !place.isBlank() && !placeExists(jdbc, tenant, place))
            return blocked("LOCATION_PLACE_UNAVAILABLE", assignmentId);
        return new ExternalRoute("LEGACY", place, null, assignmentId, false, false, null);
    }

    private static ExternalRoute point(JdbcTemplate jdbc, String tenant, String placeId, String pointId, String assignmentId) {
        if (placeId == null || placeId.isBlank()) return blocked("LOCATION_PLACE_MISSING", assignmentId);
        if (!placeExists(jdbc, tenant, placeId)) return blocked("LOCATION_PLACE_UNAVAILABLE", assignmentId);
        return new ExternalRoute("POINT", placeId, pointId, assignmentId, false, false, null);
    }

    private static ExternalRoute blocked(String reason, String assignmentId) {
        return new ExternalRoute("UNKNOWN", null, null, assignmentId, false, true, reason);
    }

    private static boolean placeExists(JdbcTemplate jdbc, String tenant, String place) {
        Long count = jdbc.queryForObject("SELECT COUNT(*) FROM places WHERE tenant_id=? AND id=?", Long.class, tenant, place);
        return count != null && count > 0;
    }

    private static long count(JdbcTemplate jdbc, String sql, String tenant, String device) {
        Long value = jdbc.queryForObject(sql, Long.class, tenant, device);
        return value == null ? 0 : value;
    }

    private static String text(Object value) {
        if (!(value instanceof String text) || text.isBlank()) return null;
        return text;
    }
}
