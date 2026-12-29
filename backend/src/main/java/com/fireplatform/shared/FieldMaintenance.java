package com.fireplatform.shared;

import java.time.OffsetDateTime;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

/** Called only by the owning mutation, after replay checks and in the same transaction. */
public final class FieldMaintenance {
    private FieldMaintenance() {}

    /** Management list, export, photo, replay and anomaly links all authorize the recorded location. */
    public static DeviceAccessScope.Filter visibility(DeviceAccessScope scopes, String actor) {
        var current = scopes.historicalPredicate(actor, "m.tenant_id", "m.device_id", "m.place_id");
        var next = scopes.historicalPredicate(actor, "m.tenant_id", "m.next_device_id", "m.place_id");
        var args = new java.util.ArrayList<>(current.bindings());
        args.addAll(next.bindings());
        args.add(actor);
        return new DeviceAccessScope.Filter("(" + current.sql() + ") AND (m.next_device_id IS NULL OR (" + next.sql() + "))"
            + " AND (m.location_kind IS NULL OR m.location_kind NOT IN ('MAINTENANCE','ARCHIVE') OR EXISTS ("
            + "SELECT 1 FROM effective_user_permissions mp WHERE mp.user_id=? AND mp.permission="
            + "CASE m.location_kind WHEN 'ARCHIVE' THEN 'installation:archive' ELSE 'installation:maintenance' END))",
            java.util.List.copyOf(args));
    }

    public static void added(JdbcTemplate jdbc, String actor, String tenant, String device) {
        append(jdbc,UUID.randomUUID().toString(),actor,tenant,device,"ADD",null,null,null,null,null,null,null,null);
    }

    /** One atomic replacement: operation links the assignment rows, reason/name are recorded as a snapshot. */
    public static void replaced(JdbcTemplate jdbc, String actor, String tenant, String device, String next,
                                String operation, String reasonId, String reasonName, String note) {
        append(jdbc,UUID.randomUUID().toString(),actor,tenant,device,"REPLACE",next,null,operation,reasonId,reasonName,note,null,null);
    }

    public static void archived(JdbcTemplate jdbc, String actor, String tenant, String device, String reason) {
        append(jdbc,UUID.randomUUID().toString(),actor,tenant,device,"ARCHIVE",null,null,null,null,null,reason,null,null);
    }

    public static void reviewed(JdbcTemplate jdbc, String actor, String tenant, String device, String event, boolean handled, String note) {
        append(jdbc,UUID.randomUUID().toString(),actor,tenant,device,"FAULT",null,event,null,null,null,
            (handled ? "已处置" : "撤销处置") + (note.isBlank() ? "" : " · " + note),null,null);
    }

    /**
     * Ordinary maintenance is its own kind; it never reuses FAULT and keeps actual and submitted time
     * separately. Relations (items/photos) are inserted by the owning service after this snapshot row.
     */
    public static void maintained(JdbcTemplate jdbc, String recordId, String actor, String tenant, String device,
                                   OffsetDateTime submittedAt, OffsetDateTime actualAt, String note, String operation) {
        append(jdbc,recordId,actor,tenant,device,"MAINTENANCE",null,null,operation,null,null,note,submittedAt,actualAt);
    }

    private static void append(JdbcTemplate jdbc, String id, String actor, String tenant, String device, String kind,
                               String next, String event, String operation, String reasonId, String reasonName,
                               String note, OffsetDateTime submittedAt, OffsetDateTime actualAt) {
        int count=jdbc.update("""
            INSERT INTO field_maintenance_records(id,occurred_at,actual_at,tenant_id,tenant_name,place_id,place_name,actor_id,
                actor_name,username,actor_type,kind,device_id,device_name,serial,next_device_id,next_serial,event_id,note,
                point_id,location_address,operation_id,reason_id,reason_name,location_kind)
            SELECT ?,COALESCE(CAST(? AS TIMESTAMP WITH TIME ZONE),CURRENT_TIMESTAMP),CAST(? AS TIMESTAMP WITH TIME ZONE),
                d.tenant_id,t.name,p.id,p.name,?,u.display_name,u.username,u.user_type,?,d.id,d.name,d.device_eui,n.id,n.device_eui,?,?,
                CASE WHEN f.location_kind IS NULL THEN a.point_id ELSE f.point_id END,
                CASE WHEN f.location_kind IS NULL THEN d.address ELSE f.location_address END,
                ?,?,?,COALESCE(f.location_kind,d.assignment_kind)
            FROM devices d JOIN tenants t ON t.id=d.tenant_id
            LEFT JOIN legacy_ingest_events f ON f.tenant_id=d.tenant_id AND f.device_id=d.id AND f.id=?
            LEFT JOIN places p ON p.tenant_id=d.tenant_id AND p.id=CASE WHEN f.location_kind IS NULL THEN d.place_id ELSE f.place_id END
            LEFT JOIN device_assignments a ON a.tenant_id=d.tenant_id AND a.device_id=d.id AND a.current_slot=1
            LEFT JOIN app_users u ON u.id=?
            LEFT JOIN devices n ON n.tenant_id=d.tenant_id AND n.id=?
            WHERE d.tenant_id=? AND d.id=?
            """,id,submittedAt,actualAt,actor,kind,event,note,operation,reasonId,reasonName,event,actor,next,tenant,device);
        if(count!=1) throw new IllegalStateException("维护记录缺少归属设备");
    }
}
