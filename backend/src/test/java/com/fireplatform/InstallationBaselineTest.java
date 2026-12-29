package com.fireplatform;

import static org.assertj.core.api.Assertions.assertThat;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

class InstallationBaselineTest {
    @Test void equalDescriptionsNeverMergeAndUnknownDatesStayUnknown() {
        var source=new DriverManagerDataSource("jdbc:h2:mem:pointbaseline;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1","sa","");
        Flyway.configure().dataSource(source).target("103").load().migrate();
        var jdbc=new JdbcTemplate(source);
        jdbc.update("INSERT INTO tenants(id,name) VALUES ('left','甲'),('right','乙')");
        jdbc.update("INSERT INTO places(id,tenant_id,name) VALUES ('one','left','一栋'),('two','right','一栋')");
        jdbc.update("""
            INSERT INTO devices(id,tenant_id,place_id,name,device_eui,model,address,physical_state,is_simulated) VALUES
            ('a','left','one','烟感','A','M','301','UNKNOWN',FALSE),('b','left','one','烟感','B','M','301','UNKNOWN',FALSE),
            ('c','right','two','烟感','C','M','301','UNKNOWN',FALSE),('d','left',NULL,'烟感','D','M','301','UNKNOWN',FALSE),
            ('e','left','one','烟感','E','M','','UNKNOWN',FALSE),('s','left','one','测试','S','M','301','UNKNOWN',TRUE),
            ('f','left','one','烟感','F','M','一栋','UNKNOWN',FALSE),('g','left','one','烟感','G','M','烟感','UNKNOWN',FALSE)
            """);
        var flyway=Flyway.configure().dataSource(source).target("105").load();
        flyway.migrate();
        flyway.migrate();
        assertThat(jdbc.queryForList("SELECT device_id FROM device_assignments WHERE kind='UNKNOWN' ORDER BY device_id",String.class)).containsExactly("d","e","f","g");
        assertThat(jdbc.queryForList("SELECT tenant_id FROM installation_points ORDER BY tenant_id",String.class)).containsExactly("left","left","right");
        assertThat(jdbc.queryForObject("SELECT COUNT(DISTINCT point_id) FROM device_assignments WHERE started_at IS NULL AND current_slot=1",Long.class)).isEqualTo(3);
        assertThat(jdbc.queryForList("SELECT device_id FROM device_assignments ORDER BY device_id",String.class)).containsExactly("a","b","c","d","e","f","g");
    }
}
