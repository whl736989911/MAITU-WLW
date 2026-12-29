package com.fireplatform.shared;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/** Builds a parameterized tenant/place-subtree filter for a trusted SQL alias. */
@Service
public class ScopeFilter {
    public record Clause(String sql, List<Object> bindings) {
        public String and() { return sql == null ? "" : " AND (" + sql + ")"; }
    }
    public record Selection(List<String> tenantIds, List<String> placeIds, boolean empty, String eventPointId) {
        public Selection(List<String> tenantIds, List<String> placeIds, boolean empty) { this(tenantIds, placeIds, empty, null); }
        public Selection atPoint(String pointId) {
            if (pointId == null) return this;
            if (pointId.isBlank() || pointId.length() > 64) throw ApiError.bad("安装点编号无效");
            return new Selection(tenantIds, placeIds, empty, pointId);
        }
        public Selection {
            tenantIds = tenantIds == null ? List.of() : List.copyOf(tenantIds);
            placeIds = placeIds == null ? List.of() : List.copyOf(placeIds);
            if (tenantIds.size() > 100 || placeIds.size() > 200) throw ApiError.bad("范围筛选超过上限");
        }
        public Selection(List<String> tenantIds, List<String> placeIds) { this(tenantIds, placeIds, false); }
        private static final Selection ALL = new Selection(List.of(), List.of(), false);
        private static final Selection NONE = new Selection(List.of(), List.of(), true);
        public static Selection none() { return NONE; }
        public static Selection all() { return ALL; }
    }
    private static final int MAX_SUBTREE = 10_000;
    private static final int PARENT_BATCH = 256;

    private final JdbcTemplate jdbc;
    public ScopeFilter(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    /** Unit-owned records follow selected units or the owners of selected places, never device attribution. */
    public Clause units(String actorId, String alias, String tenantColumn, String tenant, Selection selection) {
        if (selection.empty()) return new Clause("1=0", List.of());
        String column = tenantColumn.contains(".") ? tenantColumn : alias + "." + tenantColumn;
        var sql = new StringBuilder("EXISTS (SELECT 1 FROM tenants __read_unit WHERE __read_unit.enabled=TRUE AND __read_unit.id=" + column
            + " AND (EXISTS (SELECT 1 FROM user_tenant_grants __read_grant WHERE __read_grant.user_id=? AND __read_grant.tenant_id=__read_unit.id)"
            + " OR EXISTS (SELECT 1 FROM app_users __read_customer WHERE __read_customer.id=? AND __read_customer.user_type='CUSTOMER' AND __read_customer.enabled=TRUE AND __read_customer.tenant_id=__read_unit.id)))");
        var args = new ArrayList<Object>();
        args.add(actorId);
        args.add(actorId);
        if (tenant != null) { sql.append(" AND ").append(column).append("=?"); args.add(tenant); }
        if (!selection.tenantIds().isEmpty() || !selection.placeIds().isEmpty()) {
            sql.append(" AND (");
            if (!selection.tenantIds().isEmpty()) {
                sql.append(column).append(" IN (").append(String.join(",", Collections.nCopies(selection.tenantIds().size(), "?"))).append(")");
                args.addAll(selection.tenantIds());
            }
            if (!selection.placeIds().isEmpty()) {
                if (!selection.tenantIds().isEmpty()) sql.append(" OR ");
                sql.append("EXISTS (SELECT 1 FROM places __read_place WHERE __read_place.tenant_id=").append(column)
                    .append(" AND __read_place.id IN (").append(String.join(",", Collections.nCopies(selection.placeIds().size(), "?"))).append("))");
                args.addAll(selection.placeIds());
            }
            sql.append(")");
        }
        return new Clause("(" + sql + ")", List.copyOf(args));
    }

    /** Tree filtering only; callers also apply their existing DeviceAccessScope policy. */
    public Clause devices(String actorId, String alias, String tenant, Selection selection) {
        return resolve(selection).devices(actorId, alias, tenant);
    }

    public Resolved resolve(Selection selection) {
        return new Resolved(selection);
    }

    /** Empty tenant and place selections mean no additional filter. */
    public Clause clause(String alias, List<String> tenantIds, List<String> placeIds) {
        return resolve(new Selection(tenantIds, placeIds)).clause(alias);
    }

    public Clause alarmDevices(String alarmAlias, List<String> tenantIds, List<String> placeIds) {
        return resolve(new Selection(tenantIds, placeIds)).alarmDevices(alarmAlias);
    }

    /** Occurrence-snapshot selection: new facts match their recorded place; legacy facts keep current device placement. */
    public Clause historyEvents(String alias, List<String> tenantIds, List<String> placeIds) {
        return resolve(new Selection(tenantIds, placeIds)).historyEvents(alias);
    }

    public Clause historyEvents(String alias, Selection selection) {
        return resolve(selection).historyEvents(alias);
    }

    /** One read's tree expansion, reusable across aliases. Never cache it across requests. */
    public final class Resolved {
        private final Selection selection;
        private final List<String> selectedTenants;
        private final List<String> expanded;

        private Resolved(Selection selection) {
            this.selection = selection;
            selectedTenants = selection.tenantIds();
            expanded = selection.empty() || selection.placeIds().isEmpty() ? List.of() : expandPlaces(selection.placeIds());
        }

        public Clause devices(String actorId, String alias, String tenant) {
            if (selection.empty()) return new Clause("1=0", List.of());
            var units = units(actorId, alias, "tenant_id", tenant, Selection.all());
            var tree = clause(alias);
            if (tree.sql() == null) return units;
            var args = new ArrayList<>(units.bindings());
            args.addAll(tree.bindings());
            return new Clause("(" + units.sql() + ") AND (" + tree.sql() + ")", List.copyOf(args));
        }

        private Clause clause(String alias) {
            if (selection.empty()) return new Clause("1=0", List.of());
            var tenants = selection.tenantIds();
            if (tenants.isEmpty() && selection.placeIds().isEmpty()) return new Clause(null, List.of());
            if (tenants.isEmpty() && expanded.isEmpty()) return new Clause("1=0", List.of());
            var parts = new ArrayList<String>(2);
            if (!tenants.isEmpty()) parts.add(alias + ".tenant_id IN (" + placeholders(tenants.size()) + ")");
            if (!expanded.isEmpty()) parts.add(alias + ".place_id IN (" + placeholders(expanded.size()) + ")");
            var args = new ArrayList<Object>(tenants.size() + expanded.size());
            args.addAll(tenants);
            args.addAll(expanded);
            return new Clause("(" + String.join(" OR ", parts) + ")", args);
        }

        public Clause alarmDevices(String alarmAlias) {
            var inner = clause("__scope_device");
            if (inner.sql() == null || selection.empty()) return inner;
            return new Clause("EXISTS (SELECT 1 FROM devices __scope_device WHERE __scope_device.tenant_id=" + alarmAlias
                + ".tenant_id AND __scope_device.id=" + alarmAlias + ".device_id AND " + inner.sql() + ")", inner.bindings());
        }

        public Clause historyEvents(String alias) {
            var scope = historyTree(alias + ".tenant_id", alias + ".device_id", alias + ".place_id", alias + ".location_kind");
            if (selection.eventPointId() == null || selection.empty()) return scope;
            var args = new ArrayList<Object>();
            args.add(selection.eventPointId());
            args.addAll(scope.bindings());
            return new Clause(alias + ".point_id=?" + scope.and(), List.copyOf(args));
        }

        private Clause historyTree(String tenantColumn, String deviceColumn, String placeColumn, String stateColumn) {
            if (selection.empty()) return new Clause("1=0", List.of());
            if (selectedTenants.isEmpty() && expanded.isEmpty()) return new Clause(null, List.of());
            var tenants = selectedTenants;
            var args = new ArrayList<Object>();
            var snapshot = new StringBuilder();
            if (!tenants.isEmpty()) {
                snapshot.append(tenantColumn).append(" IN (").append(placeholders(tenants.size())).append(")");
                args.addAll(tenants);
                if (!expanded.isEmpty()) snapshot.append(" OR ");
            }
            if (!expanded.isEmpty()) {
                snapshot.append(placeColumn).append(" IN (").append(placeholders(expanded.size())).append(")");
                args.addAll(expanded);
            }
            var legacy = new StringBuilder();
            if (!tenants.isEmpty()) {
                legacy.append("__scope_device.tenant_id IN (").append(placeholders(tenants.size())).append(")");
                args.addAll(tenants);
                if (!expanded.isEmpty()) legacy.append(" OR ");
            }
            if (!expanded.isEmpty()) {
                legacy.append("__scope_device.place_id IN (").append(placeholders(expanded.size())).append(")");
                args.addAll(expanded);
            }
            if (snapshot.length() == 0 && legacy.length() == 0) return new Clause("1=0", List.of());
            return new Clause("((" + stateColumn + " IS NOT NULL AND (" + snapshot + "))"
                + " OR (" + stateColumn + " IS NULL AND EXISTS (SELECT 1 FROM devices __scope_device WHERE __scope_device.tenant_id="
                + tenantColumn + " AND __scope_device.id=" + deviceColumn + " AND (" + legacy + "))))", List.copyOf(args));
        }
    }

    private static String placeholders(int count) {
        return String.join(",", Collections.nCopies(count, "?"));
    }

    private List<String> expandPlaces(List<String> roots) {
        var queue = new ArrayList<>(jdbc.queryForList("SELECT id FROM places WHERE id IN (" + placeholders(roots.size()) + ")",
            String.class, roots.toArray()));
        var seen = new LinkedHashSet<>(queue);
        for (int start = 0; start < queue.size();) {
            int end = Math.min(start + PARENT_BATCH, queue.size());
            var batch = queue.subList(start, end).toArray();
            // Match real parent edges only. Context-only legacy parents cannot extend a unit's scope.
            jdbc.query("SELECT c.id FROM places c JOIN places p ON p.id=c.parent_place_id AND p.tenant_id=c.tenant_id " +
                    "WHERE c.parent_place_id IN (" + placeholders(batch.length) + ") LIMIT " + (MAX_SUBTREE + 1),
                rs -> {
                    String id = rs.getString(1);
                    if (seen.add(id)) {
                        if (seen.size() > MAX_SUBTREE) throw ApiError.bad("位置数量超过筛选上限");
                        queue.add(id);
                    }
                }, batch);
            start = end;
        }
        return queue;
    }
}
