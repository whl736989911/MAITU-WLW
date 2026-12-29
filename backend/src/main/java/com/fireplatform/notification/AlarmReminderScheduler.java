package com.fireplatform.notification;

import com.fireplatform.configuration.AlarmBaseConfigurationQueries;
import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.shared.ReminderScheduling;
import java.time.OffsetDateTime;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Legacy timer schedule retained only to drain and cancel old rows. Fire repeat reminders are now
 * triggered exclusively by new eligible reports, never by elapsed time without a new report.
 */
@Service
public class AlarmReminderScheduler implements ReminderScheduling {
    private final JdbcTemplate jdbc;
    private final DatabaseTime time;

    public AlarmReminderScheduler(JdbcTemplate jdbc, AlarmBaseConfigurationQueries configuration,
            RealNotificationService notifications, DatabaseTime time) {
        this.jdbc = jdbc;
        this.time = time;
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void schedule(String tenantId, String alarmId, OffsetDateTime occurredAt) {
        cancelForAlarm(tenantId, alarmId);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void cancelForHandled(String tenantId, String alarmId) {
        cancelForAlarm(tenantId, alarmId);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void reconcileTenant(String tenantId) {
        jdbc.update("UPDATE alarm_reminder_schedule SET status='CANCELLED',revision=revision+1,updated_at=? WHERE tenant_id=? AND status='WAITING'", time.now(), tenantId);
    }

    @Scheduled(initialDelayString = "${fire.alarm-reminder-initial-delay-ms:30000}", fixedDelayString = "${fire.alarm-reminder-scan-ms:15000}")
    @Transactional
    public int processDue() {
        jdbc.update("UPDATE alarm_reminder_schedule SET status='CANCELLED',revision=revision+1,updated_at=? WHERE status='WAITING'", time.now());
        return 0;
    }

    private void cancelForAlarm(String tenantId, String alarmId) {
        jdbc.update("UPDATE alarm_reminder_schedule SET status='CANCELLED',revision=revision+1,updated_at=? WHERE tenant_id=? AND alarm_id=? AND status='WAITING'", time.now(), tenantId, alarmId);
    }
}
