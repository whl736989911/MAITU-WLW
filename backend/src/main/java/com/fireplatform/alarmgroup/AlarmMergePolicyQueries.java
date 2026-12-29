package com.fireplatform.alarmgroup;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Read side of alarm merge/review/reminder policy and its immutable legacy revision history. */
@Service
public class AlarmMergePolicyQueries {
    /** Legacy unit projection kept for rule-flow readback and existing unit settings. */
    public record Policy(String tenantId,long revision,boolean enabled,Integer windowSeconds,String groupBy,String scopeKind,OffsetDateTime updatedAt) { }
    public record Revision(long revision,boolean enabled,Integer windowSeconds,String groupBy,String scopeKind,String reason,String updatedBy,OffsetDateTime updatedAt) { }

    /** Effective policy captured by a newly created alarm group. All fields resolved, revision >= 1. */
    public record Effective(String mode,int gapSeconds,int fixedSeconds,int repeatSeconds,int reviewSeconds,long revision) { }

    public record PlatformView(String mode,int gapSeconds,int fixedSeconds,int repeatSeconds,int reviewSeconds,long revision,OffsetDateTime updatedAt) { }
    public record OverrideView(String mode,Integer gapSeconds,Integer fixedSeconds,Integer repeatSeconds,Integer reviewSeconds,long revision,OffsetDateTime updatedAt) { }
    public record EffectiveView(String mode,String modeSource,int gapSeconds,String gapSecondsSource,
            int fixedSeconds,String fixedSecondsSource,int repeatSeconds,String repeatSecondsSource,
            int reviewSeconds,String reviewSecondsSource) { }
    public record UnitView(String tenantId,long revision,PlatformView platform,OverrideView override,
            EffectiveView effective,long effectiveRevision) { }

    static final String PLATFORM_SOURCE="PLATFORM";
    static final String UNIT_SOURCE="UNIT";
    private static final Set<String> MODES=Set.of("GAP","FIXED");

    private final JdbcTemplate jdbc;
    private volatile String readLockSql;

    public AlarmMergePolicyQueries(JdbcTemplate jdbc) { this.jdbc=jdbc; }

    @Transactional(readOnly=true)
    public Policy policy(String tenantId) {
        var rows=jdbc.query("SELECT revision,enabled,window_seconds,group_by,scope_kind,updated_at FROM alarm_merge_policies WHERE tenant_id=?",
            (rs,n)->new Policy(tenantId,rs.getLong("revision"),rs.getBoolean("enabled"),rs.getObject("window_seconds",Integer.class),
                rs.getString("group_by"),rs.getString("scope_kind"),rs.getObject("updated_at",OffsetDateTime.class)),tenantId);
        if(rows.isEmpty()) return new Policy(tenantId,0,false,null,"DEVICE_EVENT_TYPE","UNIT",null);
        return rows.getFirst();
    }

    @Transactional(readOnly=true)
    public List<Revision> history(String tenantId) {
        return jdbc.query("SELECT revision,enabled,window_seconds,group_by,scope_kind,reason,updated_by,updated_at FROM alarm_merge_policy_revisions WHERE tenant_id=? ORDER BY revision DESC",
            (rs,n)->new Revision(rs.getLong("revision"),rs.getBoolean("enabled"),rs.getObject("window_seconds",Integer.class),
                rs.getString("group_by"),rs.getString("scope_kind"),rs.getString("reason"),rs.getString("updated_by"),
                rs.getObject("updated_at",OffsetDateTime.class)),tenantId);
    }

    @Transactional(readOnly=true)
    public PlatformView platform() {
        return platformRow("");
    }

    @Transactional(readOnly=true)
    public UnitView unit(String tenantId) {
        PlatformView platform=platformRow("");
        OverrideView override=overrideRow(tenantId,"");
        long revision=stateRevision("");
        return new UnitView(tenantId,override.revision(),platform,override,effectiveView(platform,override),revision);
    }

    /**
     * Called in the caller's transaction after the device lock is held. Uses row locks on the rows actually read:
     * PostgreSQL takes FOR SHARE so concurrent report transactions do not serialize on one platform-wide row;
     * on other stores (the H2 test/runtime fallback) FOR UPDATE is used. Callers joining an already-captured
     * group need not call this at all.
     */
    @Transactional(propagation=Propagation.MANDATORY)
    public Effective effective(String tenantId) {
        String lock=readLock();
        PlatformView platform=platformRow(lock);
        OverrideView override=overrideRow(tenantId,lock);
        long revision=stateRevision(lock);
        Effective effective=effectiveOf(platform,override,revision);
        if(!MODES.contains(effective.mode()) || effective.gapSeconds()<1 || effective.gapSeconds()>604800
                || effective.fixedSeconds()<1 || effective.fixedSeconds()>604800
                || effective.repeatSeconds()<1 || effective.repeatSeconds()>604800
                || effective.reviewSeconds()<1 || effective.reviewSeconds()>604800 || effective.revision()<1)
            throw new IllegalStateException("Alarm merge policy configuration is invalid");
        return effective;
    }

    /** Shared lock over platform defaults, for configuration writers that must resolve a consistent snapshot. */
    @Transactional(propagation=Propagation.MANDATORY)
    PlatformView lockPlatform() {
        return platformRow(readLock());
    }

    private PlatformView platformRow(String lock) {
        var rows=jdbc.query("SELECT mode,gap_seconds,fixed_seconds,repeat_seconds,review_seconds,revision,updated_at FROM alarm_merge_platform_defaults WHERE id=1"+lock,
            (rs,n)->new PlatformView(rs.getString("mode"),rs.getInt("gap_seconds"),rs.getInt("fixed_seconds"),rs.getInt("repeat_seconds"),
                rs.getInt("review_seconds"),rs.getLong("revision"),rs.getObject("updated_at",OffsetDateTime.class)));
        if(rows.isEmpty()) throw new IllegalStateException("Alarm merge policy platform defaults are not initialized");
        return rows.getFirst();
    }

    private OverrideView overrideRow(String tenantId,String lock) {
        var rows=jdbc.query("SELECT mode,gap_seconds,fixed_seconds,repeat_seconds,review_seconds,revision,updated_at FROM alarm_merge_unit_overrides WHERE tenant_id=?"+lock,
            (rs,n)->new OverrideView(rs.getString("mode"),rs.getObject("gap_seconds",Integer.class),rs.getObject("fixed_seconds",Integer.class),
                rs.getObject("repeat_seconds",Integer.class),rs.getObject("review_seconds",Integer.class),rs.getLong("revision"),
                rs.getObject("updated_at",OffsetDateTime.class)),tenantId);
        if(rows.isEmpty()) return new OverrideView(null,null,null,null,null,0,null);
        return rows.getFirst();
    }

    private long stateRevision(String lock) {
        var rows=jdbc.queryForList("SELECT revision FROM alarm_merge_policy_state WHERE id=1"+lock,Long.class);
        if(rows.isEmpty() || rows.getFirst()<1) throw new IllegalStateException("Alarm merge policy revision is not initialized");
        return rows.getFirst();
    }

    static Effective effectiveOf(PlatformView platform,OverrideView override,long revision) {
        String mode=override.mode()!=null?override.mode():platform.mode();
        int gap=override.gapSeconds()!=null?override.gapSeconds():platform.gapSeconds();
        int fixed=override.fixedSeconds()!=null?override.fixedSeconds():platform.fixedSeconds();
        int repeat=override.repeatSeconds()!=null?override.repeatSeconds():platform.repeatSeconds();
        int review=override.reviewSeconds()!=null?override.reviewSeconds():platform.reviewSeconds();
        return new Effective(mode,gap,fixed,repeat,review,revision);
    }

    static EffectiveView effectiveView(PlatformView platform,OverrideView override) {
        return new EffectiveView(
            override.mode()!=null?override.mode():platform.mode(),override.mode()!=null?UNIT_SOURCE:PLATFORM_SOURCE,
            override.gapSeconds()!=null?override.gapSeconds():platform.gapSeconds(),override.gapSeconds()!=null?UNIT_SOURCE:PLATFORM_SOURCE,
            override.fixedSeconds()!=null?override.fixedSeconds():platform.fixedSeconds(),override.fixedSeconds()!=null?UNIT_SOURCE:PLATFORM_SOURCE,
            override.repeatSeconds()!=null?override.repeatSeconds():platform.repeatSeconds(),override.repeatSeconds()!=null?UNIT_SOURCE:PLATFORM_SOURCE,
            override.reviewSeconds()!=null?override.reviewSeconds():platform.reviewSeconds(),override.reviewSeconds()!=null?UNIT_SOURCE:PLATFORM_SOURCE);
    }

    /**
     * PostgreSQL allows FOR SHARE to coexist across readers while blocking configuration UPDATE/DELETE.
     * Other supported stores (H2 in tests/dev) only expose FOR UPDATE.
     */
    private String readLock() {
        String lock=readLockSql;
        if(lock!=null) return lock;
        String product=jdbc.execute((ConnectionCallback<String>) connection -> connection.getMetaData().getDatabaseProductName());
        lock=product!=null && product.toLowerCase(Locale.ROOT).contains("postgres")?" FOR SHARE":" FOR UPDATE";
        readLockSql=lock;
        return lock;
    }
}
