package com.fireplatform.notification;

import com.fireplatform.identity.*;
import com.fireplatform.shared.*;
import com.fireplatform.transport.AliyunNotificationClient;
import com.fireplatform.transport.NotificationEndpoint;
import jakarta.annotation.PostConstruct;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Service
public class NotificationProviderService {
    public record View(boolean smsEnabled, boolean voiceEnabled, String smsSignName, String smsTemplateCode,
                       String ttsCode, String ttsCalledShowNumber, String smsEndpoint, String voiceEndpoint,
                       String accessKeyIdMasked, boolean secretConfigured, boolean legacyOverrideActive,
                       OffsetDateTime legacyOverrideClearedAt, long revision, OffsetDateTime updatedAt) { }
    public record Status(boolean realEnabled, boolean smsReady, boolean voiceReady, boolean secretStorageReady, boolean smsEnabled, boolean voiceEnabled, boolean legacyOverrideActive, long revision) { }
    public record ChannelSnapshot(boolean smsEnabled, boolean voiceEnabled, long revision) { }
    private final JdbcTemplate jdbc;
    private final ManagementGuard guard;
    private final AuditService audit;
    private final NotificationProviderSecretStorage secrets;
    private final AliyunNotificationClient client;
    private final Clock clock;
    private final boolean realEnabled;
    private long appliedRevision = -1;
    public NotificationProviderService(JdbcTemplate jdbc,ManagementGuard guard,AuditService audit,
            NotificationProviderSecretStorage secrets,AliyunNotificationClient client,Clock clock,
            @org.springframework.beans.factory.annotation.Value("${fire.notification.real-enabled:false}") boolean realEnabled) {
        this.jdbc=jdbc; this.guard=guard; this.audit=audit; this.secrets=secrets; this.client=client; this.clock=clock; this.realEnabled=realEnabled;
    }

    @PostConstruct
    public void loadConfiguredProvider() {
        try { var saved=row(); publish(saved.revision(),runtimeConfig(saved)); }
        catch (RuntimeException error) {
            // Unreadable persisted configuration must not leave environment senders enabled.
            client.apply(new AliyunNotificationClient.Config(null,null,null,null,null,null,null,null));
        }
    }

    public View get() { return view(row()); }
    public Status status() { var current=row(); return new Status(realEnabled,client.enabled(),client.voiceReady(),secrets.ready(),current.smsEnabled(),current.voiceEnabled(),current.testModeEnabled(),current.revision()); }

    /**
     * Legacy real-alarm test recipient override is still persisted as enabled and therefore blocks automatic
     * dispatch until an authorized operator saves the channel configuration with an explicit confirmation.
     */
    public boolean legacyOverrideActive() { return row().testModeEnabled(); }

    /** First explicit clear time of the legacy override; null when it was never active or not cleared yet. */
    public OffsetDateTime legacyOverrideClearedAt() { return row().clearedAt(); }

    public ChannelSnapshot channelSnapshot() {
        var current=row();
        return new ChannelSnapshot(current.smsEnabled(),current.voiceEnabled(),current.revision());
    }

    @Transactional
    public View update(AuthService.Identity actor, NotificationProviderInputs.Provider input, String request) {
        guard.begin(actor,"notification-config:write",null,"management");
        var current=row();
        if(input.expectedRevision()==null || input.expectedRevision()!=current.revision) throw ApiError.conflict("REVISION_CONFLICT","通知通道配置已更新，请刷新后重试");
        boolean legacyActive=current.testModeEnabled();
        if(legacyActive && !Boolean.TRUE.equals(input.confirmLegacyOverrideClear()))
            throw ApiError.conflict("LEGACY_OVERRIDE_CLEAR_UNCONFIRMED","旧版真实报警测试号码替代仍处于开启状态。保存将解除该替代并记录解除时间；解除前相关自动派发会被阻断，避免存量任务改发真实联系人。请核对未处理火警与待发记录并明确确认后再保存。");
        boolean sms=NotificationPolicy.flag(input.smsEnabled()), voice=NotificationPolicy.flag(input.voiceEnabled());
        String sign=optional(input.smsSignName(),200), smsCode=optional(input.smsTemplateCode(),100), tts=optional(input.ttsCode(),100), called=optional(input.ttsCalledShowNumber(),50);
        String smsEndpoint=endpoint(input.smsEndpoint(),"https://dysmsapi.aliyuncs.com/"), voiceEndpoint=endpoint(input.voiceEndpoint(),"https://dyvmsapi.aliyuncs.com/");
        String accessKeyId=input.accessKeyId()==null||input.accessKeyId().isBlank()?current.accessKeyId():NotificationPolicy.text(input.accessKeyId(),200).trim();
        String cipher=current.secretCipher(), nonce=current.secretNonce(), masked=current.secretMasked();
        if(input.accessKeySecret()!=null && !input.accessKeySecret().isBlank()) {
            if(!secrets.ready()) throw new ApiError(503,"PROVIDER_SECRET_STORAGE_UNAVAILABLE","通知通道密钥存储未配置，不能保存 SecretKey");
            var protectedSecret=secrets.protect(input.accessKeySecret().trim());
            cipher=protectedSecret.cipher(); nonce=protectedSecret.nonce(); masked=protectedSecret.masked();
        }
        // Historical test_phone_cipher/nonce/masked columns are kept untouched for audit but are never read by sends.
        OffsetDateTime clearedAt=legacyActive?OffsetDateTime.now(clock):current.clearedAt();
        String clearedBy=legacyActive?actor.user().id():current.clearedBy();
        jdbc.update("UPDATE notification_provider_config SET sms_enabled=?,voice_enabled=?,sms_sign_name=?,sms_template_code=?,tts_code=?,tts_called_show_number=?,sms_endpoint=?,voice_endpoint=?,access_key_id=?,access_key_secret_cipher=?,access_key_secret_nonce=?,access_key_secret_masked=?,test_mode_enabled=FALSE,legacy_override_cleared_at=?,legacy_override_cleared_by=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP,updated_by=? WHERE id=1",
            sms,voice,blank(sign),blank(smsCode),blank(tts),blank(called),smsEndpoint,voiceEndpoint,blank(accessKeyId),cipher,nonce,masked,clearedAt,clearedBy,actor.user().id());
        var updated=row();
        var config=runtimeConfig(updated);
        if(legacyActive) audit.recordReason(actor.user().id(),null,"NOTIFICATION_PROVIDER_UPDATE","notification-provider","SUCCESS",request,"确认解除旧测试号码替代；解除时间已记录，存量自动派发在解除前被阻断");
        else audit.record(actor.user().id(),null,"NOTIFICATION_PROVIDER_UPDATE","notification-provider","SUCCESS",request);
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override public void afterCommit() { publish(updated.revision(),config); }
        });
        return view(updated);
    }

    private record Row(boolean smsEnabled,boolean voiceEnabled,String sign,String smsCode,String tts,String called,String smsEndpoint,String voiceEndpoint,String accessKeyId,String secretCipher,String secretNonce,String secretMasked,boolean testModeEnabled,OffsetDateTime clearedAt,String clearedBy,long revision,OffsetDateTime updatedAt) { }
    private Row row() {
        var rows=jdbc.query("SELECT * FROM notification_provider_config WHERE id=1",(rs,n)->new Row(rs.getBoolean("sms_enabled"),rs.getBoolean("voice_enabled"),rs.getString("sms_sign_name"),rs.getString("sms_template_code"),rs.getString("tts_code"),rs.getString("tts_called_show_number"),rs.getString("sms_endpoint"),rs.getString("voice_endpoint"),rs.getString("access_key_id"),rs.getString("access_key_secret_cipher"),rs.getString("access_key_secret_nonce"),rs.getString("access_key_secret_masked"),rs.getBoolean("test_mode_enabled"),rs.getObject("legacy_override_cleared_at",OffsetDateTime.class),rs.getString("legacy_override_cleared_by"),rs.getLong("revision"),rs.getObject("updated_at",OffsetDateTime.class)));
        if(rows.isEmpty()) throw ApiError.conflict("PROVIDER_CONFIG_MISSING","通知通道配置缺失"); return rows.getFirst();
    }
    private View view(Row row) {
        return new View(row.smsEnabled(),row.voiceEnabled(),row.sign(),row.smsCode(),row.tts(),row.called(),row.smsEndpoint(),row.voiceEndpoint(),
            mask(row.accessKeyId()),row.secretCipher()!=null&&row.secretNonce()!=null,row.testModeEnabled(),row.clearedAt(),row.revision(),row.updatedAt());
    }
    private synchronized void publish(long revision, AliyunNotificationClient.Config config) {
        if (revision <= appliedRevision) return;
        client.apply(config);
        appliedRevision = revision;
    }
    private AliyunNotificationClient.Config runtimeConfig(Row row) {
        String secret=null;
        if(row.secretCipher()!=null && row.secretNonce()!=null && secrets.ready()) secret=secrets.reveal(row.secretCipher(),row.secretNonce());
        // Disable only the runtime send template; retain stored templates and credentials for receipt queries.
        return new AliyunNotificationClient.Config(row.accessKeyId(),secret,row.sign(),row.smsEnabled()?row.smsCode():null,row.voiceEnabled()?row.tts():null,row.called(),row.smsEndpoint(),row.voiceEndpoint());
    }
    private static String optional(String value,int max) { return value==null||value.isBlank()?null:NotificationPolicy.text(value,max).trim(); }
    private static String endpoint(String value,String fallback) {
        try { return NotificationEndpoint.httpsOrDefault(value,fallback); }
        catch (IllegalArgumentException invalid) { throw ApiError.bad("通知通道地址必须为有效 HTTPS URL"); }
    }
    private static String blank(String value) { return value==null||value.isBlank()?null:value; }
    private static String mask(String value) { if(value==null||value.isBlank())return null; return value.length()<=8?"****":"****"+value.substring(value.length()-4); }
}
