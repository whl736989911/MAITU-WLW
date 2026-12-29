package db.migration;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;

/**
 * Installation-point resource accounts, honest target/actor snapshots on recharge orders,
 * explicit simulated-platform settlement, and an order link on recharge ledger entries.
 *
 * <p>Existing orders keep every original fact: missing actor/target snapshots are only filled
 * from the stored account/actor relationship where it is unambiguous, source is derived from the
 * recorded actor type, and historical payment evidence is never invented. Simulated orders are
 * constrained to have no WeChat order number, transaction id, provider, paid amount or paid
 * payment state, so a simulation can never acquire a fake payment receipt.</p>
 */
public class V117__recharge_targets_and_simulation extends BaseJavaMigration {
    private record Check(String name, String expression) { }

    @Override
    public void migrate(Context context) throws Exception {
        Connection connection = context.getConnection();
        replaceOwnerTypeCheck(connection, "notification_resource_accounts", "ck_notification_resource_accounts_owner_type_v117");
        replaceOwnerTypeCheck(connection, "notification_recharge_grants", "ck_notification_recharge_grants_owner_type_v117");

        execute(connection, "ALTER TABLE notification_resource_orders ADD COLUMN recharge_source VARCHAR(16)");
        execute(connection, "ALTER TABLE notification_resource_orders ADD COLUMN recharge_kind VARCHAR(16) DEFAULT 'WECHAT' NOT NULL");
        execute(connection, "ALTER TABLE notification_resource_orders ADD COLUMN target_type VARCHAR(16)");
        execute(connection, "ALTER TABLE notification_resource_orders ADD COLUMN target_id VARCHAR(64)");
        execute(connection, "ALTER TABLE notification_resource_orders ADD COLUMN target_name VARCHAR(200)");
        execute(connection, "ALTER TABLE notification_resource_orders ADD COLUMN target_path VARCHAR(1000)");
        execute(connection, "ALTER TABLE notification_resource_orders ADD COLUMN created_by_username VARCHAR(100)");
        execute(connection, "ALTER TABLE notification_resource_orders ADD COLUMN created_by_name VARCHAR(200)");
        execute(connection, "ALTER TABLE notification_resource_orders ADD COLUMN reference VARCHAR(200)");
        execute(connection, "ALTER TABLE notification_resource_ledger ADD COLUMN order_id VARCHAR(64)");

        backfillOrders(connection);
        backfillLedgerLinks(connection);

        execute(connection, "ALTER TABLE notification_resource_orders ADD CONSTRAINT ck_notification_order_source_v117 CHECK (recharge_source IS NULL OR recharge_source IN ('CUSTOMER','PLATFORM'))");
        execute(connection, "ALTER TABLE notification_resource_orders ADD CONSTRAINT ck_notification_order_kind_v117 CHECK (recharge_kind IN ('WECHAT','SIMULATED'))");
        execute(connection, "ALTER TABLE notification_resource_orders ADD CONSTRAINT ck_notification_order_target_type_v117 CHECK (target_type IS NULL OR target_type IN ('ORGANIZATION','PLACE','POINT'))");
        execute(connection, "ALTER TABLE notification_resource_orders ADD CONSTRAINT ck_notification_order_simulated_v117 CHECK (recharge_kind<>'SIMULATED' OR (out_trade_no IS NULL AND transaction_id IS NULL AND payment_provider IS NULL AND paid_amount_cents IS NULL AND (payment_state IS NULL OR payment_state<>'PAID')))");
        execute(connection, "CREATE INDEX idx_notification_resource_ledger_order ON notification_resource_ledger(order_id)");
    }

    private void replaceOwnerTypeCheck(Connection connection, String table, String newName) throws Exception {
        List<Check> matches = findChecks(connection, table, expression -> {
            String upper = expression.toUpperCase(Locale.ROOT);
            return mentions(expression, "owner_type") && upper.contains("'ORGANIZATION'") && upper.contains("'PLACE'");
        });
        requireOne(table + ".owner_type check", matches);
        execute(connection, "ALTER TABLE " + table + " DROP CONSTRAINT " + identifier(matches.getFirst().name()));
        execute(connection, "ALTER TABLE " + table + " ADD CONSTRAINT " + newName + " CHECK (owner_type IN ('ORGANIZATION','PLACE','POINT'))");
    }

    private void backfillOrders(Connection connection) throws Exception {
        record Row(String id, String source, String targetType, String targetId, String targetName, String username, String name) { }
        var rows = new ArrayList<Row>();
        try (PreparedStatement query = connection.prepareStatement(
                "SELECT o.id,u.user_type,u.username,u.display_name,a.owner_type,a.owner_id,a.owner_name FROM notification_resource_orders o "
                    + "LEFT JOIN app_users u ON u.id=o.created_by "
                    + "LEFT JOIN notification_resource_accounts a ON a.id=o.account_id AND a.tenant_id=o.tenant_id")) {
            try (ResultSet result = query.executeQuery()) {
                while (result.next()) {
                    String userType = result.getString(2);
                    String source = "CUSTOMER".equals(userType) ? "CUSTOMER" : "PLATFORM".equals(userType) ? "PLATFORM" : null;
                    rows.add(new Row(result.getString(1), source, result.getString(5), result.getString(6), result.getString(7),
                        result.getString(3), result.getString(4)));
                }
            }
        }
        try (PreparedStatement update = connection.prepareStatement(
                "UPDATE notification_resource_orders SET recharge_source=?,target_type=?,target_id=?,target_name=?,created_by_username=?,created_by_name=? "
                    + "WHERE id=? AND recharge_source IS NULL AND target_type IS NULL AND created_by_username IS NULL")) {
            for (var row : rows) {
                update.setString(1, row.source());
                update.setString(2, row.targetType());
                update.setString(3, row.targetId());
                update.setString(4, row.targetName());
                update.setString(5, row.username());
                update.setString(6, row.name());
                update.setString(7, row.id());
                update.addBatch();
            }
            update.executeBatch();
        }
    }

    private void backfillLedgerLinks(Connection connection) throws Exception {
        record Link(String ledgerId, String tenantId, String reference) { }
        var links = new ArrayList<Link>();
        try (PreparedStatement query = connection.prepareStatement(
                "SELECT id,tenant_id,reference FROM notification_resource_ledger WHERE order_id IS NULL AND kind='RECHARGE' AND reference IS NOT NULL")) {
            try (ResultSet rows = query.executeQuery()) {
                while (rows.next()) links.add(new Link(rows.getString(1), rows.getString(2), rows.getString(3)));
            }
        }
        try (PreparedStatement lookup = connection.prepareStatement(
                "SELECT id FROM notification_resource_orders WHERE tenant_id=? AND out_trade_no=?");
             PreparedStatement update = connection.prepareStatement(
                "UPDATE notification_resource_ledger SET order_id=? WHERE id=? AND order_id IS NULL")) {
            for (var link : links) {
                lookup.setString(1, link.tenantId());
                lookup.setString(2, link.reference());
                String orderId = null;
                try (ResultSet found = lookup.executeQuery()) {
                    if (found.next()) orderId = found.getString(1);
                }
                if (orderId == null) continue;
                update.setString(1, orderId);
                update.setString(2, link.ledgerId());
                update.addBatch();
            }
            update.executeBatch();
        }
    }

    private List<Check> findChecks(Connection connection, String table, java.util.function.Predicate<String> match) throws Exception {
        var result = new ArrayList<Check>();
        try (PreparedStatement query = connection.prepareStatement(
                "SELECT tc.constraint_name, cc.check_clause FROM information_schema.table_constraints tc "
                    + "JOIN information_schema.check_constraints cc ON cc.constraint_catalog=tc.constraint_catalog "
                    + "AND cc.constraint_schema=tc.constraint_schema AND cc.constraint_name=tc.constraint_name "
                    + "WHERE LOWER(tc.table_name)=? AND tc.table_schema=? AND tc.constraint_type='CHECK'")) {
            query.setString(1, table);
            query.setString(2, connection.getSchema());
            try (ResultSet rows = query.executeQuery()) {
                while (rows.next()) {
                    String expression = rows.getString(2);
                    if (expression != null && match.test(expression)) result.add(new Check(rows.getString(1), expression));
                }
            }
        }
        return result;
    }

    private static void requireOne(String description, List<Check> matches) {
        if (matches.size() != 1) {
            throw new IllegalStateException("Expected exactly one " + description + " in information_schema, found " + matches.size() + "; refusing ambiguous migration");
        }
    }

    private static boolean mentions(String expression, String column) {
        return Pattern.compile("(?i)\\b" + Pattern.quote(column) + "\\b").matcher(expression.replace("\"", "")).find();
    }

    private static String identifier(String raw) {
        if (raw == null || raw.isBlank()) throw new IllegalStateException("Constraint name unavailable");
        return "\"" + raw.replace("\"", "\"\"") + "\"";
    }

    private static void execute(Connection connection, String sql) throws Exception {
        try (var statement = connection.createStatement()) {
            statement.execute(sql);
        }
    }
}
