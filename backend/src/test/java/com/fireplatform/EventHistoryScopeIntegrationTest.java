package com.fireplatform;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.alarm.AlarmLifecycle;
import com.fireplatform.alarm.AlarmQueryService;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.duty.DutyQueries;
import com.fireplatform.legacyingest.LegacyNormalizedEvent;
import com.fireplatform.legacyingest.facts.LegacyFactApplier;
import com.fireplatform.product.JsonPointerParser;
import com.fireplatform.shared.ScopeFilter;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.support.TransactionTemplate;

/** Occurrence-segment authorization, late facts, address revisions and special-position visibility. */
@SpringBootTest(properties={"app.roles=all","app.generic-ingest-enabled=true","app.storage=h2-dev","app.task-poll-ms=60000","spring.datasource.url=jdbc:h2:mem:event-history-scope;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class EventHistoryScopeIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry registry) { IngestionIntegrationTest.environment(registry); }
    @Autowired MockMvc mvc; @Autowired ObjectMapper json; @Autowired JdbcTemplate jdbc; @Autowired Bootstrap bootstrap; @Autowired JsonPointerParser parser;
    @Autowired AlarmLifecycle lifecycle; @Autowired AlarmQueryService alarms; @Autowired DutyQueries faults; @Autowired LegacyFactApplier legacy;
    @Autowired com.fireplatform.alarm.AlarmChangeChannelHead heads;
    IngestionIntegrationTest fixture; TransactionTemplate tx;

    @BeforeEach void reset() throws Exception {
        fixture = new IngestionIntegrationTest();
        fixture.mvc=mvc; fixture.json=json; fixture.jdbc=jdbc; fixture.bootstrap=bootstrap; fixture.parser=parser;
        fixture.reset();
        jdbc.update("DELETE FROM alarm_change_outbox");
        jdbc.update("DELETE FROM alarm_change_heads");
        tx=new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
        jdbc.update("INSERT INTO places(id,tenant_id,name,parent_place_id,revision) VALUES ('place-west','tenant-a','West',?,0),('place-east','tenant-a','East',?,0)", fixture.placeId, fixture.placeId);
        jdbc.update("INSERT INTO installation_points(id,tenant_id,place_id,address,locked,revision,created_at) VALUES ('ip-west','tenant-a','place-west','西点旧地址',FALSE,1,?),('ip-east','tenant-a','place-east','东点地址',FALSE,0,?)",
            OffsetDateTime.parse("2025-12-01T00:00:00Z"), OffsetDateTime.parse("2025-12-01T00:00:00Z"));
        jdbc.update("INSERT INTO installation_point_revisions(point_id,revision,address_before,address_after,actor_id,occurred_at) VALUES ('ip-west',2,'西点旧地址','西点新地址','bootstrap-admin',?)", OffsetDateTime.parse("2026-01-20T00:00:00Z"));
        jdbc.update("UPDATE installation_points SET address='西点新地址',revision=2 WHERE id='ip-west'");
        jdbc.update("INSERT INTO devices(id,tenant_id,name,device_eui,model,address,physical_state,is_simulated,assignment_kind,place_id) VALUES ('dev-history','tenant-a','Moved smoke','history-eui','legacy-model','东点当前地址','NORMAL',FALSE,'POINT','place-east'),('dev-special','tenant-a','Stock smoke','special-eui','legacy-model','','NORMAL',FALSE,'MAINTENANCE',NULL)");
        jdbc.update("INSERT INTO device_assignments(id,tenant_id,device_id,kind,point_id,place_id,address,started_at,ended_at,current_slot,action,operation_id) VALUES ('asg-west','tenant-a','dev-history','POINT','ip-west','place-west','西点旧地址',?,?,NULL,'MOVE','op-west')",
            OffsetDateTime.parse("2026-01-01T00:00:00Z"), OffsetDateTime.parse("2026-02-01T00:00:00Z"));
        jdbc.update("INSERT INTO device_assignments(id,tenant_id,device_id,kind,point_id,place_id,address,started_at,ended_at,current_slot,action,operation_id) VALUES ('asg-east','tenant-a','dev-history','POINT','ip-east','place-east','东点地址',?,NULL,1,'MOVE','op-east')", OffsetDateTime.parse("2026-02-01T00:00:00Z"));
        jdbc.update("INSERT INTO device_assignments(id,tenant_id,device_id,kind,point_id,place_id,address,started_at,ended_at,current_slot,action,operation_id) VALUES ('asg-maint','tenant-a','dev-special','MAINTENANCE',NULL,NULL,NULL,?,NULL,1,'MAINTENANCE','op-maint')", OffsetDateTime.parse("2026-03-01T00:00:00Z"));
        for (String user : List.of("hist-west","hist-east","hist-all","hist-maint")) {
            jdbc.update("INSERT INTO app_users(id,username,display_name,user_type,tenant_id,password_hash,must_change_password,enabled) VALUES (?,?,?,'PLATFORM',NULL,'unused',FALSE,TRUE)", user, user, user);
        }
        jdbc.update("INSERT INTO user_device_scopes(user_id,tenant_id,mode,revision) VALUES ('hist-west','tenant-a','PLACE_SUBTREE',1),('hist-east','tenant-a','PLACE_SUBTREE',1),('hist-all','tenant-a','ALL_TENANT',1),('hist-maint','tenant-a','ALL_TENANT',1)");
        jdbc.update("INSERT INTO user_device_scope_places(user_id,tenant_id,place_id) VALUES ('hist-west','tenant-a','place-west'),('hist-east','tenant-a','place-east')");
        jdbc.update("INSERT INTO user_permissions(user_id,permission) VALUES ('hist-maint','installation:maintenance'),('hist-maint','installation:archive')");
    }

    @Test void correctedAddressSharesReviewButMovingAcrossMonthStartsAnIndependentGroup() {
        var correction=OffsetDateTime.parse("2026-01-20T00:00:00Z");
        var move=OffsetDateTime.parse("2026-02-01T00:00:00Z");
        for(var at:List.of(correction.minusSeconds(1),correction,move.minusSeconds(1),move)) {
            tx.execute(status->lifecycle.fire("tenant-a","dev-history","Smoke","current",at,at.plusSeconds(2)));
        }
        assertThat(jdbc.queryForList("SELECT group_count FROM alarms WHERE device_id='dev-history' AND group_head ORDER BY occurred_at",Long.class)).containsExactly(2L,1L,1L);
        var west=alarms.alarms("hist-west","tenant-a",1,20,ScopeFilter.Selection.all(),null,true);
        var east=alarms.alarms("hist-east","tenant-a",1,20,ScopeFilter.Selection.all(),null,true);
        jdbc.update("INSERT INTO alarm_change_heads(tenant_id,stream_id,last_sequence) VALUES('tenant-a',?,4)",java.util.UUID.randomUUID().toString());
        var changes=jdbc.queryForList("SELECT id FROM alarm_change_outbox WHERE tenant_id='tenant-a' ORDER BY recorded_at,id",String.class);
        for(int i=0;i<changes.size();i++)jdbc.update("UPDATE alarm_change_outbox SET publication_sequence=? WHERE id=?",i+1,changes.get(i));
        assertThat(heads.read("hist-west","tenant-a",true).sequence()).isEqualTo(3);
        assertThat(heads.read("hist-east","tenant-a",true).sequence()).isOne();
        assertThat(west.items()).extracting(AlarmQueryService.AlarmRow::address).containsExactly("西点新地址","西点新地址");
        assertThat(east.items()).singleElement().satisfies(row->{
            assertThat(row.address()).isEqualTo("东点地址");
            assertThat(row.reminderDue()).isTrue();
            assertThat(west.items()).extracting(AlarmQueryService.AlarmRow::groupId).doesNotContain(row.groupId());
        });
    }

    @Test void lateAlarmAndFaultUseOccurrenceSegmentAndOriginalPlaceAuthorization() {
        var oldAt=OffsetDateTime.parse("2026-01-15T00:00:00Z");
        var correctedAt=OffsetDateTime.parse("2026-01-25T00:00:00Z");
        var eastAt=OffsetDateTime.parse("2026-02-15T00:00:00Z");
        String oldAlarm=tx.execute(status->lifecycle.fire("tenant-a","dev-history","Moved smoke","东点当前地址",oldAt));
        String correctedAlarm=tx.execute(status->lifecycle.fire("tenant-a","dev-history","Moved smoke","东点当前地址",correctedAt));
        String eastAlarm=tx.execute(status->lifecycle.fire("tenant-a","dev-history","Moved smoke","东点当前地址",eastAt));
        assertThat(jdbc.queryForMap("SELECT location_kind,point_id,place_id,address FROM alarms WHERE id=?", oldAlarm))
            .containsEntry("location_kind","POINT").containsEntry("point_id","ip-west").containsEntry("place_id","place-west").containsEntry("address","西点旧地址");
        assertThat(jdbc.queryForMap("SELECT place_id,address FROM alarms WHERE id=?", correctedAlarm)).containsEntry("place_id","place-west").containsEntry("address","西点新地址");
        assertThat(jdbc.queryForMap("SELECT place_id,address FROM alarms WHERE id=?", eastAlarm)).containsEntry("place_id","place-east").containsEntry("address","东点地址");

        var westAlarms=alarms.alarms("hist-west","tenant-a",1,20,ScopeFilter.Selection.all(),null,true);
        assertThat(westAlarms.items()).extracting(AlarmQueryService.AlarmRow::id).containsExactlyInAnyOrder(oldAlarm,correctedAlarm);
        assertThat(westAlarms.items()).extracting(AlarmQueryService.AlarmRow::address).containsExactlyInAnyOrder("西点旧地址","西点新地址");
        var eastAlarms=alarms.alarms("hist-east","tenant-a",1,20,ScopeFilter.Selection.all(),null,true);
        assertThat(eastAlarms.items()).extracting(AlarmQueryService.AlarmRow::id).containsExactly(eastAlarm);

        var selected=alarms.alarms("hist-all","tenant-a",1,20,new ScopeFilter.Selection(List.of(),List.of("place-west")),null,false);
        assertThat(selected.items()).extracting(AlarmQueryService.AlarmRow::id).containsExactlyInAnyOrder(oldAlarm,correctedAlarm);

        fault("dev-history",oldAt,"hist-fault-old");
        fault("dev-history",correctedAt,"hist-fault-corrected");
        fault("dev-history",eastAt,"hist-fault-east");
        var westFaults=faults.faults("hist-west","tenant-a",ScopeFilter.Selection.all(),null,null,null,null,1,20,true);
        assertThat(westFaults.items()).extracting(DutyQueries.FaultEvent::deviceAddress).containsExactlyInAnyOrder("西点旧地址","西点新地址");
        assertThat(westFaults.items()).extracting(DutyQueries.FaultEvent::placeId).containsOnly("place-west");
        var eastFaults=faults.faults("hist-east","tenant-a",ScopeFilter.Selection.all(),null,null,null,null,1,20,true);
        assertThat(eastFaults.items()).extracting(DutyQueries.FaultEvent::deviceAddress).containsExactly("东点地址");
        var westPoint=ScopeFilter.Selection.all().atPoint("ip-west");
        assertThat(alarms.alarms("hist-all","tenant-a",1,20,westPoint).items()).extracting(AlarmQueryService.AlarmRow::id).containsExactlyInAnyOrder(oldAlarm,correctedAlarm);
        assertThat(faults.faults("hist-all","tenant-a",westPoint,null,null,null,null,1,20).items()).extracting(DutyQueries.FaultEvent::deviceAddress).containsExactlyInAnyOrder("西点旧地址","西点新地址");
        assertThat(alarms.alarms("hist-east","tenant-a",1,20,westPoint).total()).isZero();
    }

    @Test void specialStockEventsAreHiddenFromCustomersAndUnpermittedManagement() {
        var specialAt=OffsetDateTime.parse("2026-03-02T00:00:00Z");
        String specialAlarm=tx.execute(status->lifecycle.fire("tenant-a","dev-special","Stock smoke","",specialAt));
        String specialFault=fault("dev-special",specialAt,"hist-fault-special");
        assertThat(jdbc.queryForMap("SELECT location_kind,point_id,place_id,address FROM alarms WHERE id=?", specialAlarm))
            .containsEntry("location_kind","MAINTENANCE").containsEntry("point_id",null).containsEntry("place_id",null).containsEntry("address","");

        assertThat(alarms.alarms("hist-all","tenant-a",1,20,ScopeFilter.Selection.all(),null,true).items())
            .extracting(AlarmQueryService.AlarmRow::id).doesNotContain(specialAlarm);
        assertThat(alarms.alarms("hist-all","tenant-a",1,20,ScopeFilter.Selection.all(),null,false).items())
            .extracting(AlarmQueryService.AlarmRow::id).doesNotContain(specialAlarm);
        assertThat(alarms.alarms("hist-maint","tenant-a",1,20,ScopeFilter.Selection.all(),null,false).items())
            .extracting(AlarmQueryService.AlarmRow::id).contains(specialAlarm);
        assertThat(faults.faults("hist-all","tenant-a",ScopeFilter.Selection.all(),null,null,null,null,1,20,true).items())
            .extracting(DutyQueries.FaultEvent::id).doesNotContain(specialFault);
        assertThat(faults.faults("hist-all","tenant-a",ScopeFilter.Selection.all(),null,null,null,null,1,20,false).items())
            .extracting(DutyQueries.FaultEvent::id).doesNotContain(specialFault);
        assertThat(faults.faults("hist-maint","tenant-a",ScopeFilter.Selection.all(),null,null,null,null,1,20,false).items())
            .extracting(DutyQueries.FaultEvent::id).contains(specialFault);
    }

    private String fault(String device, OffsetDateTime observedAt, String messageId) {
        jdbc.update("INSERT INTO legacy_ingest_messages(id,tenant_id,ingress,vendor_platform,external_key,vendor_device_id,device_id,payload_raw,payload_sha256,payload_bytes,received_at,observed_at,state,duplicate_count) VALUES (?, 'tenant-a','HTTP_NOTIFY','aep_turbo',?,'vendor',?,'{}',?,2,?,?,'NORMALIZED',0)",
            messageId, messageId, device, "0".repeat(64), observedAt, observedAt);
        legacy.apply(messageId, new LegacyNormalizedEvent("tenant-a", device, "vendor", "aep_turbo", "FAULT", observedAt, null, false,
            List.of(new LegacyNormalizedEvent.LegacyEvent("FAULT", "thing.event.fault", "{\"code\":\"E001\"}", observedAt))));
        return jdbc.queryForObject("SELECT id FROM legacy_ingest_events WHERE message_id=?", String.class, messageId);
    }

    @Test void fixtureWithoutAssignmentKeepsLegacyBehaviorInsteadOfGuessingSegment() {
        var at=OffsetDateTime.parse("2026-01-15T00:00:00Z");
        String alarm=tx.execute(status->lifecycle.fire("tenant-a","device-a","Fixture","夹具地址",at));
        assertThat(jdbc.queryForMap("SELECT location_kind,assignment_id,point_id,place_id,address FROM alarms WHERE id=?", alarm))
            .containsEntry("location_kind",null).containsEntry("assignment_id",null).containsEntry("point_id",null).containsEntry("place_id",null).containsEntry("address","夹具地址");
        assertThat(alarms.alarms("hist-maint","tenant-a",1,20,ScopeFilter.Selection.all(),null,false).items())
            .extracting(AlarmQueryService.AlarmRow::id).contains(alarm);
    }
}
