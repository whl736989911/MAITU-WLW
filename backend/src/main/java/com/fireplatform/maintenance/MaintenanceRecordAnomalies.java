package com.fireplatform.maintenance;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.duty.AnomalyModels;
import com.fireplatform.duty.AnomalyQueries;
import com.fireplatform.identity.AuthService;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.DeviceAccessScope;
import com.fireplatform.shared.FieldMaintenance;
import com.fireplatform.shared.ScopeFilter;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Local maintenance-record to anomaly association. Linking records never changes source, recovery, physical
 * status or anomaly lifecycle; an anomaly remains current until its own evidence-backed recovery.
 */
@Service
public class MaintenanceRecordAnomalies {
    private final JdbcTemplate jdbc;
    private final ScopeFilter scopes;
    private final DeviceAccessScope access;
    private final AnomalyQueries anomalies;
    private final DatabaseTime time;

    public MaintenanceRecordAnomalies(JdbcTemplate jdbc, ScopeFilter scopes, DeviceAccessScope access,
                                      AnomalyQueries anomalies, DatabaseTime time) {
        this.jdbc = jdbc; this.scopes = scopes; this.access = access; this.anomalies = anomalies; this.time = time;
    }

    public Map<String, List<String>> links(Collection<String> recordIds) {
        if (recordIds == null || recordIds.isEmpty()) return Map.of();
        var unique = List.copyOf(new LinkedHashSet<>(recordIds));
        String placeholders = String.join(",", java.util.Collections.nCopies(unique.size(), "?"));
        Map<String, List<String>> result = new HashMap<>();
        jdbc.query("SELECT record_id,anomaly_id FROM maintenance_record_anomalies WHERE record_id IN (" + placeholders
                + ") ORDER BY record_id,anomaly_id",
            (org.springframework.jdbc.core.RowCallbackHandler) rs -> {
                result.computeIfAbsent(rs.getString(1), ignored -> new ArrayList<>()).add(rs.getString(2));
            }, unique.toArray());
        return result;
    }

    @Transactional
    public List<String> link(AuthService.Identity actor, String tenant, ScopeFilter.Selection selection,
                             String recordId, List<String> anomalyIds) {
        if (recordId == null || recordId.isBlank() || recordId.length() > 36) throw ApiError.bad("维护记录编号无效");
        List<String> ids = normalizeIds(anomalyIds);
        if (selection.empty()) throw ApiError.forbidden("当前范围未选择");
        RecordOwner owner = visibleRecord(actor.user().id(), tenant, selection, recordId);
        var resolved = anomalies.linked(actor.user().id(), tenant, selection, ids, false);
        Set<String> found = new LinkedHashSet<>();
        for (var anomaly : resolved) {
            if (!Objects.equals(anomaly.deviceId(), owner.deviceId())
                && !Objects.equals(anomaly.deviceId(), owner.nextDeviceId()))
                throw ApiError.bad("维护记录只能关联所属设备的异常");
            found.add(anomaly.id());
        }
        if (found.size() != ids.size()) throw ApiError.forbidden("关联异常不存在或不在当前授权范围内");
        Set<String> existing = new LinkedHashSet<>(jdbc.queryForList(
            "SELECT anomaly_id FROM maintenance_record_anomalies WHERE record_id=? AND tenant_id=?",
            String.class, recordId, tenant));
        OffsetDateTime now = time.now();
        for (String id : ids) {
            if (existing.contains(id)) continue;
            jdbc.update("INSERT INTO maintenance_record_anomalies(record_id,tenant_id,anomaly_id,linked_by,linked_at) VALUES(?,?,?,?,?)",
                recordId, tenant, id, actor.user().id(), now);
        }
        return ids;
    }

    private record RecordOwner(String deviceId, String nextDeviceId) { }

    private RecordOwner visibleRecord(String actor, String tenant, ScopeFilter.Selection selection, String recordId) {
        var tree = scopes.devices(actor, "m", tenant, selection);
        var visibility = FieldMaintenance.visibility(access, actor);
        StringBuilder sql = new StringBuilder("SELECT m.device_id,m.next_device_id FROM field_maintenance_records m WHERE m.id=? AND m.tenant_id=? AND (")
            .append(tree.sql()).append(')').append(visibility.and());
        var args = new ArrayList<Object>();
        args.add(recordId); args.add(tenant);
        args.addAll(tree.bindings()); args.addAll(visibility.bindings());
        var rows = jdbc.query(sql + " FOR UPDATE", (rs, n) -> new RecordOwner(rs.getString(1), rs.getString(2)), args.toArray());
        if (rows.isEmpty()) throw ApiError.forbidden("维护记录不存在或不在当前授权范围内");
        return rows.getFirst();
    }

    private static List<String> normalizeIds(List<String> anomalyIds) {
        if (anomalyIds == null || anomalyIds.isEmpty()) throw ApiError.bad("至少关联一项异常");
        if (anomalyIds.size() > 100) throw ApiError.bad("单次最多关联 100 项异常");
        var ids = new ArrayList<String>();
        var seen = new LinkedHashSet<String>();
        for (String id : anomalyIds) {
            if (id == null || id.isBlank() || id.length() > 64 || !id.equals(id.trim())) throw ApiError.bad("异常事件编号无效");
            if (seen.add(id)) ids.add(id);
        }
        return ids;
    }

    public static AnomalyModels.LinkedAnomaly summary(AnomalyModels.AnomalyEvent anomaly) {
        return new AnomalyModels.LinkedAnomaly(anomaly.id(), anomaly.typeKey(), anomaly.typeLabel(), anomaly.origin(),
            anomaly.firstAt(), anomaly.latestAt(), anomaly.recovered(), anomaly.recoveredAt());
    }
}
