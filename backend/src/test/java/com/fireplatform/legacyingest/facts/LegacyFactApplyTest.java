package com.fireplatform.legacyingest.facts;

import static org.assertj.core.api.Assertions.assertThat;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.legacyingest.LegacyNormalizedEvent;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

class LegacyFactApplyTest {
    final JdbcTemplate jdbc = LegacyFactSchema.migrate("legacy-facts");
    final LegacyFactApplier applier = new LegacyFactApplier(jdbc, new ObjectMapper(), org.mockito.Mockito.mock(com.fireplatform.identity.CoordinationFence.class), new LegacyAlarmLifecycleFixture(jdbc), org.mockito.Mockito.mock(com.fireplatform.configuration.AlarmBaseConfigurationEventConsumer.class), org.mockito.Mockito.mock(com.fireplatform.integration.BusinessFactPublisher.class));
    final OffsetDateTime at = OffsetDateTime.parse("2026-10-30T14:44:16Z");
    int sequence;

    @BeforeEach void schema() {
        LegacyFactSchema.seed(jdbc);
    }

    void apply(BigDecimal battery, String kind, String params) {
        OffsetDateTime eventAt = at.plusSeconds(sequence++);
        String message = UUID.randomUUID().toString();
        jdbc.update("INSERT INTO legacy_ingest_messages(id,tenant_id,ingress,vendor_platform,external_key,vendor_device_id,device_id,payload_raw,payload_sha256,payload_bytes,received_at,observed_at,state,duplicate_count) VALUES (?,'tenant','HTTP_NOTIFY','aep_turbo',?,'vendor','device','{}',?,2,?,?,'NORMALIZED',0)", message, UUID.randomUUID().toString(), "0".repeat(64), eventAt, eventAt);
        applier.apply(message, new LegacyNormalizedEvent("tenant", "device", "vendor", "aep_turbo", kind, eventAt, battery, false, List.of(new LegacyNormalizedEvent.LegacyEvent(kind, "method", params, eventAt))));
    }
    @Test void pendingFutureAndReplayCannotInventActivityOrChangeBattery() {
        apply(new BigDecimal("73"),"HEARTBEAT","{}");
        for(int i=0;i<3;i++) {
            var message=UUID.randomUUID().toString();
            var observed=i==0?at.plusMinutes(2):i==1?at.plusDays(1):at;
            jdbc.update("INSERT INTO legacy_ingest_messages(id,tenant_id,ingress,vendor_platform,external_key,vendor_device_id,device_id,payload_raw,payload_sha256,payload_bytes,received_at,state) VALUES (?,'tenant','HTTP_NOTIFY','aep_turbo',?,'vendor','device','{}',?,2,?,'NORMALIZED')",message,message,"0".repeat(64),at.plusMinutes(5));
            applier.apply(message,new LegacyNormalizedEvent("tenant","device","vendor","aep_turbo","HEARTBEAT",observed,BigDecimal.ZERO,i==0,List.of(new LegacyNormalizedEvent.LegacyEvent("HEARTBEAT","method","{}",observed))));
        }
        assertThat(jdbc.queryForObject("SELECT last_message_at FROM devices",OffsetDateTime.class)).isEqualTo(at);
        assertThat(jdbc.queryForObject("SELECT battery_percent FROM devices",BigDecimal.class)).isEqualByComparingTo("73");
    }

    @Test void anUndatedRecoveryInABatchCannotBorrowTheFireTime() {
        var received=at.plusSeconds(30);
        jdbc.update("INSERT INTO legacy_ingest_messages(id,tenant_id,ingress,vendor_platform,external_key,vendor_device_id,device_id,payload_raw,payload_sha256,payload_bytes,received_at,state) VALUES ('batch','tenant','HTTP_NOTIFY','aep_turbo','batch','vendor','device','{}',?,2,?,'NORMALIZED')","0".repeat(64),received);
        applier.apply("batch",new LegacyNormalizedEvent("tenant","device","vendor","aep_turbo","ALARM",at,null,false,List.of(
            new LegacyNormalizedEvent.LegacyEvent("ALARM","thing.event.fire","{}",at),
            new LegacyNormalizedEvent.LegacyEvent("RECOVERY","recovery","{}",null))));
        assertThat(jdbc.queryForObject("SELECT physical_state FROM alarms",String.class)).isEqualTo("FIRE");
        assertThat(jdbc.queryForObject("SELECT received_at FROM alarms",OffsetDateTime.class)).isEqualTo(received);
        assertThat(jdbc.queryForObject("SELECT observed_at FROM legacy_ingest_events WHERE method='RECOVERY_UNVERIFIED'",OffsetDateTime.class)).isNull();
    }

    @Test void historicalHeartbeatCannotTurnAnUntimedGatewayIntoAnOfflineDevice() {
        jdbc.update("UPDATE devices SET last_message_at=? WHERE id='device'",at.minusDays(4));
        jdbc.update("INSERT INTO legacy_ingest_messages(id,tenant_id,ingress,vendor_platform,external_key,vendor_device_id,device_id,payload_raw,payload_sha256,payload_bytes,received_at,state) VALUES ('old','tenant','HTTP_NOTIFY','aep_turbo','old','vendor','device','{}',?,2,?,'NORMALIZED')","0".repeat(64),at);
        applier.acceptHistory("old",new LegacyNormalizedEvent("tenant","device","vendor","aep_turbo","HEARTBEAT",at,null,false,
            List.of(new LegacyNormalizedEvent.LegacyEvent("HEARTBEAT","heartbeat","{}",at))));
        assertThat(jdbc.queryForObject("SELECT last_message_at FROM devices",OffsetDateTime.class)).isEqualTo(at.minusDays(4));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_events WHERE kind='HEARTBEAT' AND NOT history_only",Integer.class)).isZero();
    }

    @Test void repeatedFireKeepsEachDistinctReportButNeverCountsTheSameApplicationTwice() {
        apply(null,"ALARM","{\"eventType\":\"FIRE\"}");
        apply(null,"ALARM","{\"eventType\":\"FIRE\"}");
        var id=jdbc.queryForObject("SELECT id FROM legacy_ingest_messages ORDER BY received_at DESC LIMIT 1",String.class);
        var next=at.plusSeconds(1);
        applier.apply(id,new LegacyNormalizedEvent("tenant","device","vendor","aep_turbo","ALARM",next,null,false,List.of(new LegacyNormalizedEvent.LegacyEvent("ALARM","method","{\"eventType\":\"FIRE\"}",next))));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_events WHERE kind='ALARM'",Integer.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarms",Long.class)).isEqualTo(2L);
    }

    @Test void laterParameterActivitySupersedesOfflineAsCurrentEvidenceButPreservesHistoryAndFire() {
        OffsetDateTime oldOffline = at.minusHours(2);
        jdbc.update("INSERT INTO legacy_ingest_events(id,tenant_id,message_id,device_id,kind,method,params_json,observed_at,created_at) VALUES ('historical-offline','tenant',NULL,'device','OFFLINE','offline.scan','{}',?,?)",oldOffline,oldOffline);
        jdbc.update("UPDATE devices SET physical_state='FIRE',last_message_at=? WHERE id='device'",oldOffline.minusMinutes(1));
        apply(null,"PARAM","{\"temperature\":21}");
        assertThat(jdbc.queryForObject("SELECT last_message_at FROM devices WHERE id='device'",OffsetDateTime.class)).isAfter(oldOffline);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_events WHERE id='historical-offline'",Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT observed_at>(SELECT observed_at FROM legacy_ingest_events WHERE id='historical-offline') FROM legacy_ingest_events WHERE kind='PARAM'",Boolean.class)).isTrue();
        assertThat(jdbc.queryForObject("SELECT physical_state FROM devices WHERE id='device'",String.class)).isEqualTo("FIRE");
    }


    @Test void dailyReadKeepsLatestActualHeartbeatAcrossMidnightAndLateArrival() {
        var midnight=OffsetDateTime.parse("2026-10-31T00:00:00+08:00");
        for(var time:List.of(midnight.minusMinutes(1),midnight.plusMinutes(5),midnight,midnight.plusMinutes(8))) {
            String id=UUID.randomUUID().toString();
            jdbc.update("INSERT INTO legacy_ingest_messages(id,tenant_id,ingress,vendor_platform,external_key,device_id,payload_raw,payload_sha256,payload_bytes,received_at,state) VALUES (?,'tenant','HTTP_NOTIFY','aep_turbo',?,'device','{}',?,2,?,'NORMALIZED')",id,id,"1".repeat(64),midnight.plusDays(1));
            applier.apply(id,new LegacyNormalizedEvent("tenant","device","vendor","aep_turbo","HEARTBEAT",time,null,false,List.of(new LegacyNormalizedEvent.LegacyEvent("HEARTBEAT","heartbeat","{}",time))));
        }
        var times=jdbc.queryForList("SELECT observed_at FROM "+com.fireplatform.device.DeviceEventProjection.SQL+" e ORDER BY observed_at",OffsetDateTime.class);
        assertThat(times.stream().map(OffsetDateTime::toInstant)).containsExactly(midnight.minusMinutes(1).toInstant(),midnight.plusMinutes(8).toInstant());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_messages WHERE applied_at IS NOT NULL",Integer.class)).isEqualTo(4);
    }

    @Test void preservesZeroAndNullBatteryAndHeartbeatDoesNotClearFire() {
        apply(BigDecimal.ZERO, "HEARTBEAT", "{}");
        assertThat(jdbc.queryForObject("SELECT battery_percent FROM devices WHERE id='device'", BigDecimal.class)).isEqualByComparingTo(BigDecimal.ZERO);
        apply(null, "ALARM", "{\"eventType\":\"FIRE\"}"); apply(null, "HEARTBEAT", "{}");
        assertThat(jdbc.queryForObject("SELECT physical_state FROM devices WHERE id='device'", String.class)).isEqualTo("FIRE");
        assertThat(jdbc.queryForObject("SELECT battery_percent FROM devices WHERE id='device'", BigDecimal.class)).isEqualByComparingTo(BigDecimal.ZERO);
    }

    @Test void recoveryKeepsEachReportAndAllowsAnotherFire() {
        apply(null, "ALARM", "{\"eventType\":\"FIRE\"}"); apply(null, "ALARM", "{\"eventType\":\"FIRE\"}");
        assertThat(jdbc.queryForObject("SELECT COUNT(DISTINCT occurred_at) FROM alarms", Integer.class)).isEqualTo(2);
        apply(null, "RECOVERY", "{}");
        assertThat(jdbc.queryForObject("SELECT physical_state FROM devices WHERE id='device'", String.class)).isEqualTo("NORMAL");
        apply(null, "ALARM", "{\"eventType\":\"FIRE\"}");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarms", Integer.class)).isEqualTo(3);
    }
}
