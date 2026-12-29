package com.fireplatform.bulkio;

import com.fireplatform.device.DeviceEventProjection;

import com.fireplatform.identity.AuthService;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.DeviceAccessScope;
import com.fireplatform.shared.ScopeFilter;
import com.fireplatform.shared.LiteralLike;
import com.fireplatform.duty.DutyTelemetryQueries;
import com.fireplatform.duty.AnomalyQueries;
import com.fireplatform.audit.AuditRecordFilter;
import java.time.OffsetDateTime;
import java.util.*;
import com.fireplatform.audit.AuditRecordProjection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** Read-only, scope-preserving exports of operational observations. */
@Component
public final class ObservationDataTransferDomain implements DataTransferDomain {
    private static final Map<String,List<String>> COLUMNS=Map.of(
        "MONITORING",List.of("id","device_id","device_name","address","metric","value","unit","observed_at","received_at","source"),
        "EVENTS",List.of("id","device_id","kind","source_kind","method","status","observed_at","received_at","event_code","event_label"),
        "ALARMS",List.of("id","device_id","event_type","occurred_at","physical_state","response_state","conclusion","revision","time_quality","platform_recorded_at","received_at","group_id","group_first_at","group_last_at","group_count","review_round","history_only","reported_at"),
        "FAULTS",List.of("id","tenant_id","device_id","device_name","address","type_key","type_label","origin","source_kind","source_code","source_label","first_at","latest_at","first_time_basis","latest_time_basis","occurrence_count","recovered","recovered_at","recovery_basis"),
        "NOTIFICATION_ATTEMPTS",List.of("id","event_kind","source_kind","source_id","device_id","contact_id","channel","attempt_no","status","provider_code","provider_id","created_at","finished_at"),
        "AUDIT",List.of("id","tenant_id","tenant_name","occurred_at","action","outcome","actor_ref","actor_reference_state","target_ref","target_reference_state"),
        "MY_NOTIFICATIONS",List.of("id","kind","title","body","status","created_at","read_at","handled_at","revision"));
    private final JdbcTemplate jdbc;
    private final DeviceAccessScope devices;
    private final ScopeFilter scope;
    private final AnomalyQueries anomalies;
    private final DutyTelemetryQueries telemetry;
    private final com.fasterxml.jackson.databind.ObjectMapper json;
    public ObservationDataTransferDomain(JdbcTemplate jdbc,DeviceAccessScope devices,ScopeFilter scope,AnomalyQueries anomalies,DutyTelemetryQueries telemetry,com.fasterxml.jackson.databind.ObjectMapper json){this.jdbc=jdbc;this.devices=devices;this.scope=scope;this.anomalies=anomalies;this.telemetry=telemetry;this.json=json;}

    @Override public List<Kind> kinds(){
        var result=new ArrayList<Kind>();
        for(String kind:COLUMNS.keySet()) {
            String permission=switch(kind){case "ALARMS"->"alarm:read";case "MY_NOTIFICATIONS"->"inbox:read";case "NOTIFICATION_ATTEMPTS"->"notification-resources:read";case "AUDIT"->"audit:read";default->"device:read";};
            boolean customer=kind.equals("MONITORING")||kind.equals("EVENTS")||kind.equals("ALARMS")||kind.equals("FAULTS")||kind.equals("MY_NOTIFICATIONS");
            result.add(new Kind(kind,List.of(),permission,null,false,true,false,customer?Set.of("management","customer"):Set.of("management"),"READ_ONLY"));
        }
        return List.copyOf(result);
    }

    @Override public ExportData export(String kind,AuthService.Identity actor,String tenant,Map<String,String> filters,List<String> selectedIds){
        if(filters==null)filters=Map.of();
        if(!COLUMNS.containsKey(kind))throw ApiError.bad("不支持的观察导出类型");
        Set<String> extras=switch(kind){case "MONITORING"->Set.of("metric","observed_from","observed_to","device_id","history_only");case "EVENTS"->Set.of("kind","status","occurred_from","occurred_to","device_id");case "ALARMS"->Set.of("alarm_format","group_view","point_id","keyword","physical_state","response_state","conclusion","occurred_from","occurred_to","device_id");case "FAULTS"->Set.of("point_id","keyword","from","to","device_id","mode","type_key","current_only");case "NOTIFICATION_ATTEMPTS"->Set.of("event_kind","source_kind","status","occurred_from","occurred_to");case "AUDIT"->Set.of("action","outcome","occurred_from","occurred_to");default->Set.of("status");};
        ScopeFilter.Selection selection=DataTransferFilters.selection(filters,extras).atPoint(filters.get("point_id"));
        validateFilters(kind,filters);
        var checkedIds=DataTransferFilters.selectedIds(selectedIds);
        if(selectedIds!=null&&checkedIds.isEmpty())return new ExportData(COLUMNS.get(kind),List.of());
        if(tenant==null&&kind.equals("MY_NOTIFICATIONS")&&"customer".equals(actor.audience()))throw ApiError.bad("客户收件箱导出需要当前单位");
        List<List<String>> rows=switch(kind){
            case "MONITORING"->monitoring(actor,tenant,selection,filters,selectedIds==null?null:checkedIds);
            case "EVENTS"->events(actor,tenant,selection,filters,selectedIds);
            case "ALARMS"->alarms(actor,tenant,selection,filters,selectedIds);
            case "FAULTS"->faults(actor,tenant,selection,filters,checkedIds);
            case "NOTIFICATION_ATTEMPTS"->attempts(actor,tenant,selection,filters,selectedIds);
            case "AUDIT"->audit(actor,tenant,selection,filters,selectedIds);
            case "MY_NOTIFICATIONS"->inbox(actor,tenant,selection,filters,selectedIds);
            default->throw ApiError.bad("不支持的观察导出类型");
        };
        if(kind.equals("MONITORING")&&selectedIds!=null){var missing=new HashSet<>(checkedIds);for(var row:rows)missing.remove(row.getFirst());if(!missing.isEmpty())throw ApiError.forbidden("勾选记录不存在或不在当前授权及筛选范围内");return new ExportData(COLUMNS.get(kind),rows);}
        return DataTransferFilters.selected(new ExportData(COLUMNS.get(kind),rows),selectedIds);
    }

    private List<List<String>> monitoring(AuthService.Identity actor,String tenant,ScopeFilter.Selection sel,Map<String,String> f,List<String> selectedIds){
        if(sel.empty())return List.of();
        OffsetDateTime from=blank(f.get("observed_from"))?null:date(f.get("observed_from")),to=blank(f.get("observed_to"))?null:date(f.get("observed_to"));String metric=blank(f.get("metric"))?null:f.get("metric");
        String deviceId=blank(f.get("device_id"))?null:f.get("device_id");
        var rows=new ArrayList<List<String>>();var seen=new HashSet<String>();
        var wanted=selectedIds==null?null:new HashSet<>(selectedIds);
        for(int page=1;;page++){
            var result=telemetry.history(actor.user().id(),tenant,sel,metric,from,to,page,100,deviceId);
            var sources=sampleSources(result.items());
            for(var sample:result.items())if(wanted==null||wanted.contains(sample.eventId()))for(var reading:sample.readings()){String identity=sample.eventId()+"\u0000"+reading.metric();if(!seen.add(identity))continue;rows.add(List.of(sample.eventId(),Objects.toString(sample.deviceId(),""),Objects.toString(sample.deviceName(),""),Objects.toString(sample.address(),""),reading.metric(),reading.value(),Objects.toString(reading.unit(),""),Objects.toString(sample.observedAt(),""),Objects.toString(sample.receivedAt(),""),sources.getOrDefault(sample.eventId(),"UNKNOWN")));}
            if(rows.size()>10_000)throw ApiError.bad("导出超过10000行，请收窄范围");if((long)page*result.size()>=result.total()||result.items().isEmpty())break;
        }
        if(!"true".equals(f.get("history_only"))&&from==null&&to==null)for(int page=1;;page++){
            var result=telemetry.current(actor.user().id(),tenant,sel,metric,page,100,deviceId);
            var sources=sampleSources(result.items());
            for(var sample:result.items())if(wanted==null||wanted.contains(sample.eventId()))for(var reading:sample.readings()){String identity=sample.eventId()+"\u0000"+reading.metric();if(!seen.add(identity))continue;rows.add(List.of(sample.eventId(),Objects.toString(sample.deviceId(),""),Objects.toString(sample.deviceName(),""),Objects.toString(sample.address(),""),reading.metric(),reading.value(),Objects.toString(reading.unit(),""),Objects.toString(sample.observedAt(),""),Objects.toString(sample.receivedAt(),""),sources.getOrDefault(sample.eventId(),"UNKNOWN")));}
            if(rows.size()>10_000)throw ApiError.bad("导出超过10000行，请收窄范围");if((long)page*result.size()>=result.total()||result.items().isEmpty())break;
        }
        return rows;
    }
    private Map<String,String> sampleSources(List<DutyTelemetryQueries.Sample> samples) {
        if(samples.isEmpty())return Map.of();
        var result=new HashMap<String,String>();
        var legacy=new ArrayList<String>();var generic=new ArrayList<String>();
        for(var sample:samples){if(sample.eventId().startsWith(DutyTelemetryQueries.GENERIC_BATTERY_PREFIX))generic.add(sample.eventId().substring(DutyTelemetryQueries.GENERIC_BATTERY_PREFIX.length()));else legacy.add(sample.eventId());}
        if(!legacy.isEmpty()){String placeholders=String.join(",",Collections.nCopies(legacy.size(),"?"));jdbc.query("SELECT e.id,COALESCE(m.vendor_platform,e.source_platform,'LEGACY') FROM legacy_ingest_events e LEFT JOIN legacy_ingest_messages m ON m.id=e.message_id AND m.tenant_id=e.tenant_id WHERE e.id IN ("+placeholders+")",rs->{while(rs.next())result.put(rs.getString(1),rs.getString(2));return null;},legacy.toArray());}
        if(!generic.isEmpty()){String placeholders=String.join(",",Collections.nCopies(generic.size(),"?"));jdbc.query("SELECT id,source_kind FROM real_device_battery_observations WHERE id IN ("+placeholders+") AND source_kind='GENERIC_INGEST'",rs->{while(rs.next())result.put(DutyTelemetryQueries.GENERIC_BATTERY_PREFIX+rs.getString(1),rs.getString(2));return null;},generic.toArray());}
        return result;
    }
    private List<List<String>> faults(AuthService.Identity actor,String tenant,ScopeFilter.Selection sel,Map<String,String> f,List<String> ids){
        var from=blank(f.get("from"))?null:date(f.get("from"));
        var to=blank(f.get("to"))?null:date(f.get("to"));
        var selected=ids.isEmpty()?null:Set.copyOf(ids);
        var matches=anomalies.exportHistory(actor.user().id(),tenant,sel,f.get("keyword"),from,to,f.get("mode"),
            blank(f.get("device_id"))?null:f.get("device_id"),f.get("type_key"),Boolean.parseBoolean(f.get("current_only")),"customer".equals(actor.audience()));
        var rows=new ArrayList<List<String>>();
        for(var a:matches) {
            if(selected!=null && !selected.contains(a.id())) continue;
            if(rows.size()==10_000) throw ApiError.bad("导出超过10000行，请收窄范围");
            rows.add(List.of(a.id(),a.tenantId(),a.deviceId(),Objects.toString(a.deviceName(),""),Objects.toString(a.deviceAddress(),""),
                a.typeKey(),a.typeLabel(),a.origin(),a.sourceKind(),Objects.toString(a.sourceCode(),""),Objects.toString(a.sourceLabel(),""),
                Objects.toString(a.firstAt(),""),Objects.toString(a.latestAt(),""),a.firstTimeBasis(),a.latestTimeBasis(),
                Long.toString(a.occurrenceCount()),Boolean.toString(a.recovered()),Objects.toString(a.recoveredAt(),""),Objects.toString(a.recoveryBasis(),"")));
        }
        return rows;
    }
    private String[] eventFields(String params) {
        if(params==null)return new String[]{null,null};
        try {
            var node=json.readTree(params);
            if(!"HIKVISION_FIRECLOUD".equals(node.path("source").asText()))return new String[]{null,null};
            String code=node.path("source_code").asText(null);
            if(code==null||code.isBlank())return new String[]{null,null};
            String label=com.fireplatform.hikvision.HikvisionEventCatalog.label(code);
            return new String[]{code,label==null?"未映射事件":label};
        } catch(com.fasterxml.jackson.core.JsonProcessingException ignored) {
            return new String[]{null,null};
        }
    }
    private List<List<String>> events(AuthService.Identity actor,String tenant,ScopeFilter.Selection sel,Map<String,String> f,List<String> selectedIds){
        boolean customer="customer".equals(actor.audience());
        var units=scope.units(actor.user().id(),"e","tenant_id",tenant,ScopeFilter.Selection.all());
        var access=com.fireplatform.shared.EventHistorySql.access(devices,actor.user().id(),"e.tenant_id","e.device_id","e.place_id","e.location_kind",customer);
        var tree=scope.historyEvents("e",sel);
        var args=new ArrayList<Object>(units.bindings());
        String filter="";if(!blank(f.get("kind"))){filter+=" AND e.kind=?";args.add(f.get("kind"));}
        if(!blank(f.get("status"))){filter+=" AND e.status=?";args.add(f.get("status"));}
        if(!blank(f.get("device_id"))){filter+=" AND e.device_id=?";args.add(f.get("device_id"));}if(!blank(f.get("occurred_from"))){filter+=" AND e.observed_at>=?";args.add(date(f.get("occurred_from")));}if(!blank(f.get("occurred_to"))){filter+=" AND e.observed_at<?";args.add(date(f.get("occurred_to")));}
        String idFilter=idFilter("e",selectedIds,args);args.addAll(access.bindings());args.addAll(tree.bindings());
        return jdbc.query("SELECT e.id,e.device_id,e.kind,e.method,e.observed_at,e.created_at,e.received_at,e.source_kind,e.status,e.params_json FROM "+DeviceEventProjection.SQL+" e JOIN devices d ON d.id=e.device_id AND d.tenant_id=e.tenant_id WHERE 1=1"+units.and()+filter+idFilter+access.and()+tree.and()+" ORDER BY e.created_at DESC,e.id LIMIT 10001",(rs,n)->{
            var row=new ArrayList<String>(List.of(rs.getString(1),Objects.toString(rs.getString(2),""),rs.getString(3),Objects.toString(rs.getString(8),"UNKNOWN"),Objects.toString(rs.getString(4),""),Objects.toString(rs.getString(9),"UNKNOWN"),Objects.toString(rs.getObject(5),""),Objects.toString(rs.getObject(7),"")));
            String[] event=eventFields(rs.getString(10));row.add(Objects.toString(event[0],""));row.add(Objects.toString(event[1],""));
            return row;
        },args.toArray());
    }
    private List<List<String>> alarms(AuthService.Identity actor,String tenant,ScopeFilter.Selection selection,Map<String,String> filters,List<String> selectedIds){
        var units=scope.units(actor.user().id(),"a","tenant_id",tenant,selection);
        var access=com.fireplatform.shared.EventHistorySql.access(devices,actor.user().id(),"a.tenant_id","a.device_id","a.place_id","a.location_kind","customer".equals(actor.audience()));
        var tree=scope.historyEvents("a",selection);
        var args=new ArrayList<Object>();args.addAll(units.bindings());args.addAll(access.bindings());args.addAll(tree.bindings());
        String selected=idFilter("a",selectedIds,args);
        boolean raw="RAW".equals(filters.get("alarm_format"));
        String state=raw?"a.physical_state":"COALESCE(a.group_physical_state,a.physical_state)";
        String view=filters.get("group_view");
        // A past round can have a different conclusion. Classify the group by its current
        // representative, but apply time, selection and access checks to each actual report.
        String groupFilter=raw && ("CONTINUING".equals(view)||"PENDING".equals(view))
            ? " AND EXISTS (SELECT 1 FROM alarms h WHERE h.tenant_id=a.tenant_id AND h.device_id=a.device_id AND h.group_head=TRUE AND h.is_simulated=FALSE AND (h.group_id=a.group_id OR h.id=a.id)"
                +com.fireplatform.alarm.AlarmWorkbenchFilter.groupClause(view,"h.")+")"
            : com.fireplatform.alarm.AlarmWorkbenchFilter.groupClause(view,"a.");
        String where="1=1"+units.and()+access.and()+tree.and()+selected+" AND a.is_simulated=FALSE"+(raw?"":" AND a.group_head=TRUE")
            +groupFilter;
        if(!blank(filters.get("device_id"))){where+=" AND a.device_id=?";args.add(filters.get("device_id"));}
        for(String key:List.of("physical_state","response_state"))if(!blank(filters.get(key))){where+=" AND "+(key.equals("physical_state")?state:"a.response_state")+"=?";args.add(filters.get(key));}
        if("UNHANDLED".equals(filters.get("response_state")) || "UNREVIEWED".equals(filters.get("conclusion")))where+=" AND a.history_only=FALSE";
        if("UNREVIEWED".equals(filters.get("conclusion")))where+=" AND a.conclusion IS NULL";
        else if(!blank(filters.get("conclusion"))){where+=" AND a.conclusion=?";args.add(filters.get("conclusion"));}
        if(!blank(filters.get("keyword"))){String like=LiteralLike.contains(LiteralLike.normalizedKeyword(filters.get("keyword")));where+=" AND (LOWER(a.id) LIKE LOWER(?) ESCAPE '!' OR LOWER(a.device_name) LIKE LOWER(?) ESCAPE '!' OR LOWER(a.address) LIKE LOWER(?) ESCAPE '!')";args.add(like);args.add(like);args.add(like);}
        String eventTime=com.fireplatform.alarm.AlarmWorkbenchFilter.eventTime(true);
        return jdbc.query("SELECT a.id,a.device_id,a.event_type,CASE WHEN a.source_time_known=FALSE THEN NULL ELSE a.occurred_at END,"+state+",a.response_state,a.conclusion,a.revision,CASE WHEN a.source_time_known IS NULL THEN 'LEGACY_UNVERIFIED' WHEN a.source_time_known=TRUE THEN 'SOURCE_REPORTED' ELSE 'SOURCE_TIME_MISSING' END,a.platform_recorded_at,a.received_at,a.group_id,a.group_first_at,a.group_last_at,a.group_count,a.review_round,a.history_only,a.reported_at FROM alarms a WHERE "+where+timeFilter(filters,args,eventTime)+" ORDER BY COALESCE(a.group_last_at,"+eventTime+") DESC,a.id LIMIT 10001",(rs,n)->List.of(rs.getString(1),rs.getString(2),rs.getString(3),Objects.toString(rs.getObject(4),""),rs.getString(5),rs.getString(6),Objects.toString(rs.getString(7),""),Long.toString(rs.getLong(8)),rs.getString(9),Objects.toString(rs.getObject(10),""),
                Objects.toString(rs.getObject(11),""),Objects.toString(rs.getString(12),""),Objects.toString(rs.getObject(13),""),Objects.toString(rs.getObject(14),""),Long.toString(rs.getLong(15)),Long.toString(rs.getLong(16)),Boolean.toString(rs.getBoolean(17)),Objects.toString(rs.getObject(18),"")),args.toArray());
    }
    private List<List<String>> attempts(AuthService.Identity actor,String tenant,ScopeFilter.Selection sel,Map<String,String> f,List<String> selectedIds){var units=scope.units(actor.user().id(),"a","tenant_id",tenant,sel);var access=com.fireplatform.shared.EventHistorySql.access(devices,actor.user().id(),"a.tenant_id","a.device_id","a.place_id","a.location_kind",false);var tree=scope.resolve(sel).historyEvents("a");var args=new ArrayList<Object>();args.addAll(units.bindings());args.addAll(access.bindings());args.addAll(tree.bindings());String idFilter=idFilter("a",selectedIds,args);String where=" WHERE 1=1"+units.and()+access.and()+tree.and()+idFilter;for(String key:List.of("event_kind","source_kind","status"))if(!blank(f.get(key))){where+=" AND a."+key+"=?";args.add(f.get(key));}return jdbc.query("SELECT a.id,a.event_kind,a.source_kind,a.source_id,a.device_id,a.contact_id,a.channel,a.attempt_no,a.status,a.provider_code,a.provider_id,a.created_at,a.finished_at FROM notification_provider_attempts a"+where+timeFilter(f,args,"a.created_at")+" ORDER BY a.created_at DESC,a.id LIMIT 10001",(rs,n)->List.of(rs.getString(1),rs.getString(2),rs.getString(3),rs.getString(4),Objects.toString(rs.getString(5),""),Objects.toString(rs.getString(6),""),rs.getString(7),Integer.toString(rs.getInt(8)),rs.getString(9),Objects.toString(rs.getString(10),""),Objects.toString(rs.getString(11),""),Objects.toString(rs.getObject(12),""),Objects.toString(rs.getObject(13),"")),args.toArray());}
    private List<List<String>> audit(AuthService.Identity actor,String tenant,ScopeFilter.Selection selection,Map<String,String> f,List<String> selectedIds){
        if(selection.empty())return List.of();
        var filter=AuditRecordFilter.parse(f.get("action"),f.get("outcome"),null,null,f.get("occurred_from"),f.get("occurred_to"));
        var authorization=scope.units(actor.user().id(),"a","tenant_id",null,selection);var permitted=authorization.sql();var bindings=new ArrayList<Object>(authorization.bindings());
        if(tenant!=null){permitted+=" AND a.tenant_id=?";bindings.add(tenant);}
        var plan=filter.sql(new ScopeFilter.Clause(permitted,List.copyOf(bindings)));var queryBindings=new ArrayList<Object>(plan.bindings());String selected=idFilter("a",selectedIds,queryBindings);
        return jdbc.query("SELECT "+AuditRecordProjection.COLUMNS+" FROM audit_log a JOIN tenants t ON t.id=a.tenant_id"+plan.where()+selected+" ORDER BY a.occurred_at DESC,a.id ASC LIMIT 10001",(rs,n)->{var row=AuditRecordProjection.row(rs);return List.of(row.id(),row.tenantId(),row.tenantName(),row.occurredAt().toString(),row.action(),row.outcome(),Objects.toString(row.actorRef(),""),row.actorReferenceState(),Objects.toString(row.targetRef(),""),row.targetReferenceState());},queryBindings.toArray());
    }
    private List<List<String>> inbox(AuthService.Identity actor,String tenant,ScopeFilter.Selection sel,Map<String,String> f,List<String> selectedIds){var unit=scope.units(actor.user().id(),"m","tenant_id",tenant,sel);var args=new ArrayList<Object>();String where=" WHERE m.user_id=?";args.add(actor.user().id());if(tenant!=null){where+=" AND m.tenant_id=?";args.add(tenant);}args.addAll(unit.bindings());where+=unit.and();String idFilter=idFilter("m",selectedIds,args);where+=idFilter;if(!blank(f.get("status"))){where+=" AND m.status=?";args.add(f.get("status"));}return jdbc.query("SELECT m.id,m.kind,m.title,m.body,m.status,m.created_at,m.read_at,m.handled_at,m.revision FROM user_messages m"+where+" ORDER BY m.created_at DESC,m.id LIMIT 10001",(rs,n)->List.of(rs.getString(1),rs.getString(2),rs.getString(3),rs.getString(4),rs.getString(5),Objects.toString(rs.getObject(6),""),Objects.toString(rs.getObject(7),""),Objects.toString(rs.getObject(8),""),Long.toString(rs.getLong(9))),args.toArray());}
    private static String idFilter(String alias,List<String> ids,List<Object> args){if(ids==null)return "";args.addAll(ids);return " AND "+alias+".id IN ("+String.join(",",Collections.nCopies(ids.size(),"?"))+")";}
    private static void validateFilters(String kind,Map<String,String> filters){
        if(kind.equals("MONITORING"))choice(filters,"history_only",Set.of("true","false"));
        if(kind.equals("EVENTS")){choice(filters,"kind",Set.of("HEARTBEAT","ALARM","FAULT","OFFLINE","PARAM","OTHER"));choice(filters,"status",Set.of("NORMALIZED","DUPLICATE","PENDING_DECODER","FAILED","NOT_APPLIED","APPLIED","STALE","REJECTED"));}
        if(kind.equals("FAULTS")){choice(filters,"mode",Set.of("EXISTS","NEW"));choice(filters,"current_only",Set.of("true","false"));}
        if(kind.equals("ALARMS")){choice(filters,"physical_state",Set.of("FIRE","NORMAL"));choice(filters,"response_state",Set.of("UNHANDLED","HANDLED"));choice(filters,"alarm_format",Set.of("GROUPED","RAW","BOTH"));choice(filters,"group_view",Set.of("ALL","PENDING","CONTINUING"));com.fireplatform.alarm.AlarmWorkbenchFilter.validatedConclusion(filters.get("conclusion"));}
        if(kind.equals("NOTIFICATION_ATTEMPTS")){choice(filters,"event_kind",Set.of("FIRE","FAULT"));choice(filters,"source_kind",Set.of("ALARM","RAW_FAULT","LEGACY_FAULT"));choice(filters,"status",Set.of("PENDING","SENT","FAILED","UNKNOWN","SUPPRESSED","RESOURCE_UNAVAILABLE"));}
        if(kind.equals("MY_NOTIFICATIONS"))choice(filters,"status",Set.of("UNREAD","READ","HANDLED"));
        String start=kind.equals("FAULTS")?"from":kind.equals("MONITORING")?"observed_from":"occurred_from",end=kind.equals("FAULTS")?"to":kind.equals("MONITORING")?"observed_to":"occurred_to";
        if(!blank(filters.get(start))&&!blank(filters.get(end))&&!date(filters.get(start)).isBefore(date(filters.get(end))))throw ApiError.bad("开始时间必须早于结束时间");
    }
    private static void choice(Map<String,String> filters,String key,Set<String> choices){String value=filters.get(key);if(!blank(value)&&!choices.contains(value))throw ApiError.bad(key+"筛选无效");}
    private static String timeFilter(Map<String,String> filters,List<Object> args,String column){
        var sql=new StringBuilder();
        if(!blank(filters.get("occurred_from"))){sql.append(" AND ").append(column).append(">=?");args.add(date(filters.get("occurred_from")));}
        if(!blank(filters.get("occurred_to"))){sql.append(" AND ").append(column).append("<?");args.add(date(filters.get("occurred_to")));}
        return sql.toString();
    }
    private static OffsetDateTime date(String value){try{return OffsetDateTime.parse(value);}catch(Exception e){throw ApiError.bad("时间筛选格式无效");}}
    private static String extract(String json,String key){try{return new com.fasterxml.jackson.databind.ObjectMapper().readTree(json).path(key).asText("");}catch(Exception e){return "";}}
    private static boolean blank(String value){return value==null||value.isBlank();}
}
