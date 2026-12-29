package com.fireplatform.alarmgroup;

import com.fireplatform.configuration.DatabaseTime;
import java.time.OffsetDateTime;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Durable per-session notification gate. The claim row is committed before any external send, so a crash or an
 * ambiguous provider outcome can never silently produce a second external request. A definite not-sent failure may
 * reuse the same bounded retry budget but the budget belongs to the session claim, never to an individual member.
 */
@Service
public class AlarmSessionNotificationGate {
    public record Session(String id,String tenantId,String deviceId,long policyRevision,int windowSeconds) { }
    public record ClaimDecision(boolean proceed,String claimId,int attemptNo,String reason) { }
    public record Choice(Map<String,Object> alarm,AlarmEventEligibility.ExternalRoute route,boolean special,boolean blocked,String reason) { }
    private record Existing(String id,String status,int attemptNo) { }

    private final JdbcTemplate jdbc;
    private final DatabaseTime time;

    public AlarmSessionNotificationGate(JdbcTemplate jdbc,DatabaseTime time) { this.jdbc=jdbc; this.time=time; }

    @Transactional(readOnly=true)
    public Session sessionFor(String tenantId,String alarmId) {
        var rows=jdbc.query("SELECT s.id,s.tenant_id,s.device_id,s.policy_revision,s.window_seconds FROM alarm_session_members m JOIN alarm_sessions s ON s.id=m.session_id AND s.tenant_id=m.tenant_id WHERE m.tenant_id=? AND m.alarm_id=?",
            (rs,n)->new Session(rs.getString(1),rs.getString(2),rs.getString(3),rs.getLong(4),rs.getInt(5)),tenantId,alarmId);
        return rows.isEmpty()?null:rows.getFirst();
    }

    /**
     * Earliest still-physical FIRE member eligible for external notification. A member that occurred in
     * maintenance/archive is kept in the session as evidence but never becomes a notification representative.
     */
    @Transactional(readOnly=true)
    public Map<String,Object> representative(String tenantId,String sessionId) {
        var rows=jdbc.queryForList("SELECT a.id,a.tenant_id,a.device_id,a.device_name,a.address,a.occurred_at,a.source_time_known,a.location_kind,a.place_id,a.physical_state,a.response_state,d.model AS device_model,'FIRE' AS event_kind,'ALARM' AS source_kind,a.event_type AS event_code FROM alarm_session_members m JOIN alarms a ON a.id=m.alarm_id AND a.tenant_id=m.tenant_id JOIN devices d ON d.id=a.device_id AND d.tenant_id=a.tenant_id WHERE m.session_id=? AND m.tenant_id=? AND a.event_type='FIRE' AND a.is_simulated=FALSE AND a.physical_state='FIRE' ORDER BY CASE WHEN a.response_state='UNHANDLED' THEN 0 ELSE 1 END,m.source_at,a.id",sessionId,tenantId);
        OffsetDateTime now=time.now();
        for(var row:rows) {
            if(!AlarmEventEligibility.fireRoute(jdbc,tenantId,row,now).specialPosition()) return row;
        }
        return null;
    }

    /**
     * Representative for one reminder round. Members outside the round keep their old attempts; same-round
     * members can still carry the first send when earlier members recovered or were suppressed.
     */
    @Transactional(readOnly=true)
    public Choice representativeForRound(String tenantId,String sessionId,int reminderRound) {
        var rows=jdbc.queryForList("SELECT a.id,a.tenant_id,a.device_id,a.device_name,a.address,a.occurred_at,a.source_time_known,a.location_kind,a.assignment_id,a.point_id,a.place_id,a.physical_state,a.response_state,a.group_id,a.reminder_round,a.reminder_due,a.history_only,a.received_at,a.platform_recorded_at,d.model AS device_model,'FIRE' AS event_kind,'ALARM' AS source_kind,a.event_type AS event_code FROM alarm_session_members m JOIN alarms a ON a.id=m.alarm_id AND a.tenant_id=m.tenant_id JOIN devices d ON d.id=a.device_id AND d.tenant_id=a.tenant_id WHERE m.session_id=? AND m.tenant_id=? AND a.group_id=? AND a.reminder_round=? AND a.event_type='FIRE' AND a.is_simulated=FALSE AND a.physical_state='FIRE' ORDER BY CASE WHEN a.response_state='UNHANDLED' THEN 0 ELSE 1 END,m.source_at,a.id",sessionId,tenantId,sessionId,reminderRound);
        OffsetDateTime now=time.now();
        boolean special=false;
        String blocked=null;
        for(var row:rows) {
            var route=AlarmEventEligibility.externalRoute(jdbc,tenantId,row,now);
            if(route.blocked()) { if(blocked==null) blocked=route.reason(); continue; }
            if(route.special()) { special=true; continue; }
            return new Choice(row,route,false,false,null);
        }
        if(blocked!=null) return new Choice(null,null,false,true,blocked);
        if(special) return new Choice(null,null,true,false,"SPECIAL_POSITION_NOT_APPLICABLE");
        return new Choice(null,null,false,false,"ALARM_RECOVERED");
    }

    @Transactional(propagation=Propagation.REQUIRES_NEW)
    public ClaimDecision claim(String tenantId,Session session,String occurrenceKey,String ruleId,String contactId,String channel,int level,String alarmId,int maxAttempts) {
        if(jdbc.queryForList("SELECT id FROM alarm_sessions WHERE id=? AND tenant_id=? FOR UPDATE",session.id(),tenantId).isEmpty()) return new ClaimDecision(false,null,0,"SESSION_MISSING");
        var rows=jdbc.query("SELECT id,status,attempt_no FROM alarm_notification_claims WHERE session_id=? AND occurrence_key=? AND contact_id=? AND channel=? AND level=? ORDER BY CASE WHEN status IN ('SENT','UNKNOWN','CLAIMED') THEN 0 ELSE 1 END,attempt_no DESC",
            (rs,n)->new Existing(rs.getString(1),rs.getString(2),rs.getInt(3)),session.id(),occurrenceKey,contactId,channel,level);
        OffsetDateTime now=time.now();
        if(rows.isEmpty()) {
            String id=UUID.randomUUID().toString();
            jdbc.update("INSERT INTO alarm_notification_claims(id,tenant_id,session_id,alarm_id,event_type,rule_id,contact_id,channel,level,occurrence_key,policy_revision,status,attempt_no,created_at,updated_at) VALUES(?,?,?,?,'FIRE',?,?,?,?,?,?,'CLAIMED',0,?,?)",
                id,tenantId,session.id(),alarmId,ruleId,contactId,channel,level,occurrenceKey,session.policyRevision(),now,now);
            return new ClaimDecision(true,id,1,"CLAIMED");
        }
        var existing=rows.getFirst();
        switch(existing.status()) {
            case "SENT": return new ClaimDecision(false,existing.id(),existing.attemptNo(),"ALREADY_SENT");
            case "UNKNOWN": return new ClaimDecision(false,existing.id(),existing.attemptNo(),"ALREADY_UNKNOWN");
            case "CLAIMED": return new ClaimDecision(false,existing.id(),existing.attemptNo(),"IN_PROGRESS");
            case "FAILED":
                if(existing.attemptNo()>=maxAttempts) return new ClaimDecision(false,existing.id(),existing.attemptNo(),"RETRY_EXHAUSTED");
                if(jdbc.update("UPDATE alarm_notification_claims SET status='CLAIMED',alarm_id=?,updated_at=? WHERE id=? AND status='FAILED' AND attempt_no=?",alarmId,now,existing.id(),existing.attemptNo())!=1)
                    return new ClaimDecision(false,existing.id(),existing.attemptNo(),"IN_PROGRESS");
                return new ClaimDecision(true,existing.id(),existing.attemptNo()+1,"RETRY");
            default: return new ClaimDecision(false,existing.id(),existing.attemptNo(),"IN_PROGRESS");
        }
    }

    @Transactional(propagation=Propagation.REQUIRES_NEW)
    public void finish(String claimId,String status,int attemptNo,String providerCode,String providerId) {
        jdbc.update("UPDATE alarm_notification_claims SET status=?,attempt_no=CASE WHEN attempt_no<? THEN ? ELSE attempt_no END,provider_code=?,provider_id=?,updated_at=? WHERE id=? AND status='CLAIMED'",
            status,attemptNo,attemptNo,providerCode,providerId,time.now(),claimId);
    }
}
