package com.fireplatform.place;

import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Authorized unit/place tree for the global workbench scope selector. */
@Service
public class ScopeTreeQueries {
    public record ParentContext(String id, String name) { }
    public record ScopePlaceNode(String id, String tenantId, String tenantName, String name, String parentId,
            String legacyPlaceId, long deviceCount, int level, long revision, ParentContext parentContext) { }
    public record UnitNode(String id, String name, List<ScopePlaceNode> places) { }
    private record Unit(String id, String name) { }
    private record ContextEdge(String placeId, String parentPlaceId, String parentCompanyId) { }
    private record LegacyKey(String tenantId, String placeId) { }
    private static final int UNIT_BATCH = 256;

    private final JdbcTemplate jdbc;
    private final PlaceQueries places;
    public ScopeTreeQueries(JdbcTemplate jdbc, PlaceQueries places) { this.jdbc = jdbc; this.places = places; }

    @Transactional(readOnly = true)
    public List<UnitNode> tree(String userId) {
        var units = jdbc.query(
            "SELECT t.id,t.name FROM tenants t JOIN user_tenant_grants g ON g.tenant_id=t.id " +
            "WHERE g.user_id=? AND t.enabled=TRUE ORDER BY t.name,t.id",
            (rs, n) -> new Unit(rs.getString(1), rs.getString(2)), userId);
        var ids = units.stream().map(Unit::id).toList();
        var nodes = new HashMap<String, List<PlaceQueries.PlaceNode>>();
        var edges = new ArrayList<ContextEdge>();
        for (int start = 0; start < ids.size(); start += UNIT_BATCH) {
            var batch = ids.subList(start, Math.min(start + UNIT_BATCH, ids.size()));
            nodes.putAll(places.placesForTenants(userId, batch));
            String placeholders = String.join(",", Collections.nCopies(batch.size(), "?"));
            edges.addAll(jdbc.query("SELECT id,legacy_parent_place_id,legacy_parent_company_id FROM places " +
                    "WHERE tenant_id IN (" + placeholders + ") AND archived_at IS NULL AND parent_place_id IS NULL " +
                    "AND revision=0 AND legacy_parent_place_id IS NOT NULL",
                (rs,n) -> new ContextEdge(rs.getString(1), rs.getString(2), rs.getString(3)), batch.toArray()));
        }
        var contexts = parentContexts(nodes, edges);
        return units.stream().map(unit -> new UnitNode(unit.id(), unit.name(),
            nodes.getOrDefault(unit.id(), List.of()).stream().map(node -> new ScopePlaceNode(
                node.id(), node.tenantId(), node.tenantName(), node.name(), node.parentId(), node.legacyPlaceId(),
                node.deviceCount(), node.level(), node.revision(), contexts.get(node.id()))).toList())).toList();
    }

    // A legacy parent can belong to a different batch, but never grants access to that unit.
    private static Map<String, ParentContext> parentContexts(Map<String, List<PlaceQueries.PlaceNode>> nodes, List<ContextEdge> edges) {
        if (edges.isEmpty()) return Map.of();
        var visible = new HashMap<LegacyKey, ParentContext>();
        for (var unit : nodes.values()) {
            for (var node : unit) {
                if (node.legacyPlaceId() != null) visible.put(new LegacyKey(node.tenantId(), node.legacyPlaceId()),
                    new ParentContext(node.id(), node.name()));
            }
        }
        var hidden = new ParentContext(null, "上级位置（暂不可见）");
        var result = new HashMap<String, ParentContext>();
        for (var edge : edges) {
            var key = new LegacyKey("LEGACY-" + edge.parentCompanyId(), edge.parentPlaceId());
            result.put(edge.placeId(), visible.getOrDefault(key, hidden));
        }
        return result;
    }
}
