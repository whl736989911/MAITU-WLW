package com.fireplatform;

import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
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
import com.fireplatform.product.JsonPointerParser;
import com.fireplatform.transport.AliyunNotificationClient;
import com.fireplatform.transport.NotificationSpool;
import java.nio.file.Path;
import java.util.concurrent.atomic.AtomicInteger;
import org.assertj.core.api.SoftAssertions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties={
    "app.roles=all", "app.generic-ingest-enabled=true", "app.storage=h2-dev",
    "app.notification-contact-key=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
    "spring.datasource.url=jdbc:h2:mem:aliyun-ambiguous-refund;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class AliyunAmbiguousRefundRetryRegressionTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry r) {
        IngestionIntegrationTest.environment(r);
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

    @Test
    void ambiguousSubmissionRetainsOneReservationWithoutRetry(@TempDir Path temp) throws Exception {
        NotificationIntegrationTest notifications = new NotificationIntegrationTest();
        notifications.mvc = mvc;
        notifications.json = json;
        notifications.jdbc = jdbc;
        notifications.bootstrap = bootstrap;
        notifications.parser = parser;
        notifications.phones = phones;
        notifications.time = time;
        notifications.channelPolicies = channelPolicies;
        notifications.providerAttempts = attempts;
        notifications.baseConfiguration = baseConfiguration;
        notifications.providerService = provider;
        notifications.realResources = resources;
        notifications.reset();
        notifications.initialNotificationFixtures();
        String alarm = notifications.initialNotificationEvent("FIRE", time.now().minusMinutes(1));

        AtomicInteger smsSubmissions = new AtomicInteger();
        AtomicInteger voiceSubmissions = new AtomicInteger();
        AliyunNotificationClient client = mock(AliyunNotificationClient.class);
        when(client.enabled()).thenReturn(true);
        when(client.voiceReady()).thenReturn(true);
        when(client.sendSms(anyString(), anyMap(), anyString())).thenAnswer(invocation -> {
            smsSubmissions.incrementAndGet();
            // The concrete adapter outcome is covered by AliyunSubmissionOutcomeTest.
            return new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.UNKNOWN, null, "PROVIDER_RESULT_UNKNOWN", "提交后响应丢失");
        });
        when(client.sendVoice(anyString(), anyMap(), anyString())).thenAnswer(invocation -> {
            voiceSubmissions.incrementAndGet();
            return new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.UNKNOWN, null, "PROVIDER_RESULT_UNKNOWN", "提交后响应丢失");
        });

        String spool = temp.resolve("spool").toString();
        new NotificationSpool(spool).writeCursor(time.now().minusMinutes(10));
        RealNotificationService worker = new RealNotificationService(
            jdbc, phones, client, resources, mock(SuppressionCommands.class), attempts, provider,
            baseConfiguration, channelPolicies, time, new NotificationSpool(spool), true,
            mock(AlarmSessionNotificationGate.class),
            mock(com.fireplatform.notification.officialaccount.WechatOfficialAccountChannel.class),
            NotificationIntegrationTest.notificationRuntime(),new com.fireplatform.notification.NotificationRecipients(jdbc));

        worker.dispatchInitialAlarm("tenant-a", alarm);

        long smsUsed = jdbc.queryForObject(
            "SELECT sms_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'", Long.class);
        long voiceUsed = jdbc.queryForObject(
            "SELECT voice_used FROM notification_resource_accounts WHERE tenant_id='tenant-a'", Long.class);
        long consumes = jdbc.queryForObject(
            "SELECT COUNT(*) FROM notification_resource_ledger WHERE tenant_id='tenant-a' AND kind='CONSUME'", Long.class);
        long refunds = jdbc.queryForObject(
            "SELECT COUNT(*) FROM notification_resource_ledger WHERE tenant_id='tenant-a' AND kind='REFUND'", Long.class);

        SoftAssertions soft = new SoftAssertions();
        soft.assertThat(smsSubmissions.get()).as("SMS submissions for one ambiguous event").isEqualTo(1);
        soft.assertThat(voiceSubmissions.get()).as("VOICE submissions for one ambiguous event").isEqualTo(1);
        soft.assertThat(smsUsed).as("reservation retained for an ambiguous SMS").isEqualTo(1L);
        soft.assertThat(voiceUsed).as("reservation retained for an ambiguous VOICE").isEqualTo(1L);
        soft.assertThat(consumes).as("one retained CONSUME per channel").isEqualTo(2L);
        soft.assertThat(refunds).as("ambiguous submissions must never be refunded").isZero();
        soft.assertThat(jdbc.queryForList("SELECT settlement_state FROM notification_provider_attempts WHERE alarm_id=? AND status='UNKNOWN'",String.class,alarm))
            .containsExactly("RESERVED","RESERVED");
        soft.assertAll();
    }
}
