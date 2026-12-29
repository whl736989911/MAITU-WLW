package com.fireplatform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.alarm.AlarmLifecycle;
import com.fireplatform.alarmgroup.AlarmSessionNotificationGate;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.configuration.AlarmBaseConfigurationQueries;
import com.fireplatform.configuration.DatabaseTime;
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
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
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

@SpringBootTest(properties={
    "app.roles=all",
    "app.generic-ingest-enabled=true",
    "app.storage=h2-dev",
    "app.notification-contact-key=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
    "spring.datasource.url=jdbc:h2:mem:alarm-notification-round;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1;LOCK_TIMEOUT=10000"
})
@AutoConfigureMockMvc @ActiveProfiles("test")
class AlarmNotificationRoundIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry registry) { IngestionIntegrationTest.environment(registry); }

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired Bootstrap bootstrap;
    @Autowired JsonPointerParser parser;
    @Autowired AlarmLifecycle lifecycle;
    @Autowired AlarmSessionNotificationGate gate;
    @Autowired ContactPhoneStorage phones;
    @Autowired NotificationResourceService resources;
    @Autowired NotificationProviderAttemptService attempts;
    @Autowired NotificationChannelPolicyService channelPolicies;
    @Autowired AlarmBaseConfigurationQueries baseConfiguration;
    @Autowired DatabaseTime time;

    IngestionIntegrationTest fixture;
    TransactionTemplate transactions;

    @BeforeEach void reset() throws Exception {
        NotificationIntegrationTest.clear(jdbc);
        fixture = new IngestionIntegrationTest();
        fixture.mvc = mvc;
        fixture.json = json;
        fixture.jdbc = jdbc;
        fixture.bootstrap = bootstrap;
        fixture.parser = parser;
        fixture.reset();
        transactions = new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
    }

    void notificationFixtures() {
        var phone = phones.protect("tenant-a", phones.normalize("13800001234"));
        jdbc.update("INSERT INTO notification_contacts(id,tenant_id,name,contact_type,phone_cipher,phone_nonce,phone_masked,phone_mac,enabled,revision,created_at) VALUES ('contact-1','tenant-a','Round contact','FIRE_RESPONSIBLE',?,?,?,?,TRUE,0,?)",
            phone.cipher(), phone.nonce(), phone.masked(), phone.mac(), time.now());
        jdbc.update("INSERT INTO notification_rules(id,tenant_id,name,enabled,event_scope,escalation_interval_seconds,sms_escalation_interval_seconds,voice_escalation_interval_seconds,created_at) VALUES ('rule-1','tenant-a','Round rule',TRUE,'FIRE',NULL,0,0,?)", time.now());
        jdbc.update("INSERT INTO notification_rule_receivers(tenant_id,rule_id,contact_id,level,channel) VALUES ('tenant-a','rule-1','contact-1',1,'SMS'),('tenant-a','rule-1','contact-1',1,'VOICE')");
        jdbc.update("INSERT INTO notification_channel_policies(id,tenant_id,scope_type,scope_key,place_id,sms_enabled,voice_enabled,wechat_enabled,revision,changed_at) VALUES ('policy-unit','tenant-a','UNIT','tenant-a',NULL,TRUE,TRUE,FALSE,1,?)", time.now());
        jdbc.update("INSERT INTO notification_resource_accounts(id,tenant_id,owner_type,owner_id,owner_name,sms_total,sms_used,voice_total,voice_used,enabled,revision,updated_at) VALUES ('account-org','tenant-a','ORGANIZATION','tenant-a','Round account',100,0,100,0,TRUE,1,?)", time.now());
    }

    String fire(String device, OffsetDateTime occurredAt, OffsetDateTime receivedAt, boolean historyOnly) {
        return transactions.execute(status -> {
            jdbc.queryForObject("SELECT id FROM devices WHERE tenant_id=? AND id=? FOR UPDATE", String.class, "tenant-a", device);
            return lifecycle.fire("tenant-a", device, "Round device", "Round address", occurredAt, receivedAt, historyOnly);
        });
    }

    RealNotificationService worker(Path spool, AliyunNotificationClient client) {
        var suppressions = mock(SuppressionCommands.class);
        when(suppressions.blocked(anyString(), anyString(), anyBoolean(), anyString())).thenReturn(false);
        var provider = mock(NotificationProviderService.class);
        return new RealNotificationService(jdbc, phones, client, resources, suppressions, attempts, provider, baseConfiguration,
            channelPolicies, time, new NotificationSpool(spool.toString()), true, gate, mock(WechatOfficialAccountChannel.class),
            NotificationIntegrationTest.notificationRuntime(),new com.fireplatform.notification.NotificationRecipients(jdbc));
    }

    AliyunNotificationClient successClient() {
        var client = mock(AliyunNotificationClient.class);
        when(client.enabled()).thenReturn(true);
        when(client.voiceReady()).thenReturn(true);
        when(client.accountFingerprint()).thenReturn("account-round");
        when(client.sendSms(anyString(), anyMap(), anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED, "round-sms", "OK", "accepted"));
        when(client.sendVoice(anyString(), anyMap(), anyString())).thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED, "round-voice", "OK", "accepted"));
        return client;
    }

    @Test void newReportDrivesNewReminderRoundOnlyAfterRepeatIntervalOrReviewExpiry(@TempDir Path spool) throws Exception {
        notificationFixtures();
        OffsetDateTime base = time.now().minusMinutes(20);
        new NotificationSpool(spool.toString()).writeCursor(base.minusMinutes(1));
        var client = successClient();
        var worker = worker(spool, client);

        String first = fire("device-a", base, base, false);
        worker.poll();
        verify(client, times(1)).sendSms(anyString(), anyMap(), anyString());
        verify(client, times(1)).sendVoice(anyString(), anyMap(), anyString());
        String session = jdbc.queryForObject("SELECT group_id FROM alarms WHERE id=?", String.class, first);
        assertThat(session).isNotBlank();
        assertThat(jdbc.queryForList("SELECT occurrence_key FROM alarm_notification_claims WHERE session_id=? ORDER BY occurrence_key", String.class, session))
            .containsExactly("ROUND:1", "ROUND:1");

        String second = fire("device-a", base.plusSeconds(30), base.plusSeconds(30), false);
        assertThat(jdbc.queryForMap("SELECT group_id,reminder_round,reminder_due,response_state FROM alarms WHERE id=?", second))
            .containsEntry("group_id", session).containsEntry("reminder_round", 1L).containsEntry("reminder_due", false).containsEntry("response_state", "UNHANDLED");
        worker.poll();
        verify(client, times(1)).sendSms(anyString(), anyMap(), anyString());
        verify(client, times(1)).sendVoice(anyString(), anyMap(), anyString());

        String third = fire("device-a", base.plusSeconds(60), base.plusSeconds(601), false);
        assertThat(jdbc.queryForMap("SELECT group_id,reminder_round,reminder_due,response_state FROM alarms WHERE id=?", third))
            .containsEntry("group_id", session).containsEntry("reminder_round", 2L).containsEntry("reminder_due", true).containsEntry("response_state", "UNHANDLED");
        worker.poll();
        verify(client, times(2)).sendSms(anyString(), anyMap(), anyString());
        verify(client, times(2)).sendVoice(anyString(), anyMap(), anyString());
        assertThat(jdbc.queryForList("SELECT occurrence_key FROM alarm_notification_claims WHERE session_id=? AND occurrence_key='ROUND:2'", String.class, session))
            .hasSize(2);

        jdbc.update("UPDATE alarms SET response_state='HANDLED',conclusion='TEST',remark='checked' WHERE id=?", third);
        jdbc.update("UPDATE alarm_sessions SET reviewed_at=?,review_until=? WHERE id=?", base.plusSeconds(601), base.plusSeconds(661), session);
        String fourth = fire("device-a", base.plusSeconds(70), base.plusSeconds(620), false);
        assertThat(jdbc.queryForMap("SELECT group_id,reminder_round,reminder_due,response_state,conclusion,remark FROM alarms WHERE id=?", fourth))
            .containsEntry("group_id", session).containsEntry("reminder_round", 2L).containsEntry("reminder_due", false)
            .containsEntry("response_state", "HANDLED").containsEntry("conclusion", "TEST").containsEntry("remark", "checked");
        worker.poll();
        verify(client, times(2)).sendSms(anyString(), anyMap(), anyString());
        verify(client, times(2)).sendVoice(anyString(), anyMap(), anyString());

        String fifth = fire("device-a", base.plusSeconds(80), base.plusSeconds(662), false);
        var fifthRow = jdbc.queryForMap("SELECT group_id,reminder_round,reminder_due,response_state,conclusion FROM alarms WHERE id=?", fifth);
        assertThat(fifthRow.get("group_id")).isEqualTo(session);
        assertThat(((Number) fifthRow.get("reminder_round")).longValue()).isEqualTo(3L);
        assertThat(fifthRow.get("reminder_due")).isEqualTo(true);
        assertThat(fifthRow.get("response_state")).isEqualTo("UNHANDLED");
        assertThat(fifthRow.get("conclusion")).isNull();
        var reviewedRow = jdbc.queryForMap("SELECT reviewed_at,review_until FROM alarm_sessions WHERE id=?", session);
        assertThat(reviewedRow.get("reviewed_at")).isNull();
        assertThat(reviewedRow.get("review_until")).isNull();
        worker.poll();
        verify(client, times(3)).sendSms(anyString(), anyMap(), anyString());
        verify(client, times(3)).sendVoice(anyString(), anyMap(), anyString());
        assertThat(jdbc.queryForList("SELECT occurrence_key FROM alarm_notification_claims WHERE session_id=? AND occurrence_key='ROUND:3'", String.class, session))
            .hasSize(2);

        String history = fire("device-a", base.minusSeconds(7200), base.plusSeconds(700), true);
        assertThat(jdbc.queryForMap("SELECT group_id,history_only,reminder_due FROM alarms WHERE id=?", history))
            .containsEntry("group_id", null).containsEntry("history_only", true).containsEntry("reminder_due", false);
        worker.poll();
        verify(client, times(3)).sendSms(anyString(), anyMap(), anyString());
        verify(client, times(3)).sendVoice(anyString(), anyMap(), anyString());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_configuration_outcomes WHERE alarm_id=?", Long.class, history)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=?", Long.class, history)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM real_notification_completions WHERE source_id=?", Long.class, history)).isZero();
    }
}
