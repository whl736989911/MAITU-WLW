package com.fireplatform.notification;

import com.fireplatform.configuration.AlarmBaseConfigurationQueries;
import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.identity.RequestSecurity;
import com.fireplatform.notification.officialaccount.WechatOfficialAccountChannel;
import com.fireplatform.shared.*;
import jakarta.servlet.http.HttpServletRequest;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/management/notification-assurance")
public class NotificationAssuranceController {
    private final JdbcTemplate jdbc;
    private final RequestSecurity security;
    private final ScopeFilter tree;
    private final DeviceAccessScope scope;
    private final NotificationProviderService provider;
    private final AlarmBaseConfigurationQueries base;
    private final NotificationChannelPolicyService channels;
    private final SuppressionCommands suppression;
    private final RealNotificationService dispatch;
    private final NotificationResourceService resources;
    private final ContactPhoneStorage phones;
    private final WechatOfficialAccountChannel wechat;
    private final DatabaseTime clock;

    public NotificationAssuranceController(JdbcTemplate jdbc, RequestSecurity security, ScopeFilter tree, DeviceAccessScope scope,
            NotificationProviderService provider, AlarmBaseConfigurationQueries base, NotificationChannelPolicyService channels,
            SuppressionCommands suppression, RealNotificationService dispatch, NotificationResourceService resources,
            ContactPhoneStorage phones, WechatOfficialAccountChannel wechat, DatabaseTime clock) {
        this.jdbc=jdbc; this.security=security; this.tree=tree; this.scope=scope; this.provider=provider; this.base=base;
        this.channels=channels; this.suppression=suppression; this.dispatch=dispatch; this.resources=resources;
        this.phones=phones; this.wechat=wechat; this.clock=clock;
    }

    public record Coverage(String id,String name,long contacts,long fire,Long missing,Long failures,Long unknown,
                           boolean realEnabled,boolean smsReady,boolean voiceReady,boolean legacyOverrideActive,Long sms,Long voice) {}
    @GetMapping
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public List<Coverage> coverage(HttpServletRequest req) {
        var actor=security.require(req,"notification-config:read","management");
        String user=actor.user().id(); var selection=security.readSelection(req); var tenant=security.optionalTenant(req);
        var units=tree.units(user,"t","id",tenant,selection);
        Map<String,Map<String,Long>> issues=new HashMap<>();
        boolean inspect=actor.permissions().contains("notification-resources:read");
        if(inspect) {
            var visible=EventHistorySql.access(scope,user,"a.tenant_id","a.device_id","a.place_id","a.location_kind",false);
            var selected=tree.resolve(selection).historyEvents("a");
            var issueUnits=tree.units(user,"a","tenant_id",tenant,selection);
            var args=new ArrayList<Object>(); args.add(clock.now().minusHours(24)); args.addAll(issueUnits.bindings()); args.addAll(selected.bindings()); args.addAll(visible.bindings());
            jdbc.query("SELECT a.tenant_id,a.status,COUNT(*) FROM notification_provider_attempts a WHERE a.created_at>=? AND a.status IN ('FAILED','RESOURCE_UNAVAILABLE','UNKNOWN')"+issueUnits.and()+selected.and()+visible.and()+" GROUP BY a.tenant_id,a.status",
                r->{ issues.computeIfAbsent(r.getString(1),k->new HashMap<>()).put(r.getString(2),r.getLong(3)); },args.toArray());
        }
        var status=provider.status();
        boolean seeDevices=actor.permissions().contains("device:read");
        Map<String,NotificationCoveragePaths.Summary> paths=Map.of();
        if(seeDevices) {
            var visible=scope.predicate(user,"d.tenant_id","d.id");
            var selected=tree.devices(user,"d",tenant,selection);
            var args=new ArrayList<>(selected.bindings()); args.addAll(visible.bindings());
            paths=new NotificationCoveragePaths(base).load(jdbc,units,selected.and()+visible.and(),args.toArray(),inspect);
        }
        var summaries=paths;
        boolean legacy=status.legacyOverrideActive();
        return jdbc.query("""
            SELECT t.id,t.name,COUNT(DISTINCT c.id) AS contacts,
             COUNT(DISTINCT CASE WHEN r.event_scope='FIRE' THEN c.id END) AS fire
            FROM tenants t LEFT JOIN notification_contacts c ON c.tenant_id=t.id AND c.enabled=TRUE
            LEFT JOIN notification_rule_receivers rr ON rr.contact_id=c.id
            LEFT JOIN notification_rules r ON r.id=rr.rule_id AND r.tenant_id=t.id AND r.enabled=TRUE AND r.legacy_mode IS NULL
            WHERE t.enabled=TRUE
            """+units.and()+" GROUP BY t.id,t.name ORDER BY fire,t.name,t.id", (r,n)->{
            var counts=issues.getOrDefault(r.getString(1),Map.of());
            var available=summaries.getOrDefault(r.getString(1),new NotificationCoveragePaths.Summary());
            return new Coverage(r.getString(1),r.getString(2),r.getLong(3),r.getLong(4),seeDevices?available.missing:null,
                inspect?counts.getOrDefault("FAILED",0L)+counts.getOrDefault("RESOURCE_UNAVAILABLE",0L):null,
                inspect?counts.getOrDefault("UNKNOWN",0L):null,status.realEnabled(),status.smsReady(),status.voiceReady(),legacy,
                available.sms,available.voice);
        },units.bindings().toArray());
    }

    public record Uncovered(String id,String name,String deviceEui) {}
    @GetMapping("/uncovered")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Page<Uncovered> uncovered(@RequestParam(defaultValue="1") int page,HttpServletRequest request) {
        var actor=security.require(request,"notification-config:read","management");
        security.require(request,"device:read","management");
        var tenant=security.tenant(request);
        var visible=scope.predicate(actor.user().id(),"d.tenant_id","d.id");
        var selected=tree.devices(actor.user().id(),"d",tenant,security.readSelection(request));
        var args=new ArrayList<>(selected.bindings()); args.addAll(visible.bindings());
        var p=Pagination.of(page,10,10);
        String from=NotificationCoveragePaths.devices()+selected.and()+visible.and()+" AND NOT "+NotificationCoveragePaths.hasRecipient();
        String cte=NotificationRecipients.PLACE_ANCESTORS_CTE;
        long total=jdbc.queryForObject(cte+" SELECT COUNT(*) "+from,Long.class,args.toArray());
        args.add(p.size()); args.add(p.offset());
        var items=jdbc.query(cte+" SELECT d.id,d.name,d.device_eui "+from+" ORDER BY d.name,d.id LIMIT ? OFFSET ?",
            (r,n)->new Uncovered(r.getString(1),r.getString(2),r.getString(3)),args.toArray());
        return new Page<>(items,total,p.page(),p.size());
    }

    public record Step(String rule,String recipient,String channel,int level,long delay,List<String> blockers) {}
    public record PathPreview(boolean applicable,String eligibility,List<String> blockers,List<String> checks,List<Step> steps,Long sms,Long voice) {}

    @GetMapping("/{device}")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public PathPreview preview(@PathVariable String device,@RequestParam String kind,@RequestParam(defaultValue="") String code,HttpServletRequest req) {
        var actor=security.require(req,"notification-config:read","management");
        security.require(req,"device:read","management");
        var tenant=security.tenant(req);
        NotificationPolicy.choice(kind,List.of("FIRE","FAULT"));
        boolean fire=kind.equals("FIRE");
        String event=fire?"FIRE":code.trim();
        if(event.length()>100) throw ApiError.bad("故障代码过长");
        var rows=jdbc.queryForList("SELECT name AS device_name,address,model,place_id,assignment_kind,(SELECT da.point_id FROM device_assignments da WHERE da.tenant_id=d.tenant_id AND da.device_id=d.id AND da.current_slot=1 AND da.kind='POINT') AS point_id FROM devices d WHERE id=? AND tenant_id=? AND archived_at IS NULL AND is_simulated=FALSE",device,tenant);
        if(rows.isEmpty()) throw ApiError.missing();
        var data=rows.getFirst(); var now=clock.now(); data.put("occurred_at",now);
        String assignment=(String)data.get("assignment_kind");
        if ("MAINTENANCE".equals(assignment) || "ARCHIVE".equals(assignment)) {
            String permission="MAINTENANCE".equals(assignment)?"installation:maintenance":"installation:archive";
            if(!fire || !actor.permissions().contains(permission)) throw ApiError.missing();
            return new PathPreview(false,"NOT_APPLICABLE",List.of(),List.of("维护或归档位置的火警仅在内部记录展示，不适用外部通知、次数预留或扣减"),List.of(),null,null);
        }
        scope.requireDevice(actor.user().id(),tenant,device);
        if(!fire) return new PathPreview(false,"NOT_APPLICABLE",List.of(),List.of("设备异常仅平台展示和留档，不适用外部通知，也不预留或扣减次数"),List.of(),null,null);
        var blockers=new ArrayList<String>(); var checks=new ArrayList<String>();
        var status=provider.status();
        if(!status.realEnabled()) blockers.add("真实通知未开启");
        if(status.legacyOverrideActive()) blockers.add("旧替代配置尚未清理，已阻断正式发送");
        if(!base.subscribed(tenant,kind,String.valueOf(data.get("model")),event)) blockers.add("该型号的事件未订阅");
        if(actor.permissions().contains("suppressions:read")) {
            if(suppression.blocked(tenant,device,fire,null)) blockers.add("当前单位或设备屏蔽生效");
        } else checks.add("无权核对通知屏蔽");
        boolean balance=actor.permissions().contains("notification-resources:read");
        String place=(String)data.get("place_id"),point=(String)data.get("point_id");
        var accounts=balance?resources.eligibleAccounts(tenant,place,point,false):List.<NotificationResourceService.Account>of();
        Long sms=balance?accounts.stream().mapToLong(NotificationResourceService.Account::smsRemaining).sum():null;
        Long voice=balance?accounts.stream().mapToLong(NotificationResourceService.Account::voiceRemaining).sum():null;
        if(!balance) checks.add("无权核对短信、语音余额");
        var steps=new ArrayList<Step>();
        var policy=new HashMap<String,Boolean>();
        for(var row:dispatch.recipients(tenant,place,point)) {
            String channel=(String)row.get("channel"); boolean wx=channel.equals("WECHAT");
            var reasons=new ArrayList<String>();
            if(!dispatch.owns(tenant,channel)) reasons.add("本平台未接管该单位的这一渠道");
            boolean enabled=policy.computeIfAbsent(channel,ch->{
                var delivery=base.deliveryPolicy(tenant,kind,ch);
                return delivery.enabled() && delivery.receiveAlarm() && (!ch.equals("SMS") || delivery.pushMessage()) && channels.effective(tenant,(String)data.get("place_id"),ch).enabled();
            });
            if(!enabled) reasons.add("单位或位置通道策略关闭");
            String recipient=(String)row.get("name");
            if(wx) {
                if(row.get("wechat_binding_id")==null) reasons.add("未绑定公众号");
                else try { wechat.prepare(tenant,(String)row.get("contact_id"),data,fire,event); }
                catch(WechatOfficialAccountChannel.Unavailable | ApiError unavailable) { reasons.add("公众号绑定、模板或通道不可用"); }
            } else {
                boolean text=channel.equals("SMS");
                if(!(text?status.smsReady():status.voiceReady())) reasons.add("供应商通道未就绪");
                if(balance && (text?sms:voice)<1) reasons.add("可用次数不足");
                recipient+=" · "+row.get("phone_masked");
                try { phones.normalize(phones.reveal(tenant,(String)row.get("phone_cipher"),(String)row.get("phone_nonce"))); }
                catch(ApiError | IllegalStateException unavailable) { reasons.add("联系人号码不可用"); }
            }
            int level=((Number)row.get("level")).intValue();
            long delay=RealNotificationService.delay(row);
            steps.add(new Step((String)row.get("rule_name"),recipient,channel,level,delay,reasons));
        }
        if(steps.isEmpty()) blockers.add("没有匹配的启用规则与有效接收人");
        steps.sort(Comparator.comparingLong(Step::delay).thenComparingInt(Step::level));
        return new PathPreview(true,"APPLICABLE",blockers,checks,steps,sms,voice);
    }
}
