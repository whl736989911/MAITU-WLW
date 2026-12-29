package com.fireplatform.notification;

import com.fireplatform.alarmgroup.AlarmEventEligibility;
import com.fireplatform.alarmgroup.AlarmSessionNotificationGate;
import com.fireplatform.transport.AliyunNotificationClient;
import com.fireplatform.transport.NotificationSpool;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/** 正式外发只处理有效火警。每个事件按其原始安装位置路由。 */
@Service
public class RealNotificationService {
    public record Stats(boolean enabled, long sent, long failed, OffsetDateTime cursor) { }
    private static final Logger log = LoggerFactory.getLogger(RealNotificationService.class);
    private final JdbcTemplate jdbc;
    private final ContactPhoneStorage phones;
    private final AliyunNotificationClient client;
    private final NotificationResourceService resources;
    private final SuppressionCommands suppressions;
    private final NotificationProviderAttemptService attempts;
    private final NotificationProviderService provider;
    private final com.fireplatform.configuration.AlarmBaseConfigurationQueries baseConfiguration;
    private final NotificationChannelPolicyService channelPolicies;
    private final com.fireplatform.configuration.DatabaseTime time;
    private final boolean requested;
    private final NotificationSpool spool;
    private final AlarmSessionNotificationGate merge;
    private final com.fireplatform.notification.officialaccount.WechatOfficialAccountChannel wechat;
    private final com.fireplatform.configuration.RuntimeConfig runtime;
    private final NotificationRecipients targets;
    /** First-scan lower bound captured when this worker instance starts, not when the first event happens to arrive. */
    private final OffsetDateTime activationBoundary;
    @Autowired
    public RealNotificationService(JdbcTemplate jdbc, ContactPhoneStorage phones, AliyunNotificationClient client,
            NotificationResourceService resources, SuppressionCommands suppressions, NotificationProviderAttemptService attempts, NotificationProviderService provider,
            com.fireplatform.configuration.AlarmBaseConfigurationQueries baseConfiguration, NotificationChannelPolicyService channelPolicies, com.fireplatform.configuration.DatabaseTime time,
            NotificationSpool spool, @org.springframework.beans.factory.annotation.Value("${fire.notification.real-enabled:false}") boolean enabled,
            AlarmSessionNotificationGate merge, com.fireplatform.notification.officialaccount.WechatOfficialAccountChannel wechat,
            com.fireplatform.configuration.RuntimeConfig runtime, NotificationRecipients targets) {
        this.targets=targets;
        this.jdbc=jdbc;this.phones=phones;this.client=client;this.resources=resources;this.suppressions=suppressions;this.attempts=attempts;this.provider=provider;this.baseConfiguration=baseConfiguration;this.channelPolicies=channelPolicies;this.time=time;
        this.requested=enabled;this.spool=spool;this.merge=merge;this.wechat=wechat;this.runtime=runtime;
        this.activationBoundary=time.now();
    }

    private static final String NEW_FIRE = """
        SELECT a.id,a.tenant_id,a.device_id,a.device_name,a.address,a.occurred_at,a.source_time_known,
               a.location_kind,a.assignment_id,a.point_id,a.place_id,a.physical_state,a.response_state,
               a.group_id,a.reminder_round,a.reminder_due,a.history_only,a.received_at,a.platform_recorded_at,
               d.model AS device_model,'FIRE' AS event_kind,'ALARM' AS source_kind,a.event_type AS event_code
        FROM alarms a JOIN devices d ON d.id=a.device_id AND d.tenant_id=a.tenant_id
        WHERE a.event_type='FIRE' AND a.is_simulated=FALSE AND a.reminder_due=TRUE AND a.history_only=FALSE
          AND COALESCE(a.received_at,a.platform_recorded_at,a.occurred_at)>?
          AND NOT EXISTS (SELECT 1 FROM real_notification_completions c
                          WHERE c.tenant_id=a.tenant_id AND c.source_kind='ALARM' AND c.source_id=a.id)
        """;
    // Only the scheduled poll advances this page marker. It wraps independently of the durable activation boundary.
    private record PageEnd(Object occurred,String id) {}
    private PageEnd pageEnd;
    private static final String PAGE_ORDER=" ORDER BY a.occurred_at,a.id LIMIT 20";

    @Scheduled(initialDelayString = "${fire.notification.real-initial-delay-ms:15000}",
               fixedDelayString = "${fire.notification.real-poll-ms:5000}")
    public void poll() {
        if(!requested || !workerRole()) return;
        var cursor=initializedCursor();
        var events=pageEnd==null ? jdbc.queryForList(NEW_FIRE+PAGE_ORDER,cursor)
            : jdbc.queryForList(NEW_FIRE+" AND (a.occurred_at,a.id)>(?,?)"+PAGE_ORDER,cursor,pageEnd.occurred(),pageEnd.id());
        pageEnd=events.size()<20 ? null : new PageEnd(events.getLast().get("occurred_at"),(String)events.getLast().get("id"));
        events.forEach(this::dispatch);
    }

    public void dispatchInitialAlarm(String tenantId,String alarmId) {
        if(!requested || !workerRole()) return;
        jdbc.queryForList(NEW_FIRE+" AND a.tenant_id=? AND a.id=?",initializedCursor(),tenantId,alarmId).forEach(this::dispatch);
    }

    private void dispatch(Map<String,Object> event) {
        int round=reminderRound(event);
        try {
            if(!sendAlarm(event,"ROUND:"+round,round,null)) return;
        } catch(RuntimeException error) {
            log.warn("real notification event failed: {}",error.getClass().getSimpleName());
            return;
        }
        var tenant=event.get("tenant_id");
        var alarm=event.get("id");
        try {
            jdbc.update("INSERT INTO real_notification_completions(tenant_id,source_kind,source_id,completed_at) VALUES (?,'ALARM',?,?)",tenant,alarm,time.now());
        } catch(org.springframework.dao.DuplicateKeyException alreadyCompleted) {
            // Targeted wake-up and fallback may finish the same occurrence concurrently.
        }
    }
    private boolean workerRole(){return runtime.realNotificationWorkerEnabled();}
    boolean owns(String tenant,String channel){return runtime.ownsNotification(tenant,channel);}
    /** Establishes the durable first-scan lower bound without swallowing events committed after worker start. */
    private OffsetDateTime initializedCursor(){
        OffsetDateTime cursor=spool.cursor();
        if(cursor!=null)return cursor;
        spool.writeCursor(activationBoundary);
        return activationBoundary;
    }
    public Stats stats() {
        return new Stats(requested, spool.doneCount(), spool.deadCount(), spool.cursor());
    }
    public record ReminderOutcome(boolean complete, OffsetDateTime lastAcceptedAt, boolean notApplicable) { }

    @org.springframework.transaction.annotation.Transactional
    public ReminderOutcome runDueReminder(String tenantId,String alarmId,long cycleNumber,OffsetDateTime cycleStartedAt) {
        if (cycleNumber < 1 || cycleNumber > Integer.MAX_VALUE || !requested || !workerRole()) return new ReminderOutcome(false,null,false);
        var rows=jdbc.queryForList("SELECT a.id,a.tenant_id,a.device_id,a.device_name,a.address,a.occurred_at,a.source_time_known,a.location_kind,a.assignment_id,a.point_id,a.place_id,a.physical_state,a.response_state,a.group_id,a.reminder_round,a.reminder_due,a.history_only,a.received_at,a.platform_recorded_at,d.model AS device_model,'FIRE' AS event_kind,'ALARM' AS source_kind,a.event_type AS event_code FROM alarms a JOIN devices d ON d.id=a.device_id AND d.tenant_id=a.tenant_id WHERE a.tenant_id=? AND a.id=? AND a.event_type='FIRE' AND a.is_simulated=FALSE",tenantId,alarmId);
        if(rows.isEmpty()) return new ReminderOutcome(false,null,false);
        var alarm=rows.getFirst();
        int round=(int)cycleNumber;
        String occurrenceKey="ROUND:"+round;
        if(reminderRound(alarm)!=round || Boolean.TRUE.equals(alarm.get("history_only")) || !Boolean.TRUE.equals(alarm.get("reminder_due")))
            return new ReminderOutcome(false,null,true);
        String groupId=alarm.get("group_id") instanceof String value && !value.isBlank()?value:null;
        var mergeSession=merge!=null&&groupId!=null?merge.sessionFor(tenantId,alarmId):null;
        if(mergeSession==null) {
            var route=AlarmEventEligibility.externalRoute(jdbc,tenantId,alarm,time.now());
            if(route.special()) {
                spool.markDead(occurrenceKey,alarmId,"DEVICE","SUPPRESSED","SPECIAL_POSITION_NOT_APPLICABLE",null);
                return new ReminderOutcome(true,null,true);
            }
        }
        if(!sendAlarm(alarm,occurrenceKey,round,cycleStartedAt)) return new ReminderOutcome(false,null,false);
        // The current pass may only settle the remaining channels. Read acceptance from the durable evidence,
        // including any earlier submission against a different representative of the same merge session.
        var accepted=jdbc.queryForObject(
            "SELECT MAX(p.finished_at) FROM notification_provider_attempts p WHERE p.tenant_id=? AND p.event_kind='FIRE' AND p.source_kind='ALARM' AND (p.occurrence_key=? OR p.occurrence_key LIKE ?) AND p.status='SENT' AND (p.source_id=? OR p.source_id IN (SELECT m.alarm_id FROM alarm_session_members origin JOIN alarm_session_members m ON m.tenant_id=origin.tenant_id AND m.session_id=origin.session_id WHERE origin.tenant_id=? AND origin.alarm_id=?))",
            OffsetDateTime.class,tenantId,occurrenceKey,occurrenceKey+":LEVEL:%",alarmId,tenantId,alarmId);
        return new ReminderOutcome(true,accepted,false);
    }
    public static OffsetDateTime escalationDueAt(OffsetDateTime anchor,int level,long intervalSeconds) {
        if(level<1||intervalSeconds<0)throw new IllegalArgumentException("Invalid notification level schedule");
        return anchor.plusSeconds(Math.multiplyExact((long)level-1,intervalSeconds));
    }
    private record Destination(String channel,String identity,int level) {}

    /** Collapse overlapping rules before scheduling. A later escalation is a distinct delivery. */
    List<Map<String,Object>> recipients(String tenant,String place,String point) {
        var candidates=new ArrayList<>(targets.forFire(tenant,place,point));
        candidates.sort(Comparator.comparingLong(RealNotificationService::delay)
            .thenComparingInt(row->((Number)row.get("level")).intValue())
            .thenComparing(row->row.get("rule_id").toString())
            .thenComparing(row->row.get("contact_id").toString()));
        var seen=new HashSet<Destination>();
        candidates.removeIf(row->{
            String channel=(String)row.get("channel");
            String identity=(String)row.get("WECHAT".equals(channel)?"contact_id":"phone_mac");
            return !seen.add(new Destination(channel,identity,((Number)row.get("level")).intValue()));
        });
        return candidates;
    }

    static long delay(Map<String,Object> row) {
        int level=((Number)row.get("level")).intValue();
        String field=((String)row.get("channel")).toLowerCase(Locale.ROOT)+"_escalation_interval_seconds";
        return Math.multiplyExact(level-1L,row.get(field) instanceof Number n?n.longValue():0L);
    }

    private static int reminderRound(Map<String,Object> alarm) {
        if(alarm.get("reminder_round") instanceof Number value && value.longValue()>=1 && value.longValue()<=Integer.MAX_VALUE)
            return value.intValue();
        return 1;
    }

    private OffsetDateTime firstTime(String sql,Object... args) {
        var values=jdbc.queryForList(sql,OffsetDateTime.class,args);
        return values.isEmpty()?null:values.getFirst();
    }

    /** Earliest durable evidence for this round, falling back to its report receive time. */
    private OffsetDateTime roundAnchor(String tenant,AlarmSessionNotificationGate.Session session,String occurrenceKey,int round,Map<String,Object> alarm) {
        if(session!=null) {
            var sent=firstTime("SELECT MIN(COALESCE(p.finished_at,p.created_at)) FROM notification_provider_attempts p WHERE p.tenant_id=? AND p.event_kind='FIRE' AND p.source_kind='ALARM' AND p.occurrence_key=? AND p.source_id IN (SELECT m.alarm_id FROM alarm_session_members m WHERE m.tenant_id=? AND m.session_id=?)",tenant,occurrenceKey,tenant,session.id());
            if(sent!=null) return sent;
            var received=firstTime("SELECT MIN(COALESCE(a.received_at,a.platform_recorded_at,a.occurred_at)) FROM alarms a WHERE a.tenant_id=? AND a.group_id=? AND a.reminder_round=? AND a.reminder_due=TRUE AND a.history_only=FALSE",tenant,session.id(),round);
            if(received!=null) return received;
            var last=firstTime("SELECT last_reminded_at FROM alarm_sessions WHERE tenant_id=? AND id=?",tenant,session.id());
            if(last!=null) return last;
        } else {
            var sent=firstTime("SELECT MIN(COALESCE(p.finished_at,p.created_at)) FROM notification_provider_attempts p WHERE p.tenant_id=? AND p.event_kind='FIRE' AND p.source_kind='ALARM' AND p.occurrence_key=? AND p.source_id=?",tenant,occurrenceKey,String.valueOf(alarm.get("id")));
            if(sent!=null) return sent;
        }
        for(String key:List.of("received_at","platform_recorded_at","occurred_at")) {
            if(alarm.get(key) instanceof OffsetDateTime value) return value;
            if(alarm.get(key) instanceof java.sql.Timestamp value) return value.toInstant().atOffset(ZoneOffset.UTC);
        }
        throw new IllegalStateException("Missing notification round time");
    }

    private boolean blockLocation(String tenant,String alarmId,String occurrenceKey,String reason,Map<String,Object> alarm) {
        String outcome=reason==null||reason.isBlank()?"LOCATION_UNCONFIRMED":reason;
        spool.markDead(occurrenceKey,alarmId,"DEVICE","SUPPRESSED",outcome,null);
        Long existing=jdbc.queryForObject("SELECT COUNT(*) FROM audit_log WHERE tenant_id=? AND action='ALARM_NOTIFICATION_BLOCKED' AND target_id=? AND outcome=?",Long.class,tenant,alarmId,outcome);
        if(existing==null||existing==0) {
            String group=alarm.get("group_id") instanceof String value&&!value.isBlank()?value:null;
            jdbc.update("INSERT INTO audit_log(id,actor_id,tenant_id,action,target_id,outcome,request_id,occurred_at,reason,client_platform) VALUES (?,?,?,?,?,?,?,?,?,?)",
                UUID.randomUUID().toString(),null,tenant,"ALARM_NOTIFICATION_BLOCKED",alarmId,outcome,UUID.randomUUID().toString(),time.now(),
                "已阻断外部通知，未预留次数："+outcome+(group==null?"":"；alarm_group="+group)+"；alarm="+alarmId,"SYSTEM");
        }
        return true;
    }

    private boolean sendAlarm(Map<String, Object> occurrence,String roundKey,int reminderRound,OffsetDateTime cycleStartedAt) {
        boolean initial=reminderRound<=1;
        String tenant=String.valueOf(occurrence.get("tenant_id")),sourceId=String.valueOf(occurrence.get("id")),deviceId=String.valueOf(occurrence.get("device_id")),deviceModel=String.valueOf(occurrence.get("device_model"));
        String eventKind=String.valueOf(occurrence.get("event_kind")),eventCode=String.valueOf(occurrence.get("event_code")),sourceKind=String.valueOf(occurrence.get("source_kind"));
        if(!"FIRE".equals(eventKind) || !"ALARM".equals(sourceKind)) return true;
        Map<String,Object> alarm=occurrence;
        String spoolId=sourceId;
        OffsetDateTime routingNow=time.now();
        String eventPlaceId, eventPointId;
        String groupId=alarm.get("group_id") instanceof String value&&!value.isBlank()?value:null;
        var mergeSession=merge!=null&&groupId!=null?merge.sessionFor(tenant,sourceId):null;
        if(mergeSession!=null) {
            var choice=merge.representativeForRound(tenant,mergeSession.id(),reminderRound);
            if(choice.alarm()==null) {
                if(choice.blocked()) return blockLocation(tenant,sourceId,roundKey,choice.reason(),alarm);
                if(choice.special()) { spool.markDead(roundKey,sourceId,"DEVICE","SUPPRESSED","SPECIAL_POSITION_NOT_APPLICABLE",null);return true; }
                spool.markDead(roundKey,sourceId,"DEVICE","SUPPRESSED","ALARM_RECOVERED",null);return true;
            }
            alarm=choice.alarm();
            sourceId=String.valueOf(alarm.get("id"));
            deviceId=String.valueOf(alarm.get("device_id"));
            deviceModel=String.valueOf(alarm.get("device_model"));
            eventCode=String.valueOf(alarm.get("event_code"));
            spoolId=sourceId;
            eventPlaceId=choice.route().placeId();
            eventPointId=choice.route().pointId();
        } else {
            var route=AlarmEventEligibility.externalRoute(jdbc,tenant,alarm,routingNow);
            if(route.blocked()) return blockLocation(tenant,sourceId,roundKey,route.reason(),alarm);
            if(route.special()) { spool.markDead(roundKey,spoolId,"DEVICE","SUPPRESSED","SPECIAL_POSITION_NOT_APPLICABLE",null);return true; }
            eventPlaceId=route.placeId();
            eventPointId=route.pointId();
        }
        if(!"FIRE".equals(alarm.get("physical_state"))) { spool.markDead(roundKey,spoolId,"DEVICE","SUPPRESSED","ALARM_RECOVERED",null);return true; }
        if(suppressions.blocked(tenant,deviceId,true,sourceId)) { spool.markDead(roundKey,spoolId,"DEVICE","SUPPRESSED","NOTIFICATION_SUPPRESSED",null);return true; }
        if("HANDLED".equals(alarm.get("response_state"))) { spool.markDead(roundKey,spoolId,"DEVICE","SUPPRESSED","ALARM_HANDLED",null);return true; }
        if(!baseConfiguration.subscribed(tenant,eventKind,deviceModel,eventCode)) { spool.markDead(roundKey,spoolId,"DEVICE","SUPPRESSED","NOTIFICATION_SUBSCRIPTION_DISABLED",null);return true; }
        OffsetDateTime scheduleAnchorForRound=cycleStartedAt!=null?cycleStartedAt:roundAnchor(tenant,mergeSession,roundKey,reminderRound,alarm);
        // The override can only be cleared. Reading its flag first prevents a concurrent clear
        // from giving us both the pre-clear null timestamp and the post-clear inactive flag.
        boolean legacyActive=provider.legacyOverrideActive();
        var cutover=provider.legacyOverrideClearedAt();
        if(legacyActive || (cutover!=null && !scheduleAnchorForRound.isAfter(cutover))) {
            return blockLocation(tenant,sourceId,roundKey,"LEGACY_RECIPIENT_REVIEW_REQUIRED",alarm);
        }
        var contacts=recipients(tenant,eventPlaceId,eventPointId);
        Map<String,String> params=paramsFor(alarm);
        boolean pending=false;
        for(Map<String,Object> contact:contacts) {
            String contactId=(String)contact.get("contact_id");
            String channel=(String)contact.get("channel");
            int level=((Number)contact.get("level")).intValue();
            String occurrenceKey=level==1?roundKey:roundKey+":LEVEL:"+level;
            if(!owns(tenant,channel)) {
                spool.markDead(occurrenceKey,spoolId,contactId,channel,"SENDER_NOT_ASSIGNED",null);
                continue;
            }
            if(scheduleAnchorForRound.plusSeconds(delay(contact)).isAfter(time.now())){pending=true;continue;}
            if("WECHAT".equals(channel)) {
                String sendAlarmId=sourceId;
                Map<String,Object> currentAlarm=alarm;
                if(mergeSession!=null) {
                    var active=merge.representativeForRound(tenant,mergeSession.id(),reminderRound);
                    if(active.alarm()==null) {
                        if(active.blocked()) return blockLocation(tenant,sourceId,occurrenceKey,active.reason(),alarm);
                        spool.markDead(occurrenceKey,spoolId,contactId,"WECHAT",active.special()?"SPECIAL_POSITION_NOT_APPLICABLE":"ALARM_RECOVERED",null);return true;
                    }
                    if(!sourceId.equals(active.alarm().get("id"))) return false; // Re-evaluate policy and account for the new representative.
                    currentAlarm=active.alarm(); sendAlarmId=String.valueOf(active.alarm().get("id"));
                } else if("HANDLED".equals(jdbc.queryForObject("SELECT response_state FROM alarms WHERE tenant_id=? AND id=?",String.class,tenant,sourceId))){spool.markDead(occurrenceKey,spoolId,"DEVICE","SUPPRESSED","ALARM_HANDLED",null);return true;}
                var delivery=baseConfiguration.deliveryPolicy(tenant,eventKind,"WECHAT");
                if(!baseConfiguration.subscribed(tenant,eventKind,deviceModel,eventCode)){spool.markDead(occurrenceKey,spoolId,contactId,"WECHAT","NOTIFICATION_SUBSCRIPTION_DISABLED",null);continue;}
                var policy=channelPolicies.effective(tenant,eventPlaceId,"WECHAT");
                if(suppressions.blocked(tenant,deviceId,true,sendAlarmId)||!delivery.enabled()||!delivery.receiveAlarm()||!policy.enabled()){spool.markDead(occurrenceKey,spoolId,contactId,"WECHAT","NOTIFICATION_POLICY_DISABLED",null);continue;}
                if(spool.isDone(occurrenceKey,spoolId,contactId,"WECHAT"))continue;
                if(spool.isDead(occurrenceKey,spoolId,contactId,"WECHAT"))continue;
                int nextAttempt=1;String claimId=null;
                if(mergeSession!=null) {
                    String ruleKey=(String)contact.get("rule_id");
                    var decision=merge.claim(tenant,mergeSession,roundKey,ruleKey,contactId,"WECHAT",level,sendAlarmId,NotificationProviderAttemptService.MAX_ATTEMPTS);
                    if(!decision.proceed()) {
                        if("RETRY_EXHAUSTED".equals(decision.reason())) spool.markDead(occurrenceKey,spoolId,contactId,"WECHAT","SESSION_RETRY_EXHAUSTED",null);
                        else spool.markDone(occurrenceKey,spoolId,contactId,"WECHAT","SESSION_"+decision.reason(),null);
                        continue;
                    }
                    claimId=decision.claimId(); nextAttempt=decision.attemptNo();
                } else {
                    var latest=attempts.latest(tenant,eventKind,sourceKind,sendAlarmId,contactId,"WECHAT",occurrenceKey);
                    if(latest!=null) {
                        if(latest.status().equals("PENDING"))continue;
                        if(!latest.status().equals("FAILED")&&!latest.status().equals("RESOURCE_UNAVAILABLE"))continue;
                        nextAttempt=latest.attemptNo()+1;
                        if(nextAttempt>NotificationProviderAttemptService.MAX_ATTEMPTS)continue;
                    }
                }
                boolean delivered=false;String terminalStatus="FAILED",terminalCode=null,terminalProviderId=null;int lastAttempt=nextAttempt;
                for(int attemptNo=nextAttempt;attemptNo<=NotificationProviderAttemptService.MAX_ATTEMPTS&&(initial||attemptNo==nextAttempt);attemptNo++) {
                    lastAttempt=attemptNo;
                    com.fireplatform.notification.officialaccount.WechatOfficialAccountChannel.Prepared prepared;
                    try { prepared=wechat.prepare(tenant,contactId,currentAlarm,true,eventCode); }
                    catch(com.fireplatform.notification.officialaccount.WechatOfficialAccountChannel.Unavailable unavailable) {
                        var failed=attempts.beginWechat(tenant,eventKind,sourceKind,sendAlarmId,deviceId,contactId,occurrenceKey,attemptNo,null,null,null,null,null,null,0,null,null,null);
                        attempts.finish(failed.id(),"FAILED",unavailable.code,null);
                        terminalStatus="FAILED";terminalCode=unavailable.code;break;
                    }
                    var attempt=attempts.beginWechat(tenant,eventKind,sourceKind,sendAlarmId,deviceId,contactId,occurrenceKey,attemptNo,
                        prepared.openidCipher(),prepared.openidNonce(),prepared.openidMasked(),prepared.destinationMac(),prepared.accountFingerprint(),
                        prepared.bindingId(),prepared.configRevision(),prepared.templateId(),prepared.payloadJson(),prepared.payloadDigest());
                    var result=wechat.send(prepared,attempt.id());
                    if(result.accepted()){attempts.finish(attempt.id(),"SENT",result.code(),result.msgid());wechat.recordAccepted(attempt.id(),tenant,result);delivered=true;terminalStatus="SENT";terminalCode=result.code();terminalProviderId=result.msgid();break;}
                    if(result.unknown()){attempts.finish(attempt.id(),"UNKNOWN",result.code(),null);terminalStatus="UNKNOWN";terminalCode=result.code();break;}
                    attempts.finish(attempt.id(),"FAILED",result.code(),null);terminalStatus="FAILED";terminalCode=result.code();
                    log.warn("wechat notification event={} contact={} code={}",sourceId,contactId,result.code());
                    if(!result.retryable())break;
                }
                if(claimId!=null) merge.finish(claimId,delivered?"SENT":("UNKNOWN".equals(terminalStatus)?"UNKNOWN":"FAILED"),lastAttempt,terminalCode,terminalProviderId);
                if(delivered)spool.markDone(occurrenceKey,spoolId,contactId,"WECHAT","SENT",terminalCode);
                else if(!"UNKNOWN".equals(terminalStatus)) {
                    if(initial||lastAttempt>=NotificationProviderAttemptService.MAX_ATTEMPTS)
                        spool.markDead(occurrenceKey,spoolId,contactId,"WECHAT",terminalCode==null?terminalStatus:terminalCode,null);
                    else pending=true;
                }
                log.info("wechat notification event={} kind={} contact={} status={} code={}",sourceId,eventKind,contactId,terminalStatus,terminalCode);
                continue;
            }
            String phone;
            try { phone=phones.normalize(phones.reveal(tenant,String.valueOf(contact.get("phone_cipher")),String.valueOf(contact.get("phone_nonce")))); }
            catch(RuntimeException error) { spool.markDead(occurrenceKey,spoolId,contactId,"DECRYPT","PHONE_UNAVAILABLE",null);continue; }
            if(channel.equals("SMS")?!client.enabled():!client.voiceReady()){String code=channel+"_PROVIDER_NOT_READY";if(attempts.latest(tenant,eventKind,sourceKind,sourceId,contactId,channel,occurrenceKey)==null){var unavailable=attempts.begin(tenant,eventKind,sourceKind,sourceId,deviceId,contactId,channel,occurrenceKey,1,null,null);attempts.finish(unavailable.id(),"RESOURCE_UNAVAILABLE",code,null);}spool.markDead(occurrenceKey,spoolId,contactId,channel,code,null);continue;}
            String sendAlarmId=sourceId;
            if(mergeSession!=null) {
                // Re-resolve immediately before external work: the first member may recover while another stays active.
                var active=merge.representativeForRound(tenant,mergeSession.id(),reminderRound);
                if(active.alarm()==null) {
                    if(active.blocked()) return blockLocation(tenant,sourceId,occurrenceKey,active.reason(),alarm);
                    spool.markDead(occurrenceKey,spoolId,contactId,channel,active.special()?"SPECIAL_POSITION_NOT_APPLICABLE":"ALARM_RECOVERED",null);return true;
                }
                String activeId=String.valueOf(active.alarm().get("id"));
                if(!activeId.equals(sourceId)) return false;
                sendAlarmId=activeId;
            } else if("HANDLED".equals(jdbc.queryForObject("SELECT response_state FROM alarms WHERE tenant_id=? AND id=?",String.class,tenant,sourceId))){spool.markDead(occurrenceKey,spoolId,"DEVICE","SUPPRESSED","ALARM_HANDLED",null);return true;}
            var delivery=baseConfiguration.deliveryPolicy(tenant,eventKind,channel);
            if(!baseConfiguration.subscribed(tenant,eventKind,deviceModel,eventCode)){spool.markDead(occurrenceKey,spoolId,contactId,channel,"NOTIFICATION_SUBSCRIPTION_DISABLED",null);continue;}
            var policy=channelPolicies.effective(tenant,eventPlaceId,channel);
            if(suppressions.blocked(tenant,deviceId,true,sendAlarmId)||!delivery.enabled()||!delivery.receiveAlarm()||("SMS".equals(channel)&&!delivery.pushMessage())||!policy.enabled()){spool.markDead(occurrenceKey,spoolId,contactId,channel,"NOTIFICATION_POLICY_DISABLED",null);continue;}
            if(spool.isDone(occurrenceKey,spoolId,contactId,channel)||spool.isDead(occurrenceKey,spoolId,contactId,channel))continue;
            int nextAttempt=1;String claimId=null;
            if(mergeSession!=null) {
                String ruleKey=(String)contact.get("rule_id");
                var decision=merge.claim(tenant,mergeSession,roundKey,ruleKey,contactId,channel,level,sendAlarmId,NotificationProviderAttemptService.MAX_ATTEMPTS);
                if(!decision.proceed()) {
                    if("RETRY_EXHAUSTED".equals(decision.reason())) spool.markDead(occurrenceKey,spoolId,contactId,channel,"SESSION_RETRY_EXHAUSTED",null);
                    else spool.markDone(occurrenceKey,spoolId,contactId,channel,"SESSION_"+decision.reason(),null);
                    continue;
                }
                claimId=decision.claimId(); nextAttempt=decision.attemptNo();
            } else {
                var latest=attempts.latest(tenant,eventKind,sourceKind,sendAlarmId,contactId,channel,occurrenceKey);
                if(latest!=null) {
                    if(latest.status().equals("PENDING"))continue;
                    if(!latest.status().equals("FAILED")&&!latest.status().equals("RESOURCE_UNAVAILABLE"))continue;
                    nextAttempt=latest.attemptNo()+1;
                    if(nextAttempt>NotificationProviderAttemptService.MAX_ATTEMPTS)continue;
                }
            }
            boolean delivered=false;String terminalStatus="FAILED",terminalCode=null,terminalProviderId=null;int lastAttempt=nextAttempt;
            for(int attemptNo=nextAttempt;attemptNo<=NotificationProviderAttemptService.MAX_ATTEMPTS&&(initial||attemptNo==nextAttempt);attemptNo++) {
                lastAttempt=attemptNo;
                var attempt=attempts.begin(tenant,eventKind,sourceKind,sendAlarmId,deviceId,contactId,channel,occurrenceKey,attemptNo,phone,client.accountFingerprint());
                try {resources.reserveForAttempt(tenant,eventPlaceId,eventPointId,channel,attempt.id());}
                catch(com.fireplatform.shared.ApiError error){attempts.finish(attempt.id(),"RESOURCE_UNAVAILABLE",error.code,null);terminalStatus="RESOURCE_UNAVAILABLE";terminalCode=error.code;break;}
                AliyunNotificationClient.Result result;
                try {result=channel.equals("SMS")?client.sendSms(phone,params,NotificationProviderAttemptService.outIdFor(attempt.id())):client.sendVoice(phone,params,NotificationProviderAttemptService.outIdFor(attempt.id()));}
                catch(RuntimeException error){attempts.finish(attempt.id(),"UNKNOWN","PROVIDER_EXCEPTION",null);terminalStatus="UNKNOWN";terminalCode="PROVIDER_EXCEPTION";break;}
                if(result.unknown()){attempts.finish(attempt.id(),"UNKNOWN",result.code(),result.providerId());terminalStatus="UNKNOWN";terminalCode=result.code();terminalProviderId=result.providerId();break;}
                if(result.success()){attempts.finish(attempt.id(),"SENT",result.code(),result.providerId());delivered=true;terminalStatus="SENT";terminalCode=result.code();terminalProviderId=result.providerId();break;}
                attempts.finish(attempt.id(),"FAILED",result.code(),result.providerId());terminalStatus="FAILED";terminalCode=result.code();terminalProviderId=result.providerId();
                log.warn("real notification event={} contact={} channel={} code={}",sourceId,contactId,channel,result.code());
                if("NOT_CONFIGURED".equals(result.code()))break;
            }
            if(claimId!=null) {
                // Keep CLAIMED while retrying; a crash here stays ambiguous and can never trigger a blind resend.
                merge.finish(claimId,delivered?"SENT":("UNKNOWN".equals(terminalStatus)?"UNKNOWN":"FAILED"),lastAttempt,terminalCode,terminalProviderId);
            }
            if(delivered)spool.markDone(occurrenceKey,spoolId,contactId,channel,"SENT",terminalCode);
            else if(!"UNKNOWN".equals(terminalStatus)) {
                if(initial||lastAttempt>=NotificationProviderAttemptService.MAX_ATTEMPTS)
                    spool.markDead(occurrenceKey,spoolId,contactId,channel,terminalCode==null?terminalStatus:terminalCode,null);
                else pending=true;
            }
            log.info("real notification event={} kind={} contact={} channel={} status={} code={}",sourceId,eventKind,contactId,channel,terminalStatus,terminalCode);
        }
        return !pending;
    }


    private static Map<String,String> paramsFor(Map<String,Object> alarm) {
        Map<String,String> params=new LinkedHashMap<>();
        String deviceName=String.valueOf(alarm.get("device_name")),address=String.valueOf(alarm.get("address"));
        Object occurred=alarm.get("occurred_at");
        String alarmTime=occurred instanceof OffsetDateTime time?DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss").withZone(ZoneId.of("Asia/Shanghai")).format(time):String.valueOf(occurred);
        if(Boolean.FALSE.equals(alarm.get("source_time_known"))||"false".equalsIgnoreCase(String.valueOf(alarm.get("source_time_known")))) alarmTime="来源时间未知";
        params.put("alarm_id",String.valueOf(alarm.get("id")));
        params.put("device_name",deviceName);params.put("address",address);params.put("deviceName",deviceName);params.put("addr",address);params.put("alarmTime",alarmTime);params.put("date",alarmTime);params.put("event","火灾报警");
        return params;
    }

}
