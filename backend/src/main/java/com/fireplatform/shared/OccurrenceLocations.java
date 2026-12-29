package com.fireplatform.shared;

import java.time.OffsetDateTime;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * Resolves a new fact's occurrence assignment from its trusted source time. A late observation is
 * attached to the interval that covered that time, never to the device's latest position. Legacy
 * rows without any assignment remain NULL so existing authorization stays compatible.
 */
public final class OccurrenceLocations {
    public record Snapshot(String kind, String assignmentId, String pointId, String placeId, String address) {
        public static final Snapshot LEGACY = new Snapshot(null, null, null, null, null);
        public static final Snapshot UNKNOWN = new Snapshot("UNKNOWN", null, null, null, null);
        public static Snapshot special(String kind, String assignmentId) { return new Snapshot(kind, assignmentId, null, null, null); }
        public boolean legacy() { return kind == null; }
    }
    private record Assignment(String id, String kind, String pointId, String placeId, String address, OffsetDateTime startedAt) { }
    private record Point(String placeId, String address, OffsetDateTime createdAt) { }

    private OccurrenceLocations() { }

    public static Snapshot resolve(JdbcTemplate jdbc, String tenant, String device, OffsetDateTime occurredAt, OffsetDateTime now) {
        if (tenant == null || device == null) return Snapshot.LEGACY;
        if (occurredAt == null) {
            var special = jdbc.query("SELECT id,kind FROM device_assignments WHERE tenant_id=? AND device_id=?"
                + " AND kind IN ('MAINTENANCE','ARCHIVE') AND started_at IS NOT NULL AND started_at<=? AND ended_at IS NULL"
                + " ORDER BY started_at DESC,id DESC LIMIT 1", (rs, n) -> new String[]{rs.getString(1), rs.getString(2)}, tenant, device, now);
            if (!special.isEmpty()) return Snapshot.special(special.getFirst()[1], special.getFirst()[0]);
            return assignmentCount(jdbc, tenant, device) == 0 ? Snapshot.LEGACY : Snapshot.UNKNOWN;
        }
        var special = jdbc.query("SELECT id,kind FROM device_assignments WHERE tenant_id=? AND device_id=?"
            + " AND kind IN ('MAINTENANCE','ARCHIVE') AND started_at IS NOT NULL AND started_at<=? AND (ended_at IS NULL OR ended_at>?)"
            + " ORDER BY started_at DESC,id DESC LIMIT 1", (rs, n) -> new String[]{rs.getString(1), rs.getString(2)}, tenant, device, occurredAt, occurredAt);
        if (!special.isEmpty()) return Snapshot.special(special.getFirst()[1], special.getFirst()[0]);
        var points = jdbc.query("SELECT id,kind,point_id,place_id,address,started_at FROM device_assignments WHERE tenant_id=? AND device_id=?"
            + " AND kind='POINT' AND (started_at IS NULL OR started_at<=?) AND (ended_at IS NULL OR ended_at>?)"
            + " ORDER BY CASE WHEN started_at IS NULL THEN 1 ELSE 0 END, started_at DESC, id DESC LIMIT 2",
            (rs, n) -> new Assignment(rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4), rs.getString(5), rs.getObject(6, OffsetDateTime.class)),
            tenant, device, occurredAt, occurredAt);
        if (points.size() > 1) return Snapshot.UNKNOWN;
        if (points.size() == 1) {
            var assignment = points.getFirst();
            if (assignment.pointId() == null) return Snapshot.UNKNOWN;
            var point = point(jdbc, tenant, assignment.pointId(), occurredAt);
            if (point == null) return new Snapshot("UNKNOWN", assignment.id(), null, null, null);
            // A baseline assignment has an unknown start. It only proves an occurrence after that
            // point snapshot was created; earlier observations stay unresolved instead of guessed.
            if (assignment.startedAt() == null && point.createdAt() != null && occurredAt.isBefore(point.createdAt()))
                return new Snapshot("UNKNOWN", assignment.id(), null, null, null);
            return new Snapshot("POINT", assignment.id(), assignment.pointId(), point.placeId(), point.address());
        }
        var unknown = jdbc.queryForList("SELECT id FROM device_assignments WHERE tenant_id=? AND device_id=? AND kind='UNKNOWN'"
            + " AND (started_at IS NULL OR started_at<=?) AND (ended_at IS NULL OR ended_at>?) ORDER BY started_at DESC NULLS LAST,id DESC LIMIT 1",
            String.class, tenant, device, occurredAt, occurredAt);
        if (!unknown.isEmpty()) return new Snapshot("UNKNOWN", unknown.getFirst(), null, null, null);
        return assignmentCount(jdbc, tenant, device) == 0 ? Snapshot.LEGACY : Snapshot.UNKNOWN;
    }

    private static long assignmentCount(JdbcTemplate jdbc, String tenant, String device) {
        Long count = jdbc.queryForObject("SELECT COUNT(*) FROM device_assignments WHERE tenant_id=? AND device_id=?", Long.class, tenant, device);
        return count == null ? 0 : count;
    }

    private static Point point(JdbcTemplate jdbc, String tenant, String pointId, OffsetDateTime occurredAt) {
        List<Point> rows = jdbc.query("SELECT p.place_id,"
            + " COALESCE((SELECT r.address_before FROM installation_point_revisions r WHERE r.point_id=p.id AND r.occurred_at>? ORDER BY r.revision ASC LIMIT 1),p.address) AS address,"
            + " p.created_at FROM installation_points p WHERE p.id=? AND p.tenant_id=?",
            (rs, n) -> new Point(rs.getString(1), rs.getString(2), rs.getObject(3, OffsetDateTime.class)), occurredAt, pointId, tenant);
        return rows.isEmpty() ? null : rows.getFirst();
    }
}
