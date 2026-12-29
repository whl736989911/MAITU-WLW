package db.migration;

import java.sql.SQLException;
import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;

/** Keep existing account identities and sessions. Never choose between competing grants on upgrade. */
public class V103__terminal_access extends BaseJavaMigration {
    @Override public void migrate(Context context) throws SQLException {
        var db = context.getConnection();
        try (var sql = db.createStatement()) {
            try (var rows = sql.executeQuery("SELECT user_id FROM access_user_roles GROUP BY user_id HAVING COUNT(*)>1 "
                    + "UNION SELECT user_id FROM access_user_roles WHERE user_id IN (SELECT user_id FROM user_permissions)")) {
                if (rows.next()) throw new SQLException("存在多角色或角色与直接权限并存的账号，请先逐账号核准单端角色再迁移");
            }
            // V1's unnamed CHECK receives different generated names on PostgreSQL and H2.
            String constraint;
            try (var rows = sql.executeQuery("SELECT t.constraint_name FROM information_schema.table_constraints t "
                    + "JOIN information_schema.check_constraints c ON c.constraint_schema=t.constraint_schema AND c.constraint_name=t.constraint_name "
                    + "WHERE t.table_schema=current_schema AND lower(t.table_name)='sessions' AND t.constraint_type='CHECK' "
                    + "AND lower(c.check_clause) LIKE '%audience%' AND c.check_clause LIKE '%''management''%' "
                    + "AND c.check_clause LIKE '%''customer''%'")) {
                if (!rows.next()) throw new SQLException("未找到会话端约束");
                constraint = rows.getString(1);
                if (rows.next()) throw new SQLException("会话端约束不唯一");
            }
            sql.execute("ALTER TABLE sessions ADD CONSTRAINT ck_session_terminal CHECK (audience IN ('management','customer','field'))");
            sql.execute("ALTER TABLE sessions DROP CONSTRAINT " + sql.enquoteIdentifier(constraint, true));
            sql.execute("CREATE UNIQUE INDEX uq_primary_role ON access_user_roles(user_id)");
            String retired = "permission IN ('users:read','users:write','users:reset-password','users:assign-roles','users:assign-scope','roles:read')";
            sql.executeUpdate("DELETE FROM user_permissions WHERE user_id IN (SELECT id FROM app_users WHERE user_type='CUSTOMER') AND " + retired);
            sql.executeUpdate("DELETE FROM access_role_permissions WHERE role_id IN (SELECT id FROM access_roles WHERE user_type='CUSTOMER') AND " + retired);
            sql.execute("""
                CREATE TABLE lookup_roles (
                    user_id VARCHAR(64) NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
                    audience VARCHAR(16) NOT NULL, role_code VARCHAR(32) NOT NULL,
                    CHECK ((audience='field' AND role_code='FIELD_READER') OR (audience='customer' AND role_code='CUSTOMER_READER')),
                    PRIMARY KEY(user_id,audience))
                """);
            sql.execute("""
                CREATE TABLE lookup_grants (
                    user_id VARCHAR(64) NOT NULL, audience VARCHAR(16) NOT NULL,
                    tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id),
                    kind VARCHAR(12) NOT NULL CHECK (kind IN ('TENANT','PLACE','DEVICE')),
                    target_id VARCHAR(64) NOT NULL, place_id VARCHAR(64), device_id VARCHAR(64),
                    CHECK ((kind='TENANT' AND target_id=tenant_id AND place_id IS NULL AND device_id IS NULL)
                        OR (kind='PLACE' AND place_id IS NOT NULL AND target_id=place_id AND device_id IS NULL)
                        OR (kind='DEVICE' AND device_id IS NOT NULL AND target_id=device_id AND place_id IS NULL)),
                    FOREIGN KEY(place_id,tenant_id) REFERENCES places(id,tenant_id) ON DELETE CASCADE,
                    FOREIGN KEY(device_id,tenant_id) REFERENCES devices(id,tenant_id) ON DELETE CASCADE,
                    PRIMARY KEY(user_id,audience,kind,target_id),
                    FOREIGN KEY(user_id,audience) REFERENCES lookup_roles(user_id,audience) ON DELETE CASCADE)
                """);
        }
    }
}
