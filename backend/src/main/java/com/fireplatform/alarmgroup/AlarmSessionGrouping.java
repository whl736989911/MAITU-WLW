package com.fireplatform.alarmgroup;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.shared.OccurrenceLocations;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.Objects;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(propagation=Propagation.MANDATORY)
public class AlarmSessionGrouping {
    private static final ZoneId LOCAL = ZoneId.of("Asia/Shanghai");
    private record Open(String id, String mode, int window, OffsetDateTime first, OffsetDateTime last,
                        int repeat, OffsetDateTime reminded, OffsetDateTime until) {
        boolean includes(OffsetDateTime at) {
            if ("FIXED".equals(mode)) return bucket(first,window)==bucket(at,window);
            return !at.isBefore(first.minusSeconds(window)) && !at.isAfter(last.plusSeconds(window));
        }
        private static long bucket(OffsetDateTime at,int window) {
            return Math.floorDiv(at.atZoneSameInstant(LOCAL).toLocalDateTime().toEpochSecond(java.time.ZoneOffset.UTC),window);
        }
    }
    private record Head(String id,String kind,String assignment,String place,long count,long reviewRound,
                        long reminderRound,String response,String conclusion,String remark) {
        boolean samePeriod(OccurrenceLocations.Snapshot location) {
            return Objects.equals(kind,location.kind()) && Objects.equals(assignment,location.assignmentId())
                && Objects.equals(place,location.placeId());
        }
    }
    private final JdbcTemplate jdbc;
    private final AlarmMergePolicyQueries policies;
    private final DatabaseTime time;

    public AlarmSessionGrouping(JdbcTemplate jdbc,AlarmMergePolicyQueries policies,DatabaseTime time) {
        this.jdbc=jdbc; this.policies=policies; this.time=time;
    }

    /** The device lock serializes membership, recovery and review. Only a new report advances a round. */
    public void onAlarmCreated(String tenant,String alarm,String device,OffsetDateTime at,OffsetDateTime received,
                               OccurrenceLocations.Snapshot location) {
        jdbc.queryForObject("SELECT id FROM devices WHERE tenant_id=? AND id=? FOR UPDATE",String.class,tenant,device);
        var open=jdbc.query("SELECT id,group_mode,window_seconds,first_source_at,last_source_at,repeat_seconds,last_reminded_at,review_until FROM alarm_sessions WHERE tenant_id=? AND device_id=? AND event_type='FIRE' AND open_slot='OPEN' FOR UPDATE",
            (r,n)->new Open(r.getString(1),r.getString(2),r.getInt(3),r.getObject(4,OffsetDateTime.class),r.getObject(5,OffsetDateTime.class),r.getInt(6),r.getObject(7,OffsetDateTime.class),r.getObject(8,OffsetDateTime.class)),tenant,device).stream().findFirst().orElse(null);
        var now=time.now();
        Head head=null;
        if(open!=null && open.includes(at)) {
            head=jdbc.query("SELECT id,location_kind,assignment_id,place_id,group_count,review_round,reminder_round,response_state,conclusion,remark FROM alarms WHERE tenant_id=? AND group_id=? AND group_head=TRUE FOR UPDATE",
                (r,n)->new Head(r.getString(1),r.getString(2),r.getString(3),r.getString(4),r.getLong(5),r.getLong(6),r.getLong(7),r.getString(8),r.getString(9),r.getString(10)),tenant,open.id()).stream().findFirst().orElse(null);
        }
        String session;
        if(head==null || !head.samePeriod(location)) {
            if(open!=null) close(tenant,open.id(),at,now);
            var policy=policies.effective(tenant);
            int window="FIXED".equals(policy.mode())?policy.fixedSeconds():policy.gapSeconds();
            session=UUID.randomUUID().toString();
            jdbc.update("INSERT INTO alarm_sessions(id,tenant_id,device_id,device_name,address,event_type,group_by,policy_revision,window_seconds,first_source_at,last_source_at,open_slot,revision,created_at,updated_at,group_mode,review_seconds,repeat_seconds,last_reminded_at) "
                +"SELECT ?,tenant_id,device_id,device_name,address,event_type,'DEVICE_EVENT_TYPE',?,?,?,?,'OPEN',0,?,?,?,?,?,? FROM alarms WHERE tenant_id=? AND id=?",
                session,policy.revision(),window,at,at,now,now,policy.mode(),policy.reviewSeconds(),policy.repeatSeconds(),received,tenant,alarm);
            jdbc.update("UPDATE alarms SET group_id=?,group_first_at=?,group_last_at=?,group_physical_state='FIRE' WHERE tenant_id=? AND id=?",session,at,at,tenant,alarm);
            event(tenant,session,null,"SESSION_OPENED",at,now);
        } else {
            session=open.id();
            boolean reviewed="HANDLED".equals(head.response());
            boolean renewed=reviewed && open.until()!=null && !received.isBefore(open.until());
            boolean inherited=reviewed && !renewed;
            boolean due=renewed || !inherited && (open.reminded()==null || !received.isBefore(open.reminded().plusSeconds(open.repeat())));
            var first=at.isBefore(open.first())?at:open.first();
            var last=at.isAfter(open.last())?at:open.last();
            jdbc.update("UPDATE alarm_sessions SET first_source_at=?,last_source_at=?,last_reminded_at=?,revision=revision+1,updated_at=?"
                +(renewed?",reviewed_at=NULL,review_until=NULL":"")+" WHERE tenant_id=? AND id=?",first,last,due?received:open.reminded(),now,tenant,session);
            jdbc.update("UPDATE alarms SET group_head=FALSE WHERE tenant_id=? AND id=?",tenant,head.id());
            jdbc.update("UPDATE alarms SET group_id=?,group_first_at=?,group_last_at=?,group_count=?,review_round=?,reminder_round=?,reminder_due=?,continuing=?,response_state=?,conclusion=?,remark=?,group_physical_state='FIRE' WHERE tenant_id=? AND id=?",
                session,first,last,head.count()+1,head.reviewRound()+(renewed?1:0),head.reminderRound()+(due?1:0),due,inherited,
                inherited?"HANDLED":"UNHANDLED",inherited?head.conclusion():null,inherited?head.remark():null,tenant,alarm);
        }
        jdbc.update("INSERT INTO alarm_session_members(session_id,tenant_id,alarm_id,device_id,source_at,added_at) VALUES(?,?,?,?,?,?)",session,tenant,alarm,device,at,now);
        event(tenant,session,alarm,"MEMBER_ADDED",at,now);
    }

    public void onAlarmRecovered(String tenant,String alarm,String device,OffsetDateTime at) {
        var sessions=jdbc.queryForList("SELECT session_id FROM alarm_session_members WHERE tenant_id=? AND alarm_id=? AND device_id=?",String.class,tenant,alarm,device);
        if(sessions.isEmpty()) return;
        var session=sessions.getFirst();
        var now=time.now();
        event(tenant,session,alarm,"MEMBER_RECOVERED",at,now);
        // A vendor recovery can cover only one source identity. Never normalize its siblings.
        if(Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM alarms WHERE tenant_id=? AND group_id=? AND physical_state='FIRE')",Boolean.class,tenant,session)))return;
        jdbc.update("UPDATE alarms SET group_physical_state='NORMAL',continuing=FALSE WHERE tenant_id=? AND group_id=? AND group_head=TRUE",tenant,session);
        close(tenant,session,at,now);
    }

    private void close(String tenant,String session,OffsetDateTime at,OffsetDateTime now) {
        if(jdbc.update("UPDATE alarm_sessions SET open_slot=id,closed_at=?,revision=revision+1,updated_at=? WHERE tenant_id=? AND id=? AND open_slot='OPEN'",now,now,tenant,session)==1)
            event(tenant,session,null,"SESSION_CLOSED",at,now);
    }

    private void event(String tenant,String session,String alarm,String kind,OffsetDateTime occurred,OffsetDateTime recorded) {
        jdbc.update("INSERT INTO alarm_session_events(id,tenant_id,session_id,alarm_id,event_kind,occurred_at,recorded_at) VALUES(?,?,?,?,?,?,?)",
            UUID.randomUUID().toString(),tenant,session,alarm,kind,occurred,recorded);
    }
}
