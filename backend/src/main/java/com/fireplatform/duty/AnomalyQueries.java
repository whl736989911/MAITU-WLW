package com.fireplatform.duty;

import com.fireplatform.shared.*;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Read-only anomaly projections over source facts (010/066/073). History queries never write facts and are
 * immediately consistent with committed source rows. Authorization uses the same occurrence-location history
 * rules as alarms and faults: current device location never grants historical access.
 */
@Service
public class AnomalyQueries {
    private final JdbcTemplate jdbc;
    private final DeviceAccessScope access;
    private final ScopeFilter scope;
    private final PageSizePolicy sizes;
    private final AnomalyEngine engine = new AnomalyEngine();

    public AnomalyQueries(JdbcTemplate jdbc, DeviceAccessScope access, ScopeFilter scope, PageSizePolicy sizes) {
        this.jdbc = jdbc;
        this.access = access;
        this.scope = scope;
        this.sizes = sizes;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Page<AnomalyModels.AnomalyEvent> history(String actor, String tenant, ScopeFilter.Selection selection,
            String keyword, OffsetDateTime from, OffsetDateTime to, String timeMode, String deviceId,
            String typeKey, boolean currentOnly, int page, Integer requestedSize, boolean customer) {
        String mode = AnomalyEngine.normalizeMode(timeMode);
        if (from != null && to != null && !from.isBefore(to)) throw ApiError.bad("结束时间必须晚于开始时间");
        var pagination = Pagination.of(page, requestedSize, sizes.defaultPageSize());
        if (selection.empty()) return new Page<>(List.of(), 0, pagination.page(), pagination.size());
        return slice(filtered(actor, tenant, selection, keyword, from, to, mode, deviceId, typeKey, currentOnly, customer), pagination);
    }

    /** Export selection shared with the list: one pass over source facts, same filters and half-open boundaries. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<AnomalyModels.AnomalyEvent> exportHistory(String actor, String tenant, ScopeFilter.Selection selection,
            String keyword, OffsetDateTime from, OffsetDateTime to, String timeMode, String deviceId, String typeKey,
            boolean currentOnly, boolean customer) {
        String mode = AnomalyEngine.normalizeMode(timeMode);
        if (from != null && to != null && !from.isBefore(to)) throw ApiError.bad("结束时间必须晚于开始时间");
        if (selection.empty()) return List.of();
        return filtered(actor, tenant, selection, keyword, from, to, mode, deviceId, typeKey, currentOnly, customer);
    }

    private List<AnomalyModels.AnomalyEvent> filtered(String actor, String tenant, ScopeFilter.Selection selection,
            String keyword, OffsetDateTime from, OffsetDateTime to, String mode, String deviceId, String typeKey,
            boolean currentOnly, boolean customer) {
        var runs = engine.compute(load(actor, tenant, selection, deviceId, customer));
        return runs.stream().map(AnomalyModels.AnomalyDetail::anomaly)
            .filter(anomaly -> !currentOnly || !anomaly.recovered())
            .filter(anomaly -> deviceId == null || anomaly.deviceId() != null && deviceId.equals(anomaly.deviceId()))
            .filter(anomaly -> typeKey == null || typeKey.isBlank() || typeKey.equals(anomaly.typeKey()))
            .filter(anomaly -> matchesKeyword(anomaly, keyword))
            .filter(anomaly -> AnomalyEngine.matchesHistory(anomaly, from, to, mode))
            .sorted(HISTORY_ORDER)
            .toList();
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Page<AnomalyModels.CurrentAnomalyDevice> currentDevices(String actor, String tenant,
            ScopeFilter.Selection selection, String keyword, int page, Integer requestedSize, boolean customer) {
        var pagination = Pagination.of(page, requestedSize, sizes.defaultPageSize());
        if (selection.empty()) return new Page<>(List.of(), 0, pagination.page(), pagination.size());
        var runs = engine.compute(load(actor, tenant, selection, null, customer));
        Map<String, List<AnomalyModels.AnomalyEvent>> grouped = new LinkedHashMap<>();
        for (var detail : runs) {
            var anomaly = detail.anomaly();
            if (anomaly.recovered() || !matchesKeyword(anomaly, keyword)) continue;
            String key = anomaly.tenantId() + '\u0000' + anomaly.deviceId();
            grouped.computeIfAbsent(key, ignored -> new ArrayList<>()).add(anomaly);
        }
        List<AnomalyModels.CurrentAnomalyDevice> devices = new ArrayList<>();
        for (List<AnomalyModels.AnomalyEvent> list : grouped.values()) {
            list.sort(HISTORY_ORDER);
            var first = list.getFirst();
            String address = list.stream().map(AnomalyModels.AnomalyEvent::deviceAddress).filter(Objects::nonNull)
                .findFirst().orElse(null);
            String place = list.stream().map(AnomalyModels.AnomalyEvent::placeId).filter(Objects::nonNull)
                .findFirst().orElse(null);
            devices.add(new AnomalyModels.CurrentAnomalyDevice(first.tenantId(), first.deviceId(),
                first.deviceName(), address, place, list));
        }
        devices.sort(Comparator
            .comparing((AnomalyModels.CurrentAnomalyDevice d) -> latest(d.anomalies()), NULLS_LAST_REVERSE)
            .thenComparing(d -> d.deviceName() == null ? "" : d.deviceName())
            .thenComparing(AnomalyModels.CurrentAnomalyDevice::tenantId)
            .thenComparing(AnomalyModels.CurrentAnomalyDevice::deviceId));
        return slice(devices, pagination);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public AnomalyModels.AnomalyDetail detail(String actor, String tenant, ScopeFilter.Selection selection,
            String id, boolean customer) {
        if (selection.empty()) throw ApiError.missing();
        if (id == null || id.isBlank()) throw ApiError.bad("异常事件编号无效");
        var matches = engine.compute(load(actor, tenant, selection, null, customer)).stream()
            .filter(detail -> id.equals(detail.anomaly().id())).toList();
        if (matches.isEmpty()) throw ApiError.missing();
        return matches.getFirst();
    }

    /** Resolve linked anomaly summaries under the caller's current scope; never mutates source facts. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<AnomalyModels.AnomalyEvent> linked(String actor, String tenant, ScopeFilter.Selection selection,
            Collection<String> ids, boolean customer) {
        if (selection.empty() || ids == null || ids.isEmpty()) return List.of();
        Set<String> wanted = Set.copyOf(ids);
        return engine.compute(load(actor, tenant, selection, null, customer)).stream()
            .map(AnomalyModels.AnomalyDetail::anomaly)
            .filter(anomaly -> wanted.contains(anomaly.id()))
            .sorted(HISTORY_ORDER)
            .toList();
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<FaultHandlingService.Handling> handlingHistory(String actor, String tenant,
            ScopeFilter.Selection selection, String anomalyId, boolean customer) {
        var detail = detail(actor, tenant, selection, anomalyId, customer);
        List<String> eventIds = detail.occurrences().stream()
            .map(AnomalyModels.AnomalyOccurrence::sourceEventId)
            .filter(Objects::nonNull).distinct().toList();
        if (eventIds.isEmpty()) return List.of();
        var args = new ArrayList<Object>();
        args.add(detail.anomaly().tenantId());
        args.addAll(eventIds);
        String placeholders = String.join(",", java.util.Collections.nCopies(eventIds.size(), "?"));
        return jdbc.query(
            "SELECT h.tenant_id,h.event_id,h.handled,h.note,h.revision,h.actor_id,h.created_at "
                + "FROM duty_fault_handling_history h WHERE h.tenant_id=? AND h.event_id IN (" + placeholders + ") "
                + "ORDER BY h.created_at DESC,h.revision DESC,h.id DESC",
            (rs, n) -> new FaultHandlingService.Handling(rs.getString("tenant_id"), rs.getString("event_id"),
                rs.getBoolean("handled"), rs.getString("note"), rs.getLong("revision"), rs.getString("actor_id"),
                rs.getObject("created_at", OffsetDateTime.class)),
            args.toArray());
    }

    private List<AnomalyEngine.RawOccurrence> load(String actor, String tenant, ScopeFilter.Selection selection,
            String deviceId, boolean customer) {
        if (selection.empty()) return List.of();
        List<AnomalyEngine.RawOccurrence> result = new ArrayList<>();
        result.addAll(loadFaults(actor, tenant, selection, deviceId, customer));
        result.addAll(loadOffline(actor, tenant, selection, deviceId, customer));
        result.addAll(loadHikvisionRepeats(actor, tenant, selection, deviceId, customer));
        return result;
    }

    private List<AnomalyEngine.RawOccurrence> loadFaults(String actor, String tenant,
            ScopeFilter.Selection selection, String deviceId, boolean customer) {
        var accessClause = EventHistorySql.access(access, actor, "e.tenant_id", "e.device_id", "e.place_id",
            "e.location_kind", customer);
        var treeClause = scope.historyEvents("e", selection);
        var unitClause = scope.units(actor, "e", "tenant_id", tenant, selection);
        var args = new ArrayList<Object>();
        var where = new StringBuilder(" WHERE e.kind='FAULT' AND d.is_simulated=FALSE");
        if (deviceId != null) { where.append(" AND e.device_id=?"); args.add(deviceId); }
        where.append(unitClause.and()).append(accessClause.and()).append(treeClause.and());
        args.addAll(unitClause.bindings());
        args.addAll(accessClause.bindings());
        args.addAll(treeClause.bindings());
        return jdbc.query("SELECT e.id,e.tenant_id,e.device_id,e.kind,e.method,e.params_json,e.business_code,"
            + "e.observed_at,e.created_at,COALESCE(m.received_at,rm.received_at) AS received_at,"
            + "COALESCE(m.vendor_platform,e.source_platform,'LEGACY') AS source_platform,"
            + "e.history_only,e.location_kind,e.place_id,e.point_id,e.location_address,"
            + "d.name AS device_name,d.address AS device_address,d.place_id AS device_place_id,"
            + "hf.source_fault_id,hf.source_recovered,hf.source_stop_time "
            + "FROM legacy_ingest_events e JOIN devices d ON d.id=e.device_id AND d.tenant_id=e.tenant_id "
            + "LEFT JOIN legacy_ingest_messages m ON m.id=e.message_id AND m.tenant_id=e.tenant_id "
            + "LEFT JOIN raw_messages rm ON rm.id=e.raw_message_id AND rm.tenant_id=e.tenant_id "
            + "LEFT JOIN hikvision_fault_state hf ON hf.normalized_event_id=e.id"
            + where + " ORDER BY e.id", (rs, n) -> {
                Object recovered = rs.getObject("source_recovered");
                boolean recoveredEvidence = recovered instanceof Boolean value && value;
                return new AnomalyEngine.RawOccurrence(
                    rs.getString("id"), rs.getString("id"), rs.getString("tenant_id"), rs.getString("device_id"),
                    "FAULT", rs.getString("method"), rs.getString("params_json"), rs.getString("business_code"),
                    rs.getString("source_platform"), rs.getObject("observed_at", OffsetDateTime.class),
                    rs.getObject("received_at", OffsetDateTime.class), rs.getObject("created_at", OffsetDateTime.class),
                    rs.getBoolean("history_only"), recoveredEvidence, rs.getObject("source_stop_time", OffsetDateTime.class),
                    rs.getString("source_fault_id"), rs.getString("device_name"), rs.getString("device_address"),
                    rs.getString("device_place_id"), rs.getString("location_kind"), rs.getString("place_id"),
                    rs.getString("point_id"), rs.getString("location_address"));
            }, args.toArray());
    }

    private List<AnomalyEngine.RawOccurrence> loadOffline(String actor, String tenant,
            ScopeFilter.Selection selection, String deviceId, boolean customer) {
        var accessClause = EventHistorySql.access(access, actor, "e.tenant_id", "e.device_id", "e.place_id",
            "e.location_kind", customer);
        var treeClause = scope.historyEvents("e", selection);
        var unitClause = scope.units(actor, "e", "tenant_id", tenant, selection);
        var args = new ArrayList<Object>();
        var where = new StringBuilder(" WHERE e.kind='OFFLINE' AND d.is_simulated=FALSE");
        if (deviceId != null) { where.append(" AND e.device_id=?"); args.add(deviceId); }
        where.append(unitClause.and()).append(accessClause.and()).append(treeClause.and());
        args.addAll(unitClause.bindings());
        args.addAll(accessClause.bindings());
        args.addAll(treeClause.bindings());
        return jdbc.query("SELECT e.id,e.tenant_id,e.device_id,e.method,e.params_json,e.observed_at,e.created_at,"
            + "COALESCE(m.received_at,rm.received_at) AS received_at,e.history_only,"
            + "e.location_kind,e.place_id,e.point_id,e.location_address,"
            + "d.name AS device_name,d.address AS device_address,d.place_id AS device_place_id,"
            + "(SELECT MIN(COALESCE(x.observed_at,xm.received_at,xrm.received_at)) "
            + " FROM legacy_ingest_events x "
            + " LEFT JOIN legacy_ingest_messages xm ON xm.id=x.message_id AND xm.tenant_id=x.tenant_id "
            + " LEFT JOIN raw_messages xrm ON xrm.id=x.raw_message_id AND xrm.tenant_id=x.tenant_id "
            + " WHERE x.tenant_id=e.tenant_id AND x.device_id=e.device_id "
            + " AND x.kind IN ('HEARTBEAT','ALARM','FAULT','PARAM') AND x.history_only=FALSE "
            + " AND COALESCE(x.observed_at,xm.received_at,xrm.received_at) > "
            + " COALESCE(e.observed_at,m.received_at,rm.received_at)) AS next_report_at "
            + "FROM legacy_ingest_events e JOIN devices d ON d.id=e.device_id AND d.tenant_id=e.tenant_id "
            + "LEFT JOIN legacy_ingest_messages m ON m.id=e.message_id AND m.tenant_id=e.tenant_id "
            + "LEFT JOIN raw_messages rm ON rm.id=e.raw_message_id AND rm.tenant_id=e.tenant_id"
            + where + " ORDER BY e.id", (rs, n) -> {
                OffsetDateTime nextReport = rs.getObject("next_report_at", OffsetDateTime.class);
                return new AnomalyEngine.RawOccurrence(
                    rs.getString("id"), rs.getString("id"), rs.getString("tenant_id"), rs.getString("device_id"),
                    "OFFLINE", rs.getString("method"), rs.getString("params_json"), null, "RULE",
                    rs.getObject("observed_at", OffsetDateTime.class), rs.getObject("received_at", OffsetDateTime.class),
                    rs.getObject("created_at", OffsetDateTime.class), rs.getBoolean("history_only"),
                    nextReport != null, nextReport, null, rs.getString("device_name"),
                    rs.getString("device_address"), rs.getString("device_place_id"), rs.getString("location_kind"),
                    rs.getString("place_id"), rs.getString("point_id"), rs.getString("location_address"));
            }, args.toArray());
    }

    private List<AnomalyEngine.RawOccurrence> loadHikvisionRepeats(String actor, String tenant,
            ScopeFilter.Selection selection, String deviceId, boolean customer) {
        var accessClause = EventHistorySql.access(access, actor, "ne.tenant_id", "ne.device_id", "ne.place_id",
            "ne.location_kind", customer);
        var treeClause = scope.historyEvents("ne", selection);
        var unitClause = scope.units(actor, "ne", "tenant_id", tenant, selection);
        var args = new ArrayList<Object>();
        var where = new StringBuilder(" WHERE r.stream_kind='FAULT' AND r.apply_error IS NULL AND r.applied_device_id IS NOT NULL"
            + " AND d.is_simulated=FALSE"
            + " AND NOT EXISTS(SELECT 1 FROM legacy_ingest_events me WHERE me.message_id=r.id AND me.tenant_id=ne.tenant_id)");
        if (deviceId != null) { where.append(" AND COALESCE(ne.device_id,r.applied_device_id)=?"); args.add(deviceId); }
        where.append(unitClause.and()).append(accessClause.and()).append(treeClause.and());
        args.addAll(unitClause.bindings());
        args.addAll(accessClause.bindings());
        args.addAll(treeClause.bindings());
        return jdbc.query("SELECT r.id AS raw_id,r.observed_at AS raw_observed_at,r.received_at AS raw_received_at,"
            + "ne.id AS event_id,ne.tenant_id,COALESCE(ne.device_id,r.applied_device_id) AS device_id,"
            + "ne.method,ne.params_json,ne.business_code,ne.history_only,ne.location_kind,ne.place_id,ne.point_id,"
            + "ne.location_address,d.name AS device_name,d.address AS device_address,d.place_id AS device_place_id,"
            + "s.source_fault_id,s.source_recovered,s.source_stop_time "
            + "FROM hikvision_raw_records r "
            + "JOIN hikvision_fault_state s ON s.source_fault_id=r.external_key AND s.external_device_id=r.external_device_id "
            + "JOIN legacy_ingest_events ne ON ne.id=s.normalized_event_id "
            + "JOIN devices d ON d.id=COALESCE(ne.device_id,r.applied_device_id) AND d.tenant_id=ne.tenant_id"
            + where + " ORDER BY r.id", (rs, n) -> {
                Object recovered = rs.getObject("source_recovered");
                boolean recoveredEvidence = recovered instanceof Boolean value && value;
                return new AnomalyEngine.RawOccurrence(
                    rs.getString("raw_id"), rs.getString("event_id"), rs.getString("tenant_id"),
                    rs.getString("device_id"), "FAULT", rs.getString("method"), rs.getString("params_json"),
                    rs.getString("business_code"), "hikvision_firecloud",
                    rs.getObject("raw_observed_at", OffsetDateTime.class),
                    rs.getObject("raw_received_at", OffsetDateTime.class),
                    rs.getObject("raw_received_at", OffsetDateTime.class), rs.getBoolean("history_only"),
                    recoveredEvidence, rs.getObject("source_stop_time", OffsetDateTime.class),
                    rs.getString("source_fault_id"), rs.getString("device_name"), rs.getString("device_address"),
                    rs.getString("device_place_id"), rs.getString("location_kind"), rs.getString("place_id"),
                    rs.getString("point_id"), rs.getString("location_address"));
            }, args.toArray());
    }

    private static boolean matchesKeyword(AnomalyModels.AnomalyEvent anomaly, String keyword) {
        if (keyword == null || keyword.isBlank()) return true;
        String needle = keyword.trim().toLowerCase(Locale.ROOT);
        for (String value : List.of(
            anomaly.deviceName() == null ? "" : anomaly.deviceName(),
            anomaly.deviceId() == null ? "" : anomaly.deviceId(),
            anomaly.deviceAddress() == null ? "" : anomaly.deviceAddress(),
            anomaly.locationAddress() == null ? "" : anomaly.locationAddress(),
            anomaly.typeLabel() == null ? "" : anomaly.typeLabel(),
            anomaly.typeKey() == null ? "" : anomaly.typeKey(),
            anomaly.sourceCode() == null ? "" : anomaly.sourceCode(),
            anomaly.sourceLabel() == null ? "" : anomaly.sourceLabel())) {
            if (value.toLowerCase(Locale.ROOT).contains(needle)) return true;
        }
        return false;
    }

    private static OffsetDateTime latest(List<AnomalyModels.AnomalyEvent> anomalies) {
        return anomalies.stream().map(AnomalyModels.AnomalyEvent::latestAt).filter(Objects::nonNull)
            .max(Comparator.naturalOrder()).orElse(null);
    }

    private static final Comparator<OffsetDateTime> NULLS_LAST = Comparator.nullsLast(Comparator.naturalOrder());
    private static final Comparator<OffsetDateTime> NULLS_LAST_REVERSE = Comparator.nullsLast(Comparator.reverseOrder());
    private static final Comparator<AnomalyModels.AnomalyEvent> HISTORY_ORDER = Comparator
        .comparing(AnomalyModels.AnomalyEvent::latestAt, NULLS_LAST_REVERSE)
        .thenComparing(AnomalyModels.AnomalyEvent::firstAt, NULLS_LAST_REVERSE)
        .thenComparing(anomaly -> anomaly.deviceName() == null ? "" : anomaly.deviceName())
        .thenComparing(AnomalyModels.AnomalyEvent::id, Comparator.nullsLast(Comparator.naturalOrder()));

    private static <T> Page<T> slice(List<T> all, Pagination pagination) {
        int from = (int) Math.min(pagination.offset(), all.size());
        int to = Math.min(from + pagination.size(), all.size());
        return new Page<>(List.copyOf(all.subList(from, to)), all.size(), pagination.page(), pagination.size());
    }
}
