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
 * Ordinary maintenance records, independent replacement-reason and maintenance-content catalogs,
 * recorded option/actor snapshots and encrypted record photos.
 *
 * <p>Existing ADD/REPLACE/ARCHIVE/FAULT rows keep their meaning. Only the unnamed kind check is widened;
 * option deletes are logical so historical snapshots remain independent of the live catalog.</p>
 */
public class V123__maintenance_options_and_records extends BaseJavaMigration {
    private record Check(String name, String expression) { }

    @Override
    public void migrate(Context context) throws Exception {
        Connection connection = context.getConnection();
        replaceKindCheck(connection);
        addRecordColumns(connection);
        createOptionCatalog(connection);
        createRecordItems(connection);
        createRecordPhotos(connection);
    }

    private void replaceKindCheck(Connection connection) throws Exception {
        List<Check> matches = findChecks(connection, "field_maintenance_records", expression -> {
            String upper = expression.toUpperCase(Locale.ROOT);
            return mentions(expression, "kind")
                && upper.contains("'ADD'") && upper.contains("'REPLACE'")
                && upper.contains("'ARCHIVE'") && upper.contains("'FAULT'");
        });
        requireOne("field_maintenance_records.kind check", matches);
        execute(connection, "ALTER TABLE field_maintenance_records DROP CONSTRAINT " + identifier(matches.getFirst().name()));
        execute(connection, "ALTER TABLE field_maintenance_records ADD CONSTRAINT ck_field_maintenance_kind_v123"
            + " CHECK (kind IN ('ADD','REPLACE','ARCHIVE','FAULT','MAINTENANCE'))");
    }

    private void addRecordColumns(Connection connection) throws Exception {
        execute(connection, "ALTER TABLE field_maintenance_records ADD COLUMN operation_id VARCHAR(64)");
        execute(connection, "ALTER TABLE field_maintenance_records ADD COLUMN reason_id VARCHAR(64)");
        execute(connection, "ALTER TABLE field_maintenance_records ADD COLUMN reason_name VARCHAR(100)");
        execute(connection, "ALTER TABLE field_maintenance_records ADD COLUMN actual_at TIMESTAMP(6) WITH TIME ZONE");
        execute(connection, "ALTER TABLE field_maintenance_records ADD COLUMN actor_name TEXT");
        execute(connection, "ALTER TABLE field_maintenance_records ADD COLUMN location_kind VARCHAR(16)");
        execute(connection, "CREATE INDEX idx_field_maintenance_operation ON field_maintenance_records(operation_id)");
    }

    private void createOptionCatalog(Connection connection) throws Exception {
        execute(connection, """
            CREATE TABLE maintenance_options (
                id VARCHAR(64) PRIMARY KEY,
                kind VARCHAR(16) NOT NULL CHECK (kind IN ('REPLACE','MAINTENANCE')),
                name VARCHAR(100) NOT NULL,
                revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
                is_default BOOLEAN NOT NULL DEFAULT FALSE,
                requires_note BOOLEAN NOT NULL DEFAULT FALSE,
                enabled BOOLEAN NOT NULL DEFAULT TRUE,
                sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 100000),
                built_in BOOLEAN NOT NULL DEFAULT FALSE,
                deleted BOOLEAN NOT NULL DEFAULT FALSE,
                deleted_at TIMESTAMP(6) WITH TIME ZONE,
                deleted_by VARCHAR(64),
                created_at TIMESTAMP(6) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP(6) WITH TIME ZONE,
                updated_by VARCHAR(64),
                CHECK (is_default=FALSE OR kind='REPLACE'),
                CHECK (deleted OR enabled OR is_default=FALSE)
            )""");
        execute(connection, "CREATE INDEX idx_maintenance_options_catalog ON maintenance_options(kind,deleted,sort_order,id)");
        insertOption(connection, "reason-device-fault", "REPLACE", "设备故障", true, false, 10, true);
        insertOption(connection, "reason-device-lost", "REPLACE", "设备丢失", false, false, 20, true);
        insertOption(connection, "reason-human-damage", "REPLACE", "人为破坏", false, false, 30, true);
        insertOption(connection, "reason-other", "REPLACE", "其他", false, false, 40, true);
        insertOption(connection, "maintenance-replace-battery", "MAINTENANCE", "更换电池", false, false, 10, true);
        insertOption(connection, "maintenance-refill-battery", "MAINTENANCE", "补装电池", false, false, 20, true);
        insertOption(connection, "maintenance-clean", "MAINTENANCE", "清洁设备", false, false, 30, true);
        insertOption(connection, "maintenance-refix", "MAINTENANCE", "重新固定", false, false, 40, true);
        insertOption(connection, "maintenance-reinstall", "MAINTENANCE", "重新安装", false, false, 50, true);
        insertOption(connection, "maintenance-test", "MAINTENANCE", "设备测试", false, false, 60, true);
        insertOption(connection, "maintenance-inspect", "MAINTENANCE", "现场检查", false, false, 70, true);
        insertOption(connection, "maintenance-other", "MAINTENANCE", "其他", false, true, 80, true);
    }

    private void insertOption(Connection connection, String id, String kind, String name, boolean isDefault,
                              boolean requiresNote, int sortOrder, boolean builtIn) throws Exception {
        try (PreparedStatement statement = connection.prepareStatement("""
                INSERT INTO maintenance_options(id,kind,name,revision,is_default,requires_note,enabled,sort_order,
                    built_in,deleted,created_at)
                VALUES (?,?,?,1,?,?,TRUE,?,?,FALSE,CURRENT_TIMESTAMP)
                """)) {
            statement.setString(1, id);
            statement.setString(2, kind);
            statement.setString(3, name);
            statement.setBoolean(4, isDefault);
            statement.setBoolean(5, requiresNote);
            statement.setInt(6, sortOrder);
            statement.setBoolean(7, builtIn);
            if (statement.executeUpdate() != 1) throw new IllegalStateException("Failed to seed maintenance option " + id);
        }
    }

    private void createRecordItems(Connection connection) throws Exception {
        execute(connection, """
            CREATE TABLE maintenance_record_items (
                record_id VARCHAR(36) NOT NULL REFERENCES field_maintenance_records(id),
                tenant_id VARCHAR(64) NOT NULL,
                option_id VARCHAR(64) NOT NULL,
                option_name VARCHAR(100) NOT NULL,
                requires_note BOOLEAN NOT NULL DEFAULT FALSE,
                sort_order INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (record_id, option_id)
            )""");
        execute(connection, "CREATE INDEX idx_maintenance_record_items_option ON maintenance_record_items(tenant_id,option_id)");
    }

    private void createRecordPhotos(Connection connection) throws Exception {
        execute(connection, """
            CREATE TABLE maintenance_record_photos (
                id VARCHAR(64) PRIMARY KEY,
                tenant_id VARCHAR(64) NOT NULL,
                record_id VARCHAR(36) NOT NULL REFERENCES field_maintenance_records(id),
                filename VARCHAR(200) NOT NULL,
                mime_type VARCHAR(120) NOT NULL,
                byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 1048576),
                content_sha256 VARCHAR(64) NOT NULL,
                ciphertext TEXT NOT NULL,
                nonce VARCHAR(32) NOT NULL,
                uploaded_by VARCHAR(64) NOT NULL,
                uploaded_at TIMESTAMP(6) WITH TIME ZONE NOT NULL,
                UNIQUE (id, tenant_id)
            )""");
        execute(connection, "CREATE INDEX idx_maintenance_record_photos_record ON maintenance_record_photos(tenant_id,record_id,uploaded_at,id)");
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
            throw new IllegalStateException("Expected exactly one " + description + " in information_schema, found "
                + matches.size() + "; refusing ambiguous migration");
        }
    }

    private static boolean mentions(String expression, String column) {
        return Pattern.compile("(?i)\\b" + Pattern.quote(column) + "\\b")
            .matcher(expression.replace("\"", "")).find();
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
