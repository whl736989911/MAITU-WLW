package com.fireplatform.identity;

import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.DeviceAccessScope;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * Field-terminal authorization. Field accounts only use the independent lookup_roles/lookup_grants
 * grants declared for the field audience; management grants and device scopes never widen them.
 */
@Service
public class FieldAccess {
    private static final Pattern COLUMN = Pattern.compile("[A-Za-z_][A-Za-z0-9_]*\\.[A-Za-z_][A-Za-z0-9_]*");
    private static final String PLACE_TREE = "(WITH RECURSIVE __field_place(id,tenant_id) AS ("
        + "SELECT g.place_id,g.tenant_id FROM lookup_grants g JOIN places __field_root ON __field_root.id=g.place_id"
        + " AND __field_root.tenant_id=g.tenant_id AND __field_root.archived_at IS NULL "
        + "WHERE g.user_id=? AND g.audience='field' AND g.kind='PLACE' "
        + "UNION ALL SELECT __field_child.id,__field_child.tenant_id FROM places __field_child "
        + "JOIN __field_place __field_parent ON __field_child.parent_place_id=__field_parent.id AND __field_child.tenant_id=__field_parent.tenant_id "
        + "WHERE __field_child.archived_at IS NULL) SELECT id,tenant_id FROM __field_place) __field_tree";
    private final JdbcTemplate jdbc;
    private final AuthService auth;
    private final DeviceScopes scopes;

    public FieldAccess(JdbcTemplate jdbc, AuthService auth, DeviceScopes scopes) {
        this.jdbc = jdbc;
        this.auth = auth;
        this.scopes = scopes;
    }

    /** Locks the identity/session rows in the current write transaction and revalidates the field permission. */
    public void begin(AuthService.Identity actor, String permission) {
        requireFieldActor(actor);
        if (permission == null || permission.isBlank()) throw new IllegalArgumentException("Field permission is required");
        auth.lockAndCheck(actor);
        String audience = jdbc.queryForObject("SELECT audience FROM sessions WHERE token_hash=?", String.class, actor.tokenHash());
        if (!"field".equals(audience) || !"field".equals(actor.audience()))
            throw ApiError.forbidden("登录入口与操作受众不匹配");
        var current = jdbc.query("SELECT * FROM app_users WHERE id=?", (rs, n) -> AuthService.user(rs), actor.user().id())
            .stream().findFirst().orElseThrow(AuthService::unauthorized);
        var permissions = auth.terminalPermissions(current, "field");
        if (permissions == null || !permissions.contains(permission)) throw ApiError.forbidden("操作权限已撤销");
        if (current.tenantId() != null && !auth.tenantEnabled(current.tenantId()))
            throw new ApiError(403, "UNIT_DISABLED", "单位已停用");
    }

    /** Authorizes a current field-visible device (same scope/stock rules as the field lookup). */
    public void requireDevice(AuthService.Identity actor, String tenant, String deviceId) {
        requireFieldActor(actor);
        if (tenant == null || tenant.isBlank() || deviceId == null || deviceId.isBlank()) throw ApiError.missing();
        var filter = scopes.lookup(actor);
        var args = new ArrayList<Object>();
        args.add(deviceId); args.add(tenant); args.addAll(filter.bindings());
        Long count = jdbc.queryForObject("SELECT COUNT(*) FROM devices d WHERE d.id=? AND d.tenant_id=? "
            + "AND d.is_simulated=FALSE AND d.archived_at IS NULL AND (" + filter.sql() + ")", Long.class, args.toArray());
        if (count == null || count == 0L) throw ApiError.missing();
    }

    /** Re-reads the current field role and permissions without taking row locks (for read paths and extra checks). */
    public void require(AuthService.Identity actor, String permission) {
        if (!hasPermission(actor, permission)) throw ApiError.forbidden("操作权限已撤销");
    }

    /** Non-locking live check of the field role's current permissions. */
    public boolean hasPermission(AuthService.Identity actor, String permission) {
        requireFieldActor(actor);
        if (permission == null || permission.isBlank()) throw new IllegalArgumentException("Field permission is required");
        var current = jdbc.query("SELECT * FROM app_users WHERE id=? AND enabled=TRUE", (rs, n) -> AuthService.user(rs), actor.user().id())
            .stream().findFirst().orElseThrow(AuthService::unauthorized);
        var permissions = auth.terminalPermissions(current, "field");
        if (permissions == null || !permissions.contains(permission)) return false;
        return current.tenantId() == null || auth.tenantEnabled(current.tenantId());
    }

    /** Authorizes an active place by field grant scope only; DEVICE grants never widen places. */
    public void requirePlace(AuthService.Identity actor, String tenant, String placeId) {
        requireFieldActor(actor);
        if (tenant == null || tenant.isBlank() || placeId == null || placeId.isBlank()) throw ApiError.missing();
        if (!coversPlace(actor, tenant, placeId)) {
            var enabled = jdbc.queryForList("SELECT enabled FROM tenants WHERE id=?", Boolean.class, tenant);
            if (!enabled.isEmpty() && !enabled.getFirst()) throw new ApiError(403, "UNIT_DISABLED", "单位已停用");
            throw ApiError.missing();
        }
    }

    /** True when the active place is covered by a field TENANT grant or PLACE-subtree grant. */
    public boolean coversPlace(AuthService.Identity actor, String tenant, String placeId) {
        requireFieldActor(actor);
        if (tenant == null || tenant.isBlank() || placeId == null || placeId.isBlank()) return false;
        String user = actor.user().id();
        Long count = jdbc.queryForObject("SELECT COUNT(*) FROM places p JOIN tenants t ON t.id=p.tenant_id "
            + "WHERE p.id=? AND p.tenant_id=? AND p.archived_at IS NULL AND t.enabled=TRUE AND ("
            + "EXISTS (SELECT 1 FROM lookup_grants g WHERE g.user_id=? AND g.audience='field' AND g.tenant_id=p.tenant_id AND g.kind='TENANT') "
            + "OR EXISTS (SELECT 1 FROM " + PLACE_TREE + " WHERE __field_tree.tenant_id=p.tenant_id AND __field_tree.id=p.id))",
            Long.class, placeId, tenant, user, user);
        return count != null && count > 0L;
    }

    /** Authorizes a unit filter when the field account has a TENANT or PLACE grant in that unit. */
    public String requireTenant(AuthService.Identity actor, String tenantId) {
        requireFieldActor(actor);
        if (tenantId == null || tenantId.isBlank()) throw ApiError.bad("单位ID无效");
        var enabled = jdbc.queryForList("SELECT enabled FROM tenants WHERE id=?", Boolean.class, tenantId);
        if (enabled.isEmpty()) throw ApiError.missing();
        if (!enabled.getFirst()) throw new ApiError(403, "UNIT_DISABLED", "单位已停用");
        Long count = jdbc.queryForObject("SELECT COUNT(*) FROM lookup_grants g WHERE g.user_id=? AND g.audience='field' "
            + "AND g.tenant_id=? AND g.kind IN ('TENANT','PLACE')", Long.class, actor.user().id(), tenantId);
        if (count == null || count == 0L) throw ApiError.forbidden("未授权访问此单位");
        return tenantId;
    }

    /** Units with a field TENANT or PLACE grant; DEVICE-only grants do not create unit/place scope. */
    public List<String> tenants(AuthService.Identity actor) {
        requireFieldActor(actor);
        return jdbc.queryForList("SELECT t.id FROM tenants t WHERE t.enabled=TRUE AND EXISTS (SELECT 1 FROM lookup_grants g "
            + "WHERE g.user_id=? AND g.audience='field' AND g.tenant_id=t.id AND g.kind IN ('TENANT','PLACE')) "
            + "ORDER BY t.name,t.id", String.class, actor.user().id());
    }

    /** Real owning unit of a device record; this does not authorize the caller. */
    public String tenant(String deviceId) {
        if (deviceId == null || deviceId.isBlank()) throw ApiError.missing();
        var rows = jdbc.queryForList("SELECT tenant_id FROM devices WHERE id=?", String.class, deviceId);
        if (rows.isEmpty()) throw ApiError.missing();
        if (rows.size() != 1) throw new IllegalStateException("Device identity is not unique");
        return rows.getFirst();
    }

    /** Trusted SQL predicate for places in this field account's TENANT or PLACE grant scope. */
    public DeviceAccessScope.Filter places(AuthService.Identity actor, String tenantColumn, String placeColumn) {
        requireFieldActor(actor);
        String tenant = column(tenantColumn), place = column(placeColumn);
        String user = actor.user().id();
        return new DeviceAccessScope.Filter(
            "EXISTS (SELECT 1 FROM tenants __field_t WHERE __field_t.id=(" + tenant + ") AND __field_t.enabled=TRUE) AND ("
                + "EXISTS (SELECT 1 FROM lookup_grants __field_g WHERE __field_g.user_id=? AND __field_g.audience='field'"
                + " AND __field_g.tenant_id=(" + tenant + ") AND __field_g.kind='TENANT') "
                + "OR EXISTS (SELECT 1 FROM " + PLACE_TREE
                + " WHERE __field_tree.tenant_id=(" + tenant + ") AND __field_tree.id=(" + place + ")))",
            List.of(user, user));
    }

    /** Trusted SQL predicate for devices in this field account's TENANT, PLACE-subtree or explicit DEVICE grants. */
    public DeviceAccessScope.Filter devicePredicate(AuthService.Identity actor, String tenantColumn, String deviceColumn) {
        requireFieldActor(actor);
        String tenant = column(tenantColumn), device = column(deviceColumn);
        String user = actor.user().id();
        String placeOfDevice = "(SELECT __field_d.place_id FROM devices __field_d WHERE __field_d.id=(" + device
            + ") AND __field_d.tenant_id=(" + tenant + "))";
        return new DeviceAccessScope.Filter(
            "EXISTS (SELECT 1 FROM tenants __field_t WHERE __field_t.id=(" + tenant + ") AND __field_t.enabled=TRUE) AND "
                + "EXISTS (SELECT 1 FROM lookup_grants __field_g WHERE __field_g.user_id=? AND __field_g.audience='field'"
                + " AND __field_g.tenant_id=(" + tenant + ") AND ("
                + "__field_g.kind='TENANT' OR (__field_g.kind='DEVICE' AND __field_g.device_id=(" + device + "))"
                + " OR (__field_g.kind='PLACE' AND EXISTS (SELECT 1 FROM " + PLACE_TREE
                + " WHERE __field_tree.tenant_id=(" + tenant + ") AND __field_tree.id=" + placeOfDevice + "))))",
            List.of(user, user));
    }

    private static void requireFieldActor(AuthService.Identity actor) {
        if (actor == null || actor.user() == null || !"field".equals(actor.audience()) || !"PLATFORM".equals(actor.user().userType()))
            throw ApiError.forbidden("仅现场维护端可执行此操作");
    }

    private static String column(String value) {
        if (value == null || !COLUMN.matcher(value).matches()
            || value.regionMatches(true, 0, "__authz_", 0, 8) || value.regionMatches(true, 0, "__field_", 0, 8))
            throw new IllegalStateException("Field scope columns must use trusted, qualified outer references");
        return value;
    }
}
