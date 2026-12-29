package com.fireplatform.alarmgroup;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.ExecutionAuthorization;
import com.fireplatform.identity.ManagementGuard;
import com.fireplatform.identity.TenantFence;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.AuditService;
import com.fireplatform.shared.IdempotencyStore;
import java.time.OffsetDateTime;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Management-only writer for platform alarm merge/review/reminder defaults and per-unit overrides.
 * Changes never rewrite existing alarm groups, alarms, reviews or notification attempts; new groups capture
 * the effective policy when they are created.
 */
@Service
public class AlarmMergePolicyCommands {
    private static final int MAX_SECONDS=604800;
    private static final Set<String> MODES=Set.of("GAP","FIXED");

    private record OverrideRow(String mode,Integer gapSeconds,Integer fixedSeconds,Integer repeatSeconds,Integer reviewSeconds,long revision,OffsetDateTime updatedAt) {
        boolean any() { return mode!=null||gapSeconds!=null||fixedSeconds!=null||repeatSeconds!=null||reviewSeconds!=null; }
        AlarmMergePolicyQueries.OverrideView view() { return new AlarmMergePolicyQueries.OverrideView(mode,gapSeconds,fixedSeconds,repeatSeconds,reviewSeconds,revision,updatedAt); }
    }
    private record OverrideResult(OverrideRow row,long scopeRevision) { }

    private final JdbcTemplate jdbc;
    private final AlarmMergePolicyQueries queries;
    private final ExecutionAuthorization authorization;
    private final ManagementGuard management;
    private final TenantFence tenants;
    private final AuditService audit;
    private final DatabaseTime time;
    private final IdempotencyStore idem;

    public AlarmMergePolicyCommands(JdbcTemplate jdbc,AlarmMergePolicyQueries queries,ExecutionAuthorization authorization,
            ManagementGuard management,TenantFence tenants,AuditService audit,DatabaseTime time,IdempotencyStore idem) {
        this.jdbc=jdbc; this.queries=queries; this.authorization=authorization; this.management=management;
        this.tenants=tenants; this.audit=audit; this.time=time; this.idem=idem;
    }

    /**
     * Legacy rule-flow compatible writer for the old unit projection. The old table and history keep their
     * revision contract; the new unit override is synchronized so effective() reflects the same decision.
     * Existing open groups are deliberately not closed or rewritten.
     */
    @Transactional
    public AlarmMergePolicyQueries.Policy save(AuthService.Identity actor,String tenant,String key,
            long expectedRevision,boolean enabled,Integer windowSeconds,String reason,String requestId) {
        authorization.lockRequest(actor,tenant,List.of("alarm-base:write"));
        tenants.lockEnabled(tenant);
        idem.validateKey(key);
        String trimmedReason=trimReason(reason);
        if(windowSeconds!=null && (windowSeconds<1 || windowSeconds>MAX_SECONDS)) throw ApiError.bad("分组窗口必须在1至604800秒之间");
        if(enabled && windowSeconds==null) throw ApiError.bad("启用报警分组必须明确配置源时间窗口秒数");
        String hash=idem.fingerprint(Arrays.asList(tenant,expectedRevision,trimmedReason,enabled,windowSeconds,"DEVICE_EVENT_TYPE","UNIT"));
        var replay=idem.replay(actor.user().id(),"alarm-merge-policy",key,hash,AlarmMergePolicyQueries.Policy.class);
        if(replay!=null) return replay;
        var current=jdbc.query("SELECT revision FROM alarm_merge_policies WHERE tenant_id=? FOR UPDATE",
            (rs,n)->rs.getLong(1),tenant);
        long revision=current.isEmpty()?0:current.getFirst();
        if(revision!=expectedRevision) throw ApiError.conflict("REVISION_CONFLICT","报警分组策略已变化，请刷新");
        OffsetDateTime now=time.now();
        if(revision==0) {
            jdbc.update("INSERT INTO alarm_merge_policies(tenant_id,enabled,window_seconds,group_by,scope_kind,revision,updated_by,updated_at) VALUES(?,?,?,'DEVICE_EVENT_TYPE','UNIT',1,?,?)",
                tenant,enabled,windowSeconds,actor.user().id(),now);
            revision=1;
        } else {
            if(jdbc.update("UPDATE alarm_merge_policies SET enabled=?,window_seconds=?,group_by='DEVICE_EVENT_TYPE',scope_kind='UNIT',revision=revision+1,updated_by=?,updated_at=? WHERE tenant_id=? AND revision=?",
                    enabled,windowSeconds,actor.user().id(),now,tenant,revision)!=1) throw ApiError.conflict("REVISION_CONFLICT","报警分组策略已变化，请刷新");
            revision++;
        }
        jdbc.update("INSERT INTO alarm_merge_policy_revisions(tenant_id,revision,enabled,window_seconds,group_by,scope_kind,reason,updated_by,updated_at) VALUES(?,?,?,?,'DEVICE_EVENT_TYPE','UNIT',?,?,?)",
            tenant,revision,enabled,windowSeconds,trimmedReason,actor.user().id(),now);
        AlarmMergePolicyQueries.PlatformView platform=queries.lockPlatform();
        OverrideRow existing=readOverrideForUpdate(tenant);
        String nextMode=enabled?"GAP":null;
        Integer nextGap=enabled?windowSeconds:null;
        OverrideResult override=writeOverride(tenant,nextMode,nextGap,existing.fixedSeconds(),existing.repeatSeconds(),existing.reviewSeconds(),existing,actor.user().id(),now);
        long effectiveRevision=bumpStateRevision();
        AlarmMergePolicyQueries.Effective effective=AlarmMergePolicyQueries.effectiveOf(platform,override.row().view(),effectiveRevision);
        recordChange("UNIT",tenant,override.scopeRevision(),effective,trimmedReason,actor.user().id(),now);
        audit.recordReason(actor.user().id(),tenant,"ALARM_MERGE_POLICY_UPDATED",tenant,"SUCCESS",requestId,trimmedReason);
        var result=queries.policy(tenant);
        idem.save(actor.user().id(),"alarm-merge-policy",key,hash,result);
        return result;
    }

    @Transactional
    public AlarmMergePolicyQueries.PlatformView savePlatform(AuthService.Identity actor,String key,long expectedRevision,
            String mode,Integer gapSeconds,Integer fixedSeconds,Integer repeatSeconds,Integer reviewSeconds,
            String reason,String requestId) {
        if(!"PLATFORM".equals(actor.user().userType())) throw ApiError.forbidden("仅平台账号可维护平台默认报警策略");
        management.begin(actor,"alarm-base:write",null,"management");
        idem.validateKey(key);
        String trimmedReason=trimReason(reason);
        String checkedMode=requireMode(mode);
        int gap=requireSeconds(gapSeconds,"间隔归并时间");
        int fixed=requireSeconds(fixedSeconds,"时间段归并时间");
        int repeat=requireSeconds(repeatSeconds,"未复核重复通知间隔");
        int review=requireSeconds(reviewSeconds,"复核有效时间");
        String hash=idem.fingerprint(Arrays.asList("PLATFORM",expectedRevision,trimmedReason,checkedMode,gap,fixed,repeat,review));
        var replay=idem.replay(actor.user().id(),"alarm-merge-policy-platform",key,hash,AlarmMergePolicyQueries.PlatformView.class);
        if(replay!=null) return replay;
        var rows=jdbc.query("SELECT revision FROM alarm_merge_platform_defaults WHERE id=1 FOR UPDATE",
            (rs,n)->rs.getLong(1));
        if(rows.isEmpty()) throw new IllegalStateException("报警归并平台默认值尚未初始化");
        long revision=rows.getFirst();
        if(revision!=expectedRevision) throw ApiError.conflict("REVISION_CONFLICT","报警归并平台默认值已变化，请刷新");
        long nextRevision=revision+1;
        OffsetDateTime now=time.now();
        if(jdbc.update("UPDATE alarm_merge_platform_defaults SET mode=?,gap_seconds=?,fixed_seconds=?,repeat_seconds=?,review_seconds=?,revision=?,updated_by=?,updated_at=? WHERE id=1 AND revision=?",
                checkedMode,gap,fixed,repeat,review,nextRevision,actor.user().id(),now,revision)!=1)
            throw ApiError.conflict("REVISION_CONFLICT","报警归并平台默认值已变化，请刷新");
        long effectiveRevision=bumpStateRevision();
        AlarmMergePolicyQueries.Effective effective=new AlarmMergePolicyQueries.Effective(checkedMode,gap,fixed,repeat,review,effectiveRevision);
        recordChange("PLATFORM",null,nextRevision,effective,trimmedReason,actor.user().id(),now);
        audit.recordReason(actor.user().id(),null,"ALARM_MERGE_PLATFORM_UPDATED","platform","SUCCESS",requestId,trimmedReason);
        var result=queries.platform();
        idem.save(actor.user().id(),"alarm-merge-policy-platform",key,hash,result);
        return result;
    }

    @Transactional
    public AlarmMergePolicyQueries.UnitView saveUnit(AuthService.Identity actor,String tenant,String key,long expectedRevision,
            String mode,Integer gapSeconds,Integer fixedSeconds,Integer repeatSeconds,Integer reviewSeconds,
            String reason,String requestId) {
        authorization.lockRequest(actor,tenant,List.of("alarm-base:write"));
        tenants.lockEnabled(tenant);
        idem.validateKey(key);
        String trimmedReason=trimReason(reason);
        String checkedMode=optionalMode(mode);
        validateSeconds(gapSeconds,"间隔归并时间");
        validateSeconds(fixedSeconds,"时间段归并时间");
        validateSeconds(repeatSeconds,"未复核重复通知间隔");
        validateSeconds(reviewSeconds,"复核有效时间");
        String hash=idem.fingerprint(Arrays.asList("UNIT",tenant,expectedRevision,trimmedReason,checkedMode,gapSeconds,fixedSeconds,repeatSeconds,reviewSeconds));
        var replay=idem.replay(actor.user().id(),"alarm-merge-policy-unit",key,hash,AlarmMergePolicyQueries.UnitView.class);
        if(replay!=null) return replay;
        AlarmMergePolicyQueries.PlatformView platform=queries.lockPlatform();
        OverrideRow existing=readOverrideForUpdate(tenant);
        if(existing.revision()!=expectedRevision) throw ApiError.conflict("REVISION_CONFLICT","单位报警归并策略已变化，请刷新");
        OffsetDateTime now=time.now();
        OverrideResult override=writeOverride(tenant,checkedMode,gapSeconds,fixedSeconds,repeatSeconds,reviewSeconds,existing,actor.user().id(),now);
        if(existing.revision()==0 && override.row().revision()==0) {
            var unchanged=queries.unit(tenant);
            idem.save(actor.user().id(),"alarm-merge-policy-unit",key,hash,unchanged);
            return unchanged;
        }
        long effectiveRevision=bumpStateRevision();
        AlarmMergePolicyQueries.Effective effective=AlarmMergePolicyQueries.effectiveOf(platform,override.row().view(),effectiveRevision);
        syncLegacyRow(tenant,override.row(),effective.gapSeconds(),actor.user().id(),now);
        recordChange("UNIT",tenant,override.scopeRevision(),effective,trimmedReason,actor.user().id(),now);
        audit.recordReason(actor.user().id(),tenant,"ALARM_MERGE_POLICY_UNIT_UPDATED",tenant,"SUCCESS",requestId,trimmedReason);
        var result=queries.unit(tenant);
        idem.save(actor.user().id(),"alarm-merge-policy-unit",key,hash,result);
        return result;
    }

    private OverrideRow readOverrideForUpdate(String tenant) {
        var rows=jdbc.query("SELECT mode,gap_seconds,fixed_seconds,repeat_seconds,review_seconds,revision,updated_at FROM alarm_merge_unit_overrides WHERE tenant_id=? FOR UPDATE",
            (rs,n)->new OverrideRow(rs.getString("mode"),rs.getObject("gap_seconds",Integer.class),rs.getObject("fixed_seconds",Integer.class),
                rs.getObject("repeat_seconds",Integer.class),rs.getObject("review_seconds",Integer.class),rs.getLong("revision"),
                rs.getObject("updated_at",OffsetDateTime.class)),tenant);
        if(rows.isEmpty()) return new OverrideRow(null,null,null,null,null,0,null);
        return rows.getFirst();
    }

    private OverrideResult writeOverride(String tenant,String mode,Integer gapSeconds,Integer fixedSeconds,
            Integer repeatSeconds,Integer reviewSeconds,OverrideRow existing,String actor,OffsetDateTime now) {
        boolean any=mode!=null||gapSeconds!=null||fixedSeconds!=null||repeatSeconds!=null||reviewSeconds!=null;
        if(!any) {
            if(existing.revision()==0) return new OverrideResult(existing,0);
            if(jdbc.update("DELETE FROM alarm_merge_unit_overrides WHERE tenant_id=? AND revision=?",tenant,existing.revision())!=1)
                throw ApiError.conflict("REVISION_CONFLICT","单位报警归并策略已变化，请刷新");
            return new OverrideResult(new OverrideRow(null,null,null,null,null,0,null),existing.revision()+1);
        }
        boolean unchanged=existing.revision()>0 && Objects.equals(existing.mode(),mode) && Objects.equals(existing.gapSeconds(),gapSeconds)
            && Objects.equals(existing.fixedSeconds(),fixedSeconds) && Objects.equals(existing.repeatSeconds(),repeatSeconds)
            && Objects.equals(existing.reviewSeconds(),reviewSeconds);
        if(unchanged) return new OverrideResult(existing,existing.revision());
        long nextRevision=existing.revision()+1;
        if(existing.revision()==0) {
            jdbc.update("INSERT INTO alarm_merge_unit_overrides(tenant_id,mode,gap_seconds,fixed_seconds,repeat_seconds,review_seconds,revision,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                tenant,mode,gapSeconds,fixedSeconds,repeatSeconds,reviewSeconds,1,actor,now);
            nextRevision=1;
        } else if(jdbc.update("UPDATE alarm_merge_unit_overrides SET mode=?,gap_seconds=?,fixed_seconds=?,repeat_seconds=?,review_seconds=?,revision=?,updated_by=?,updated_at=? WHERE tenant_id=? AND revision=?",
                mode,gapSeconds,fixedSeconds,repeatSeconds,reviewSeconds,nextRevision,actor,now,tenant,existing.revision())!=1) {
            throw ApiError.conflict("REVISION_CONFLICT","单位报警归并策略已变化，请刷新");
        }
        return new OverrideResult(new OverrideRow(mode,gapSeconds,fixedSeconds,repeatSeconds,reviewSeconds,nextRevision,now),nextRevision);
    }

    /** Keep an existing legacy projection's revision in step so rule-flow drift detection remains truthful. */
    private void syncLegacyRow(String tenant,OverrideRow row,int effectiveGapSeconds,String actor,OffsetDateTime now) {
        var rows=jdbc.query("SELECT revision FROM alarm_merge_policies WHERE tenant_id=? FOR UPDATE",
            (rs,n)->rs.getLong(1),tenant);
        if(rows.isEmpty()) return;
        boolean legacyEnabled=row.mode()!=null || row.gapSeconds()!=null;
        if(jdbc.update("UPDATE alarm_merge_policies SET enabled=?,window_seconds=?,revision=revision+1,updated_by=?,updated_at=? WHERE tenant_id=? AND revision=?",
                legacyEnabled,effectiveGapSeconds,actor,now,tenant,rows.getFirst())!=1)
            throw ApiError.conflict("REVISION_CONFLICT","报警分组策略已变化，请刷新");
    }

    private long bumpStateRevision() {
        if(jdbc.update("UPDATE alarm_merge_policy_state SET revision=revision+1 WHERE id=1")!=1)
            throw new IllegalStateException("报警归并策略版本尚未初始化");
        return jdbc.queryForObject("SELECT revision FROM alarm_merge_policy_state WHERE id=1",Long.class);
    }

    private void recordChange(String scope,String tenant,long scopeRevision,AlarmMergePolicyQueries.Effective effective,
            String reason,String actor,OffsetDateTime now) {
        jdbc.update("INSERT INTO alarm_merge_policy_changes(id,scope,tenant_id,scope_revision,effective_revision,mode,gap_seconds,fixed_seconds,repeat_seconds,review_seconds,reason,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            UUID.randomUUID().toString(),scope,tenant,scopeRevision,effective.revision(),effective.mode(),effective.gapSeconds(),
            effective.fixedSeconds(),effective.repeatSeconds(),effective.reviewSeconds(),reason,actor,now);
    }

    private static String trimReason(String reason) {
        if(reason==null || reason.trim().isEmpty() || reason.length()>1000) throw ApiError.bad("必须填写配置原因");
        return reason.trim();
    }

    private static String requireMode(String mode) {
        if(mode==null || !MODES.contains(mode)) throw ApiError.bad("归并模式无效");
        return mode;
    }

    private static String optionalMode(String mode) {
        if(mode==null) return null;
        if(!MODES.contains(mode)) throw ApiError.bad("归并模式无效");
        return mode;
    }

    private static int requireSeconds(Integer value,String label) {
        if(value==null) throw ApiError.bad(label+"必须配置");
        validateSeconds(value,label);
        return value;
    }

    private static void validateSeconds(Integer value,String label) {
        if(value!=null && (value<1 || value>MAX_SECONDS)) throw ApiError.bad(label+"必须在1至604800秒之间");
    }
}
