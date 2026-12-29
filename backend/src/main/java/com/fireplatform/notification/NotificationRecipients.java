package com.fireplatform.notification;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * Selects enabled real fire recipients for the event's own tenant, place and installation point.
 * Unit rules keep their original whole-unit coverage; place rules include descendant places; point rules
 * require both the event's original place and point. An empty place never matches place or point rules.
 */
@Service
public class NotificationRecipients {
    /**
     * Place ancestor closure for batch coverage checks. Each place is its own ancestor; the depth cap bounds cycles.
     * Callers embedding {@link #fireRuleExistsSql} must prepend this CTE to the statement.
     */
    public static final String PLACE_ANCESTORS_CTE = """
        WITH RECURSIVE place_ancestors(tenant_id,place_id,ancestor_id,depth) AS (
          SELECT tenant_id,id,id,0 FROM places
          UNION ALL
          SELECT child.tenant_id,child.id,parent.ancestor_id,parent.depth+1
          FROM places child JOIN place_ancestors parent
            ON parent.tenant_id=child.tenant_id AND parent.place_id=child.parent_place_id
          WHERE parent.depth<64
        )
        """;

    private final JdbcTemplate jdbc;

    public NotificationRecipients(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Correlated predicate for one outer row. Bindings are not needed because expressions are trusted identifiers.
     * Requires {@link #PLACE_ANCESTORS_CTE} earlier in the same statement.
     */
    public static String fireRuleExistsSql(String tenantExpr, String placeExpr, String pointExpr) {
        return fireRuleExistsSql(tenantExpr, placeExpr, pointExpr, null);
    }

    static String fireRuleExistsSql(String tenantExpr, String placeExpr, String pointExpr, String channel) {
        String condition = channel == null ? "" : switch (channel) {
            case "SMS" -> " AND rr.channel='SMS'";
            case "VOICE" -> " AND rr.channel='VOICE'";
            default -> throw new IllegalArgumentException("Unsupported resource channel");
        };
        return """
            EXISTS (
              SELECT 1 FROM notification_rules r
              JOIN notification_rule_receivers rr ON rr.tenant_id=r.tenant_id AND rr.rule_id=r.id
              JOIN notification_contacts c ON c.tenant_id=r.tenant_id AND c.id=rr.contact_id
              WHERE r.tenant_id=%s AND r.legacy_mode IS NULL AND r.enabled=TRUE
                AND r.event_scope='FIRE' AND c.enabled=TRUE%s
                AND (
                  r.scope_type='UNIT'
                  OR (r.scope_type='PLACE' AND %s IS NOT NULL AND %s<>'' AND EXISTS (
                    SELECT 1 FROM place_ancestors a WHERE a.tenant_id=r.tenant_id AND a.place_id=%s AND a.ancestor_id=r.place_id))
                  OR (r.scope_type='POINT' AND %s IS NOT NULL AND %s<>'' AND %s IS NOT NULL AND %s<>''
                    AND r.place_id=%s AND r.point_id=%s)
                )
            )
            """.formatted(tenantExpr, condition, placeExpr, placeExpr, placeExpr, placeExpr, placeExpr, pointExpr, pointExpr, placeExpr, pointExpr);
    }

    /** Rows use the same columns as the former unit recipients query, plus phone_mac for same-number screening. */
    public List<Map<String, Object>> forFire(String tenant, String placeId, String pointId) {
        if (tenant == null || tenant.isBlank()) return List.of();
        String place = blankToNull(placeId);
        String point = blankToNull(pointId);
        var ancestors = ancestors(tenant, place);
        var sql = new StringBuilder("""
            SELECT c.id AS contact_id,c.name,c.phone_cipher,c.phone_nonce,c.phone_masked,c.phone_mac,c.wechat_binding_id,
                rr.channel,rr.level,r.id AS rule_id,r.name AS rule_name,r.sms_escalation_interval_seconds,
                r.voice_escalation_interval_seconds,r.wechat_escalation_interval_seconds
            FROM notification_rules r JOIN notification_rule_receivers rr ON rr.rule_id=r.id AND rr.tenant_id=r.tenant_id
            JOIN notification_contacts c ON c.id=rr.contact_id AND c.tenant_id=r.tenant_id
            WHERE r.tenant_id=? AND r.legacy_mode IS NULL AND r.enabled=TRUE AND r.event_scope='FIRE' AND c.enabled=TRUE
              AND (r.scope_type='UNIT'
            """);
        var args = new ArrayList<Object>();
        args.add(tenant);
        if (!ancestors.isEmpty()) {
            sql.append(" OR (r.scope_type='PLACE' AND r.place_id IN (")
                .append(String.join(",", java.util.Collections.nCopies(ancestors.size(), "?"))).append("))");
            args.addAll(ancestors);
        }
        sql.append(" OR (r.scope_type='POINT' AND r.place_id=? AND r.point_id=?)) ORDER BY rr.channel,rr.level,c.id,r.id");
        args.add(place);
        args.add(point);
        return jdbc.queryForList(sql.toString(), args.toArray());
    }

    /** Walk the event's own place path only; a visited set plus depth cap prevents widening or cycles. */
    private List<String> ancestors(String tenant, String place) {
        if (place == null) return List.of();
        var result = new ArrayList<String>();
        var seen = new HashSet<String>();
        String current = place;
        while (current != null && !current.isBlank() && seen.add(current) && result.size() < 64) {
            var rows = jdbc.queryForList("SELECT parent_place_id FROM places WHERE tenant_id=? AND id=?", tenant, current);
            if (rows.isEmpty()) break;
            result.add(current);
            current = (String) rows.getFirst().get("parent_place_id");
        }
        return result;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }
}
