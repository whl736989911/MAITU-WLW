package db.migration;

import java.util.ArrayList;
import java.util.Locale;
import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;

/** Reports share the encrypted export store. Import formats and the row limit are unchanged. */
public class V127__analysis_report_format extends BaseJavaMigration {
    @Override public void migrate(Context context) throws Exception {
        var connection = context.getConnection();
        var names = new ArrayList<String>();
        try (var query = connection.prepareStatement("""
                SELECT t.constraint_name,c.check_clause FROM information_schema.table_constraints t
                JOIN information_schema.check_constraints c ON c.constraint_catalog=t.constraint_catalog
                    AND c.constraint_schema=t.constraint_schema AND c.constraint_name=t.constraint_name
                WHERE LOWER(t.table_name)='data_transfer_exports' AND t.table_schema=? AND t.constraint_type='CHECK'
                """)) {
            query.setString(1, connection.getSchema());
            try (var rows = query.executeQuery()) {
                while (rows.next()) {
                    String check = rows.getString(2).toUpperCase(Locale.ROOT);
                    if (check.contains("FORMAT") && check.contains("'XLSX'") && check.contains("'CSV'")) names.add(rows.getString(1));
                }
            }
        }
        if (names.size() != 1) throw new IllegalStateException("Expected exactly one export format constraint");
        try (var sql = connection.createStatement()) {
            sql.execute("ALTER TABLE data_transfer_exports ADD CONSTRAINT ck_export_format_v127 CHECK ("
                + "(kind='ANALYSIS_REPORT' AND format IN ('PDF','XLSX')) OR (kind<>'ANALYSIS_REPORT' AND format IN ('CSV','XLSX'))) ");
            sql.execute("ALTER TABLE data_transfer_exports DROP CONSTRAINT \"" + names.getFirst().replace("\"", "\"\"") + "\"");
        }
    }
}
