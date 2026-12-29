package com.fireplatform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.configuration.AlarmBaseConfigurationQueries;
import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.notification.AlarmReminderScheduler;
import com.fireplatform.notification.ContactPhoneStorage;
import com.fireplatform.notification.NotificationChannelPolicyService;
import com.fireplatform.notification.NotificationProviderAttemptService;
import com.fireplatform.notification.NotificationProviderService;
import com.fireplatform.notification.NotificationResourceService;
import com.fireplatform.notification.RealNotificationService;
import com.fireplatform.product.JsonPointerParser;
import com.fireplatform.transport.AliyunNotificationClient;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.assertj.core.api.SoftAssertions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties={
    "app.roles=all", "app.generic-ingest-enabled=true", "app.storage=h2-dev",
    "app.notification-contact-key=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
    "fire.notification.real-enabled=true","app.notification-owned-channels=tenant-a:SMS,tenant-a:VOICE,tenant-a:WECHAT",
    "fire.notification.real-initial-delay-ms=3600000", "fire.notification.real-poll-ms=3600000",
    "fire.alarm-reminder-initial-delay-ms=3600000", "fire.alarm-reminder-scan-ms=3600000",
    "spring.datasource.url=jdbc:h2:mem:reminder-rollback;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class ReminderRollbackRegressionTest {
    private static final String SPOOL =
        Path.of(System.getProperty("java.io.tmpdir"), "reminder-rollback-" + UUID.randomUUID()).toString();

    @DynamicPropertySource static void environment(DynamicPropertyRegistry r) {
        IngestionIntegrationTest.environment(r);
        r.add("fire.notification.real-spool-dir", () -> SPOOL);
    }

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired Bootstrap bootstrap;
    @Autowired JsonPointerParser parser;
    @Autowired ContactPhoneStorage phones;
    @Autowired DatabaseTime time;
    @Autowired NotificationChannelPolicyService channelPolicies;
    @Autowired NotificationProviderAttemptService attempts;
    @Autowired AlarmBaseConfigurationQueries baseConfiguration;
    @Autowired NotificationProviderService provider;
    @Autowired NotificationResourceService resources;
    @Autowired RealNotificationService notifications;
    @Autowired AlarmReminderScheduler scheduler;
    @MockBean AliyunNotificationClient client;

    @BeforeEach
    void stubAcceptedProvider() {
        when(client.enabled()).thenReturn(true);
        when(client.voiceReady()).thenReturn(true);
        when(client.sendSms(anyString(), anyMap(), anyString()))
            .thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED, "sms-accepted", "OK", "accepted"));
        when(client.sendVoice(anyString(), anyMap(), anyString()))
            .thenReturn(new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.ACCEPTED, "voice-accepted", "OK", "accepted"));
    }

    private String dueAlarm() throws Exception {
        NotificationIntegrationTest fixtures = new NotificationIntegrationTest();
        fixtures.mvc = mvc;
        fixtures.json = json;
        fixtures.jdbc = jdbc;
        fixtures.bootstrap = bootstrap;
        fixtures.parser = parser;
        fixtures.phones = phones;
        fixtures.time = time;
        fixtures.channelPolicies = channelPolicies;
        fixtures.providerAttempts = attempts;
        fixtures.baseConfiguration = baseConfiguration;
        fixtures.providerService = provider;
        fixtures.realResources = resources;
        fixtures.reset();
        fixtures.initialNotificationFixtures();

        OffsetDateTime now = time.now();
        String alarm = fixtures.initialNotificationEvent("FIRE", now.minusHours(2));
        // One SMS unit available, zero VOICE units: SMS submits successfully, VOICE reservation fails.
        jdbc.update("UPDATE notification_resource_accounts SET sms_total=1, sms_used=0, voice_total=1, voice_used=1 WHERE tenant_id='tenant-a'");
        jdbc.update("UPDATE alarms SET reminder_due=TRUE,history_only=FALSE,reminder_round=2,received_at=? WHERE tenant_id='tenant-a' AND id=?", now.minusMinutes(1), alarm);
        return alarm;
    }

    @Test
    void laterVoiceResourceFailureMustPreserveAcceptedSmsDebit() throws Exception {
        String alarm = dueAlarm();
        jdbc.update("INSERT INTO alarm_reminder_schedule(tenant_id,alarm_id,cycle_number,period_hours,cycle_started_at,next_due_at,last_accepted_at,status,revision,updated_at) VALUES ('tenant-a',?,1,1,?,?,NULL,'WAITING',1,?)",
            alarm, time.now().minusHours(2), time.now().minusMinutes(1), time.now());

        var first = notifications.runDueReminder("tenant-a", alarm, 2, time.now().minusMinutes(1));
        assertThat(first.complete()).isFalse();

        long smsUsed = jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'", Long.class);
        long consumes = jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE tenant_id='tenant-a' AND channel='SMS' AND kind='CONSUME'", Long.class);
        long sent = jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND channel='SMS' AND status='SENT'", Long.class, alarm);
        long voiceSent = jdbc.queryForObject("SELECT COUNT(*) FROM notification_provider_attempts WHERE source_id=? AND channel='VOICE' AND status='SENT'", Long.class, alarm);

        SoftAssertions soft = new SoftAssertions();
        soft.assertThat(smsUsed).as("accepted SMS keeps its debit").isEqualTo(1L);
        soft.assertThat(consumes).as("accepted SMS keeps one CONSUME ledger row").isEqualTo(1L);
        soft.assertThat(sent).as("SENT attempt proves the external submission was accepted").isEqualTo(1L);
        soft.assertThat(voiceSent).as("VOICE reservation failed before any VOICE provider acceptance").isZero();
        soft.assertAll();
        verify(client, times(1)).sendSms(anyString(), anyMap(), anyString());
        verify(client, never()).sendVoice(anyString(), anyMap(), anyString());

        // The failed reservation gets bounded retries without touching the accepted SMS attempt.
        assertThat(notifications.runDueReminder("tenant-a", alarm, 2, time.now().minusMinutes(1)).complete()).isFalse();
        var settled = notifications.runDueReminder("tenant-a", alarm, 2, time.now().minusMinutes(1));
        assertThat(settled.complete()).isTrue();
        assertThat(settled.lastAcceptedAt())
            .isEqualTo(jdbc.queryForObject("SELECT finished_at FROM notification_provider_attempts WHERE source_id=? AND channel='SMS' AND status='SENT'", OffsetDateTime.class, alarm));
        assertThat(notifications.runDueReminder("tenant-a", alarm, 2, time.now().minusMinutes(1)).complete()).isTrue();
        verify(client, times(1)).sendSms(anyString(), anyMap(), anyString());
        verify(client, never()).sendVoice(anyString(), anyMap(), anyString());

        // Legacy scheduled rows are drained without an external timer send.
        assertThat(scheduler.processDue()).isZero();
        assertThat(jdbc.queryForObject("SELECT status FROM alarm_reminder_schedule WHERE alarm_id=?", String.class, alarm)).isEqualTo("CANCELLED");
        verify(client, times(1)).sendSms(anyString(), anyMap(), anyString());
        verify(client, never()).sendVoice(anyString(), anyMap(), anyString());
    }

    @Test
    void ambiguousReminderIsNotResubmittedOrRecordedAsAccepted() throws Exception {
        String alarm = dueAlarm();
        when(client.voiceReady()).thenReturn(false);
        when(client.sendSms(anyString(), anyMap(), anyString())).thenReturn(
            new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.UNKNOWN, null, "NO_REPLY", "unknown"));

        assertThat(notifications.runDueReminder("tenant-a", alarm, 2, time.now().minusMinutes(1)).complete()).isTrue();
        assertThat(notifications.runDueReminder("tenant-a", alarm, 2, time.now().minusMinutes(1)).complete()).isTrue();

        assertThat(jdbc.queryForList("SELECT status FROM notification_provider_attempts WHERE source_id=? AND channel='SMS'", String.class, alarm))
            .containsExactly("UNKNOWN");
        assertThat(jdbc.queryForObject("SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'", Long.class)).isEqualTo(1L);
        verify(client, times(1)).sendSms(anyString(), anyMap(), anyString());
    }
}
