package com.fireplatform;

import com.fasterxml.jackson.databind.*;
import com.fireplatform.alarmgroup.AlarmSessionNotificationGate;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.notification.*;
import com.fireplatform.transport.AliyunNotificationClient;
import com.fireplatform.transport.NotificationSpool;
import com.fireplatform.product.JsonPointerParser;
import com.fireplatform.shared.ApiError;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpMethod;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.context.*;
import org.springframework.test.web.servlet.*;
import org.springframework.transaction.support.TransactionTemplate;
import static com.fireplatform.IngestionIntegrationTest.PASSWORD;
import static com.fireplatform.IngestionIntegrationTest.INITIAL;
import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties={"app.roles=all","app.generic-ingest-enabled=true","app.storage=h2-dev","app.notification-contact-key=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=","spring.datasource.url=jdbc:h2:mem:notification;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class NotificationIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry r){IngestionIntegrationTest.environment(r);}
    @Autowired MockMvc mvc; @Autowired ObjectMapper json; @Autowired JdbcTemplate jdbc; @Autowired Bootstrap bootstrap; @Autowired JsonPointerParser parser; @Autowired ContactPhoneStorage phones; @Autowired DatabaseTime time; @Autowired NotificationChannelPolicyService channelPolicies; @Autowired NotificationProviderAttemptService providerAttempts; @Autowired com.fireplatform.configuration.AlarmBaseConfigurationQueries baseConfiguration; @Autowired NotificationProviderService providerService;
    @Autowired NotificationResourceService realResources;
    @Autowired NotificationDeliveryReceiptCommands receipts;
    IngestionIntegrationTest f;
    @BeforeEach void reset()throws Exception{clear(jdbc);f=new IngestionIntegrationTest();f.mvc=mvc;f.json=json;f.jdbc=jdbc;f.bootstrap=bootstrap;f.parser=parser;f.reset();jdbc.update("INSERT INTO notification_channel_policies(id,tenant_id,scope_type,scope_key,sms_enabled,voice_enabled,revision,changed_at) VALUES ('test-policy-a','tenant-a','UNIT','tenant-a',TRUE,TRUE,1,CURRENT_TIMESTAMP)");}
    static void clear(JdbcTemplate jdbc){jdbc.update("DELETE FROM notification_delivery_receipt_observations");jdbc.update("DELETE FROM notification_delivery_receipts");jdbc.update("DELETE FROM notification_provider_attempts");jdbc.update("DELETE FROM notification_resource_ledger");jdbc.update("DELETE FROM notification_resource_orders");jdbc.update("DELETE FROM notification_resource_accounts");jdbc.update("DELETE FROM real_notification_completions");jdbc.update("DELETE FROM notification_channel_policies");jdbc.update("UPDATE devices SET place_id=NULL WHERE place_id IN ('policy-parent','policy-child')");jdbc.update("DELETE FROM places WHERE id IN ('policy-child','policy-parent')");for(String table:List.of("notification_rule_receivers","notification_rules","notification_templates","notification_contacts"))jdbc.update("DELETE FROM "+table);jdbc.update("UPDATE notification_contact_key_guard SET fingerprint=NULL WHERE id=1");}
    Map<String,Object> contactInput(String name,String phone,boolean enabled){var out=new HashMap<String,Object>();out.put("name",name);out.put("contact_type","FIRE_RESPONSIBLE");out.put("phone",phone);out.put("enabled",enabled);out.put("reason","Explicit contact fixture");return out;}
    ResultActions call(HttpMethod method,String path,String tenant,String key,Object body)throws Exception{return f.call(method,"/api/management"+path,f.root,tenant,key,body);}
    JsonNode contact(String name,String phone)throws Exception{return f.body(call(HttpMethod.POST,"/notification-contacts","tenant-a",UUID.randomUUID().toString(),contactInput(name,phone,true)).andExpect(status().isCreated()));}
    Map<String,Object> ruleInput(String name,List<Map<String,Object>> receivers,Integer smsInterval,Integer voiceInterval){var b=new HashMap<String,Object>();b.put("name",name);b.put("enabled",true);b.put("receivers",receivers);b.put("sms_escalation_interval_minutes",smsInterval);b.put("voice_escalation_interval_minutes",voiceInterval);b.put("reason","Integration test rule");return b;}
    JsonNode rule(List<JsonNode> contacts,int interval)throws Exception{var receivers=new ArrayList<Map<String,Object>>();for(int i=0;i<contacts.size();i++){receivers.add(Map.of("channel","SMS","contact_id",contacts.get(i).get("id").asText(),"level",i+1));receivers.add(Map.of("channel","VOICE","contact_id",contacts.get(i).get("id").asText(),"level",i+1));}return f.body(call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),ruleInput("Unit real notification rule",receivers,interval,interval)).andExpect(status().isCreated()));}
    @Test void configRoundTripProtectsPhonesCanonicalDedupAndSafeHmacIdempotency()throws Exception{
        var input=contactInput("Private contact","13800001234",true);var c=f.body(call(HttpMethod.POST,"/notification-contacts","tenant-a","contact-once",input).andExpect(status().isCreated()));assertThat(c.get("phone_masked").asText()).isEqualTo("138****1234");assertThat(c.get("tenant_id").asText()).isEqualTo("tenant-a");assertThat(c.get("tenant_name").asText()).isEqualTo("Ingestion test tenant A");
        var detail=f.body(call(HttpMethod.GET,"/notification-contacts/"+c.get("id").asText(),"tenant-a",null,null).andExpect(status().isOk()));assertThat(detail.get("tenant_id").asText()).isEqualTo("tenant-a");assertThat(detail.get("tenant_name").asText()).isEqualTo("Ingestion test tenant A");
        input.put("phone","+8613800001234");assertThat(f.body(call(HttpMethod.POST,"/notification-contacts","tenant-a","contact-once",input).andExpect(status().isCreated()))).isEqualTo(c);
        call(HttpMethod.POST,"/notification-contacts","tenant-a","other-phone-key",input).andExpect(status().isConflict());var db=jdbc.queryForMap("SELECT * FROM notification_contacts WHERE id=?",c.get("id").asText());assertThat(db.get("phone_cipher").toString()).doesNotContain("13800001234");assertThat(db.get("phone_nonce").toString()).isNotBlank();assertThat(db.get("phone_mac").toString()).hasSize(64);assertThat(jdbc.queryForList("SELECT request_hash,response_json FROM idempotency_records").toString()).doesNotContain("13800001234").doesNotContain(PASSWORD);assertThat(jdbc.queryForList("SELECT * FROM audit_log").toString()).doesNotContain("13800001234").doesNotContain(PASSWORD);
        var edit=contactInput("Renamed private contact",null,true);edit.put("expected_revision",0);call(HttpMethod.PUT,"/notification-contacts/"+c.get("id").asText(),"tenant-a","contact-edit",edit).andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(1));assertThat(jdbc.queryForObject("SELECT phone_cipher FROM notification_contacts WHERE id=?",String.class,c.get("id").asText())).isEqualTo(db.get("phone_cipher"));edit.put("phone","010-12345678");edit.put("expected_revision",1);call(HttpMethod.PUT,"/notification-contacts/"+c.get("id").asText(),"tenant-a","contact-landline",edit).andExpect(status().isOk()).andExpect(jsonPath("$.phone_masked").value("010-****5678"));
    }
    @Test void missingAndWrongKeyCannotOverwriteGuardOrLeakValuesButReadsRemainSafe()throws Exception{
        contact("Private","13800001234");String guard=jdbc.queryForObject("SELECT fingerprint FROM notification_contact_key_guard WHERE id=1",String.class);var missing=new ContactPhoneStorage(jdbc,new MockEnvironment());var wrong=new ContactPhoneStorage(jdbc,new MockEnvironment().withProperty("app.notification-contact-key","//////////////////////////////////////////8="));assertThat(missing.contactStorageReady()).isFalse();assertThat(wrong.contactStorageReady()).isFalse();var tx=new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));for(var storage:List.of(missing,wrong))assertThatThrownBy(()->tx.execute(s->{storage.requireReady();return null;})).isInstanceOf(ApiError.class).hasMessageNotContaining("13800001234");assertThat(jdbc.queryForObject("SELECT fingerprint FROM notification_contact_key_guard WHERE id=1",String.class)).isEqualTo(guard);call(HttpMethod.GET,"/notification-contacts","tenant-a",null,null).andExpect(status().isOk());
    }
    @Test void realRuleContractHidesLegacyExecutionFieldsAndValidatesIndependentChannelLevels()throws Exception{
        var first=contact("Receiver one","13800001234");var second=contact("Receiver two","13800001235");var receivers=List.<Map<String,Object>>of(Map.of("channel","SMS","contact_id",first.get("id").asText(),"level",1),Map.of("channel","VOICE","contact_id",first.get("id").asText(),"level",1));var input=ruleInput("Real provider rule",receivers,0,0);var created=f.body(call(HttpMethod.POST,"/notification-rules","tenant-a","real-rule-once",input).andExpect(status().isCreated()));assertThat(created.get("name").asText()).isEqualTo("Real provider rule");assertThat(created.at("/receivers/0/phone_masked").asText()).isEqualTo("138****1234");for(String legacy:List.of("legacy_mode","legacy_sms_template_id","legacy_voice_template_id","legacy_max_attempts","legacy_retry_delay_seconds","mode","sms_template_id","voice_template_id","max_attempts","retry_delay_seconds"))assertThat(created.has(legacy)).isFalse();assertThat(jdbc.queryForMap("SELECT legacy_mode,legacy_sms_template_id,legacy_voice_template_id,legacy_max_attempts,legacy_retry_delay_seconds FROM notification_rules WHERE id=?",created.get("id").asText())).containsEntry("legacy_mode",null).containsEntry("legacy_sms_template_id",null).containsEntry("legacy_voice_template_id",null).containsEntry("legacy_max_attempts",null).containsEntry("legacy_retry_delay_seconds",null);assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_templates",Long.class)).isZero();
        assertThat(f.body(call(HttpMethod.POST,"/notification-rules","tenant-a","real-rule-once",input).andExpect(status().isCreated())).get("id").asText()).isEqualTo(created.get("id").asText());var edit=ruleInput("Updated provider rule",receivers,0,0);call(HttpMethod.PUT,"/notification-rules/"+created.get("id").asText(),"tenant-a","missing-rule-revision",edit).andExpect(status().isBadRequest());edit.put("expected_revision",0);call(HttpMethod.PUT,"/notification-rules/"+created.get("id").asText(),"tenant-a","real-rule-edit",edit).andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(1));edit.put("expected_revision",0);call(HttpMethod.PUT,"/notification-rules/"+created.get("id").asText(),"tenant-a","stale-real-rule-edit",edit).andExpect(status().isConflict());
        var invalid=ruleInput("Invalid rule",List.of(Map.of("channel","SMS","contact_id",first.get("id").asText(),"level",2),Map.of("channel","VOICE","contact_id",first.get("id").asText(),"level",1)),0,0);call(HttpMethod.POST,"/notification-rules","tenant-a","level-gap",invalid).andExpect(status().isBadRequest());
        invalid=ruleInput("Invalid interval",List.of(Map.of("channel","SMS","contact_id",first.get("id").asText(),"level",1),Map.of("channel","SMS","contact_id",second.get("id").asText(),"level",2),Map.of("channel","VOICE","contact_id",first.get("id").asText(),"level",1),Map.of("channel","VOICE","contact_id",second.get("id").asText(),"level",2)),61,0);call(HttpMethod.POST,"/notification-rules","tenant-a","interval-too-large",invalid).andExpect(status().isBadRequest());
        invalid=ruleInput("Missing channel",List.of(Map.of("channel","SMS","contact_id",first.get("id").asText(),"level",1)),0,0);call(HttpMethod.POST,"/notification-rules","tenant-a","missing-voice",invalid).andExpect(status().isBadRequest());
        for(Object value:List.of("1",1.0,true)){var malformed=new HashMap<String,Object>();malformed.put("channel","SMS");malformed.put("contact_id",first.get("id").asText());malformed.put("level",value);invalid=ruleInput("Invalid level",List.of(malformed,Map.of("channel","VOICE","contact_id",first.get("id").asText(),"level",1)),0,0);call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),invalid).andExpect(status().isBadRequest());}
    }
    @Test void reminderCycleProgressionUsesItsStableAnchorAndIndependentChannelIntervals(){
        var anchor=OffsetDateTime.parse("2026-10-23T07:00:00Z");
        var now=anchor.plusSeconds(119);
        assertThat(RealNotificationService.escalationDueAt(anchor,1,120)).isEqualTo(anchor);
        assertThat(RealNotificationService.escalationDueAt(anchor,2,120)).isAfter(now);
        assertThat(RealNotificationService.escalationDueAt(anchor,2,120)).isEqualTo(anchor.plusSeconds(120));
        assertThat(RealNotificationService.escalationDueAt(anchor,5,0)).isEqualTo(anchor);
        assertThat(RealNotificationService.escalationDueAt(anchor,2,120)).isNotEqualTo(RealNotificationService.escalationDueAt(anchor,2,0));
    }
    @Test void realReminderConsumerIsOccurrenceIdempotentAndSeparatesAcceptedCycles(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var recipients=new ArrayList<JsonNode>();for(int i=0;i<5;i++)recipients.add(contact("Cycle receiver "+i,"1380000123"+i));
        var realRule=rule(recipients,0);
        var legacyOnly=contact("Historical rule recipient","13800001999");jdbc.update("INSERT INTO notification_templates(id,name,channel,mode,body,enabled,created_at) VALUES ('legacy-sms','Historical SMS','SMS','SIMULATION','legacy',TRUE,CURRENT_TIMESTAMP),('legacy-voice','Historical voice','VOICE','SIMULATION','legacy',TRUE,CURRENT_TIMESTAMP)");jdbc.update("INSERT INTO notification_rules(id,tenant_id,name,enabled,event_scope,legacy_mode,legacy_sms_template_id,legacy_voice_template_id,legacy_max_attempts,legacy_retry_delay_seconds,escalation_interval_seconds,sms_escalation_interval_seconds,voice_escalation_interval_seconds,created_at) VALUES ('legacy-rule','tenant-a','Historical simulated rule',TRUE,'FIRE','SIMULATION','legacy-sms','legacy-voice',1,0,NULL,0,0,CURRENT_TIMESTAMP)");jdbc.update("INSERT INTO notification_rule_receivers(tenant_id,rule_id,contact_id,level,channel) VALUES ('tenant-a','legacy-rule',?,1,'SMS'),('tenant-a','legacy-rule',?,1,'VOICE')",legacyOnly.get("id").asText(),legacyOnly.get("id").asText());var listed=f.body(call(HttpMethod.GET,"/notification-rules","tenant-a",null,null));assertThat(listed.get("total").asLong()).isEqualTo(1);assertThat(listed.at("/items/0/id").asText()).isEqualTo(realRule.get("id").asText());assertThat(listed.toString()).doesNotContain("legacy_mode","legacy_sms_template_id","Historical simulated rule");
        String alarm=UUID.randomUUID().toString();
        jdbc.update("INSERT INTO alarms(id,tenant_id,device_id,event_type,occurred_at,physical_state,response_state,conclusion,remark,revision,is_simulated,device_name,address) VALUES (?,'tenant-a','device-a','FIRE',CURRENT_TIMESTAMP,'FIRE','UNHANDLED',NULL,NULL,0,FALSE,'Reminder device','Reminder address')",alarm);
        var client=org.mockito.Mockito.mock(AliyunNotificationClient.class);
        org.mockito.Mockito.when(client.enabled()).thenReturn(true);
        org.mockito.Mockito.when(client.voiceReady()).thenReturn(true);
        org.mockito.Mockito.when(client.sendSms(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED, "provider-sms","ACCEPTED","accepted"));
        org.mockito.Mockito.when(client.sendVoice(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED, "provider-voice","ACCEPTED","accepted"));
        var resources=org.mockito.Mockito.mock(NotificationResourceService.class);
        var suppression=org.mockito.Mockito.mock(SuppressionCommands.class);
        org.mockito.Mockito.when(suppression.blocked("tenant-a", "device-a", true, alarm)).thenReturn(false);
        var real=new RealNotificationService(jdbc,phones,client,resources,suppression,providerAttempts,providerService,baseConfiguration,channelPolicies,time,new NotificationSpool(spool.toString()),true,org.mockito.Mockito.mock(AlarmSessionNotificationGate.class),org.mockito.Mockito.mock(com.fireplatform.notification.officialaccount.WechatOfficialAccountChannel.class),notificationRuntime(),new com.fireplatform.notification.NotificationRecipients(jdbc));
        var anchor=time.now().minusSeconds(1);
        assertThat(real.runDueReminder("tenant-a",alarm,1,anchor).lastAcceptedAt()).isNotNull();
        assertThat(real.runDueReminder("tenant-a",alarm,1,anchor).lastAcceptedAt()).isNotNull();
        jdbc.update("UPDATE alarms SET reminder_round=2,reminder_due=TRUE WHERE id=?",alarm);
        org.mockito.Mockito.verify(client,org.mockito.Mockito.times(5)).sendSms(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString());
        org.mockito.Mockito.verify(client,org.mockito.Mockito.times(5)).sendVoice(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString());
        assertThat(real.runDueReminder("tenant-a",alarm,2,time.now().minusSeconds(1)).lastAcceptedAt()).isNotNull();
        org.mockito.Mockito.verify(client,org.mockito.Mockito.times(10)).sendSms(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString());
        org.mockito.Mockito.verify(client,org.mockito.Mockito.times(10)).sendVoice(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString());
        assertThat(jdbc.queryForList("SELECT DISTINCT occurrence_key FROM notification_provider_attempts WHERE alarm_id=? ORDER BY occurrence_key",String.class,alarm)).extracting(k->k.split(":LEVEL:")[0]).containsOnly("ROUND:1","ROUND:2");
    }
    @Test void authorizedContactOverviewIncludesRealRowsFromEveryGrantedUnitAndTreeSelectionNarrows()throws Exception{
        jdbc.update("INSERT INTO tenants(id,name) VALUES ('tenant-c','Unauthorized tenant')");
        for(var entry:List.of(Map.entry("tenant-a","contact-a"),Map.entry("tenant-b","contact-b"),Map.entry("tenant-c","contact-c"))){
            String tenant=entry.getKey();var phone=phones.protect(tenant,phones.normalize(tenant.equals("tenant-a")?"13800000001":tenant.equals("tenant-b")?"13800000002":"13800000003"));
            jdbc.update("INSERT INTO notification_contacts(id,tenant_id,name,contact_type,phone_cipher,phone_nonce,phone_masked,phone_mac,enabled,created_at) VALUES (?,?,?,'DUTY_OFFICER',?,?,?,?,TRUE,CURRENT_TIMESTAMP)",entry.getValue(),tenant,"synthetic-"+tenant,phone.cipher(),phone.nonce(),phone.masked(),phone.mac());
        }
        var all=f.body(f.call(HttpMethod.GET,"/api/management/notification-contacts?page=1",f.root,null,null,null).andExpect(status().isOk()));
        assertThat(all.get("items").findValuesAsText("id")).containsExactlyInAnyOrder("contact-a","contact-b");
        assertThat(all.toString()).doesNotContain("contact-c","13800000003");
        var onlyB=f.body(f.call(HttpMethod.GET,"/api/management/notification-contacts?page=1&scope_selected=true&scope_tenant_ids=tenant-b&scope_place_ids=",f.root,null,null,null).andExpect(status().isOk()));
        assertThat(onlyB.get("items").findValuesAsText("id")).containsExactly("contact-b");
        var cleared=f.body(f.call(HttpMethod.GET,"/api/management/notification-contacts?page=1&scope_selected=true&scope_tenant_ids=&scope_place_ids=",f.root,null,null,null).andExpect(status().isOk()));
        assertThat(cleared.get("items")).isEmpty();
    }
    @Test void customerUnitNotificationSelfServiceRequiresExplicitPermissionFullDeviceScopeAndCas()throws Exception{
        String customer=f.login("customer-a",INITIAL,"customer");f.call(HttpMethod.POST,"/api/auth/change-password",customer,null,null,Map.of("current_password",INITIAL,"new_password",PASSWORD)).andExpect(status().isNoContent());customer=f.login("customer-a",PASSWORD,"customer");
        f.call(HttpMethod.GET,"/api/customer/notification-settings",customer,null,null,null).andExpect(status().isForbidden());
        String customerId=jdbc.queryForObject("SELECT id FROM app_users WHERE username='customer-a'",String.class);
        jdbc.update("INSERT INTO user_permissions(user_id,permission) VALUES (?,'unit-notifications:read'),(?,'unit-notifications:write')",customerId,customerId);
        f.call(HttpMethod.GET,"/api/customer/notification-settings",customer,null,null,null).andExpect(status().isOk()).andExpect(jsonPath("$.tenant_id").value("tenant-a"));
        jdbc.update("UPDATE user_device_scopes SET mode='DEVICE_SET',revision=revision+1 WHERE user_id=? AND tenant_id='tenant-a'",customerId);
        f.call(HttpMethod.GET,"/api/customer/notification-settings/contacts?page=1",customer,null,null,null).andExpect(status().isForbidden());
        jdbc.update("UPDATE user_device_scopes SET mode='ALL_TENANT',revision=revision+1 WHERE user_id=? AND tenant_id='tenant-a'",customerId);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_contacts WHERE tenant_id='tenant-a'",Long.class)).isZero();
        var created=f.body(f.call(HttpMethod.POST,"/api/customer/notification-settings/contacts",customer,null,"customer-contact",contactInput("Customer contact","13800001234",true)).andExpect(status().isCreated()));
        String contactId=created.get("id").asText();assertThat(created.get("phone_masked").asText()).isEqualTo("138****1234");assertThat(created.get("tenant_id").asText()).isEqualTo("tenant-a");assertThat(created.get("tenant_name").asText()).isEqualTo("Ingestion test tenant A");
        var listed=f.body(f.call(HttpMethod.GET,"/api/customer/notification-settings/contacts?page=1",customer,null,null,null).andExpect(status().isOk()));assertThat(listed.at("/items/0/tenant_id").asText()).isEqualTo("tenant-a");assertThat(listed.at("/items/0/tenant_name").asText()).isEqualTo("Ingestion test tenant A");
        var stored=jdbc.queryForMap("SELECT phone_cipher,phone_mac FROM notification_contacts WHERE tenant_id='tenant-a' AND id=?",contactId);assertThat(stored.get("phone_cipher").toString()).doesNotContain("13800001234");
        var foreignPhone=phones.protect("tenant-b",phones.normalize("13800001235"));jdbc.update("INSERT INTO notification_contacts(id,tenant_id,name,contact_type,phone_cipher,phone_nonce,phone_masked,phone_mac,enabled,created_at) VALUES ('foreign-contact','tenant-b','Foreign','DUTY_OFFICER',?,?,?,?,TRUE,CURRENT_TIMESTAMP)",foreignPhone.cipher(),foreignPhone.nonce(),foreignPhone.masked(),foreignPhone.mac());
        var body=ruleInput("Customer fire rule",List.of(Map.of("channel","SMS","contact_id",contactId,"level",1),Map.of("channel","VOICE","contact_id",contactId,"level",1)),0,0);body.put("event_scope","FIRE");
        var rule=f.body(f.call(HttpMethod.POST,"/api/customer/notification-settings/rules",customer,null,"customer-fault-rule",body).andExpect(status().isCreated()));assertThat(rule.get("event_scope").asText()).isEqualTo("FIRE");assertThat(rule.has("alarm_id")).isFalse();
        var foreign=ruleInput("Cross-unit",List.of(Map.of("channel","SMS","contact_id","foreign-contact","level",1),Map.of("channel","VOICE","contact_id","foreign-contact","level",1)),0,0);foreign.put("event_scope","FIRE");
        f.call(HttpMethod.POST,"/api/customer/notification-settings/rules",customer,null,"customer-cross-unit-rule",foreign).andExpect(status().isNotFound());
        body.put("expected_revision",99);f.call(HttpMethod.PUT,"/api/customer/notification-settings/rules/"+rule.get("id").asText(),customer,null,"customer-stale-rule",body).andExpect(status().isConflict());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_rules WHERE tenant_id='tenant-a' AND event_scope='FIRE'",Long.class)).isEqualTo(1);
    }
    void initialNotificationFixtures() throws Exception {
        var receiver=contact("Controlled notification receiver","13800001238");
        var receivers=List.<Map<String,Object>>of(Map.of("channel","SMS","contact_id",receiver.path("id").asText(),"level",1),Map.of("channel","VOICE","contact_id",receiver.path("id").asText(),"level",1));
        var input=ruleInput("FIRE initial notification",receivers,0,0);
        call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),input).andExpect(status().isCreated());
        for(String channel:List.of("SMS","VOICE"))call(HttpMethod.POST,"/notification-resources/recharge","tenant-a",UUID.randomUUID().toString(),Map.of("owner_type","ORGANIZATION","owner_id","tenant-a","channel",channel,"quantity",100,"reference","Isolated notification regression")).andExpect(status().isOk());
    }
    AliyunNotificationClient initialNotificationClient() throws Exception {
        initialNotificationFixtures();
        var client=org.mockito.Mockito.mock(AliyunNotificationClient.class);
        org.mockito.Mockito.when(client.enabled()).thenReturn(true);
        org.mockito.Mockito.when(client.voiceReady()).thenReturn(true);
        org.mockito.Mockito.when(client.sendSms(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED, "sms-id","OK","accepted"));
        org.mockito.Mockito.when(client.sendVoice(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED, "voice-id","OK","accepted"));
        return client;
    }
    RealNotificationService initialNotificationWorker(AliyunNotificationClient client,java.nio.file.Path spool){
        return initialNotificationWorker(client,spool,time);
    }
    RealNotificationService initialNotificationWorker(AliyunNotificationClient client,java.nio.file.Path spool,DatabaseTime workerTime){
        return initialNotificationWorker(client,spool,workerTime,notificationRuntime());
    }
    RealNotificationService initialNotificationWorker(AliyunNotificationClient client,java.nio.file.Path spool,DatabaseTime workerTime,com.fireplatform.configuration.RuntimeConfig runtime){
        return new RealNotificationService(jdbc,phones,client,realResources,org.mockito.Mockito.mock(SuppressionCommands.class),providerAttempts,providerService,baseConfiguration,channelPolicies,workerTime,new NotificationSpool(spool.toString()),true,org.mockito.Mockito.mock(AlarmSessionNotificationGate.class),org.mockito.Mockito.mock(com.fireplatform.notification.officialaccount.WechatOfficialAccountChannel.class),runtime,new NotificationRecipients(jdbc));
    }
    @Test void onlyExplicitUnitAndChannelCanSubmitAndDebit(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var env=new MockEnvironment().withProperty("app.roles","all").withProperty("spring.datasource.url","jdbc:h2:mem:ownership")
            .withProperty("fire.notification.real-enabled","true");
        env.setActiveProfiles("test");
        assertThatThrownBy(()->new com.fireplatform.configuration.RuntimeConfig(env)).isInstanceOf(IllegalStateException.class);
        env.setProperty("app.notification-owned-channels","tenant-a:SMS,tenant-b:VOICE");
        var client=initialNotificationClient();
        new NotificationSpool(spool.toString()).writeCursor(time.now().minusMinutes(1));
        var worker=initialNotificationWorker(client,spool,time,new com.fireplatform.configuration.RuntimeConfig(env));
        String alarm=initialNotificationEvent("FIRE",time.now());
        worker.dispatchInitialAlarm("tenant-a",alarm);
        worker.poll();
        org.mockito.Mockito.verify(client).sendSms(org.mockito.ArgumentMatchers.eq("+8613800001238"),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString());
        org.mockito.Mockito.verify(client,org.mockito.Mockito.never()).sendVoice(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString());
        assertThat(jdbc.queryForList("SELECT channel FROM notification_resource_ledger WHERE kind='CONSUME'",String.class)).containsExactly("SMS");
    }
    static com.fireplatform.configuration.RuntimeConfig notificationRuntime() {
        var environment=new MockEnvironment();
        environment.setActiveProfiles("test");
        environment.setProperty("app.roles","all");
        environment.setProperty("app.notification-owned-channels","tenant-a:SMS,tenant-a:VOICE,tenant-a:WECHAT");
        environment.setProperty("spring.datasource.url","jdbc:h2:mem:notification-runtime");
        return new com.fireplatform.configuration.RuntimeConfig(environment);
    }
    String initialNotificationEvent(String kind,OffsetDateTime occurred){
        String id=UUID.randomUUID().toString();
        if("FIRE".equals(kind))jdbc.update("INSERT INTO alarms(id,tenant_id,device_id,device_name,address,event_type,occurred_at,physical_state,response_state,is_simulated,source_time_known,platform_recorded_at) VALUES (?,'tenant-a','device-a','Late device','Address','FIRE',?,'FIRE','UNHANDLED',FALSE,TRUE,CURRENT_TIMESTAMP)",id,occurred);
        else{
            jdbc.update("INSERT INTO legacy_ingest_events(id,tenant_id,device_id,kind,method,params_json,observed_at,created_at,business_code) VALUES (?,'tenant-a','device-a','FAULT','FAULT','{}',?,CURRENT_TIMESTAMP,'LOW_BATTERY')",id,occurred);
            jdbc.update("INSERT INTO alarm_configuration_outcomes(id,tenant_id,source_kind,source_id,event_type,configuration_revision,outcome_kind,outcome,detail_json,occurred_at) VALUES (?,'tenant-a','LEGACY_FAULT',?,'LOW_BATTERY',1,'SUBSCRIPTION','SUBSCRIBED','{}',?)",UUID.randomUUID().toString(),id,occurred);
        }
        return id;
    }
    @Test void targetedInitialAlarmDispatchDoesNotWaitForPollAndFallbackDoesNotChargeTwice(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var client=initialNotificationClient();var start=time.now().minusMinutes(10);var markers=new NotificationSpool(spool.toString());markers.writeCursor(start);
        String backlog=initialNotificationEvent("FIRE",start.plusMinutes(1));String target=initialNotificationEvent("FIRE",start.plusMinutes(2));
        var worker=initialNotificationWorker(client,spool);worker.dispatchInitialAlarm("tenant-a",target);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND status='SENT'",Long.class,target)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=?",Long.class,backlog)).isZero();
        worker.poll();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND status='SENT'",Long.class,target)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND status='SENT'",Long.class,backlog)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(2L);
    }
    @Test void freshWorkerBoundaryNotifiesStartupFiresImmediatelyAndFaultsStayLocal(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var client=initialNotificationClient();
        // A real process captures the lower bound when the worker starts, before any source report or scan.
        var boundary=time.now().minusSeconds(1);
        var startupTime=org.mockito.Mockito.spy(time);
        org.mockito.Mockito.doReturn(boundary).when(startupTime).now();
        var worker=initialNotificationWorker(client,spool,startupTime);
        org.mockito.Mockito.doAnswer(call->time.now()).when(startupTime).now();
        String fire=initialNotificationEvent("FIRE",time.now());
        worker.dispatchInitialAlarm("tenant-a",fire);
        String fault=initialNotificationEvent("FAULT",time.now());
        worker.poll();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND status='SENT'",Long.class,fire)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=?",Long.class,fault)).isZero();
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE tenant_id='tenant-a' AND kind='CONSUME'",Long.class)).isEqualTo(2L);
        worker.poll();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id IN (?,?)",Long.class,fire,fault)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(1L);
    }
    @Test void missingChannelResourcesProduceNoProviderCallNoLedgerEntryAndNoRepeatScan(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var client=initialNotificationClient();
        jdbc.update("DELETE FROM notification_resource_ledger");
        jdbc.update("DELETE FROM notification_resource_orders");jdbc.update("DELETE FROM notification_resource_accounts");
        new NotificationSpool(spool.toString()).writeCursor(time.now().minusMinutes(10));
        String id=initialNotificationEvent("FIRE",time.now().minusMinutes(1));
        var worker=initialNotificationWorker(client,spool);
        worker.dispatchInitialAlarm("tenant-a",id);
        org.mockito.Mockito.verify(client,org.mockito.Mockito.never()).sendSms(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString());
        org.mockito.Mockito.verify(client,org.mockito.Mockito.never()).sendVoice(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString());
        assertThat(jdbc.queryForList("SELECT channel,status,provider_code FROM notification_provider_attempts WHERE source_id=? ORDER BY channel",id)).extracting(row->row.get("channel")+":"+row.get("status")+":"+row.get("provider_code")).containsExactly("SMS:RESOURCE_UNAVAILABLE:NOTIFICATION_RESOURCE_UNAVAILABLE","VOICE:RESOURCE_UNAVAILABLE:NOTIFICATION_RESOURCE_UNAVAILABLE");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE tenant_id='tenant-a'",Long.class)).isZero();
        worker.poll();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=?",Long.class,id)).isEqualTo(2L);
    }
    @Test void definiteProviderRejectionRefundsTheChannelAndDoesNotBlockTheOther(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var client=initialNotificationClient();
        org.mockito.Mockito.when(client.sendSms(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.REJECTED, null,"isv.BUSINESS_LIMIT_CONTROL","rejected"));
        new NotificationSpool(spool.toString()).writeCursor(time.now().minusMinutes(10));
        String id=initialNotificationEvent("FIRE",time.now().minusMinutes(1));
        var worker=initialNotificationWorker(client,spool);
        worker.dispatchInitialAlarm("tenant-a",id);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE tenant_id='tenant-a' AND channel='SMS' AND kind='CONSUME'",Long.class)).isPositive();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE tenant_id='tenant-a' AND channel='SMS' AND kind='CONSUME'",Long.class)).isEqualTo(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE tenant_id='tenant-a' AND channel='SMS' AND kind='REFUND'",Long.class));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND channel='SMS' AND status='FAILED'",Long.class,id)).isPositive();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND channel='VOICE' AND status='SENT'",Long.class,id)).isEqualTo(1L);
        long attemptsBeforePoll=jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=?",Long.class,id);
        worker.poll();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=?",Long.class,id)).isEqualTo(attemptsBeforePoll);
    }
    @Test void lateFireAfterANewerDispatchStillNotifiesOnceAndChargesChannelsSeparately(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var client=initialNotificationClient();var start=time.now().minusMinutes(10);
        new NotificationSpool(spool.toString()).writeCursor(start);
        String newer=initialNotificationEvent("FIRE",start.plusMinutes(2));
        initialNotificationWorker(client,spool).poll();
        String older=initialNotificationEvent("FIRE",start.plusMinutes(1));
        initialNotificationWorker(client,spool).poll();
        initialNotificationWorker(client,spool).poll();
        for(String id:List.of(newer,older))assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND status='SENT'",Long.class,id)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(2L);
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(2L);
    }
    @Test void disabledSmsDoesNotReserveCreditWhileVoiceCanNotifyIndependently(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var client=initialNotificationClient();
        org.mockito.Mockito.when(client.enabled()).thenReturn(false);
        var start=time.now().minusMinutes(10);
        new NotificationSpool(spool.toString()).writeCursor(start);
        String id=initialNotificationEvent("FIRE",start.plusMinutes(1));
        var worker=initialNotificationWorker(client,spool);worker.poll();worker.poll();
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE tenant_id='tenant-a' AND channel='SMS' AND kind IN ('CONSUME','REFUND')",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND channel='SMS' AND status='RESOURCE_UNAVAILABLE' AND provider_code='SMS_PROVIDER_NOT_READY'",Long.class,id)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND channel='VOICE' AND status='SENT'",Long.class,id)).isEqualTo(1L);
        org.mockito.Mockito.verify(client,org.mockito.Mockito.never()).sendSms(org.mockito.ArgumentMatchers.anyString(),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString());
    }
    @Test void legacyOverrideStopsBothChannelsWithoutRepurposingPendingAlarms(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var client=initialNotificationClient();
        var recipient=org.mockito.Mockito.mock(NotificationProviderService.class);
        org.mockito.Mockito.when(recipient.legacyOverrideActive()).thenReturn(true);
        var markers=new NotificationSpool(spool.toString());markers.writeCursor(time.now().minusMinutes(2));
        var second=contact("Second FIRE level","13800001239");
        String ruleId=jdbc.queryForObject("SELECT id FROM notification_rules WHERE tenant_id='tenant-a' AND name='FIRE initial notification' AND event_scope='FIRE'",String.class);
        for(String channel:List.of("SMS","VOICE","WECHAT"))jdbc.update("INSERT INTO notification_rule_receivers(tenant_id,rule_id,contact_id,level,channel) VALUES ('tenant-a',?,?,2,?)",ruleId,second.path("id").asText(),channel);
        var worker=new RealNotificationService(jdbc,phones,client,realResources,org.mockito.Mockito.mock(SuppressionCommands.class),providerAttempts,recipient,baseConfiguration,channelPolicies,time,new NotificationSpool(spool.toString()),true,org.mockito.Mockito.mock(AlarmSessionNotificationGate.class),org.mockito.Mockito.mock(com.fireplatform.notification.officialaccount.WechatOfficialAccountChannel.class),notificationRuntime(),new com.fireplatform.notification.NotificationRecipients(jdbc));
        String fire=initialNotificationEvent("FIRE",time.now().minusMinutes(1));
        worker.dispatchInitialAlarm("tenant-a",fire);
        String fault=initialNotificationEvent("FAULT",time.now().minusMinutes(1));
        worker.poll();
        assertThat(providerAttempts.list("tenant-a",1,20).items()).isEmpty();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE kind='CONSUME'",Long.class)).isZero();
        org.mockito.Mockito.verifyNoInteractions(client);
        org.mockito.Mockito.when(recipient.legacyOverrideActive()).thenReturn(false);
        org.mockito.Mockito.when(recipient.legacyOverrideClearedAt()).thenReturn(time.now());
        worker.poll();
        org.mockito.Mockito.verifyNoInteractions(client);
    }
    @Test void overlappingRulesSendOncePerNumberChannelAndRound(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var client=initialNotificationClient();
        String receiver=jdbc.queryForObject("SELECT id FROM notification_contacts WHERE tenant_id='tenant-a'",String.class);
        var overlap=ruleInput("Overlapping FIRE",List.of(Map.of("channel","SMS","contact_id",receiver,"level",1),Map.of("channel","VOICE","contact_id",receiver,"level",1)),0,0);
        call(HttpMethod.POST,"/notification-rules","tenant-a","overlap",overlap).andExpect(status().isCreated());
        assertThat(assurancePreview("device-a","?kind=FIRE","tenant-a").get("steps").size()).isEqualTo(2);
        new NotificationSpool(spool.toString()).writeCursor(time.now().minusMinutes(2));
        var worker=initialNotificationWorker(client,spool);
        var alarm=initialNotificationEvent("FIRE",time.now());
        worker.dispatchInitialAlarm("tenant-a",alarm);
        worker.poll();
        org.mockito.Mockito.verify(client).sendSms(org.mockito.ArgumentMatchers.eq("+8613800001238"),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString());
        org.mockito.Mockito.verify(client).sendVoice(org.mockito.ArgumentMatchers.eq("+8613800001238"),org.mockito.ArgumentMatchers.anyMap(),org.mockito.ArgumentMatchers.anyString());
        assertThat(jdbc.queryForList("SELECT settlement_state FROM notification_provider_attempts WHERE alarm_id=?",String.class,alarm)).containsExactly("CHARGED","CHARGED");
        String attempt=jdbc.queryForObject("SELECT id FROM notification_provider_attempts WHERE alarm_id=? AND channel='SMS'",String.class,alarm);
        var snapshot=jdbc.queryForObject("SELECT * FROM notification_provider_attempts WHERE id=?",(r,n)->
            new NotificationDeliveryReceiptCommands.Row(attempt,"tenant-a","device-a","SMS","SENT",r.getString("provider_id"),
                r.getString("destination_cipher"),r.getString("destination_nonce"),r.getString("destination_mac"),
                r.getObject("snapshot_send_date",LocalDate.class),r.getString("account_fingerprint"),r.getString("out_id")),attempt);
        var plan=new NotificationDeliveryReceiptCommands.Plan(snapshot,0,null,null,null);
        var delivered=new NotificationDeliveryReceiptCommands.ObservationPayload("DELIVERED",null,"3","OK",null,snapshot.providerId(),null,null,null,null,null,"repeat");
        receipts.applyScheduled(plan,delivered);
        receipts.applyScheduled(plan,delivered);
        var late=receipts.applyScheduled(plan,NotificationDeliveryReceiptCommands.refusal("PROVIDER_UNAVAILABLE"));
        assertThat(late.state()).isEqualTo("DELIVERED");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE reference=? AND kind='CONSUME'",Long.class,attempt)).isEqualTo(1);
        providerAttempts.finish(attempt,"FAILED","late",null);
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE kind='REFUND'",Long.class)).isZero();
    }

    @Test void pendingEscalationsCannotStarveLaterFirstDeliveries(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var client=initialNotificationClient();
        var first=jdbc.queryForObject("SELECT id FROM notification_contacts WHERE tenant_id='tenant-a'",String.class);
        var second=contact("Later receiver","13800001543");
        var rule=jdbc.queryForObject("SELECT id FROM notification_rules WHERE tenant_id='tenant-a'",String.class);
        jdbc.update("UPDATE notification_rules SET sms_escalation_interval_seconds=3600 WHERE id=?",rule);
        jdbc.update("INSERT INTO notification_rule_receivers(tenant_id,rule_id,contact_id,level,channel) VALUES ('tenant-a',?,?,2,'SMS')",rule,second.get("id").asText());
        var start=time.now().minusMinutes(2);
        new NotificationSpool(spool.toString()).writeCursor(start);
        for(int i=0;i<20;i++) initialNotificationEvent("FIRE",start.plusSeconds(i+1));
        var last=initialNotificationEvent("FIRE",start.plusMinutes(1));
        var worker=initialNotificationWorker(client,spool);
        worker.poll(); worker.poll(); worker.poll();
        assertThat(jdbc.queryForList("SELECT channel FROM notification_provider_attempts WHERE alarm_id=? AND contact_id=? AND status='SENT'",String.class,last,first)).containsExactlyInAnyOrder("SMS","VOICE");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE contact_id=?",Long.class,second.get("id").asText())).isZero();
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(21);
    }

    @Test void sameTimeFireAndFaultBatchesBeyondOnePageOnlyFireIsNotifiedAndCharged(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var client=initialNotificationClient();var start=time.now().minusMinutes(10);
        new NotificationSpool(spool.toString()).writeCursor(start);
        var fires=new ArrayList<String>();var faults=new ArrayList<String>();
        for(int i=0;i<21;i++){fires.add(initialNotificationEvent("FIRE",start.plusMinutes(1)));faults.add(initialNotificationEvent("FAULT",start.plusMinutes(1)));}
        var worker=initialNotificationWorker(client,spool);worker.poll();worker.poll();
        initialNotificationWorker(client,spool).poll();
        for(String id:fires)assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND status='SENT'",Long.class,id)).isEqualTo(2L);
        for(String id:faults)assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=?",Long.class,id)).isZero();
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(21L);
        assertThat(jdbc.queryForObject("SELECT voice_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'",Long.class)).isEqualTo(21L);
    }
    @Test void faultEvidenceNeverTriggersProviderAttemptsOrResourceReservation(@org.junit.jupiter.api.io.TempDir java.nio.file.Path spool)throws Exception{
        var one=contact("Fault receiver","13800001236");var receivers=List.<Map<String,Object>>of(Map.of("channel","SMS","contact_id",one.get("id").asText(),"level",1),Map.of("channel","VOICE","contact_id",one.get("id").asText(),"level",1));var rule=ruleInput("Explicit fault rule",receivers,0,0);rule.put("event_scope","FAULT");f.call(HttpMethod.POST,"/api/management/notification-rules",f.root,"tenant-a",UUID.randomUUID().toString(),rule).andExpect(status().isBadRequest());
        String fault=UUID.randomUUID().toString();var occurred=time.now().minusSeconds(10);
        jdbc.update("INSERT INTO legacy_ingest_events(id,tenant_id,device_id,kind,method,params_json,observed_at,created_at,business_code) VALUES (?,'tenant-a','device-a','FAULT','FAULT','{}',?,?,'LOW_BATTERY')",fault,occurred,occurred);
        jdbc.update("INSERT INTO alarm_configuration_outcomes(id,tenant_id,source_kind,source_id,event_type,configuration_revision,outcome_kind,outcome,detail_json,occurred_at) VALUES (?,'tenant-a','LEGACY_FAULT',?,'LOW_BATTERY',1,'SUBSCRIPTION','SUBSCRIBED','{}',?)",UUID.randomUUID().toString(),fault,occurred);
        var client=org.mockito.Mockito.mock(AliyunNotificationClient.class);var resources=org.mockito.Mockito.mock(NotificationResourceService.class);
        var suppression=org.mockito.Mockito.mock(SuppressionCommands.class);
        var worker=new RealNotificationService(jdbc,phones,client,resources,suppression,providerAttempts,providerService,baseConfiguration,channelPolicies,time,new NotificationSpool(spool.toString()),true,org.mockito.Mockito.mock(AlarmSessionNotificationGate.class),org.mockito.Mockito.mock(com.fireplatform.notification.officialaccount.WechatOfficialAccountChannel.class),notificationRuntime(),new com.fireplatform.notification.NotificationRecipients(jdbc));new NotificationSpool(spool.toString()).writeCursor(occurred.minusSeconds(1));worker.poll();worker.poll();
        org.mockito.Mockito.verifyNoInteractions(client,resources,suppression);
        assertThat(providerAttempts.list("tenant-a",1,20).items()).isEmpty();
        assertThat(jdbc.queryForObject("SELECT kind FROM legacy_ingest_events WHERE id=?",String.class,fault)).isEqualTo("FAULT");
    }

    JsonNode assurancePreview(String device,String query,String tenant)throws Exception{return f.body(f.call(HttpMethod.GET,"/api/management/notification-assurance/"+device+query,f.root,tenant,null,null).andExpect(status().isOk()));}
    JsonNode assuranceCoverage(String query,String tenant)throws Exception{return f.body(f.call(HttpMethod.GET,"/api/management/notification-assurance"+query,f.root,tenant,null,null).andExpect(status().isOk()));}
    JsonNode tenantContact(String tenant,String name,String phone,boolean enabled)throws Exception{return f.body(f.call(HttpMethod.POST,"/api/management/notification-contacts",f.root,tenant,UUID.randomUUID().toString(),contactInput(name,phone,enabled)).andExpect(status().isCreated()));}
    JsonNode scopedRule(String tenant,String name,String scope,List<JsonNode> contacts,int interval)throws Exception{var receivers=new ArrayList<Map<String,Object>>();for(int i=0;i<contacts.size();i++){receivers.add(Map.of("channel","SMS","contact_id",contacts.get(i).get("id").asText(),"level",i+1));receivers.add(Map.of("channel","VOICE","contact_id",contacts.get(i).get("id").asText(),"level",i+1));}var input=ruleInput(name,receivers,interval,interval);input.put("event_scope",scope);return f.body(f.call(HttpMethod.POST,"/api/management/notification-rules",f.root,tenant,UUID.randomUUID().toString(),input).andExpect(status().isCreated()));}
    void recharge(String tenant,String channel)throws Exception{f.call(HttpMethod.POST,"/api/management/notification-resources/recharge",f.root,tenant,UUID.randomUUID().toString(),Map.of("owner_type","ORGANIZATION","owner_id",tenant,"channel",channel,"quantity",10,"reference","Isolated assurance fixture")).andExpect(status().isOk());}
    Map<String,Object> assuranceState(){var state=new LinkedHashMap<String,Object>();for(String table:List.of("notification_provider_attempts","notification_resource_accounts","notification_resource_ledger"))state.put(table,jdbc.queryForList("SELECT * FROM "+table));return state;}
    void providerAttempt(String tenant,String device,String status){jdbc.update("INSERT INTO notification_provider_attempts(id,tenant_id,alarm_id,device_id,contact_id,channel,attempt_no,occurrence_key,status,created_at) VALUES (?,?,?,?,?, 'SMS',1,'INITIAL',?,?)",UUID.randomUUID().toString(),tenant,UUID.randomUUID().toString(),device,"contact-"+UUID.randomUUID(),status,time.now());}
    JsonNode coverageRow(JsonNode rows,String tenant){for(JsonNode row:rows)if(row.get("id").asText().equals(tenant))return row;throw new AssertionError("Missing coverage row for "+tenant);}
    @Test void assurancePreviewShowsRealFireAndFaultPathsWithoutProviderSendOrDebit()throws Exception{
        var fire=tenantContact("tenant-a","Fire receiver","13800001234",true);scopedRule("tenant-a","FIRE assurance rule","FIRE",List.of(fire),0);
        recharge("tenant-a","SMS");recharge("tenant-a","VOICE");
        var before=assuranceState();
        var firePath=assurancePreview("device-a","?kind=FIRE","tenant-a");
        assertThat(firePath.get("sms").asLong()).isEqualTo(10);
        assertThat(firePath.get("voice").asLong()).isEqualTo(10);
        var fireSteps=firePath.get("steps");
        assertThat(fireSteps.size()).isEqualTo(2);
        assertThat(fireSteps.findValuesAsText("channel")).containsExactlyInAnyOrder("SMS","VOICE");
        assertThat(fireSteps.findValuesAsText("rule")).containsOnly("FIRE assurance rule");
        assertThat(fireSteps.findValuesAsText("recipient")).allSatisfy(recipient->assertThat(recipient).contains("Fire receiver","138****1234"));
        var faultPath=assurancePreview("device-a","?kind=FAULT&code=LOW_BATTERY","tenant-a");
        assertThat(faultPath.get("applicable").asBoolean()).isFalse();
        assertThat(faultPath.get("eligibility").asText()).isEqualTo("NOT_APPLICABLE");
        assertThat(faultPath.get("sms").isNull()).isTrue();
        assertThat(faultPath.get("voice").isNull()).isTrue();
        assertThat(faultPath.get("steps").size()).isZero();
        assertThat(faultPath.get("checks").toString()).contains("仅平台展示");
        assertThat(assurancePreview("device-a","?kind=FAULT","tenant-a").get("eligibility").asText()).isEqualTo("NOT_APPLICABLE");
        assuranceCoverage("","tenant-a");
        assertThat(assuranceState()).isEqualTo(before);
    }
    @Test void assurancePreviewOmitsDisabledContactsSuppressionAndMissingResourcesReadOnly()throws Exception{
        var receiver=tenantContact("tenant-a","Primary receiver","13800001236",true);scopedRule("tenant-a","FIRE assurance rule","FIRE",List.of(receiver),0);
        recharge("tenant-a","SMS");recharge("tenant-a","VOICE");
        var funded=assuranceState();
        assertThat(assurancePreview("device-a","?kind=FIRE","tenant-a").get("steps").size()).isEqualTo(2);
        var disabled=contactInput("Primary receiver","13800001236",false);disabled.put("expected_revision",0);
        f.call(HttpMethod.PUT,"/api/management/notification-contacts/"+receiver.get("id").asText(),f.root,"tenant-a","assurance-disable-contact",disabled).andExpect(status().isOk());
        var withoutContact=assurancePreview("device-a","?kind=FIRE","tenant-a");
        assertThat(withoutContact.get("steps").isEmpty()).isTrue();
        assertThat(withoutContact.get("blockers").toString()).contains("没有匹配的启用规则与有效接收人");
        assertThat(withoutContact.get("sms").asLong()).isEqualTo(10);
        var enabled=contactInput("Primary receiver","13800001236",true);enabled.put("expected_revision",1);
        f.call(HttpMethod.PUT,"/api/management/notification-contacts/"+receiver.get("id").asText(),f.root,"tenant-a","assurance-enable-contact",enabled).andExpect(status().isOk());
        assertThat(assurancePreview("device-a","?kind=FIRE","tenant-a").get("steps").size()).isEqualTo(2);
        var suppression=new HashMap<String,Object>();suppression.put("scope","DEVICES");suppression.put("device_ids",List.of("device-a"));suppression.put("fire_confirmed",true);suppression.put("reason","Isolated suppression fixture");suppression.put("ends_at",time.now().plusHours(1).toString());
        f.call(HttpMethod.POST,"/api/management/suppressions",f.root,"tenant-a",UUID.randomUUID().toString(),suppression).andExpect(status().isOk());
        assertThat(assurancePreview("device-a","?kind=FIRE","tenant-a").get("blockers").toString()).contains("当前单位或设备屏蔽生效");
        jdbc.update("DELETE FROM user_permissions WHERE user_id='bootstrap-admin' AND permission='suppressions:read'");
        var blind=assurancePreview("device-a","?kind=FIRE","tenant-a");
        assertThat(blind.get("blockers").toString()).doesNotContain("当前单位或设备屏蔽生效");
        assertThat(blind.get("checks").toString()).contains("无权核对通知屏蔽");
        jdbc.update("INSERT INTO user_permissions(user_id,permission) VALUES ('bootstrap-admin','suppressions:read')");
        jdbc.update("DELETE FROM suppression_changes");jdbc.update("DELETE FROM device_suppression_members");jdbc.update("DELETE FROM device_suppressions");
        assertThat(assuranceState()).isEqualTo(funded);
        jdbc.update("DELETE FROM notification_resource_ledger");jdbc.update("DELETE FROM notification_resource_orders");jdbc.update("DELETE FROM notification_resource_accounts");
        var empty=assuranceState();
        var missing=assurancePreview("device-a","?kind=FIRE","tenant-a");
        assertThat(missing.get("sms").asLong()).isZero();
        assertThat(missing.get("voice").asLong()).isZero();
        var missingSteps=missing.get("steps");
        assertThat(missingSteps.size()).isEqualTo(2);
        for(JsonNode step:missingSteps)assertThat(step.get("blockers").toString()).contains("可用次数不足");
        assertThat(assuranceState()).isEqualTo(empty);
    }
    @Test void debitPolicyRequiresExplicitUnitCasAndPermissionAndLeavesOtherUnitsAlone() throws Exception {
        String path="/notification-resources/debit-policy";
        var change=Map.of("top_down",true,"fallback",false,"expected_revision",0);
        call(HttpMethod.PUT,path,null,"no-unit",change).andExpect(status().isBadRequest());
        var saved=f.body(call(HttpMethod.PUT,path,"tenant-a","debit-1",change).andExpect(status().isOk()));
        assertThat(saved.get("revision").asLong()).isOne();
        assertThat(f.body(call(HttpMethod.PUT,path,"tenant-a","debit-1",change).andExpect(status().isOk()))).isEqualTo(saved);
        call(HttpMethod.PUT,path,"tenant-a","debit-stale",change).andExpect(status().isConflict());
        assertThat(f.body(call(HttpMethod.GET,path,"tenant-b",null,null).andExpect(status().isOk())).get("top_down").asBoolean()).isFalse();
        jdbc.update("DELETE FROM user_permissions WHERE user_id='bootstrap-admin' AND permission='notification-resources:write'");
        call(HttpMethod.PUT,path,"tenant-a","debit-1",change).andExpect(status().isForbidden());
    }

    @Test void coverageSeparatesApplicableChannelsAndHonorsThePointFallbackPolicy() throws Exception {
        initialNotificationFixtures();
        jdbc.update("UPDATE notification_channel_policies SET voice_enabled=FALSE WHERE tenant_id='tenant-a'");
        jdbc.update("UPDATE devices SET place_id=? WHERE id='device-a'",f.placeId);
        jdbc.update("INSERT INTO notification_resource_accounts(id,tenant_id,owner_type,owner_id,owner_name,sms_total,voice_total) VALUES ('low','tenant-a','PLACE',?,'Low',49,0)",f.placeId);
        var covered=assuranceCoverage("","tenant-a").get(0);
        assertThat(covered.get("sms").asLong()).isEqualTo(149);
        assertThat(covered.get("voice").isNull()).isTrue();
        jdbc.update("UPDATE tenants SET notification_fallback=FALSE WHERE id='tenant-a'");
        assertThat(assuranceCoverage("","tenant-a").at("/0/sms").asLong()).isEqualTo(49);
        jdbc.update("UPDATE tenants SET notification_top_down=TRUE WHERE id='tenant-a'");
        assertThat(assuranceCoverage("","tenant-a").at("/0/sms").asLong()).isEqualTo(100);
    }

    @Test void uncoveredDevicesAreScopedAndNoBalancePermissionIsNotZero() throws Exception {
        var endpoint="/notification-assurance/uncovered";
        var unit=coverageRow(assuranceCoverage("","tenant-a"),"tenant-a");
        var gaps=f.body(call(HttpMethod.GET,endpoint,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(gaps.get("total").asLong()).isEqualTo(unit.get("missing").asLong());
        assertThat(gaps.findValuesAsText("id")).contains("device-a").doesNotContain("device-b");
        var receiver=contact("Priority","13800001655");
        scopedRule("tenant-a","Only A","FIRE",List.of(receiver),0);
        assertThat(f.body(call(HttpMethod.GET,endpoint,"tenant-a",null,null).andExpect(status().isOk())).get("total").asLong()).isZero();
        jdbc.update("DELETE FROM user_permissions WHERE user_id='bootstrap-admin' AND permission='notification-resources:read'");
        assertThat(assuranceCoverage("","tenant-a").at("/0/sms").isNull()).isTrue();
    }

    @Test void assuranceCoverageCountsOnlyFireRecipientsPerGrantedUnit()throws Exception{
        var fire=tenantContact("tenant-a","Fire contact","13800001241",true);scopedRule("tenant-a","FIRE coverage rule","FIRE",List.of(fire),0);
        var fault=tenantContact("tenant-a","Fault contact","13800001242",true);
        var disabled=tenantContact("tenant-a","Disabled contact","13800001243",true);scopedRule("tenant-a","Disabled FIRE rule","FIRE",List.of(disabled),0);
        var disable=contactInput("Disabled contact","13800001243",false);disable.put("expected_revision",0);
        f.call(HttpMethod.PUT,"/api/management/notification-contacts/"+disabled.get("id").asText(),f.root,"tenant-a","coverage-disable",disable).andExpect(status().isOk());
        var other=tenantContact("tenant-b","Other unit contact","13800001244",true);scopedRule("tenant-b","Other unit FIRE rule","FIRE",List.of(other),0);
        providerAttempt("tenant-a","device-a","FAILED");providerAttempt("tenant-a","device-a","RESOURCE_UNAVAILABLE");providerAttempt("tenant-a","device-a","UNKNOWN");providerAttempt("tenant-a","device-a","SENT");
        providerAttempt("tenant-b","device-b","FAILED");
        var before=assuranceState();
        var all=f.body(f.call(HttpMethod.GET,"/api/management/notification-assurance",f.root,null,null,null).andExpect(status().isOk()));
        assertThat(all.findValuesAsText("id")).contains("tenant-a","tenant-b");
        var a=coverageRow(all,"tenant-a");var b=coverageRow(all,"tenant-b");
        assertThat(a.get("contacts").asLong()).isEqualTo(2);
        assertThat(a.get("fire").asLong()).isEqualTo(1);
        assertThat(a.has("fault")).isFalse();
        assertThat(a.get("failures").asLong()).isEqualTo(2);
        assertThat(a.get("unknown").asLong()).isEqualTo(1);
        assertThat(b.get("contacts").asLong()).isEqualTo(1);
        assertThat(b.get("fire").asLong()).isEqualTo(1);
        assertThat(b.get("failures").asLong()).isEqualTo(1);
        assertThat(b.get("unknown").asLong()).isZero();
        var onlyA=assuranceCoverage("","tenant-a");
        assertThat(onlyA.size()).isEqualTo(1);
        assertThat(onlyA.at("/0/id").asText()).isEqualTo("tenant-a");
        assertThat(onlyA.at("/0/failures").asLong()).isEqualTo(2);
        assertThat(onlyA.at("/0/unknown").asLong()).isEqualTo(1);
        assertThat(f.body(f.call(HttpMethod.GET,"/api/management/notification-assurance?scope_selected=true&scope_tenant_ids=&scope_place_ids=",f.root,null,null,null).andExpect(status().isOk())).size()).isZero();
        jdbc.update("DELETE FROM user_permissions WHERE user_id='bootstrap-admin' AND permission='notification-resources:read'");
        var hidden=assuranceCoverage("","tenant-a");
        assertThat(hidden.at("/0/failures").isNull()).isTrue();
        assertThat(hidden.at("/0/unknown").isNull()).isTrue();
        assertThat(assuranceState()).isEqualTo(before);
    }
    @Test void assurancePreviewKeepsUnitDeviceIsolationAndCurrentReadPermissions()throws Exception{
        jdbc.update("INSERT INTO devices(id,tenant_id,name,device_eui,model,address,physical_state,is_simulated) VALUES ('device-sim','tenant-a','Simulated device','sim-eui','legacy-model','A','UNKNOWN',TRUE)");
        f.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=FIRE",null,null,null,null).andExpect(status().isUnauthorized());
        f.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=FIRE",f.root,null,null,null).andExpect(status().isBadRequest());
        f.call(HttpMethod.GET,"/api/management/notification-assurance/device-b?kind=FIRE",f.root,"tenant-a",null,null).andExpect(status().isNotFound());
        f.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=FIRE",f.root,"tenant-b",null,null).andExpect(status().isNotFound());
        f.call(HttpMethod.GET,"/api/management/notification-assurance/device-sim?kind=FIRE",f.root,"tenant-a",null,null).andExpect(status().isNotFound());
        f.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=NORMAL",f.root,"tenant-a",null,null).andExpect(status().isBadRequest());
        f.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=FAULT&code="+"x".repeat(101),f.root,"tenant-a",null,null).andExpect(status().isBadRequest());
        String customer=f.login("customer-a",INITIAL,"customer");
        f.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=FIRE",customer,"tenant-a",null,null).andExpect(status().isForbidden());
        jdbc.update("DELETE FROM user_permissions WHERE user_id='bootstrap-admin' AND permission='notification-config:read'");
        f.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=FIRE",f.root,"tenant-a",null,null).andExpect(status().isForbidden());
        jdbc.update("INSERT INTO user_permissions(user_id,permission) VALUES ('bootstrap-admin','notification-config:read')");
        jdbc.update("DELETE FROM user_permissions WHERE user_id='bootstrap-admin' AND permission='device:read'");
        f.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=FIRE",f.root,"tenant-a",null,null).andExpect(status().isForbidden());
        jdbc.update("INSERT INTO user_permissions(user_id,permission) VALUES ('bootstrap-admin','device:read')");
        jdbc.update("DELETE FROM user_permissions WHERE user_id='bootstrap-admin' AND permission='notification-resources:read'");
        var noBalance=f.body(f.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=FIRE",f.root,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(noBalance.get("sms").isNull()).isTrue();
        assertThat(noBalance.get("voice").isNull()).isTrue();
        assertThat(noBalance.get("checks").toString()).contains("无权核对短信、语音余额");
        jdbc.update("DELETE FROM user_tenant_grants WHERE user_id='bootstrap-admin' AND tenant_id='tenant-a'");
        f.call(HttpMethod.GET,"/api/management/notification-assurance/device-a?kind=FIRE",f.root,"tenant-a",null,null).andExpect(status().isForbidden());
    }
}
