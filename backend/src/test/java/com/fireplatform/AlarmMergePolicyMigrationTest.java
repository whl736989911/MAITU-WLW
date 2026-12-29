package com.fireplatform;

import java.util.List;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import static org.assertj.core.api.Assertions.*;

class AlarmMergePolicyMigrationTest {
    private record Db(String url,JdbcTemplate jdbc) { }

    private Db at(String version) {
        String url="jdbc:h2:mem:alarm-merge-policy-migration-"+UUID.randomUUID()+";MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1";
        Flyway.configure().dataSource(url,"sa","").target(version).load().migrate();
        return new Db(url,new JdbcTemplate(new DriverManagerDataSource(url,"sa","")));
    }

    @Test void seedsPlatformDefaultsAndRevisionStateAndEnforcesFieldBounds() {
        var db=at("116");
        var j=db.jdbc();
        var defaults=j.queryForMap("SELECT mode,gap_seconds,fixed_seconds,repeat_seconds,review_seconds,revision FROM alarm_merge_platform_defaults WHERE id=1");
        assertThat(defaults).containsEntry("mode","GAP").containsEntry("gap_seconds",300).containsEntry("fixed_seconds",600)
            .containsEntry("repeat_seconds",600).containsEntry("review_seconds",1800).containsEntry("revision",1L);
        assertThat(j.queryForObject("SELECT revision FROM alarm_merge_policy_state WHERE id=1",Long.class)).isEqualTo(1L);
        assertThat(j.queryForObject("SELECT COUNT(*) FROM alarm_merge_unit_overrides",Long.class)).isZero();
        assertThatThrownBy(()->j.update("UPDATE alarm_merge_platform_defaults SET mode='OTHER' WHERE id=1")).isInstanceOf(DataAccessException.class);
        assertThatThrownBy(()->j.update("UPDATE alarm_merge_platform_defaults SET gap_seconds=0 WHERE id=1")).isInstanceOf(DataAccessException.class);
        assertThatThrownBy(()->j.update("UPDATE alarm_merge_platform_defaults SET fixed_seconds=604801 WHERE id=1")).isInstanceOf(DataAccessException.class);
        assertThatThrownBy(()->j.update("UPDATE alarm_merge_platform_defaults SET repeat_seconds=-1 WHERE id=1")).isInstanceOf(DataAccessException.class);
        assertThatThrownBy(()->j.update("UPDATE alarm_merge_platform_defaults SET review_seconds=0 WHERE id=1")).isInstanceOf(DataAccessException.class);
        j.update("UPDATE alarm_merge_platform_defaults SET mode='FIXED',gap_seconds=1,fixed_seconds=604800,repeat_seconds=1,review_seconds=604800 WHERE id=1");
        assertThat(j.queryForObject("SELECT gap_seconds FROM alarm_merge_platform_defaults WHERE id=1",Integer.class)).isEqualTo(1);
    }

    @Test void upgradePreservesExistingEnabledUnitWindowAsGapOverrideAndIgnoresDisabledRows() {
        var db=at("115");
        var j=db.jdbc();
        j.update("INSERT INTO tenants(id,name) VALUES ('tenant-a','Unit A'),('tenant-b','Unit B')");
        j.update("INSERT INTO app_users(id,username,display_name,user_type,tenant_id,password_hash,must_change_password,enabled,is_protected) VALUES ('actor','actor','Actor','PLATFORM',NULL,'hash',FALSE,TRUE,FALSE)");
        j.update("INSERT INTO alarm_merge_policies(tenant_id,enabled,window_seconds,group_by,scope_kind,revision,updated_by,updated_at) VALUES ('tenant-a',TRUE,120,'DEVICE_EVENT_TYPE','UNIT',3,'actor',CURRENT_TIMESTAMP),('tenant-b',FALSE,NULL,'DEVICE_EVENT_TYPE','UNIT',1,'actor',CURRENT_TIMESTAMP)");
        Flyway.configure().dataSource(db.url(),"sa","").target("116").load().migrate();
        var override=j.queryForMap("SELECT mode,gap_seconds,fixed_seconds,repeat_seconds,review_seconds,revision FROM alarm_merge_unit_overrides WHERE tenant_id='tenant-a'");
        assertThat(override).containsEntry("mode","GAP").containsEntry("gap_seconds",120).containsEntry("fixed_seconds",null)
            .containsEntry("repeat_seconds",null).containsEntry("review_seconds",null).containsEntry("revision",1L);
        assertThat(j.queryForObject("SELECT COUNT(*) FROM alarm_merge_unit_overrides WHERE tenant_id='tenant-b'",Long.class)).isZero();
        assertThat(j.queryForObject("SELECT revision FROM alarm_merge_policies WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(3L);
        assertThatThrownBy(()->j.update("INSERT INTO alarm_merge_unit_overrides(tenant_id,mode,gap_seconds,revision,updated_by,updated_at) VALUES ('tenant-a','BOGUS',NULL,1,'actor',CURRENT_TIMESTAMP)")).isInstanceOf(DataAccessException.class);
        assertThatThrownBy(()->j.update("INSERT INTO alarm_merge_unit_overrides(tenant_id,mode,gap_seconds,revision,updated_by,updated_at) VALUES ('missing','GAP',NULL,1,'actor',CURRENT_TIMESTAMP)")).isInstanceOf(DataAccessException.class);
    }
}
