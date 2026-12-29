package db.migration;

import java.sql.SQLException;
import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;

/** Adds the explicitly granted field maintenance operator role and per-terminal special-position browse permissions. */
public class V122__field_operator_access extends BaseJavaMigration {
    @Override public void migrate(Context context) throws SQLException {
        var db = context.getConnection();
        try (var sql = db.createStatement()) {
            String constraint = null;
            try (var rows = sql.executeQuery("SELECT t.constraint_name FROM information_schema.table_constraints t "
                    + "JOIN information_schema.check_constraints c ON c.constraint_schema=t.constraint_schema AND c.constraint_name=t.constraint_name "
                    + "WHERE t.table_schema=current_schema AND lower(t.table_name)='lookup_roles' AND t.constraint_type='CHECK' "
                    + "AND lower(c.check_clause) LIKE '%role_code%' AND c.check_clause LIKE '%''FIELD_READER''%' "
                    + "AND c.check_clause LIKE '%''CUSTOMER_READER''%'")) {
                while (rows.next()) {
                    if (constraint != null) throw new SQLException("lookup_roles 角色约束不唯一");
                    constraint = rows.getString(1);
                }
            }
            if (constraint != null) sql.execute("ALTER TABLE lookup_roles DROP CONSTRAINT " + sql.enquoteIdentifier(constraint, true));
            sql.execute("ALTER TABLE lookup_roles ADD CONSTRAINT ck_lookup_roles_role CHECK ("
                + "(audience='field' AND role_code IN ('FIELD_READER','FIELD_OPERATOR'))"
                + " OR (audience='customer' AND role_code='CUSTOMER_READER'))");
            sql.execute("""
                CREATE TABLE lookup_permissions (
                    user_id VARCHAR(64) NOT NULL,
                    audience VARCHAR(16) NOT NULL,
                    permission VARCHAR(64) NOT NULL,
                    CHECK (audience='field' AND permission IN ('installation:maintenance','installation:archive')),
                    PRIMARY KEY(user_id,audience,permission),
                    FOREIGN KEY(user_id,audience) REFERENCES lookup_roles(user_id,audience) ON DELETE CASCADE)
                """);
        }
    }
}
