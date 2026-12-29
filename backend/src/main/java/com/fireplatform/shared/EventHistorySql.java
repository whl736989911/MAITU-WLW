package com.fireplatform.shared;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Shared historical visibility predicate. New event facts carry an occurrence snapshot and are
 * authorized at the recorded place; legacy facts without a snapshot keep the previous current-device
 * authorization. Special-position facts are always hidden from customer audiences and require the
 * matching stock permission for management audiences.
 */
public final class EventHistorySql {
    private static final Pattern COLUMN = Pattern.compile("[A-Za-z_][A-Za-z0-9_]*\\.[A-Za-z_][A-Za-z0-9_]*");
    private EventHistorySql() { }

    public static DeviceAccessScope.Filter access(DeviceAccessScope scopes, String actor,
            String tenantColumn, String deviceColumn, String placeColumn, String stateColumn, boolean customerAudience) {
        String tenant = column(tenantColumn), device = column(deviceColumn), place = column(placeColumn), state = column(stateColumn);
        var historical = scopes.historicalPredicate(actor, tenant, device, place);
        var legacy = scopes.predicate(actor, tenant, device);
        var args = new ArrayList<Object>(historical.bindings());
        args.addAll(legacy.bindings());
        StringBuilder sql = new StringBuilder();
        sql.append("((").append(state).append(" IS NOT NULL AND (").append(historical.sql()).append("))")
            .append(" OR (").append(state).append(" IS NULL AND (").append(legacy.sql()).append(")))");
        if (customerAudience) {
            sql.append(" AND (").append(state).append(" IS NULL OR ").append(state).append(" NOT IN ('MAINTENANCE','ARCHIVE'))");
        } else {
            sql.append(" AND (").append(state).append(" IS NULL OR ").append(state).append(" NOT IN ('MAINTENANCE','ARCHIVE')")
                .append(" OR (").append(state).append("='MAINTENANCE' AND EXISTS (SELECT 1 FROM effective_user_permissions __history_perm WHERE __history_perm.user_id=? AND __history_perm.permission='installation:maintenance'))")
                .append(" OR (").append(state).append("='ARCHIVE' AND EXISTS (SELECT 1 FROM effective_user_permissions __history_perm WHERE __history_perm.user_id=? AND __history_perm.permission='installation:archive')))");
            args.add(actor);
            args.add(actor);
        }
        return new DeviceAccessScope.Filter(sql.toString(), List.copyOf(args));
    }

    private static String column(String value) {
        if (value == null || !COLUMN.matcher(value).matches() || value.regionMatches(true, 0, "__", 0, 2))
            throw new IllegalStateException("History scope columns must use trusted, qualified outer references");
        return value;
    }
}
