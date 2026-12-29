package com.fireplatform.place;

import com.fireplatform.identity.RequestSecurity;
import com.fireplatform.shared.ApiError;
import jakarta.servlet.http.HttpServletRequest;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** Field-terminal unit/place tree derived from lookup grants; device-only grants never widen positions. */
@RestController
public class FieldScopeTreeController {
    private record Unit(String id, String name) { }
    private record Row(String id, String tenantId, String tenantName, String name, String parentId, String legacyPlaceId,
                       long deviceCount, long revision) { }
    private final RequestSecurity security;
    private final JdbcTemplate jdbc;

    public FieldScopeTreeController(RequestSecurity security, JdbcTemplate jdbc) {
        this.security = security;
        this.jdbc = jdbc;
    }

    @GetMapping("/api/field/scope-tree")
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<ScopeTreeQueries.UnitNode> tree(HttpServletRequest request) {
        var actor = security.require(request, "device:read", "field");
        if (!request.getParameterMap().isEmpty()) throw ApiError.bad("范围树不接受查询参数");
        String user = actor.user().id();
        var units = jdbc.query("SELECT DISTINCT t.id,t.name FROM tenants t WHERE t.enabled=TRUE AND ("
                + "EXISTS (SELECT 1 FROM lookup_grants g WHERE g.user_id=? AND g.audience='field' AND g.tenant_id=t.id AND g.kind='TENANT') "
                + "OR EXISTS (SELECT 1 FROM lookup_grants g JOIN places r ON r.id=g.place_id AND r.tenant_id=g.tenant_id AND r.archived_at IS NULL "
                + "WHERE g.user_id=? AND g.audience='field' AND g.tenant_id=t.id AND g.kind='PLACE')) ORDER BY t.name,t.id",
            (rs, n) -> new Unit(rs.getString(1), rs.getString(2)), user, user);
        if (units.isEmpty()) return List.of();
        var rows = jdbc.query("""
            WITH RECURSIVE field_place(id,tenant_id) AS (
              SELECT g.place_id,g.tenant_id FROM lookup_grants g
              JOIN places r ON r.id=g.place_id AND r.tenant_id=g.tenant_id AND r.archived_at IS NULL
              WHERE g.user_id=? AND g.audience='field' AND g.kind='PLACE'
              UNION
              SELECT c.id,c.tenant_id FROM places c
              JOIN field_place p ON c.parent_place_id=p.id AND c.tenant_id=p.tenant_id
              WHERE c.archived_at IS NULL
            )
            SELECT p.id,p.tenant_id,t.name AS tenant_name,p.name,p.parent_place_id,p.legacy_place_id,p.revision,COUNT(d.id) AS device_count
            FROM places p JOIN tenants t ON t.id=p.tenant_id AND t.enabled=TRUE
            LEFT JOIN field_place fp ON fp.id=p.id AND fp.tenant_id=p.tenant_id
            LEFT JOIN devices d ON d.place_id=p.id AND d.tenant_id=p.tenant_id
              AND d.archived_at IS NULL AND d.is_simulated=FALSE AND d.assignment_kind NOT IN ('MAINTENANCE','ARCHIVE')
            WHERE p.archived_at IS NULL AND (fp.id IS NOT NULL OR EXISTS (
              SELECT 1 FROM lookup_grants g WHERE g.user_id=? AND g.audience='field' AND g.tenant_id=p.tenant_id AND g.kind='TENANT'))
            GROUP BY p.id,p.tenant_id,t.name,p.name,p.parent_place_id,p.legacy_place_id,p.revision
            ORDER BY t.name,t.id,p.name,p.id
            """, (rs, n) -> new Row(rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4), rs.getString(5),
                rs.getString(6), rs.getLong(8), rs.getLong(7)), user, user);
        var byTenant = new LinkedHashMap<String, List<Row>>();
        for (var row : rows) byTenant.computeIfAbsent(row.tenantId(), ignored -> new ArrayList<>()).add(row);
        var result = new ArrayList<ScopeTreeQueries.UnitNode>(units.size());
        for (var unit : units) {
            var list = byTenant.getOrDefault(unit.id(), List.of());
            var byId = new HashMap<String, Row>();
            for (var row : list) byId.put(row.id(), row);
            result.add(new ScopeTreeQueries.UnitNode(unit.id(), unit.name(), list.stream()
                .map(row -> new ScopeTreeQueries.ScopePlaceNode(row.id(), row.tenantId(), row.tenantName(), row.name(),
                    row.parentId(), row.legacyPlaceId(), row.deviceCount(), level(row, byId), row.revision(), null))
                .toList()));
        }
        return result;
    }

    private static int level(Row row, Map<String, Row> byId) {
        int level = 1;
        Set<String> seen = new HashSet<>();
        String parent = row.parentId();
        while (parent != null && !parent.isBlank()) {
            if (!seen.add(parent)) return 0;
            Row next = byId.get(parent);
            if (next == null || level >= 64) return level;
            level++;
            parent = next.parentId();
        }
        return level;
    }
}
