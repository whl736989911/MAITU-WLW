package com.fireplatform.notification;

import com.fireplatform.configuration.AlarmBaseConfigurationQueries;
import com.fireplatform.shared.ScopeFilter;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;

/** One inventory read, not a preview and a tree walk over JDBC per device. */
final class NotificationCoveragePaths {
    private record Owner(String tenant,String type,String id) {}
    private record Balance(long sms,long voice) {}
    static final class Summary {
        long missing;
        Long sms,voice;
        void include(long text,long calls,boolean textApplicable,boolean voiceApplicable) {
            if(textApplicable) sms=sms==null?text:Math.min(sms,text);
            if(voiceApplicable) voice=voice==null?calls:Math.min(voice,calls);
        }
    }
    private record Channels(Boolean sms,Boolean voice) {}
    private final Map<Owner,Channels> channels=new HashMap<>();
    private final AlarmBaseConfigurationQueries base;
    private final Map<String,AlarmBaseConfigurationQueries.Configuration> configs=new HashMap<>();
    NotificationCoveragePaths(AlarmBaseConfigurationQueries base) { this.base=base; }
    private final Map<String,String> parents=new HashMap<>();
    private final Map<Owner,Balance> accounts=new HashMap<>();
    private final Map<String,Summary> results=new HashMap<>();

    static String devices() {
        return """
            FROM devices d LEFT JOIN device_assignments da ON da.tenant_id=d.tenant_id AND da.device_id=d.id
            AND da.kind='POINT' AND da.current_slot=1
            JOIN tenants t ON t.id=d.tenant_id
            WHERE d.archived_at IS NULL AND d.is_simulated=FALSE AND t.enabled=TRUE
            AND (d.assignment_kind IS NULL OR d.assignment_kind NOT IN ('MAINTENANCE','ARCHIVE'))
            """;
    }
    static String hasRecipient() {
        return NotificationRecipients.fireRuleExistsSql("d.tenant_id","d.place_id","da.point_id");
    }
    Map<String,Summary> load(JdbcTemplate jdbc,ScopeFilter.Clause units,String filter,Object[] args,boolean balances) {
        if(balances) {
            jdbc.query("""
                SELECT p.tenant_id,p.scope_type,p.scope_key,p.sms_enabled,p.voice_enabled
                FROM notification_channel_policies p JOIN tenants t ON t.id=p.tenant_id WHERE t.enabled=TRUE
                """+units.and(),r->{ channels.put(new Owner(r.getString(1),r.getString(2),r.getString(3)),
                    new Channels(r.getObject(4,Boolean.class),r.getObject(5,Boolean.class))); },units.bindings().toArray());
            jdbc.query("SELECT p.id,p.parent_place_id FROM places p JOIN tenants t ON t.id=p.tenant_id WHERE t.enabled=TRUE"+units.and(),
                r->{ parents.put(r.getString(1),r.getString(2)); },units.bindings().toArray());
            jdbc.query("""
                SELECT b.tenant_id,b.owner_type,b.owner_id,b.sms_total-b.sms_used,b.voice_total-b.voice_used
                FROM notification_resource_accounts b JOIN tenants t ON t.id=b.tenant_id WHERE t.enabled=TRUE AND b.enabled=TRUE
                """+units.and(),r->{ accounts.put(new Owner(r.getString(1),r.getString(2),r.getString(3)),new Balance(r.getLong(4),r.getLong(5))); },units.bindings().toArray());
        }
        String byChannel=balances ? ","+NotificationRecipients.fireRuleExistsSql("d.tenant_id","d.place_id","da.point_id","SMS")
            +","+NotificationRecipients.fireRuleExistsSql("d.tenant_id","d.place_id","da.point_id","VOICE") : "";
        jdbc.query(NotificationRecipients.PLACE_ANCESTORS_CTE+" SELECT d.tenant_id,d.place_id,da.point_id,t.notification_top_down,t.notification_fallback,"
            +hasRecipient()+",d.model"+byChannel+" "+devices()+filter,r->{
            String tenant=r.getString(1);
            var summary=results.computeIfAbsent(tenant,k->new Summary());
            if(!r.getBoolean(6)) { summary.missing++; return; }
            if(!balances) return;
            var config=configs.computeIfAbsent(tenant,base::configuration).value();
            var service=(Map<?,?>)config.get("unitService");
            if(service!=null && Boolean.FALSE.equals(service.get("receiveAlarm"))) return;
            if(config.get("subscriptions") instanceof Map<?,?> subscriptions && subscriptions.get("FIRE") instanceof Map<?,?> exclusions
                && exclusions.get(r.getString(7)) instanceof List<?> codes && codes.contains("FIRE")) return;
            include(summary,tenant,r.getString(2),r.getString(3),r.getBoolean(4),r.getBoolean(5),r.getBoolean(8) && (service==null || !Boolean.FALSE.equals(service.get("pushMessage"))),r.getBoolean(9));
        },args);
        return results;
    }

    private void include(Summary summary,String tenant,String place,String point,boolean topDown,boolean fallback,boolean smsApplicable,boolean voiceApplicable) {
        long sms=0,voice=0;
        Boolean textEnabled=null,voiceEnabled=null;
        boolean found=false;
        int depth=0;
        Balance balance=point==null?null:accounts.get(new Owner(tenant,"POINT",point));
        while(true) {
            if(balance!=null && (fallback || topDown || !found)) {
                sms=fallback?sms+balance.sms():balance.sms();
                voice=fallback?voice+balance.voice():balance.voice();
                found=true;
            }
            var policy=channels.get(place==null?new Owner(tenant,"UNIT",tenant):new Owner(tenant,"PLACE",place));
            if(policy!=null) {
                if(textEnabled==null) textEnabled=policy.sms();
                if(voiceEnabled==null) voiceEnabled=policy.voice();
            }
            if(place==null) {
                balance=accounts.get(new Owner(tenant,"ORGANIZATION",tenant));
                if(balance!=null && (fallback || topDown || !found)) {
                    sms=fallback?sms+balance.sms():balance.sms();
                    voice=fallback?voice+balance.voice():balance.voice();
                }
                break;
            }
            if(++depth>parents.size() || !parents.containsKey(place)) return;
            balance=accounts.get(new Owner(tenant,"PLACE",place));
            place=parents.get(place);
        }
        summary.include(sms,voice,smsApplicable && Boolean.TRUE.equals(textEnabled),voiceApplicable && Boolean.TRUE.equals(voiceEnabled));
    }
}
