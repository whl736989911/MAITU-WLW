package com.fireplatform.configuration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

class OfflinePolicySqlTest {
    private static final OffsetDateTime T=OffsetDateTime.parse("2026-12-25T00:00:00Z");
    private final JdbcTemplate jdbc=new JdbcTemplate(new DriverManagerDataSource("jdbc:h2:mem:offline-policy-"+UUID.randomUUID()+";MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1","sa",""));
    private final RuntimeConfig runtime=runtimeConfig();
    private final OfflinePolicySql policy=new OfflinePolicySql(runtime);

    private static RuntimeConfig runtimeConfig() {
        RuntimeConfig runtime=mock(RuntimeConfig.class); when(runtime.storage()).thenReturn("h2-dev"); return runtime;
    }

    @BeforeEach void schema() {
        jdbc.execute("CREATE TABLE numeric_settings(setting_key VARCHAR(64) PRIMARY KEY,setting_value BIGINT,revision BIGINT)");
        jdbc.update("INSERT INTO numeric_settings VALUES ('offline_threshold_minutes',4320,0)");
        jdbc.execute("CREATE TABLE parameter_overrides(tenant_id VARCHAR(64),scope VARCHAR(16),scope_id VARCHAR(64),parameter_key VARCHAR(64),override_value BIGINT,revision BIGINT)");
        jdbc.execute("CREATE TABLE devices(id VARCHAR(64) PRIMARY KEY,tenant_id VARCHAR(64),place_id VARCHAR(64),last_message_at TIMESTAMP WITH TIME ZONE,is_simulated BOOLEAN DEFAULT FALSE,archived_at TIMESTAMP WITH TIME ZONE)");
        jdbc.execute("CREATE TABLE places(id VARCHAR(64) PRIMARY KEY,tenant_id VARCHAR(64),parent_place_id VARCHAR(64),archived_at TIMESTAMP WITH TIME ZONE)");
        jdbc.execute("CREATE TABLE legacy_ingest_events(id VARCHAR(64) PRIMARY KEY,tenant_id VARCHAR(64),device_id VARCHAR(64),history_only BOOLEAN DEFAULT FALSE,kind VARCHAR(16),observed_at TIMESTAMP WITH TIME ZONE)");
    }

    private record State(String connectivity,boolean online,boolean offline,boolean unknown) { }

    private State state(String device,OffsetDateTime evaluatedAt) {
        String sql="SELECT "+policy.connectivity()+" AS connectivity,"+policy.online()+" AS online,"+policy.offline()+" AS offline,"+policy.unconfirmedTimeout()+" AS unconfirmed FROM devices d "+policy.joins()+" WHERE d.id=?";
        return jdbc.queryForObject(sql,(r,n)->new State(r.getString(1),r.getBoolean(2),r.getBoolean(3),r.getBoolean(4)),evaluatedAt,device);
    }

    private void device(String id,OffsetDateTime lastMessageAt) {
        jdbc.update("INSERT INTO devices(id,tenant_id,last_message_at) VALUES (?, 'tenant', ?)",id,lastMessageAt);
    }

    private void event(String id,String device,String kind,OffsetDateTime observedAt) {
        jdbc.update("INSERT INTO legacy_ingest_events(id,tenant_id,device_id,kind,observed_at) VALUES (?, 'tenant', ?, ?, ?)",id,device,kind,observedAt);
    }

    @Test void exactThresholdBoundaryIsOnlineAndOneSecondOlderWithHeartbeatIsOffline() {
        device("boundary",T.minusMinutes(4320));
        event("boundary-heartbeat","boundary","HEARTBEAT",T.minusHours(70));
        assertThat(state("boundary",T)).isEqualTo(new State("ONLINE",true,false,false));
        jdbc.update("UPDATE devices SET last_message_at=? WHERE id='boundary'",T.minusMinutes(4320).minusSeconds(1));
        assertThat(state("boundary",T)).isEqualTo(new State("OFFLINE",false,true,false));
    }

    @Test void noHeartbeatEvidenceStaysUnknownRatherThanOffline() {
        device("gateway",T.minusHours(80));
        assertThat(state("gateway",T)).isEqualTo(new State("UNKNOWN",false,false,true));
        device("recent",T.minusHours(1));
        assertThat(state("recent",T)).isEqualTo(new State("ONLINE",true,false,false));
        device("never",null);
        assertThat(state("never",T)).isEqualTo(new State("UNACTIVATED",false,false,false));
    }

    @Test void futureActivityOrHeartbeatIsNotEvidenceForOnlineOrOffline() {
        device("future-last",T.plusMinutes(1));
        event("future-last-heartbeat","future-last","HEARTBEAT",T.minusHours(73));
        assertThat(state("future-last",T)).isEqualTo(new State("UNKNOWN",false,false,true));
        device("future-heartbeat",T.minusHours(73));
        event("future-heartbeat-event","future-heartbeat","HEARTBEAT",T.plusMinutes(1));
        assertThat(state("future-heartbeat",T)).isEqualTo(new State("UNKNOWN",false,false,true));
        device("recent-with-future-heartbeat",T.minusMinutes(5));
        event("recent-future-heartbeat","recent-with-future-heartbeat","HEARTBEAT",T.plusMinutes(1));
        assertThat(state("recent-with-future-heartbeat",T)).isEqualTo(new State("ONLINE",true,false,false));
    }

    @Test void heartbeatDoesNotSupplyOrAdvanceTheLastMessageTime() {
        device("never",null);
        event("heartbeat-only","never","HEARTBEAT",T);
        assertThat(state("never",T)).isEqualTo(new State("UNACTIVATED",false,false,false));
        device("expired",T.minusMinutes(4320).minusSeconds(1));
        event("recent-beat","expired","HEARTBEAT",T);
        assertThat(state("expired",T)).isEqualTo(new State("OFFLINE",false,true,false));
    }

    @Test void fireAfterSeventyHoursRestartsTheIntervalFromThatReport() {
        OffsetDateTime fire=T.minusHours(2);
        device("retimed",fire);
        event("retimed-heartbeat","retimed","HEARTBEAT",T.minusHours(72));
        event("retimed-fire","retimed","ALARM",fire);
        assertThat(state("retimed",T)).isEqualTo(new State("ONLINE",true,false,false));
        assertThat(state("retimed",T.plusHours(71))).isEqualTo(new State("OFFLINE",false,true,false));
    }
}
