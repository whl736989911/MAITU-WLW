package com.fireplatform.alarm;

import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.FieldAccess;
import java.util.ArrayList;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Field-terminal handoff read: pending-review fire group count only, never alarm details or review rights. */
@Service
public class FieldAlarmQueries {
    public record PendingFireCount(long count) { }

    private final JdbcTemplate jdbc;
    private final FieldAccess field;

    public FieldAlarmQueries(JdbcTemplate jdbc, FieldAccess field) {
        this.jdbc = jdbc;
        this.field = field;
    }

    @Transactional
    public PendingFireCount pendingFireCount(AuthService.Identity actor, String deviceId) {
        field.begin(actor, "device:write");
        String tenant = field.tenant(deviceId);
        field.requireDevice(actor, tenant, deviceId);
        boolean maintenance = field.hasPermission(actor, "installation:maintenance");
        boolean archive = field.hasPermission(actor, "installation:archive");
        var scope = field.devicePredicate(actor, "alarms.tenant_id", "alarms.device_id");
        var sql = new StringBuilder("SELECT COUNT(*) FROM alarms WHERE alarms.tenant_id=? AND alarms.device_id=?"
            + " AND alarms.is_simulated=FALSE AND alarms.group_head=TRUE AND alarms.history_only=FALSE"
            + " AND alarms.response_state='UNHANDLED'").append(scope.and())
            .append(" AND (alarms.location_kind IS NULL OR alarms.location_kind NOT IN ('MAINTENANCE','ARCHIVE')");
        if (maintenance) sql.append(" OR alarms.location_kind='MAINTENANCE'");
        if (archive) sql.append(" OR alarms.location_kind='ARCHIVE'");
        sql.append(")");
        var args = new ArrayList<Object>(List.of(tenant, deviceId));
        args.addAll(scope.bindings());
        Long count = jdbc.queryForObject(sql.toString(), Long.class, args.toArray());
        return new PendingFireCount(count == null ? 0L : count);
    }
}
