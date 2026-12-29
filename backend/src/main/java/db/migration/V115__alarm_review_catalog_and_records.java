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
 * Configurable review conclusions and immutable review/correction history.
 * Historical FALSE_ALARM/DEVICE_ALARM values stay valid; only the named enum checks are widened,
 * because H2 and PostgreSQL expose them with generated names under information_schema.
 */
public class V115__alarm_review_catalog_and_records extends BaseJavaMigration {
    private record Check(String name, String expression) { }

    @Override
    public void migrate(Context context) throws Exception {
        Connection connection = context.getConnection();
        replaceConclusionCheck(connection, "alarms", "conclusion", "ck_alarms_conclusion_v115");
        replaceConclusionCheck(connection, "alarm_trace_entries", "before_conclusion", "ck_alarm_trace_before_conclusion_v115");
        replaceConclusionCheck(connection, "alarm_trace_entries", "after_conclusion", "ck_alarm_trace_after_conclusion_v115");
        replaceTraceActionCheck(connection);
        replaceFireCreatedCheck(connection);
        createCatalogTables(connection);
    }

    private void replaceConclusionCheck(Connection connection, String table, String column, String newName) throws Exception {
        List<Check> matches = findChecks(connection, table, expression ->
            mentions(expression, column)
                && expression.toUpperCase(Locale.ROOT).contains("'TRUE_FIRE'")
                && expression.toUpperCase(Locale.ROOT).contains("'FALSE_ALARM'")
                && expression.toUpperCase(Locale.ROOT).contains("'DEVICE_ALARM'"));
        requireOne(table + "." + column + " conclusion check", matches);
        execute(connection, "ALTER TABLE " + table + " DROP CONSTRAINT " + identifier(matches.getFirst().name()));
        execute(connection, "ALTER TABLE " + table + " ADD CONSTRAINT " + newName + " CHECK (" + conclusionCheck(column) + ")");
    }

    private void replaceTraceActionCheck(Connection connection) throws Exception {
        List<Check> matches = findChecks(connection, "alarm_trace_entries", expression -> {
            String upper = expression.toUpperCase(Locale.ROOT);
            return mentions(expression, "action")
                && upper.contains("'FIRE_CREATED'")
                && upper.contains("'REVIEWED'")
                && upper.contains("'DEVICE_RECOVERED'")
                && upper.contains("'MIGRATION_BASELINE'");
        });
        requireOne("alarm_trace_entries.action check", matches);
        execute(connection, "ALTER TABLE alarm_trace_entries DROP CONSTRAINT " + identifier(matches.getFirst().name()));
        execute(connection, "ALTER TABLE alarm_trace_entries ADD CONSTRAINT ck_alarm_trace_action_v115 CHECK (action IN ('FIRE_CREATED','REVIEWED','CORRECTED','ALARM_RECOVERED','DEVICE_RECOVERED','MIGRATION_BASELINE'))");
        execute(connection, "ALTER TABLE alarm_trace_entries ADD CONSTRAINT ck_alarm_trace_corrected_v115 CHECK (action<>'CORRECTED' OR (before_response_state='HANDLED' AND after_response_state='HANDLED' AND before_physical_state=after_physical_state AND before_conclusion IS NOT NULL AND after_conclusion IS NOT NULL))");
    }

    private void replaceFireCreatedCheck(Connection connection) throws Exception {
        List<Check> matches = findChecks(connection, "alarm_trace_entries", expression -> {
            String upper = expression.toUpperCase(Locale.ROOT);
            return mentions(expression, "action")
                && upper.contains("'FIRE_CREATED'")
                && upper.contains("'UNHANDLED'")
                && mentions(expression, "after_conclusion")
                && !upper.contains("'MIGRATION_BASELINE'");
        });
        requireOne("alarm_trace_entries.action FIRE_CREATED check", matches);
        execute(connection, "ALTER TABLE alarm_trace_entries DROP CONSTRAINT " + identifier(matches.getFirst().name()));
        execute(connection, "ALTER TABLE alarm_trace_entries ADD CONSTRAINT ck_alarm_trace_fire_created_v115 CHECK (action<>'FIRE_CREATED' OR (revision_after=0 AND after_physical_state='FIRE' AND ((after_response_state='UNHANDLED' AND after_conclusion IS NULL) OR (after_response_state='HANDLED' AND after_conclusion IS NOT NULL))))");
    }

    private static String conclusionCheck(String column) {
        return column + " IS NULL OR (" + column + " = UPPER(" + column + ")"
            + " AND LENGTH(" + column + ") BETWEEN 2 AND 32"
            + " AND LENGTH(TRIM(" + column + "))=LENGTH(" + column + ")"
            + " AND " + column + " NOT LIKE '% %'"
            + " AND " + column + " NOT LIKE '-%')";
    }

    private void createCatalogTables(Connection connection) throws Exception {
        execute(connection, """
            CREATE TABLE alarm_review_catalog (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
                updated_by VARCHAR(64),
                updated_at TIMESTAMP(6) WITH TIME ZONE NOT NULL
            )""");
        execute(connection, "INSERT INTO alarm_review_catalog(id,revision,updated_by,updated_at) VALUES (1,0,NULL,CURRENT_TIMESTAMP)");
        execute(connection, """
            CREATE TABLE alarm_review_reasons (
                code VARCHAR(32) PRIMARY KEY,
                label VARCHAR(100) NOT NULL,
                require_remark BOOLEAN NOT NULL DEFAULT FALSE,
                enabled BOOLEAN NOT NULL DEFAULT TRUE,
                sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 100000),
                built_in BOOLEAN NOT NULL DEFAULT FALSE,
                legacy BOOLEAN NOT NULL DEFAULT FALSE,
                CHECK (code = UPPER(code) AND LENGTH(code) BETWEEN 2 AND 32
                    AND LENGTH(TRIM(code))=LENGTH(code) AND code NOT LIKE '% %' AND code NOT LIKE '-%')
            )""");
        insertReason(connection, "TRUE_FIRE", "火警", false, true, 10, true, false);
        insertReason(connection, "TEST", "测试", false, true, 20, true, false);
        insertReason(connection, "COOKING", "做饭", false, true, 30, true, false);
        insertReason(connection, "DUST", "灰尘", false, true, 40, true, false);
        insertReason(connection, "BURNING_PAPER", "烧纸", false, true, 50, true, false);
        insertReason(connection, "OTHER", "其他", true, true, 60, true, false);
        insertReason(connection, "FALSE_ALARM", "误报（历史）", false, false, 900, true, true);
        insertReason(connection, "DEVICE_ALARM", "设备报警（历史）", false, false, 910, true, true);
        execute(connection, """
            CREATE TABLE alarm_review_records (
                id VARCHAR(64) PRIMARY KEY,
                tenant_id VARCHAR(64) NOT NULL,
                alarm_id VARCHAR(64) NOT NULL,
                group_id VARCHAR(64),
                review_round BIGINT NOT NULL CHECK (review_round > 0),
                action VARCHAR(16) NOT NULL CHECK (action IN ('REVIEW','CORRECT')),
                before_conclusion VARCHAR(32),
                before_remark VARCHAR(2000),
                after_conclusion VARCHAR(32) NOT NULL,
                after_remark VARCHAR(2000),
                revision_before BIGINT NOT NULL CHECK (revision_before >= 0),
                revision_after BIGINT NOT NULL CHECK (revision_after = revision_before + 1),
                actor_id VARCHAR(64) NOT NULL,
                actor_kind VARCHAR(16) NOT NULL CHECK (actor_kind IN ('PLATFORM','CUSTOMER')),
                actor_name VARCHAR(200) NOT NULL,
                recorded_at TIMESTAMP(6) WITH TIME ZONE NOT NULL,
                request_id VARCHAR(128),
                FOREIGN KEY (tenant_id,alarm_id) REFERENCES alarms(tenant_id,id) ON DELETE CASCADE,
                CHECK (before_conclusion IS NULL OR (before_conclusion = UPPER(before_conclusion)
                    AND LENGTH(before_conclusion) BETWEEN 2 AND 32
                    AND LENGTH(TRIM(before_conclusion))=LENGTH(before_conclusion)
                    AND before_conclusion NOT LIKE '% %' AND before_conclusion NOT LIKE '-%')),
                CHECK (after_conclusion = UPPER(after_conclusion)
                    AND LENGTH(after_conclusion) BETWEEN 2 AND 32
                    AND LENGTH(TRIM(after_conclusion))=LENGTH(after_conclusion)
                    AND after_conclusion NOT LIKE '% %' AND after_conclusion NOT LIKE '-%')
            )""");
        execute(connection, "CREATE INDEX idx_alarm_review_records_alarm ON alarm_review_records(tenant_id,alarm_id,recorded_at DESC,id)");
        execute(connection, "CREATE INDEX idx_alarm_review_records_group ON alarm_review_records(tenant_id,group_id,recorded_at DESC,id)");
    }

    private void insertReason(Connection connection, String code, String label, boolean requireRemark,
            boolean enabled, int sortOrder, boolean builtIn, boolean legacy) throws Exception {
        try (PreparedStatement statement = connection.prepareStatement(
                "INSERT INTO alarm_review_reasons(code,label,require_remark,enabled,sort_order,built_in,legacy) VALUES (?,?,?,?,?,?,?)")) {
            statement.setString(1, code);
            statement.setString(2, label);
            statement.setBoolean(3, requireRemark);
            statement.setBoolean(4, enabled);
            statement.setInt(5, sortOrder);
            statement.setBoolean(6, builtIn);
            statement.setBoolean(7, legacy);
            if (statement.executeUpdate() != 1) throw new IllegalStateException("Failed to seed review reason " + code);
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
