package com.fireplatform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.alarm.AlarmLifecycle;
import com.fireplatform.alarmgroup.AlarmSessionNotificationGate;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.configuration.AlarmBaseConfigurationQueries;
import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.configuration.RuntimeConfig;
import com.fireplatform.notification.AlarmReminderScheduler;
import com.fireplatform.notification.ContactPhoneStorage;
import com.fireplatform.notification.NotificationChannelPolicyService;
import com.fireplatform.notification.NotificationProviderAttemptService;
import com.fireplatform.notification.NotificationProviderService;
import com.fireplatform.notification.NotificationResourceService;
import com.fireplatform.notification.RealNotificationService;
import com.fireplatform.notification.SuppressionCommands;
import com.fireplatform.notification.officialaccount.WechatOfficialAccountChannel;
import com.fireplatform.product.JsonPointerParser;
import com.fireplatform.transport.AliyunNotificationClient;
import com.fireplatform.transport.NotificationSpool;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpMethod;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(properties={
    "app.roles=all",
    "app.generic-ingest-enabled=true",
    "app.storage=h2-dev",
    "app.notification-contact-key=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
    "spring.datasource.url=jdbc:h2:mem:specialpositionnotification;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1;LOCK_TIMEOUT=10000"
})
@AutoConfigureMockMvc
@ActiveProfiles("test")
class SpecialPositionNotificationIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry registry) {
        IngestionIntegrationTest.environment(registry);
    }

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired Bootstrap bootstrap;
    @Autowired JsonPointerParser parser;
    @Autowired ContactPhoneStorage phones;
    @Autowired NotificationResourceService resources;
    @Autowired NotificationProviderAttemptService providerAttempts;
    @Autowired AlarmBaseConfigurationQueries baseConfiguration;
    @Autowired NotificationChannelPolicyService channelPolicies;
    @Autowired DatabaseTime time;
    @Autowired AlarmSessionNotificationGate gate;
    @Autowired AlarmLifecycle lifecycle;

    IngestionIntegrationTest fixture;
    TransactionTemplate transactions;

    @BeforeEach void reset() throws Exception {
        clearAssignments();
        clearNotifications();
        fixture=new IngestionIntegrationTest();
        fixture.mvc=mvc;
        fixture.json=json;
        fixture.jdbc=jdbc;
        fixture.bootstrap=bootstrap;
        fixture.parser=parser;
        fixture.reset();
        transactions=new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
    }

    void clearAssignments() {
        jdbc.update("DELETE FROM device_assignments");
        jdbc.update("DELETE FROM installation_point_revisions");
        jdbc.update("DELETE FROM installation_points");
    }

    void clearNotifications() {
        for(String table:List.of("notification_provider_attempts","notification_resource_ledger","notification_resource_orders",
            "notification_resource_accounts","real_notification_completions","notification_channel_policies","notification_rule_receivers",
            "notification_rules","notification_contacts","notification_templates"))
            jdbc.update("DELETE FROM "+table);
        jdbc.update("UPDATE notification_contact_key_guard SET fingerprint=NULL WHERE id=1");
    }

    void notificationFixtures(boolean wechat,boolean multiLevel) {
        var first=phones.protect("tenant-a",phones.normalize("13800001234"));
        insertContact("contact-1","Duty contact one",first);
        jdbc.update("INSERT INTO notification_rules(id,tenant_id,name,enabled,event_scope,escalation_interval_seconds,sms_escalation_interval_seconds,voice_escalation_interval_seconds,created_at) VALUES ('rule-special','tenant-a','Unit real rule',TRUE,'FIRE',NULL,0,0,?)",time.now());
        jdbc.update("INSERT INTO notification_rule_receivers(tenant_id,rule_id,contact_id,level,channel) VALUES ('tenant-a','rule-special','contact-1',1,'SMS'),('tenant-a','rule-special','contact-1',1,'VOICE')");
        if(wechat) jdbc.update("INSERT INTO notification_rule_receivers(tenant_id,rule_id,contact_id,level,channel) VALUES ('tenant-a','rule-special','contact-1',1,'WECHAT')");
        if(multiLevel) {
            var second=phones.protect("tenant-a",phones.normalize("13800001235"));
            insertContact("contact-2","Duty contact two",second);
            jdbc.update("INSERT INTO notification_rule_receivers(tenant_id,rule_id,contact_id,level,channel) VALUES ('tenant-a','rule-special','contact-2',2,'SMS'),('tenant-a','rule-special','contact-2',2,'VOICE')");
            if(wechat) jdbc.update("INSERT INTO notification_rule_receivers(tenant_id,rule_id,contact_id,level,channel) VALUES ('tenant-a','rule-special','contact-2',2,'WECHAT')");
        }
    }

    void insertContact(String id,String name,ContactPhoneStorage.Phone protectedPhone) {
        jdbc.update("INSERT INTO notification_contacts(id,tenant_id,name,contact_type,phone_cipher,phone_nonce,phone_masked,phone_mac,enabled,revision,created_at) VALUES (?,?,?,?,?,?,?,?,TRUE,0,?)",
            id,"tenant-a",name,"FIRE_RESPONSIBLE",protectedPhone.cipher(),protectedPhone.nonce(),protectedPhone.masked(),protectedPhone.mac(),time.now());
    }

    void channelPolicy(String id,String scopeType,String scopeKey,String placeId,boolean sms,boolean voice,boolean wechat) {
        jdbc.update("INSERT INTO notification_channel_policies(id,tenant_id,scope_type,scope_key,place_id,sms_enabled,voice_enabled,wechat_enabled,revision,changed_at) VALUES (?,'tenant-a',?,?,?,?,?,?,1,?)",
            id,scopeType,scopeKey,placeId,sms,voice,wechat,time.now());
    }

    void account(String id,String ownerType,String ownerId,String ownerName,long sms,long voice) {
        jdbc.update("INSERT INTO notification_resource_accounts(id,tenant_id,owner_type,owner_id,owner_name,sms_total,sms_used,voice_total,voice_used,enabled,revision,updated_at) VALUES (?,'tenant-a',?,?,?,?,0,?,0,TRUE,1,?)",
            id,ownerType,ownerId,ownerName,sms,voice,time.now());
    }

    void device(String id,String placeId,String address,String assignmentKind) {
        jdbc.update("INSERT INTO devices(id,tenant_id,name,device_eui,model,address,place_id,physical_state,is_simulated,integration_state,assignment_kind) VALUES (?,'tenant-a',?,?,'legacy-model',?,?,'NORMAL',FALSE,'LEGACY_UNVERIFIED',?)",
            id,"Device "+id,"eui-"+id,address,placeId,assignmentKind);
    }

    String installationPoint(String placeId,String address) {
        String id=UUID.randomUUID().toString();
        jdbc.update("INSERT INTO installation_points(id,tenant_id,place_id,address,created_at) VALUES (?,?,?,?,?)",id,"tenant-a",placeId,address,time.now().minusHours(2));
        return id;
    }

    void activeAssignment(String id,String deviceId,String kind,String pointId,String placeId,String address,OffsetDateTime startedAt) {
        jdbc.update("INSERT INTO device_assignments(id,tenant_id,device_id,kind,point_id,place_id,address,started_at,action,operation_id) VALUES (?,'tenant-a',?,?,?,?,?,?,'TEST',?)",
            id,deviceId,kind,pointId,placeId,address,startedAt,id);
    }

    void endedAssignment(String id,String deviceId,String kind,String pointId,String placeId,String address,OffsetDateTime startedAt,OffsetDateTime endedAt) {
        if(startedAt==null)
            jdbc.update("INSERT INTO device_assignments(id,tenant_id,device_id,kind,point_id,place_id,address,started_at,ended_at,current_slot,action,operation_id) VALUES (?,'tenant-a',?,?,?,?,?,NULL,?,NULL,'TEST',?)",
                id,deviceId,kind,pointId,placeId,address,endedAt,id);
        else
            jdbc.update("INSERT INTO device_assignments(id,tenant_id,device_id,kind,point_id,place_id,address,started_at,ended_at,current_slot,action,operation_id) VALUES (?,'tenant-a',?,?,?,?,?,?,?,NULL,'TEST',?)",
                id,deviceId,kind,pointId,placeId,address,startedAt,endedAt,id);
    }

    String fire(String id,String deviceId,OffsetDateTime occurredAt,boolean sourceTimeKnown,String address) {
        jdbc.update("INSERT INTO alarms(id,tenant_id,device_id,device_name,address,event_type,occurred_at,physical_state,response_state,is_simulated,source_time_known,platform_recorded_at) VALUES (?,'tenant-a',?,'Fixture device',?,'FIRE',?,'FIRE','UNHANDLED',FALSE,?,?)",
            id,deviceId,address,occurredAt,sourceTimeKnown,occurredAt);
        return id;
    }

    AliyunNotificationClient successClient() {
        var client=mock(AliyunNotificationClient.class);
        when(client.enabled()).thenReturn(true);
        when(client.voiceReady()).thenReturn(true);
        when(client.accountFingerprint()).thenReturn("account-test");
        when(client.sendSms(anyString(),anyMap(),anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED,"sms-id","OK","accepted"));
        when(client.sendVoice(anyString(),anyMap(),anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED,"voice-id","OK","accepted"));
        return client;
    }

    RealNotificationService worker(Path spool,AliyunNotificationClient client,NotificationProviderService provider,WechatOfficialAccountChannel wechat) {
        var suppressions=mock(SuppressionCommands.class);
        when(suppressions.blocked(anyString(),anyString(),anyBoolean(),anyString())).thenReturn(false);
        return new RealNotificationService(jdbc,phones,client,resources,suppressions,providerAttempts,provider,baseConfiguration,channelPolicies,time,new NotificationSpool(spool.toString()),true,gate,wechat,notificationRuntime(),new com.fireplatform.notification.NotificationRecipients(jdbc));
    }

    NotificationProviderService provider(boolean legacyActive) {
        var provider=mock(NotificationProviderService.class);
        when(provider.legacyOverrideActive()).thenReturn(legacyActive);
        return provider;
    }

    static RuntimeConfig notificationRuntime() {
        var environment=new MockEnvironment();
        environment.setActiveProfiles("test");
        environment.setProperty("app.roles","all");
        environment.setProperty("app.notification-owned-channels","tenant-a:SMS,tenant-a:VOICE,tenant-a:WECHAT");
        environment.setProperty("spring.datasource.url","jdbc:h2:mem:special-position-runtime");
        return new RuntimeConfig(environment);
    }

    List<String> deadMarkers(Path spool) throws Exception {
        try(var files=Files.walk(spool.resolve("dead"))) {
            return files.filter(Files::isRegularFile).map(path->{
                try { return Files.readString(path); } catch(Exception error) { throw new IllegalStateException(error); }
            }).toList();
        }
    }

    @Test void maintenanceAndArchiveFiresNeverLeaveSystemReserveCreditOrPretendRecovery(@TempDir Path spool) throws Exception {
        OffsetDateTime now=time.now();
        device("device-maint",null,"Maintenance address","MAINTENANCE");
        device("device-archive",null,"Archive address","ARCHIVE");
        activeAssignment("assign-maint","device-maint","MAINTENANCE",null,null,null,now.minusMinutes(2));
        activeAssignment("assign-archive","device-archive","ARCHIVE",null,null,null,now.minusMinutes(2));
        notificationFixtures(true,true);
        channelPolicy("policy-unit","UNIT","tenant-a",null,true,true,true);
        account("account-org","ORGANIZATION","tenant-a","Ingestion test tenant A",10,10);
        String maintenanceFire=fire("alarm-maintenance","device-maint",now.minusMinutes(1),true,"Maintenance address");
        String archiveFire=fire("alarm-archive","device-archive",now.minusMinutes(1).plusSeconds(1),true,"Archive address");

        var client=successClient();
        var wechat=mock(WechatOfficialAccountChannel.class);
        var markers=new NotificationSpool(spool.toString());
        markers.writeCursor(now.minusMinutes(5));
        var testModeWorker=worker(spool,client,provider(true),wechat);
        testModeWorker.poll();

        verify(client,never()).sendSms(anyString(),anyMap(),anyString());
        verify(client,never()).sendVoice(anyString(),anyMap(),anyString());
        verifyNoInteractions(wechat);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_notification_claims",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE id='account-org'",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE id='account-org'",Long.class)).isZero();
        for(String id:List.of(maintenanceFire,archiveFire)) {
            assertThat(jdbc.queryForObject("SELECT physical_state FROM alarms WHERE id=?",String.class,id)).isEqualTo("FIRE");
            assertThat(jdbc.queryForObject("SELECT response_state FROM alarms WHERE id=?",String.class,id)).isEqualTo("UNHANDLED");
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM real_notification_completions WHERE source_kind='ALARM' AND source_id=?",Long.class,id)).isEqualTo(1L);
        }

        testModeWorker.poll();
        var reminder=testModeWorker.runDueReminder("tenant-a",maintenanceFire,1,now.minusMinutes(1));
        assertThat(reminder.complete()).isTrue();
        assertThat(reminder.notApplicable()).isTrue();
        assertThat(reminder.lastAcceptedAt()).isNull();
        jdbc.update("INSERT INTO alarm_base_configurations(tenant_id,config_json,revision,updated_by,updated_at) VALUES ('tenant-a',?,1,'bootstrap-admin',?)",
            "{\"pushRules\":{\"periodHours\":24},\"unitService\":{\"receiveAlarm\":true,\"pushMessage\":true},\"subscriptions\":{\"FIRE\":{},\"FAULT\":{}}}",now);
        jdbc.update("INSERT INTO alarm_reminder_schedule(tenant_id,alarm_id,cycle_number,period_hours,cycle_started_at,next_due_at,last_accepted_at,status,revision,updated_at) VALUES ('tenant-a',?,1,24,?,?,NULL,'WAITING',1,?)",
            maintenanceFire,now.minusMinutes(1),now.minusMinutes(1),now);
        var scheduler=new AlarmReminderScheduler(jdbc,baseConfiguration,testModeWorker,time);
        transactions.executeWithoutResult(status->scheduler.processDue());
        assertThat(jdbc.queryForObject("SELECT status FROM alarm_reminder_schedule WHERE alarm_id=?",String.class,maintenanceFire)).isEqualTo("CANCELLED");

        String laterArchiveFire=fire("alarm-archive-later","device-archive",time.now(),true,"Archive address later");
        worker(spool,client,provider(false),wechat).poll();
        verify(client,never()).sendSms(anyString(),anyMap(),anyString());
        verify(client,never()).sendVoice(anyString(),anyMap(),anyString());
        verifyNoInteractions(wechat);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM real_notification_completions WHERE source_id=?",Long.class,laterArchiveFire)).isEqualTo(1L);
        var dead=deadMarkers(spool);
        assertThat(dead).isNotEmpty().anyMatch(value->value.contains("SPECIAL_POSITION_NOT_APPLICABLE"));
        assertThat(dead).noneMatch(value->value.contains("ALARM_RECOVERED"));
    }

    @Test void eventTimeAssignmentsRouteOldPointRulesAndKeepHistoricalSpecialFireSuppressed(@TempDir Path spool) throws Exception {
        OffsetDateTime base=time.now().minusSeconds(120);
        String placeA=fixture.placeId;
        String placeB="place-special-b";
        jdbc.update("INSERT INTO places(id,tenant_id,name) VALUES (?,?,?)",placeB,"tenant-a","New place B");
        String pointA=installationPoint(placeA,"Old address");
        String pointB=installationPoint(placeB,"New address");
        OffsetDateTime enteredSpecial=base.plusSeconds(20);
        OffsetDateTime leftSpecial=base.plusSeconds(40);
        endedAssignment("assign-a-old","device-a","POINT",pointA,placeA,"Old address",null,enteredSpecial);
        endedAssignment("assign-a-special","device-a","MAINTENANCE",null,null,null,enteredSpecial,leftSpecial);
        activeAssignment("assign-a-new","device-a","POINT",pointB,placeB,"New address",leftSpecial);
        jdbc.update("UPDATE devices SET place_id=?,address='New address',assignment_kind='POINT' WHERE tenant_id='tenant-a' AND id='device-a'",placeB);

        device("device-old-current-special",null,"Old address","MAINTENANCE");
        endedAssignment("assign-old-baseline","device-old-current-special","POINT",pointA,placeA,"Old address",null,enteredSpecial);
        activeAssignment("assign-old-current-special","device-old-current-special","MAINTENANCE",null,null,null,enteredSpecial);

        device("device-unknown-time",null,"Unknown time address","ARCHIVE");
        activeAssignment("assign-unknown-time","device-unknown-time","ARCHIVE",null,null,null,base);

        notificationFixtures(false,false);
        channelPolicy("policy-unit","UNIT","tenant-a",null,false,false,false);
        channelPolicy("policy-a","PLACE",placeA,placeA,true,true,true);
        channelPolicy("policy-b","PLACE",placeB,placeB,true,true,true);
        account("account-a","PLACE",placeA,"Old place account",5,5);
        account("account-b","PLACE",placeB,"New place account",5,5);

        String oldFire=fire("alarm-old-before-move","device-a",base.plusSeconds(5),true,"Old address");
        String historicalSpecial=fire("alarm-historical-special","device-a",base.plusSeconds(30),true,"Old address");
        String oldFireWhileCurrentSpecial=fire("alarm-old-before-special","device-old-current-special",base.plusSeconds(2),true,"Old address");
        String unknownTimeSpecial=fire("alarm-unknown-time","device-unknown-time",base.plusSeconds(3),false,"Unknown time address");
        var client=successClient();
        var wechat=mock(WechatOfficialAccountChannel.class);
        new NotificationSpool(spool.toString()).writeCursor(base);
        worker(spool,client,provider(false),wechat).poll();

        verify(client,times(2)).sendSms(anyString(),anyMap(),anyString());
        verify(client,times(2)).sendVoice(anyString(),anyMap(),anyString());
        verifyNoInteractions(wechat);
        assertThat(jdbc.queryForList("SELECT DISTINCT source_id FROM notification_provider_attempts ORDER BY source_id",String.class))
            .containsExactlyInAnyOrder(oldFire,oldFireWhileCurrentSpecial);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE id='account-a'",Long.class)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE id='account-a'",Long.class)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE id='account-b'",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE id='account-b'",Long.class)).isZero();
        for(String id:List.of(historicalSpecial,unknownTimeSpecial)) {
            assertThat(jdbc.queryForObject("SELECT physical_state FROM alarms WHERE id=?",String.class,id)).isEqualTo("FIRE");
            assertThat(jdbc.queryForObject("SELECT response_state FROM alarms WHERE id=?",String.class,id)).isEqualTo("UNHANDLED");
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=?",Long.class,id)).isZero();
        }
        var dead=deadMarkers(spool);
        assertThat(dead).anyMatch(value->value.contains("SPECIAL_POSITION_NOT_APPLICABLE"));
        assertThat(dead).noneMatch(value->value.contains("ALARM_RECOVERED"));
    }

    @Test void mergedSessionSkipsSpecialMemberAndNotifiesNewOrdinaryFireAfterReturn(@TempDir Path spool) throws Exception {
        OffsetDateTime base=time.now().minusSeconds(30);
        String placeB="place-merge-b";
        jdbc.update("INSERT INTO places(id,tenant_id,name) VALUES (?,?,?)",placeB,"tenant-a","Merge place B");
        String pointB=installationPoint(placeB,"Merged new address");
        endedAssignment("assign-merge-special","device-a","MAINTENANCE",null,null,null,base.minusSeconds(60),base.plusSeconds(10));
        activeAssignment("assign-merge-point","device-a","POINT",pointB,placeB,"Merged new address",base.plusSeconds(10));
        jdbc.update("UPDATE devices SET place_id=?,address='Merged new address',assignment_kind='POINT' WHERE tenant_id='tenant-a' AND id='device-a'",placeB);
        notificationFixtures(false,false);
        channelPolicy("policy-unit","UNIT","tenant-a",null,false,false,false);
        channelPolicy("policy-merge-b","PLACE",placeB,placeB,true,true,true);
        account("account-merge-b","PLACE",placeB,"Merge place account",5,5);

        String specialFire=transactions.execute(status->{
            jdbc.queryForObject("SELECT id FROM devices WHERE tenant_id=? AND id=? FOR UPDATE",String.class,"tenant-a","device-a");
            return lifecycle.fire("tenant-a","device-a","Fixture device","Old address",base);
        });
        String ordinaryFire=transactions.execute(status->{
            jdbc.queryForObject("SELECT id FROM devices WHERE tenant_id=? AND id=? FOR UPDATE",String.class,"tenant-a","device-a");
            return lifecycle.fire("tenant-a","device-a","Fixture device","Merged new address",base.plusSeconds(20));
        });
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_sessions",Long.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_session_members",Long.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(DISTINCT session_id) FROM alarm_session_members",Long.class)).isEqualTo(2);

        var client=successClient();
        var wechat=mock(WechatOfficialAccountChannel.class);
        new NotificationSpool(spool.toString()).writeCursor(base.minusSeconds(5));
        worker(spool,client,provider(false),wechat).poll();

        verify(client,times(1)).sendSms(anyString(),anyMap(),anyString());
        verify(client,times(1)).sendVoice(anyString(),anyMap(),anyString());
        verifyNoInteractions(wechat);
        assertThat(jdbc.queryForList("SELECT DISTINCT source_id FROM notification_provider_attempts",String.class)).containsExactly(ordinaryFire);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_notification_claims",Long.class)).isEqualTo(2L);
        assertThat(jdbc.queryForList("SELECT DISTINCT alarm_id FROM alarm_notification_claims",String.class)).containsExactly(ordinaryFire);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE id='account-merge-b'",Long.class)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE id='account-merge-b'",Long.class)).isEqualTo(1L);
        for(String id:List.of(specialFire,ordinaryFire)) {
            assertThat(jdbc.queryForObject("SELECT physical_state FROM alarms WHERE id=?",String.class,id)).isEqualTo("FIRE");
            assertThat(jdbc.queryForObject("SELECT response_state FROM alarms WHERE id=?",String.class,id)).isEqualTo("UNHANDLED");
        }
        var dead=deadMarkers(spool);
        assertThat(dead).anyMatch(value->value.contains("SPECIAL_POSITION_NOT_APPLICABLE"));
        assertThat(dead).noneMatch(value->value.contains("ALARM_RECOVERED"));
    }

    @Test void pointDebitsStayOnBranchAndNeverReturnAnotherAttemptsCredit(@TempDir Path spool) throws Exception {
        var at=time.now().minusMinutes(3);
        String root=fixture.placeId;
        jdbc.update("INSERT INTO places(id,tenant_id,name,parent_place_id) VALUES ('branch','tenant-a','Branch',?),('other','tenant-a','Other',?)",root,root);
        String point=installationPoint("branch","Door");
        device("route-device","branch","Door","POINT");
        activeAssignment("route-assign","route-device","POINT",point,"branch","Door",at);
        account("p","POINT",point,"Point",2,0);
        account("r","PLACE",root,"Parent",1,2);
        account("s","PLACE","other","Sibling",9,9);
        account("u","ORGANIZATION","tenant-a","Unit",1,0);
        var before=resources.eligibleAccounts("tenant-a","branch",point,false);
        assertThat(before).extracting(NotificationResourceService.Account::id).containsExactly("p","r","u");
        assertThat(before.stream().mapToLong(NotificationResourceService.Account::smsRemaining).sum()).isEqualTo(4);
        for(int i=0;i<3;i++) {
            String id=providerAttempts.begin("tenant-a","FIRE","ALARM","route-fire-"+i,"route-device","receiver","SMS","ROUND:1",1,null,null).id();
            resources.reserveForAttempt("tenant-a","branch",point,"SMS",id);
            providerAttempts.finish(id,"SENT","OK","biz-"+i);
        }
        assertThat(jdbc.queryForList("SELECT resource_account_id FROM notification_provider_attempts ORDER BY source_id",String.class)).containsExactly("p","p","r");
        jdbc.update("UPDATE tenants SET notification_fallback=FALSE WHERE id='tenant-a'");
        String exhausted=providerAttempts.begin("tenant-a","FIRE","ALARM","route-fire-4","route-device","receiver","SMS","ROUND:1",1,null,null).id();
        org.assertj.core.api.Assertions.assertThatThrownBy(()->resources.reserveForAttempt("tenant-a","branch",point,"SMS",exhausted))
            .isInstanceOf(com.fireplatform.shared.ApiError.class);
        jdbc.update("UPDATE tenants SET notification_top_down=TRUE WHERE id='tenant-a'");
        assertThat(resources.eligibleAccounts("tenant-a","branch",point,false)).extracting(NotificationResourceService.Account::id).containsExactly("u");
        resources.reserveForAttempt("tenant-a","branch",point,"SMS",exhausted);
        providerAttempts.finish(exhausted,"FAILED","REJECTED",null);
        String next=providerAttempts.begin("tenant-a","FIRE","ALARM","route-fire-5","route-device","receiver","SMS","ROUND:1",1,null,null).id();
        resources.reserveForAttempt("tenant-a","branch",point,"SMS",next);
        providerAttempts.finish(exhausted,"FAILED","REJECTED",null);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE id='u'",Long.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE kind='REFUND'",Long.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE id='s'",Long.class)).isZero();
    }

    @Test void oldGroupUnsentEscalationUsesOriginalPointRulesAndAccountAfterMove(@TempDir Path spool) throws Exception {
        OffsetDateTime base=time.now().minusMinutes(30);
        String placeA=fixture.placeId;
        String placeB="place-escalation-b";
        jdbc.update("INSERT INTO places(id,tenant_id,name) VALUES (?,?,?)",placeB,"tenant-a","Escalation new place");
        String pointA=installationPoint(placeA,"Escalation old address");
        String pointB=installationPoint(placeB,"Escalation new address");
        device("device-escalate",placeA,"Escalation old address","POINT");
        activeAssignment("assign-escalate-a","device-escalate","POINT",pointA,placeA,"Escalation old address",base.minusMinutes(5));
        notificationFixtures(false,true);
        jdbc.update("UPDATE notification_rules SET scope_type='POINT',place_id=?,point_id=? WHERE id='rule-special'",placeA,pointA);
        channelPolicy("policy-unit","UNIT","tenant-a",null,false,false,false);
        channelPolicy("policy-a","PLACE",placeA,placeA,true,true,false);
        channelPolicy("policy-b","PLACE",placeB,placeB,true,true,false);
        account("account-old","PLACE",placeA,"Old place account",5,5);
        account("account-new","PLACE",placeB,"New place account",5,5);
        String alarm=transactions.execute(status->{
            jdbc.queryForObject("SELECT id FROM devices WHERE tenant_id=? AND id=? FOR UPDATE",String.class,"tenant-a","device-escalate");
            return lifecycle.fire("tenant-a","device-escalate","Escalation device","Escalation old address",base,base,false);
        });
        String sessionId=jdbc.queryForObject("SELECT group_id FROM alarms WHERE id=?",String.class,alarm);
        long policyRevision=jdbc.queryForObject("SELECT policy_revision FROM alarm_sessions WHERE id=?",Long.class,sessionId);
        OffsetDateTime sentAt=base.plusSeconds(10);
        for(String channel:List.of("SMS","VOICE")) {
            jdbc.update("INSERT INTO alarm_notification_claims(id,tenant_id,session_id,alarm_id,event_type,rule_id,contact_id,channel,level,occurrence_key,policy_revision,status,attempt_no,provider_code,provider_id,created_at,updated_at) VALUES (?,?,?,?,'FIRE','rule-special','contact-1',?,1,'ROUND:1',?,'SENT',1,'OK','old-provider',?,?)",
                UUID.randomUUID().toString(),"tenant-a",sessionId,alarm,channel,policyRevision,sentAt,sentAt);
            jdbc.update("INSERT INTO notification_provider_attempts(id,tenant_id,alarm_id,device_id,contact_id,channel,attempt_no,occurrence_key,status,provider_code,provider_id,created_at,finished_at,event_kind,source_kind,source_id) VALUES (?,'tenant-a',?,'device-escalate','contact-1',?,1,'ROUND:1','SENT','OK','old-provider',?,?,'FIRE','ALARM',?)",
                UUID.randomUUID().toString(),alarm,channel,sentAt,sentAt,alarm);
        }
        var oldAttempt=jdbc.queryForMap("SELECT * FROM notification_provider_attempts WHERE contact_id='contact-1' AND channel='SMS' AND source_id=?",alarm);
        transactions.executeWithoutResult(status->{
            jdbc.update("UPDATE device_assignments SET ended_at=?,current_slot=NULL WHERE id='assign-escalate-a'",base.plusMinutes(1));
            activeAssignment("assign-escalate-b","device-escalate","POINT",pointB,placeB,"Escalation new address",base.plusMinutes(1));
            jdbc.update("UPDATE devices SET place_id=?,address='Escalation new address',revision=revision+1 WHERE tenant_id='tenant-a' AND id='device-escalate'",placeB);
        });
        var client=successClient();
        var wechat=mock(WechatOfficialAccountChannel.class);
        new NotificationSpool(spool.toString()).writeCursor(base.minusMinutes(1));
        worker(spool,client,provider(false),wechat).poll();

        verify(client,times(1)).sendSms(anyString(),anyMap(),anyString());
        verify(client,times(1)).sendVoice(anyString(),anyMap(),anyString());
        verifyNoInteractions(wechat);
        assertThat(jdbc.queryForMap("SELECT * FROM notification_provider_attempts WHERE contact_id='contact-1' AND channel='SMS' AND source_id=?",alarm)).isEqualTo(oldAttempt);
        var deliveries=fixture.body(fixture.call(HttpMethod.GET,"/api/management/notification-deliveries?scope_selected=true&scope_place_ids="+placeA,fixture.root,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(deliveries.findValuesAsText("installation_address")).contains("Escalation old address").doesNotContain("Escalation new address");
        assertThat(deliveries.findValuesAsText("settlement_state")).contains("CHARGED");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=?",Long.class,alarm)).isEqualTo(4L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_notification_claims WHERE session_id=? AND status='SENT'",Long.class,sessionId)).isEqualTo(4L);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE id='account-old'",Long.class)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE id='account-old'",Long.class)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE id='account-new'",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE id='account-new'",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT place_id FROM alarms WHERE id=?",String.class,alarm)).isEqualTo(placeA);
    }

    @Test void legacyMovedAndExplicitUnknownFireAreBlockedWithAuditWithoutNewPointDebit(@TempDir Path spool) throws Exception {
        OffsetDateTime base=time.now().minusMinutes(30);
        String placeA=fixture.placeId;
        String placeB="place-blocked-b";
        jdbc.update("INSERT INTO places(id,tenant_id,name) VALUES (?,?,?)",placeB,"tenant-a","Blocked new place");
        String pointA=installationPoint(placeA,"Blocked old address");
        String pointB=installationPoint(placeB,"Blocked new address");
        device("device-moved",placeB,"Blocked new address","POINT");
        endedAssignment("assign-block-old","device-moved","POINT",pointA,placeA,"Blocked old address",base.plusSeconds(5),base.plusSeconds(15));
        activeAssignment("assign-block-new","device-moved","POINT",pointB,placeB,"Blocked new address",base.plusSeconds(15));
        notificationFixtures(false,false);
        channelPolicy("policy-unit","UNIT","tenant-a",null,false,false,false);
        channelPolicy("policy-a","PLACE",placeA,placeA,true,true,false);
        channelPolicy("policy-b","PLACE",placeB,placeB,true,true,false);
        account("account-old","PLACE",placeA,"Old place account",5,5);
        account("account-new","PLACE",placeB,"New place account",5,5);
        String legacyAlarm=UUID.randomUUID().toString(),unknownAlarm=UUID.randomUUID().toString();
        jdbc.update("INSERT INTO alarms(id,tenant_id,device_id,device_name,address,event_type,occurred_at,physical_state,response_state,is_simulated,source_time_known,platform_recorded_at,received_at,reminder_due,history_only) VALUES (?,'tenant-a','device-moved','Moved legacy','Old address','FIRE',?,'FIRE','UNHANDLED',FALSE,TRUE,?,?,TRUE,FALSE)",legacyAlarm,base,base,base);
        jdbc.update("INSERT INTO alarms(id,tenant_id,device_id,device_name,address,event_type,occurred_at,physical_state,response_state,is_simulated,source_time_known,platform_recorded_at,received_at,location_kind,reminder_due,history_only) VALUES (?,'tenant-a','device-a','Explicit unknown','Unknown address','FIRE',?,'FIRE','UNHANDLED',FALSE,TRUE,?,?,'UNKNOWN',TRUE,FALSE)",unknownAlarm,base,base,base);
        var client=successClient();
        var wechat=mock(WechatOfficialAccountChannel.class);
        new NotificationSpool(spool.toString()).writeCursor(base.minusMinutes(1));
        worker(spool,client,provider(false),wechat).poll();

        verify(client,never()).sendSms(anyString(),anyMap(),anyString());
        verify(client,never()).sendVoice(anyString(),anyMap(),anyString());
        verifyNoInteractions(wechat);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_notification_claims",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE id='account-old'",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE id='account-new'",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_log WHERE tenant_id='tenant-a' AND action='ALARM_NOTIFICATION_BLOCKED' AND target_id=? AND outcome='LOCATION_UNCONFIRMED_AFTER_MOVE'",Long.class,legacyAlarm)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_log WHERE tenant_id='tenant-a' AND action='ALARM_NOTIFICATION_BLOCKED' AND target_id=? AND outcome='LOCATION_UNKNOWN'",Long.class,unknownAlarm)).isEqualTo(1L);
        for(String id:List.of(legacyAlarm,unknownAlarm))
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM real_notification_completions WHERE source_kind='ALARM' AND source_id=?",Long.class,id)).isEqualTo(1L);
        var dead=deadMarkers(spool);
        assertThat(dead).anyMatch(value->value.contains("LOCATION_UNCONFIRMED_AFTER_MOVE"));
        assertThat(dead).anyMatch(value->value.contains("LOCATION_UNKNOWN"));
    }

    @Test void assurancePreviewMarksSpecialPositionFireNotApplicableInsteadOfMissingConfiguration() throws Exception {
        OffsetDateTime now=time.now();
        activeAssignment("assign-preview-special","device-a","MAINTENANCE",null,null,null,now.minusMinutes(2));
        jdbc.update("UPDATE devices SET assignment_kind='MAINTENANCE',place_id=NULL WHERE tenant_id='tenant-a' AND id='device-a'");
        var special=fixture.body(fixture.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=FIRE",fixture.root,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(special.get("applicable").asBoolean()).isFalse();
        assertThat(special.get("eligibility").asText()).isEqualTo("NOT_APPLICABLE");
        assertThat(special.get("blockers").size()).isZero();
        assertThat(special.get("steps").size()).isZero();
        assertThat(special.get("sms").isNull()).isTrue();
        assertThat(special.get("voice").isNull()).isTrue();
        assertThat(special.get("checks").toString()).contains("不适用");

        jdbc.update("UPDATE device_assignments SET ended_at=?,current_slot=NULL WHERE id='assign-preview-special'",now.minusSeconds(1));
        String point=installationPoint(fixture.placeId,"Preview address");
        activeAssignment("assign-preview-point","device-a","POINT",point,fixture.placeId,"Preview address",now.minusSeconds(1));
        jdbc.update("UPDATE devices SET assignment_kind='POINT',place_id=?,address='Preview address' WHERE tenant_id='tenant-a' AND id='device-a'",fixture.placeId);
        var ordinary=fixture.body(fixture.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=FIRE",fixture.root,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(ordinary.get("applicable").asBoolean()).isTrue();
        assertThat(ordinary.get("eligibility").asText()).isEqualTo("APPLICABLE");
        assertThat(ordinary.get("blockers").toString()).contains("没有匹配的启用规则与有效接收人");
    }
}
