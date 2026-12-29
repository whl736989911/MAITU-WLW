package com.fireplatform;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.alarmgroup.AlarmMergePolicyCommands;
import com.fireplatform.alarmgroup.AlarmMergePolicyQueries;
import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.ExecutionAuthorization;
import com.fireplatform.identity.ManagementGuard;
import com.fireplatform.identity.TenantFence;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.AuditService;
import com.fireplatform.shared.IdempotencyStore;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class AlarmMergePolicyConfigTest {
    private static final OffsetDateTime NOW=OffsetDateTime.parse("2026-12-25T01:00:00Z");
    private static DriverManagerDataSource ds;
    private static JdbcTemplate jdbc;
    private static TransactionTemplate tx;
    private static AlarmMergePolicyQueries queries;
    private static AlarmMergePolicyCommands commands;
    private static AuthService.Identity actor;
    private static DatabaseTime time;

    @BeforeAll static void database() throws Exception {
        String url="jdbc:h2:mem:alarm-merge-policy-config-"+UUID.randomUUID()+";MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1;LOCK_TIMEOUT=5000";
        Flyway.configure().dataSource(url,"sa","").target("116").load().migrate();
        ds=new DriverManagerDataSource(url,"sa","");
        jdbc=new JdbcTemplate(ds);
        tx=new TransactionTemplate(new DataSourceTransactionManager(ds));
        jdbc.update("INSERT INTO tenants(id,name) VALUES ('tenant-a','Unit A'),('tenant-b','Unit B')");
        jdbc.update("INSERT INTO app_users(id,username,display_name,user_type,tenant_id,password_hash,must_change_password,enabled,is_protected) VALUES ('actor','actor','Actor','PLATFORM',NULL,'hash',FALSE,TRUE,FALSE)");
        queries=new AlarmMergePolicyQueries(jdbc);
        time=mock(DatabaseTime.class);
        when(time.now()).thenReturn(NOW);
        var idem=new IdempotencyStore(jdbc,new ObjectMapper().findAndRegisterModules(),Clock.systemUTC());
        commands=new AlarmMergePolicyCommands(jdbc,queries,mock(ExecutionAuthorization.class),mock(ManagementGuard.class),
            mock(TenantFence.class),mock(AuditService.class),time,idem);
        actor=new AuthService.Identity(new AuthService.UserView("actor","actor","Actor","PLATFORM",null,false),
            List.of("alarm-base:read","alarm-base:write"),"management","token-hash");
    }

    @AfterAll static void shutdown() { jdbc.execute("SHUTDOWN"); }

    @BeforeEach void reset() {
        jdbc.update("DELETE FROM alarm_merge_policy_changes");
        jdbc.update("DELETE FROM alarm_merge_unit_overrides");
        jdbc.update("DELETE FROM alarm_merge_policy_revisions");
        jdbc.update("DELETE FROM alarm_merge_policies");
        jdbc.update("DELETE FROM idempotency_records");
        jdbc.update("DELETE FROM alarm_sessions");
        jdbc.update("DELETE FROM devices");
        jdbc.update("UPDATE alarm_merge_platform_defaults SET mode='GAP',gap_seconds=300,fixed_seconds=600,repeat_seconds=600,review_seconds=1800,revision=1,updated_by=NULL,updated_at=NULL WHERE id=1");
        jdbc.update("UPDATE alarm_merge_policy_state SET revision=1 WHERE id=1");
    }

    private AlarmMergePolicyQueries.Effective effective(String tenant) {
        return tx.execute(status -> queries.effective(tenant));
    }

    private void expectError(Runnable action,int status,String code) {
        assertThatThrownBy(action::run).isInstanceOfSatisfying(ApiError.class,error -> {
            assertThat(error.status).isEqualTo(status);
            assertThat(error.code).isEqualTo(code);
        });
    }

    @Test void platformDefaultsInheritPerFieldAndRestoreInheritance() {
        assertThat(effective("tenant-a")).isEqualTo(new AlarmMergePolicyQueries.Effective("GAP",300,600,600,1800,1));
        var platform=tx.execute(status -> commands.savePlatform(actor,"platform-key",1,"FIXED",301,900,600,1200,"平台默认调整","req-platform"));
        assertThat(platform.revision()).isEqualTo(2);
        assertThat(platform.mode()).isEqualTo("FIXED");
        assertThat(effective("tenant-a")).isEqualTo(new AlarmMergePolicyQueries.Effective("FIXED",301,900,600,1200,2));
        expectError(() -> tx.execute(status -> commands.savePlatform(actor,"platform-stale",1,"GAP",300,600,600,1800,"stale","req-stale")),409,"REVISION_CONFLICT");

        var unit=tx.execute(status -> commands.saveUnit(actor,"tenant-a","unit-key",0,"GAP",120,null,60,null,"单位覆盖调整","req-unit"));
        assertThat(unit.revision()).isEqualTo(1);
        assertThat(unit.effective().mode()).isEqualTo("GAP");
        assertThat(unit.effective().modeSource()).isEqualTo("UNIT");
        assertThat(unit.effective().gapSeconds()).isEqualTo(120);
        assertThat(unit.effective().gapSecondsSource()).isEqualTo("UNIT");
        assertThat(unit.effective().fixedSeconds()).isEqualTo(900);
        assertThat(unit.effective().fixedSecondsSource()).isEqualTo("PLATFORM");
        assertThat(unit.effective().repeatSeconds()).isEqualTo(60);
        assertThat(unit.effective().repeatSecondsSource()).isEqualTo("UNIT");
        assertThat(unit.effective().reviewSeconds()).isEqualTo(1200);
        assertThat(unit.effective().reviewSecondsSource()).isEqualTo("PLATFORM");
        assertThat(effective("tenant-a")).isEqualTo(new AlarmMergePolicyQueries.Effective("GAP",120,900,60,1200,3));
        assertThat(effective("tenant-b")).isEqualTo(new AlarmMergePolicyQueries.Effective("FIXED",301,900,600,1200,3));
        expectError(() -> tx.execute(status -> commands.saveUnit(actor,"tenant-a","unit-stale",0,"GAP",120,null,60,null,"stale","req-unit-stale")),409,"REVISION_CONFLICT");

        var cleared=tx.execute(status -> commands.saveUnit(actor,"tenant-a","unit-clear",1,null,null,null,null,null,"恢复继承","req-clear"));
        assertThat(cleared.revision()).isZero();
        assertThat(cleared.effective().modeSource()).isEqualTo("PLATFORM");
        assertThat(effective("tenant-a")).isEqualTo(new AlarmMergePolicyQueries.Effective("FIXED",301,900,600,1200,4));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_merge_unit_overrides WHERE tenant_id='tenant-a'",Long.class)).isZero();

        expectError(() -> tx.execute(status -> commands.saveUnit(actor,"tenant-a","unit-bad-zero",0,"GAP",0,null,null,null,"bad","req-bad0")),400,"INVALID_REQUEST");
        expectError(() -> tx.execute(status -> commands.saveUnit(actor,"tenant-a","unit-bad-high",0,"GAP",604801,null,null,null,"bad","req-badhigh")),400,"INVALID_REQUEST");
        expectError(() -> tx.execute(status -> commands.saveUnit(actor,"tenant-a","unit-bad-mode",0,"OTHER",null,null,null,null,"bad","req-badmode")),400,"INVALID_REQUEST");
        expectError(() -> tx.execute(status -> commands.savePlatform(actor,"platform-bad",2,"GAP",0,600,600,1800,"bad","req-pbad")),400,"INVALID_REQUEST");
        expectError(() -> tx.execute(status -> commands.savePlatform(actor,"platform-missing",2,"GAP",null,600,600,1800,"bad","req-pmissing")),400,"INVALID_REQUEST");
        tx.executeWithoutResult(status -> commands.saveUnit(actor,"tenant-a","unit-boundary",0,"FIXED",null,1,null,604800,"边界值","req-boundary"));
        assertThat(effective("tenant-a")).isEqualTo(new AlarmMergePolicyQueries.Effective("FIXED",301,1,600,604800,5));
    }

    @Test void idempotentReplayDoesNotAdvanceRevisionOrDuplicateChanges() {
        var first=tx.execute(status -> commands.saveUnit(actor,"tenant-a","same-key",0,"GAP",111,null,null,null,"幂等验证","req-idem"));
        var replay=tx.execute(status -> commands.saveUnit(actor,"tenant-a","same-key",0,"GAP",111,null,null,null,"幂等验证","req-idem"));
        assertThat(replay.revision()).isEqualTo(first.revision());
        assertThat(replay.effective()).isEqualTo(first.effective());
        assertThat(jdbc.queryForObject("SELECT revision FROM alarm_merge_unit_overrides WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT revision FROM alarm_merge_policy_state WHERE id=1",Long.class)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_merge_policy_changes",Long.class)).isEqualTo(1L);
        expectError(() -> tx.execute(status -> commands.saveUnit(actor,"tenant-a","same-key",0,"GAP",112,null,null,null,"幂等验证","req-idem")),409,"IDEMPOTENCY_CONFLICT");
    }

    @Test void legacyRuleWritesSynchronizeUnitOverridesWithoutTouchingExistingGroups() {
        jdbc.update("INSERT INTO devices(id,tenant_id,name,device_eui,model,address,physical_state) VALUES ('device-a','tenant-a','Device','eui-a','model','Address','FIRE')");
        jdbc.update("INSERT INTO alarm_sessions(id,tenant_id,device_id,device_name,address,event_type,group_by,policy_revision,window_seconds,first_source_at,last_source_at,open_slot,closed_at,revision,created_at,updated_at) VALUES ('session-a','tenant-a','device-a','Device','Address','FIRE','DEVICE_EVENT_TYPE',1,60,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'OPEN',NULL,7,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)");
        var before=jdbc.queryForMap("SELECT open_slot,closed_at,revision,policy_revision,window_seconds,updated_at FROM alarm_sessions WHERE id='session-a'");

        var policy=tx.execute(status -> commands.save(actor,"tenant-a","legacy-on",0,true,90,"规则启用","req-legacy-on"));
        assertThat(policy.revision()).isEqualTo(1);
        assertThat(policy.enabled()).isTrue();
        assertThat(policy.windowSeconds()).isEqualTo(90);
        assertThat(effective("tenant-a")).isEqualTo(new AlarmMergePolicyQueries.Effective("GAP",90,600,600,1800,2));
        var override=jdbc.queryForMap("SELECT mode,gap_seconds,fixed_seconds,repeat_seconds,review_seconds FROM alarm_merge_unit_overrides WHERE tenant_id='tenant-a'");
        assertThat(override).containsEntry("mode","GAP").containsEntry("gap_seconds",90).containsEntry("fixed_seconds",null);

        tx.execute(status -> commands.saveUnit(actor,"tenant-a","unit-repeat",1,null,null,null,60,null,"仅重复间隔","req-repeat"));
        var policyOff=tx.execute(status -> commands.save(actor,"tenant-a","legacy-off",2,false,90,"规则停用","req-legacy-off"));
        assertThat(policyOff.revision()).isEqualTo(3);
        assertThat(policyOff.enabled()).isFalse();
        assertThat(policyOff.windowSeconds()).isEqualTo(90);
        var after=jdbc.queryForMap("SELECT mode,gap_seconds,fixed_seconds,repeat_seconds,review_seconds,revision FROM alarm_merge_unit_overrides WHERE tenant_id='tenant-a'");
        assertThat(after).containsEntry("mode",null).containsEntry("gap_seconds",null).containsEntry("repeat_seconds",60).containsEntry("revision",2L);
        assertThat(effective("tenant-a")).isEqualTo(new AlarmMergePolicyQueries.Effective("GAP",300,600,60,1800,4));
        assertThat(jdbc.queryForMap("SELECT open_slot,closed_at,revision,policy_revision,window_seconds,updated_at FROM alarm_sessions WHERE id='session-a'")).isEqualTo(before);
    }

    @Test void effectiveUsesRealTransactionRowLocksOnConfiguredRows() throws Exception {
        ExecutorService pool=Executors.newSingleThreadExecutor();
        java.util.concurrent.atomic.AtomicReference<Future<?>> blockedRef=new java.util.concurrent.atomic.AtomicReference<>();
        try {
            tx.executeWithoutResult(status -> {
                assertThat(queries.effective("tenant-a").revision()).isEqualTo(1);
                blockedRef.set(pool.submit(() -> tx.execute(s -> {
                    jdbc.update("UPDATE alarm_merge_platform_defaults SET gap_seconds=gap_seconds+1 WHERE id=1");
                    return null;
                })));
                try { Thread.sleep(250); } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); throw new IllegalStateException(interrupted); }
                assertThat(blockedRef.get().isDone()).isFalse();
            });
            blockedRef.get().get(5,TimeUnit.SECONDS);
            assertThat(jdbc.queryForObject("SELECT gap_seconds FROM alarm_merge_platform_defaults WHERE id=1",Integer.class)).isEqualTo(301);
        } finally {
            Future<?> blocked=blockedRef.get();
            if(blocked!=null && !blocked.isDone()) blocked.cancel(true);
            pool.shutdownNow();
        }
    }

    @Test void unitWriteKeepsLegacyProjectionRevisionInStepForRuleFlowDriftDetection() {
        tx.execute(status -> commands.save(actor,"tenant-a","legacy-projection",0,true,60,"规则写入","req-proj"));
        assertThat(jdbc.queryForObject("SELECT revision FROM alarm_merge_policies WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(1L);
        tx.execute(status -> commands.saveUnit(actor,"tenant-a","unit-projection",1,"FIXED",null,600,null,null,"单位覆盖触发漂移","req-proj-unit"));
        var row=jdbc.queryForMap("SELECT enabled,window_seconds,revision FROM alarm_merge_policies WHERE tenant_id='tenant-a'");
        assertThat(row).containsEntry("enabled",true).containsEntry("window_seconds",300).containsEntry("revision",2L);
    }
}
