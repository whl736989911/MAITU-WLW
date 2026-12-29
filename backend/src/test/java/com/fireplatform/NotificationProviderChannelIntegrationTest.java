package com.fireplatform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.notification.NotificationProviderService;
import com.fireplatform.transport.AliyunNotificationClient;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.DefaultApplicationArguments;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.http.HttpMethod;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

@SpringBootTest(properties={"app.roles=all","app.storage=h2-dev","fire.notification.real-enabled=false","spring.datasource.url=jdbc:h2:mem:notification-provider-channeltests;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class NotificationProviderChannelIntegrationTest {
    static final String INITIAL="Initial-"+UUID.randomUUID(), PASSWORD="Changed-"+UUID.randomUUID();
    @DynamicPropertySource static void environment(DynamicPropertyRegistry r) {
        r.add("APP_BOOTSTRAP_USERNAME",()->"admin"); r.add("APP_BOOTSTRAP_PASSWORD",()->INITIAL);
        r.add("APP_NOTIFICATION_CONTACT_KEY",()->"MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=");
    }
    @Autowired MockMvc mvc; @Autowired ObjectMapper json; @Autowired JdbcTemplate jdbc; @Autowired Bootstrap bootstrap;
    @Autowired NotificationProviderService providers;
    @MockBean AliyunNotificationClient client;
    String root;

    @BeforeEach void reset() throws Exception {
        N04TestScopes.clear(jdbc);
        for(String table:List.of("notification_channel_test_attempts","notification_provider_attempts","notification_resource_ledger","notification_resource_orders","notification_resource_accounts","notification_recharge_grants","notification_recharge_policy","identity_command_records","idempotency_records","sessions","user_permissions","user_tenant_grants","app_users","audit_log")) jdbc.update("DELETE FROM "+table);
        jdbc.update("UPDATE notification_provider_config SET sms_enabled=FALSE,voice_enabled=FALSE,sms_sign_name=NULL,sms_template_code=NULL,tts_code=NULL,tts_called_show_number=NULL,access_key_id=NULL,access_key_secret_cipher=NULL,access_key_secret_nonce=NULL,access_key_secret_masked=NULL,test_mode_enabled=FALSE,test_phone_cipher=NULL,test_phone_nonce=NULL,test_phone_masked=NULL,legacy_override_cleared_at=NULL,legacy_override_cleared_by=NULL,revision=revision+1,updated_by=NULL WHERE id=1");
        bootstrap.run(new DefaultApplicationArguments());
        root=login("admin",INITIAL,"management");
        call(HttpMethod.POST,"/api/auth/change-password",root,null,null,Map.of("current_password",INITIAL,"new_password",PASSWORD)).andExpect(status().isNoContent());
        root=login("admin",PASSWORD,"management");
        org.mockito.Mockito.when(client.enabled()).thenReturn(true);
        org.mockito.Mockito.when(client.voiceReady()).thenReturn(true);
        org.mockito.Mockito.when(client.accountFingerprint()).thenReturn("provider-account-fingerprint");
        org.mockito.Mockito.when(client.queryReady()).thenReturn(true);
        org.mockito.Mockito.when(client.sendSms(anyString(),anyMap(),anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED,"sms-provider-id","OK","accepted"));
        org.mockito.Mockito.when(client.sendVoice(anyString(),anyMap(),anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED,"voice-provider-id","OK","accepted"));
    }
    ResultActions call(HttpMethod method,String path,String token,String tenant,String key,Object input) throws Exception {
        var builder=request(method,path); if(token!=null) builder.header("Authorization","Bearer "+token); if(tenant!=null) builder.header("X-Tenant-Id",tenant); if(key!=null) builder.header("Idempotency-Key",key);
        if(input!=null) builder.contentType("application/json").content(json.writeValueAsString(input));
        return mvc.perform(builder);
    }
    JsonNode body(ResultActions result) throws Exception { return json.readTree(result.andReturn().getResponse().getContentAsString()); }
    String login(String name,String password,String audience) throws Exception { return body(call(HttpMethod.POST,"/api/auth/login",null,null,null,Map.of("username",name,"password",password,"audience",audience)).andExpect(status().isOk())).get("access_token").asText(); }
    long revision() { return jdbc.queryForObject("SELECT revision FROM notification_provider_config WHERE id=1",Long.class); }
    Map<String,Object> providerBody(boolean sms,boolean voice,String accessKeyId,String accessKeySecret) {
        var m=new HashMap<String,Object>();
        m.put("sms_enabled",sms); m.put("voice_enabled",voice); m.put("sms_sign_name","测试签名"); m.put("sms_template_code","SMS_TEST"); m.put("tts_code","TTS_TEST");
        m.put("tts_called_show_number",null); m.put("sms_endpoint","https://dysmsapi.aliyuncs.com/"); m.put("voice_endpoint","https://dyvmsapi.aliyuncs.com/");
        m.put("access_key_id",accessKeyId); m.put("access_key_secret",accessKeySecret); m.put("expected_revision",revision()); return m;
    }
    Map<String,Object> testBody(String channel,String phone,Boolean confirmed) {
        var m=new HashMap<String,Object>(); m.put("channel",channel); m.put("phone",phone); if(confirmed!=null) m.put("confirmed",confirmed); return m;
    }

    @Test void legacyOverrideRequiresExplicitConfirmationAndRecordsClearBoundary() throws Exception {
        jdbc.update("UPDATE notification_provider_config SET test_mode_enabled=TRUE,test_phone_cipher='legacy-cipher',test_phone_nonce='legacy-nonce',test_phone_masked='****2408' WHERE id=1");
        assertThat(providers.legacyOverrideActive()).isTrue();
        assertThat(providers.legacyOverrideClearedAt()).isNull();
        var before=body(call(HttpMethod.GET,"/api/management/notification-provider",root,null,null,null).andExpect(status().isOk()));
        assertThat(before.get("legacy_override_active").asBoolean()).isTrue();
        assertThat(before.has("test_mode_enabled")).isFalse();
        assertThat(before.has("test_phone_masked")).isFalse();
        var beforeStatus=body(call(HttpMethod.GET,"/api/management/notification-provider/status",root,null,null,null).andExpect(status().isOk()));
        assertThat(beforeStatus.get("legacy_override_active").asBoolean()).isTrue();
        assertThat(beforeStatus.has("test_mode_enabled")).isFalse();
        assertThat(beforeStatus.has("test_phone_masked")).isFalse();

        var unconfirmed=providerBody(false,false,null,null);
        call(HttpMethod.PUT,"/api/management/notification-provider",root,null,null,unconfirmed).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("LEGACY_OVERRIDE_CLEAR_UNCONFIRMED"));
        assertThat(jdbc.queryForObject("SELECT test_mode_enabled FROM notification_provider_config WHERE id=1",Boolean.class)).isTrue();
        assertThat(jdbc.queryForObject("SELECT test_phone_masked FROM notification_provider_config WHERE id=1",String.class)).isEqualTo("****2408");

        var legacyPayload=providerBody(false,false,null,null); legacyPayload.put("test_mode_enabled",false); legacyPayload.put("test_phone","13800001233");
        call(HttpMethod.PUT,"/api/management/notification-provider",root,null,null,legacyPayload).andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject("SELECT test_mode_enabled FROM notification_provider_config WHERE id=1",Boolean.class)).isTrue();

        var confirmed=providerBody(false,false,null,null); confirmed.put("confirm_legacy_override_clear",true);
        var cleared=body(call(HttpMethod.PUT,"/api/management/notification-provider",root,null,null,confirmed).andExpect(status().isOk()));
        assertThat(cleared.get("legacy_override_active").asBoolean()).isFalse();
        assertThat(cleared.get("legacy_override_cleared_at").isNull()).isFalse();
        assertThat(providers.legacyOverrideActive()).isFalse();
        OffsetDateTime boundary=providers.legacyOverrideClearedAt();
        assertThat(boundary).isNotNull();
        assertThat(jdbc.queryForObject("SELECT legacy_override_cleared_by FROM notification_provider_config WHERE id=1",String.class)).isNotBlank();
        assertThat(jdbc.queryForObject("SELECT test_mode_enabled FROM notification_provider_config WHERE id=1",Boolean.class)).isFalse();
        assertThat(jdbc.queryForObject("SELECT test_phone_cipher FROM notification_provider_config WHERE id=1",String.class)).isEqualTo("legacy-cipher");
        assertThat(jdbc.queryForObject("SELECT test_phone_masked FROM notification_provider_config WHERE id=1",String.class)).isEqualTo("****2408");
        var statusView=body(call(HttpMethod.GET,"/api/management/notification-provider/status",root,null,null,null).andExpect(status().isOk()));
        assertThat(statusView.get("legacy_override_active").asBoolean()).isFalse();
        assertThat(statusView.has("test_mode_enabled")).isFalse();
        assertThat(statusView.has("test_phone_masked")).isFalse();

        call(HttpMethod.PUT,"/api/management/notification-provider",root,null,null,providerBody(false,false,null,null)).andExpect(status().isOk());
        assertThat(providers.legacyOverrideClearedAt()).isEqualTo(boundary);
    }

    @Test void manualChannelTestNeedsTargetConfirmationIdempotencyAndLeavesCustomerQuotaUntouched() throws Exception {
        call(HttpMethod.PUT,"/api/management/notification-provider",root,null,null,providerBody(true,true,"ak-id","ak-secret")).andExpect(status().isOk());
        jdbc.update("UPDATE notification_provider_config SET test_phone_cipher='legacy-cipher',test_phone_nonce='legacy-nonce',test_phone_masked='****2408' WHERE id=1");
        int accountsBefore=count("notification_resource_accounts"), ledgerBefore=count("notification_resource_ledger"), attemptsBefore=count("notification_provider_attempts");

        call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,null,testBody("SMS","13800001234",true)).andExpect(status().isBadRequest());
        var key=UUID.randomUUID().toString();
        call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,key,testBody("SMS","13800001234",false)).andExpect(status().isBadRequest());
        call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,key,testBody("SMS","13800001234",null)).andExpect(status().isBadRequest());
        verify(client,never()).sendSms(anyString(),anyMap(),anyString());

        var first=body(call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,key,testBody("SMS","13800001234",true)).andExpect(status().isOk()));
        assertThat(first.get("acceptance").asText()).isEqualTo("ACCEPTED");
        assertThat(first.get("final_result").asText()).isEqualTo("UNCONFIRMED");
        assertThat(first.get("destination_masked").asText()).isEqualTo("138****1234");
        assertThat(first.get("provider_id").asText()).isEqualTo("sms-provider-id");
        assertThat(first.get("replayed").asBoolean()).isFalse();
        assertThat(first.get("provider_config_revision").asLong()).isPositive();
        String id=first.get("id").asText();
        verify(client,times(1)).sendSms(eq("+8613800001234"),anyMap(),anyString());
        verify(client,never()).sendSms(eq("+8618896992408"),anyMap(),anyString());

        var replay=body(call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,key,testBody("SMS","13800001234",true)).andExpect(status().isOk()));
        assertThat(replay.get("id").asText()).isEqualTo(id);
        assertThat(replay.get("replayed").asBoolean()).isTrue();
        verify(client,times(1)).sendSms(anyString(),anyMap(),anyString());
        call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,key,testBody("SMS","13800001235",true)).andExpect(status().isConflict());
        verify(client,times(1)).sendSms(anyString(),anyMap(),anyString());

        org.mockito.Mockito.when(client.sendSms(anyString(),anyMap(),anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.UNKNOWN,"ambiguous-provider-id","PROVIDER_RESULT_UNKNOWN","厂商受理结果未知，请勿自动重发"));
        var unknownKey=UUID.randomUUID().toString();
        var unknown=body(call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,unknownKey,testBody("SMS","13800001236",true)).andExpect(status().isOk()));
        assertThat(unknown.get("acceptance").asText()).isEqualTo("UNKNOWN");
        assertThat(unknown.get("final_result").asText()).isEqualTo("UNCONFIRMED");
        assertThat(unknown.get("provider_id").asText()).isEqualTo("ambiguous-provider-id");
        verify(client,times(2)).sendSms(anyString(),anyMap(),anyString());
        var unknownReplay=body(call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,unknownKey,testBody("SMS","13800001236",true)).andExpect(status().isOk()));
        assertThat(unknownReplay.get("id").asText()).isEqualTo(unknown.get("id").asText());
        assertThat(unknownReplay.get("replayed").asBoolean()).isTrue();
        verify(client,times(2)).sendSms(anyString(),anyMap(),anyString());

        org.mockito.Mockito.when(client.sendVoice(anyString(),anyMap(),anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.REJECTED,null,"INVALID_NUMBER","号码格式被拒绝"));
        var rejected=body(call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,UUID.randomUUID().toString(),testBody("VOICE","13900001234",true)).andExpect(status().isOk()));
        assertThat(rejected.get("acceptance").asText()).isEqualTo("REJECTED");
        assertThat(rejected.get("final_result").asText()).isEqualTo("FAILED");
        verify(client,times(1)).sendVoice(eq("+8613900001234"),anyMap(),anyString());

        var listed=body(call(HttpMethod.GET,"/api/management/notification-provider/tests?page=1",root,null,null,null).andExpect(status().isOk()));
        assertThat(listed.get("total").asLong()).isEqualTo(3);
        assertThat(listed.get("items").size()).isEqualTo(3);
        assertThat(listed.at("/items/0/id").asText()).isNotBlank();
        assertThat(listed.at("/items/0/actor_username").asText()).isEqualTo("admin");
        assertThat(listed.toString()).doesNotContain("13800001234","13800001236","13900001234","legacy-cipher","ak-secret");
        assertThat(count("notification_resource_accounts")).isEqualTo(accountsBefore);
        assertThat(count("notification_resource_ledger")).isEqualTo(ledgerBefore);
        assertThat(count("notification_provider_attempts")).isEqualTo(attemptsBefore);
    }

    @Test void manualChannelTestReceiptQueryIsPlatformPermissionScopedAndNeverResends() throws Exception {
        call(HttpMethod.PUT,"/api/management/notification-provider",root,null,null,providerBody(true,true,"ak-id","ak-secret")).andExpect(status().isOk());
        var created=body(call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,UUID.randomUUID().toString(),testBody("SMS","13800001234",true)).andExpect(status().isOk()));
        String id=created.get("id").asText();
        assertThat(created.get("receipt_state").asText()).isEqualTo("UNCONFIRMED");
        assertThat(created.get("receipt_queries").asInt()).isZero();
        String receiptPath="/api/management/notification-provider/tests/"+id+"/receipt";
        call(HttpMethod.POST,receiptPath,null,null,null,null).andExpect(status().isUnauthorized());
        call(HttpMethod.POST,receiptPath,root,"tenant-a",null,null).andExpect(status().isBadRequest());
        jdbc.update("DELETE FROM user_permissions WHERE user_id='bootstrap-admin' AND permission='notification-delivery:reconcile'");
        try { call(HttpMethod.POST,receiptPath,root,null,null,null).andExpect(status().isForbidden()); }
        finally { jdbc.update("INSERT INTO user_permissions(user_id,permission) VALUES ('bootstrap-admin','notification-delivery:reconcile')"); }

        org.mockito.Mockito.when(client.accountFingerprint()).thenReturn("other-account");
        var mismatch=body(call(HttpMethod.POST,receiptPath,root,null,null,null).andExpect(status().isOk()));
        assertThat(mismatch.get("receipt_state").asText()).isEqualTo("UNCONFIRMED");
        assertThat(mismatch.get("receipt_reason").asText()).isEqualTo("ACCOUNT_MISMATCH");
        assertThat(mismatch.get("receipt_queries").asInt()).isEqualTo(1);
        verify(client,never()).querySms(anyString(),anyString(),any(LocalDate.class),anyInt(),anyInt());

        org.mockito.Mockito.when(client.accountFingerprint()).thenReturn("provider-account-fingerprint");
        org.mockito.Mockito.when(client.querySms(eq("+8613800001234"),eq("sms-provider-id"),any(LocalDate.class),eq(10),eq(1)))
            .thenReturn(new AliyunNotificationClient.SmsQuery(true,"OK","ok","query-request-1",1,List.of(new AliyunNotificationClient.SmsDetail("sms-provider-id",null,"138****1234",3,"DELIVERED","SMS_TEST","send-at","receive-at"))));
        var delivered=body(call(HttpMethod.POST,receiptPath,root,null,null,null).andExpect(status().isOk()));
        assertThat(delivered.get("receipt_state").asText()).isEqualTo("DELIVERED");
        assertThat(delivered.get("final_result").asText()).isEqualTo("DELIVERED");
        assertThat(delivered.get("receipt_reason").isNull()).isTrue();
        assertThat(delivered.get("receipt_checked_at").isNull()).isFalse();
        assertThat(delivered.get("receipt_queries").asInt()).isEqualTo(2);
        LocalDate sendDate=jdbc.queryForObject("SELECT snapshot_send_date FROM notification_channel_test_attempts WHERE id=?",LocalDate.class,id);
        assertThat(sendDate).isBetween(LocalDate.now(ZoneId.of("Asia/Shanghai")).minusDays(1),LocalDate.now(ZoneId.of("Asia/Shanghai")));
        verify(client,times(1)).querySms("+8613800001234","sms-provider-id",sendDate,10,1);

        var repeat=body(call(HttpMethod.POST,receiptPath,root,null,null,null).andExpect(status().isOk()));
        assertThat(repeat.get("receipt_state").asText()).isEqualTo("DELIVERED");
        assertThat(repeat.get("receipt_queries").asInt()).isEqualTo(2);
        verify(client,times(1)).querySms(anyString(),anyString(),any(LocalDate.class),anyInt(),anyInt());
        verify(client,times(1)).sendSms(anyString(),anyMap(),anyString());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_channel_test_receipt_observations WHERE attempt_id=?",Integer.class,id)).isEqualTo(2);
        call(HttpMethod.POST,"/api/management/notification-provider/tests/missing/receipt",root,null,null,null).andExpect(status().isNotFound());
    }

    @Test void disabledChannelOrMissingExplicitPhoneDoesNotAttemptOrRecord() throws Exception {
        call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,UUID.randomUUID().toString(),testBody("SMS","13800001234",true)).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("PROVIDER_DISABLED"));
        call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,UUID.randomUUID().toString(),testBody("VOICE","13800001234",true)).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("VOICE_DISABLED"));
        call(HttpMethod.POST,"/api/management/notification-provider/test",root,null,UUID.randomUUID().toString(),testBody("SMS","   ",true)).andExpect(status().isBadRequest());
        verify(client,never()).sendSms(anyString(),anyMap(),anyString());
        verify(client,never()).sendVoice(anyString(),anyMap(),anyString());
        assertThat(count("notification_channel_test_attempts")).isZero();
    }

    private int count(String table) { return jdbc.queryForObject("SELECT COUNT(*) FROM "+table,Integer.class); }
}
