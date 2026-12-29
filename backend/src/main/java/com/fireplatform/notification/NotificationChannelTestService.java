package com.fireplatform.notification;

import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.ManagementGuard;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.AuditService;
import com.fireplatform.shared.Page;
import com.fireplatform.shared.Pagination;
import com.fireplatform.transport.AliyunNotificationClient;
import java.time.Clock;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import static com.fireplatform.notification.NotificationDeliveryReceiptEvidence.*;

/** 029-1/2: platform-paid manual SMS/VOICE channel test, independent from customer accounts and alarm attempts. */
@Service
public class NotificationChannelTestService {
    public record TestResult(String id, String channel, String destinationMasked, String acceptance,
                             String finalResult, String receiptState, String receiptReason, OffsetDateTime receiptCheckedAt,
                             int receiptQueries, String providerId, String code, String message,
                             long providerConfigRevision, boolean replayed, OffsetDateTime createdAt,
                             OffsetDateTime finishedAt) { }
    public record TestRecord(String id, String channel, String destinationMasked, String actorId, String actorUsername,
                             String acceptance, String finalResult, String receiptState, String receiptReason,
                             OffsetDateTime receiptCheckedAt, int receiptQueries, String providerId, String code,
                             String message, long providerConfigRevision, OffsetDateTime createdAt,
                             OffsetDateTime finishedAt) { }
    private record Row(String id, String idempotencyKey, String actorId, String actorUsername, String channel,
                       String destinationCipher, String destinationNonce, String destinationMasked,
                       long providerConfigRevision, String accountFingerprint, String outId, LocalDate snapshotSendDate,
                       String acceptance, String receiptState, String finalResult, String receiptReason,
                       OffsetDateTime receiptCheckedAt, int receiptQueries, String providerCode, String providerId,
                       String providerMessage, OffsetDateTime createdAt, OffsetDateTime finishedAt) { }
    private record Observation(String state, String reason, String providerStatus, String providerCode,
                               String providerMessage, String providerBizId, String providerPhoneMasked,
                               String providerSendAt, String providerReceiveAt, String providerCreatedAt,
                               Integer durationSeconds, String requestId) { }
    private record Reservation(Row row, boolean replayed) { }
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transactions;
    private final ManagementGuard guard;
    private final NotificationProviderService provider;
    private final NotificationProviderSecretStorage secrets;
    private final AliyunNotificationClient client;
    private final ContactPhoneStorage phones;
    private final AuditService audit;
    private final Clock clock;
    public NotificationChannelTestService(JdbcTemplate jdbc, TransactionTemplate transactions, ManagementGuard guard,
            NotificationProviderService provider, NotificationProviderSecretStorage secrets,
            AliyunNotificationClient client, ContactPhoneStorage phones, AuditService audit, Clock clock) {
        this.jdbc=jdbc; this.transactions=transactions; this.guard=guard; this.provider=provider; this.secrets=secrets;
        this.client=client; this.phones=phones; this.audit=audit; this.clock=clock;
    }

    public TestResult test(AuthService.Identity actor, NotificationProviderInputs.ProviderTest input, String idempotencyKey, String request) {
        if(idempotencyKey==null || idempotencyKey.isBlank() || idempotencyKey.length()>com.fireplatform.shared.Limits.MAX_IDEMPOTENCY_LENGTH)
            throw ApiError.bad("通道测试必须提供有效的请求幂等键，请刷新页面后重试");
        String key=NotificationPolicy.text(idempotencyKey.trim(),com.fireplatform.shared.Limits.MAX_IDEMPOTENCY_LENGTH);
        String channel=NotificationPolicy.choice(input.channel(),List.of("SMS","VOICE"));
        if(!Boolean.TRUE.equals(input.confirmed())) throw ApiError.bad("发送通道测试前必须完成二次确认");
        if(input.phone()==null || input.phone().isBlank()) throw ApiError.bad("请输入本次测试接收号码");
        String phone=phones.normalize(input.phone());
        Reservation reservation;
        try {
            reservation=transactions.execute(status -> reserve(actor,key,channel,phone));
        } catch (DataIntegrityViolationException race) {
            var existing=byKey(key);
            if(existing==null) throw race;
            return result(validReplay(existing,actor,channel,phone),true);
        }
        if(reservation==null) throw new IllegalStateException("Channel test reservation missing");
        if(reservation.replayed()) return result(reservation.row(),true);
        Row row=reservation.row();
        AliyunNotificationClient.Result result;
        try {
            result=channel.equals("SMS")?client.sendSms(phone,params(),row.outId()):client.sendVoice(phone,params(),row.outId());
            if(result==null) result=new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.UNKNOWN,null,"PROVIDER_RESULT_UNKNOWN","厂商受理结果未知，请勿自动重发");
        } catch (RuntimeException error) {
            result=new AliyunNotificationClient.Result(AliyunNotificationClient.Result.Outcome.UNKNOWN,null,"PROVIDER_EXCEPTION","厂商调用异常，受理结果未知，请勿自动重发");
        }
        var finalResult=result;
        transactions.executeWithoutResult(status -> finish(row,finalResult,request));
        return result(load(row.id()),false);
    }

    public TestRecord reconcile(AuthService.Identity actor, String id, String request) {
        Row current=transactions.execute(status -> {
            guard.begin(actor,NotificationDeliveryReceiptCommands.PERMISSION,null,"management");
            return load(id);
        });
        if(current==null) throw ApiError.missing();
        if(terminal(current.finalResult())) return record(current);
        Observation observation=queryReceipt(current);
        var now=OffsetDateTime.now(clock);
        transactions.executeWithoutResult(status -> {
            guard.begin(actor,NotificationDeliveryReceiptCommands.PERMISSION,null,"management");
            var rows=jdbc.query("SELECT * FROM notification_channel_test_attempts WHERE id=? FOR UPDATE",(rs,n)->row(rs),id);
            if(rows.isEmpty()) throw ApiError.missing();
            Row fresh=rows.getFirst();
            if(terminal(fresh.finalResult())) return;
            String nextState=stronger(fresh.channel(),fresh.receiptState(),observation.state());
            boolean refresh=nextState.equals(observation.state())&&(!nextState.equals(fresh.receiptState())||rank(fresh.channel(),fresh.receiptState())<2);
            String reason=refresh?observation.reason():fresh.receiptReason();
            String nextFinal=terminal(nextState)?nextState:fresh.finalResult();
            jdbc.update("UPDATE notification_channel_test_attempts SET receipt_state=?,final_result=?,receipt_reason=?,receipt_checked_at=?,receipt_queries=receipt_queries+1 WHERE id=?",
                nextState,nextFinal,reason,now,id);
            String observationId=UUID.randomUUID().toString();
            String digest=digest(fresh.id(),fresh.channel(),"MANUAL",observation.state(),observation.reason(),
                observation.providerStatus(),observation.providerCode(),observation.providerBizId(),observation.providerPhoneMasked(),
                observation.providerSendAt(),observation.providerReceiveAt(),
                observation.durationSeconds()==null?null:observation.durationSeconds().toString(),observation.requestId(),now.toString());
            jdbc.update("INSERT INTO notification_channel_test_receipt_observations(id,attempt_id,state,reason,provider_status,provider_code,provider_message,provider_biz_id,provider_phone_masked,provider_send_at,provider_receive_at,provider_created_at,duration_seconds,query_request_id,evidence_digest,actor_id,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM notification_channel_test_receipt_observations WHERE attempt_id=? AND evidence_digest=?)",
                observationId,id,observation.state(),clip(observation.reason(),64),clip(observation.providerStatus(),32),clip(observation.providerCode(),64),clip(observation.providerMessage(),500),clip(observation.providerBizId(),128),clip(observation.providerPhoneMasked(),64),clip(observation.providerSendAt(),40),clip(observation.providerReceiveAt(),40),clip(observation.providerCreatedAt(),40),new org.springframework.jdbc.core.SqlParameterValue(java.sql.Types.INTEGER,observation.durationSeconds()),clip(observation.requestId(),128),digest,actor.user().id(),now,id,digest);
            audit.record(actor.user().id(),null,"NOTIFICATION_CHANNEL_TEST_RECEIPT",id,nextState,request);
        });
        return record(load(id));
    }

    private Observation queryReceipt(Row row) {
        if("PENDING".equals(row.acceptance())) return refusal("SEND_NOT_CONFIRMED");
        if("REJECTED".equals(row.acceptance())) return refusal("SEND_REJECTED");
        if(row.providerId()==null||row.providerId().isBlank()) return refusal("PROVIDER_ID_UNAVAILABLE");
        if(!client.queryReady()) return refusal("PROVIDER_NOT_CONFIGURED");
        if(row.accountFingerprint()==null) return refusal("ACCOUNT_SNAPSHOT_UNAVAILABLE");
        if(!row.accountFingerprint().equals(client.accountFingerprint())) return refusal("ACCOUNT_MISMATCH");
        String phone;
        try { phone=secrets.reveal(row.destinationCipher(),row.destinationNonce()); }
        catch (RuntimeException error) { return refusal("DESTINATION_UNAVAILABLE"); }
        if(row.snapshotSendDate()==null) return refusal("SEND_DATE_UNAVAILABLE");
        LocalDate today=LocalDate.now(clock.withZone(ZoneId.of("Asia/Shanghai")));
        if("SMS".equals(row.channel())) {
            if(row.snapshotSendDate().isBefore(today.minusDays(SMS_LOOKBACK_DAYS))) return refusal("RECEIPT_WINDOW_EXPIRED");
            try { return mapSms(client.querySms(phone,row.providerId(),row.snapshotSendDate(),10,1),row,phone); }
            catch (RuntimeException error) { return refusal("PROVIDER_UNAVAILABLE"); }
        }
        if(row.snapshotSendDate().isBefore(today.minusMonths(VOICE_LOOKBACK_MONTHS))) return refusal("RECEIPT_WINDOW_EXPIRED");
        try { return mapVoice(client.queryVoice(row.providerId(),row.snapshotSendDate()),row,phone); }
        catch (RuntimeException error) { return refusal("PROVIDER_UNAVAILABLE"); }
    }

    private static Observation mapSms(AliyunNotificationClient.SmsQuery query, Row row, String phone) {
        if(!query.success()) {
            String reason="PROVIDER_UNAVAILABLE".equals(query.code())||"NOT_CONFIGURED".equals(query.code())?"PROVIDER_UNAVAILABLE":"QUERY_REJECTED";
            return new Observation(UNCONFIRMED,reason,null,null,query.message(),null,null,null,null,null,null,query.requestId());
        }
        String bizId=trim(row.providerId());
        var matches=query.details().stream().filter(detail->bizId!=null&&bizId.equals(trim(detail.bizId()))).toList();
        if(matches.isEmpty()) {
            String reason=query.totalCount()>query.details().size()?"PAGE_INCOMPLETE":"RECEIPT_NOT_FOUND";
            String state=query.totalCount()>query.details().size()?UNCONFIRMED:WAITING;
            return new Observation(state,reason,null,null,query.message(),null,null,null,null,null,null,query.requestId());
        }
        if(matches.size()>1) return new Observation(UNCONFIRMED,"MULTIPLE_MATCHES",null,null,query.message(),bizId,null,null,null,null,null,query.requestId());
        var detail=matches.getFirst();
        String status=Integer.toString(detail.sendStatus()),code=detail.errCode();
        String state,reason;
        if(!phoneCompatible(phone,detail.phoneMasked())) { state=UNCONFIRMED; reason="DESTINATION_MISMATCH"; }
        else if(row.outId()!=null&&detail.outId()!=null&&!row.outId().equalsIgnoreCase(detail.outId())) { state=UNCONFIRMED; reason="OUT_ID_MISMATCH"; }
        else { var mapped=sms(detail.sendStatus(),detail.errCode()); state=mapped.state(); reason=mapped.reason(); }
        return new Observation(state,reason,status,code,query.message(),detail.bizId(),maskProviderPhone(detail.phoneMasked()),detail.sendAt(),detail.receiveAt(),null,null,query.requestId());
    }

    private static Observation mapVoice(AliyunNotificationClient.VoiceQuery query, Row row, String phone) {
        if(!query.success()) {
            String reason="PROVIDER_UNAVAILABLE".equals(query.code())||"NOT_CONFIGURED".equals(query.code())?"PROVIDER_UNAVAILABLE":"QUERY_REJECTED";
            return new Observation(UNCONFIRMED,reason,null,null,query.message(),null,null,null,null,null,null,query.requestId());
        }
        var detail=query.detail();
        if(detail==null) return new Observation(WAITING,"NOT_SYNCHRONIZED",null,null,query.message(),null,null,null,null,null,null,query.requestId());
        String status=detail.state()!=null?detail.state():detail.stateDesc();
        String state,reason;
        if(!phoneCompatible(phone,detail.calleeMasked())) { state=UNCONFIRMED; reason="DESTINATION_MISMATCH"; }
        else if(detail.callId()!=null&&!detail.callId().equals(trim(row.providerId()))) { state=UNCONFIRMED; reason="CORRELATION_MISMATCH"; }
        else { var mapped=voice(status,detail.duration(),detail.startAt()); state=mapped.state(); reason=mapped.reason(); }
        return new Observation(state,reason,status,null,query.message(),trim(row.providerId()),maskProviderPhone(detail.calleeMasked()),detail.startAt(),detail.endAt(),detail.gmtCreate(),detail.duration(),query.requestId());
    }

    private static Observation refusal(String reason) { return new Observation(UNCONFIRMED,reason,null,null,null,null,null,null,null,null,null,null); }
    private static boolean terminal(String state) {
        return "DELIVERED".equals(state)||"FAILED".equals(state)||"HEARD_FULL".equals(state)||"CONNECTED_PARTIAL".equals(state)||"NOT_CONNECTED".equals(state);
    }

    public Page<TestRecord> list(int page, Integer size) {
        var pagination=Pagination.of(page,size,20);
        long total=jdbc.queryForObject("SELECT COUNT(*) FROM notification_channel_test_attempts",Long.class);
        var items=jdbc.query("SELECT * FROM notification_channel_test_attempts ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",(rs,n)->record(row(rs)),pagination.size(),pagination.offset());
        return new Page<>(items,total,pagination.page(),pagination.size());
    }

    private Reservation reserve(AuthService.Identity actor, String key, String channel, String phone) {
        guard.begin(actor,"notification-config:write",null,"management");
        var existing=byKey(key);
        if(existing!=null) return new Reservation(validReplay(existing,actor,channel,phone),true);
        var snapshot=provider.channelSnapshot();
        if(channel.equals("SMS") && !snapshot.smsEnabled()) throw ApiError.conflict("PROVIDER_DISABLED","短信通道未启用");
        if(channel.equals("VOICE") && !snapshot.voiceEnabled()) throw ApiError.conflict("VOICE_DISABLED","语音通道未启用");
        if(channel.equals("SMS") && !client.enabled()) throw ApiError.conflict("PROVIDER_NOT_CONFIGURED","阿里云短信凭据未配置");
        if(channel.equals("VOICE") && !client.voiceReady()) throw ApiError.conflict("VOICE_NOT_CONFIGURED","阿里云语音凭据或模板未配置");
        if(!secrets.ready()) throw new ApiError(503,"PROVIDER_SECRET_STORAGE_UNAVAILABLE","通知通道密钥存储未配置，不能记录测试号码");
        var protectedPhone=secrets.protect(phone);
        String id=UUID.randomUUID().toString();
        String outId=id.replace("-","").substring(0,15);
        jdbc.update("INSERT INTO notification_channel_test_attempts(id,idempotency_key,actor_id,actor_username,channel,destination_cipher,destination_nonce,destination_masked,provider_config_revision,account_fingerprint,out_id,snapshot_send_date,acceptance,final_result,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'PENDING','UNCONFIRMED',?)",
            id,key,actor.user().id(),actor.user().username(),channel,protectedPhone.cipher(),protectedPhone.nonce(),mask(phone),snapshot.revision(),client.accountFingerprint(),outId,LocalDate.now(clock.withZone(ZoneId.of("Asia/Shanghai"))),OffsetDateTime.now(clock));
        return new Reservation(load(id),false);
    }

    private Row validReplay(Row row, AuthService.Identity actor, String channel, String phone) {
        if(!row.actorId().equals(actor.user().id()) || !row.channel().equals(channel) || !sameDestination(row,phone))
            throw ApiError.conflict("IDEMPOTENCY_CONFLICT","该幂等键已用于其他通道测试，请核对发送记录后使用新的幂等键并重新确认目标号码");
        return row;
    }

    private boolean sameDestination(Row row, String phone) {
        if(!secrets.ready()) throw new ApiError(503,"PROVIDER_SECRET_STORAGE_UNAVAILABLE","无法核对测试接收号码，请核对原记录，不要重复发送");
        try { return phone.equals(secrets.reveal(row.destinationCipher(),row.destinationNonce())); }
        catch (RuntimeException error) { return false; }
    }

    private void finish(Row row, AliyunNotificationClient.Result result, String request) {
        String acceptance, finalResult;
        if(result.unknown()) { acceptance="UNKNOWN"; finalResult="UNCONFIRMED"; }
        else if(result.success()) { acceptance="ACCEPTED"; finalResult="UNCONFIRMED"; }
        else { acceptance="REJECTED"; finalResult="FAILED"; }
        String receiptState="REJECTED".equals(acceptance)?"FAILED":"UNCONFIRMED";
        int updated=jdbc.update("UPDATE notification_channel_test_attempts SET acceptance=?,receipt_state=?,final_result=?,provider_code=?,provider_id=?,provider_message=?,finished_at=? WHERE id=? AND acceptance='PENDING'",
            acceptance,receiptState,finalResult,clip(result.code(),64),clip(result.providerId(),128),clip(result.message(),500),OffsetDateTime.now(clock),row.id());
        if(updated==1) audit.record(row.actorId(),null,"NOTIFICATION_PROVIDER_TEST",row.id(),
            "ACCEPTED".equals(acceptance)?"SUCCESS":"REJECTED".equals(acceptance)?"FAILED":"UNKNOWN",request);
    }

    private Map<String,String> params() {
        Map<String,String> params=new LinkedHashMap<>();
        String testTime=java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss").format(java.time.LocalDateTime.now(clock));
        params.put("alarm_id","TEST"); params.put("device_name","测试设备"); params.put("address","测试位置");
        params.put("deviceName","测试设备"); params.put("addr","测试位置"); params.put("alarmTime",testTime); params.put("date",testTime); params.put("event","火灾报警");
        return params;
    }

    private Row byKey(String key) {
        var rows=jdbc.query("SELECT * FROM notification_channel_test_attempts WHERE idempotency_key=?",(rs,n)->row(rs),key);
        return rows.isEmpty()?null:rows.getFirst();
    }
    private Row load(String id) {
        var rows=jdbc.query("SELECT * FROM notification_channel_test_attempts WHERE id=?",(rs,n)->row(rs),id);
        return rows.isEmpty()?null:rows.getFirst();
    }
    private static Row row(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new Row(rs.getString("id"),rs.getString("idempotency_key"),rs.getString("actor_id"),rs.getString("actor_username"),
            rs.getString("channel"),rs.getString("destination_cipher"),rs.getString("destination_nonce"),rs.getString("destination_masked"),
            rs.getLong("provider_config_revision"),rs.getString("account_fingerprint"),rs.getString("out_id"),
            rs.getObject("snapshot_send_date",LocalDate.class),rs.getString("acceptance"),rs.getString("receipt_state"),
            rs.getString("final_result"),rs.getString("receipt_reason"),rs.getObject("receipt_checked_at",OffsetDateTime.class),
            rs.getInt("receipt_queries"),rs.getString("provider_code"),rs.getString("provider_id"),rs.getString("provider_message"),
            rs.getObject("created_at",OffsetDateTime.class),rs.getObject("finished_at",OffsetDateTime.class));
    }
    private static String mask(String normalized) {
        if(normalized.startsWith("+86")) return normalized.substring(3,6)+"****"+normalized.substring(normalized.length()-4);
        int dash=normalized.indexOf('-');
        return normalized.substring(0,dash+1)+"****"+normalized.substring(normalized.length()-4);
    }
    private static String clip(String value,int max) {
        if(value==null||value.isBlank()) return null;
        return value.length()<=max?value:value.substring(0,max);
    }
    private static TestRecord record(Row row) {
        return new TestRecord(row.id(),row.channel(),row.destinationMasked(),row.actorId(),row.actorUsername(),
            row.acceptance(),row.finalResult(),row.receiptState(),row.receiptReason(),row.receiptCheckedAt(),row.receiptQueries(),
            row.providerId(),row.providerCode(),row.providerMessage(),row.providerConfigRevision(),row.createdAt(),row.finishedAt());
    }
    private static TestResult result(Row row, boolean replayed) {
        return new TestResult(row.id(),row.channel(),row.destinationMasked(),row.acceptance(),row.finalResult(),
            row.receiptState(),row.receiptReason(),row.receiptCheckedAt(),row.receiptQueries(),
            row.providerId(),row.providerCode(),row.providerMessage(),row.providerConfigRevision(),replayed,
            row.createdAt(),row.finishedAt());
    }
}
