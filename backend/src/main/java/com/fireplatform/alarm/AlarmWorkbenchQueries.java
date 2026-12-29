package com.fireplatform.alarm;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.shared.*;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

@Service
public class AlarmWorkbenchQueries {
    public record Metrics(long alarmTotal,long unhandled,long handled,long unrecovered,long recovered,long trueFire,long historyOnly) { }
    public record MetricDefinitions(String scope,String timeField,String timeBounds,String unhandled,String unrecovered,String trueFire) { }
    public record Result(List<AlarmQueryService.AlarmRow> items,long total,int page,int size,OffsetDateTime asOf,String timezone,AlarmWorkbenchFilter filters,Metrics metrics,MetricDefinitions metricDefinitions) { }
    private static final MetricDefinitions DEFINITIONS=new MetricDefinitions("FILTERED_ALL_PAGES","ALARM_OCCURRED_AT","FROM_INCLUSIVE_TO_EXCLUSIVE","RESPONSE_UNHANDLED","PHYSICAL_FIRE","CURRENT_CONCLUSION_TRUE_FIRE");
    public record DeviceResult(String deviceId,List<AlarmQueryService.AlarmRow> items,long total,int page,int size,OffsetDateTime asOf,String timezone,AlarmWorkbenchFilter filters,Metrics metrics,MetricDefinitions metricDefinitions) { }
    private final JdbcTemplate jdbc; private final PageSizePolicy sizes; private final DatabaseTime time; private final ParameterTargets targets; private final TransactionRequirements transactions;private final DeviceAccessScope scopes;
    public AlarmWorkbenchQueries(JdbcTemplate jdbc,PageSizePolicy sizes,DatabaseTime time,ParameterTargets targets,TransactionRequirements transactions,DeviceAccessScope scopes) { this.jdbc=jdbc; this.sizes=sizes; this.time=time; this.targets=targets; this.transactions=transactions;this.scopes=scopes; }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public DeviceResult device(String actor,String tenant,String id,int page,Integer size,AlarmWorkbenchFilter filter) { return device(actor,tenant,id,page,size,filter,false); }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public DeviceResult device(String actor,String tenant,String id,int page,Integer size,AlarmWorkbenchFilter filter,boolean customer) {
        transactions.repeatableReadOnly(); targets.require(actor,tenant,id,false);
        var scope=com.fireplatform.shared.EventHistorySql.access(scopes,actor,"alarms.tenant_id","alarms.device_id","alarms.place_id","alarms.location_kind",customer);
        var result=read(actor,page,size,filter,filter.sql(tenant,id,scope));
        return new DeviceResult(id,result.items(),result.total(),result.page(),result.size(),result.asOf(),result.timezone(),result.filters(),result.metrics(),result.metricDefinitions());
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Result query(String actor,String tenant,int page,Integer size,AlarmWorkbenchFilter filter) { return query(actor,tenant,page,size,filter,null,List.of(),false); }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Result query(String actor,String tenant,int page,Integer size,AlarmWorkbenchFilter filter,String extraSql,List<Object> extraArgs) { return query(actor,tenant,page,size,filter,extraSql,extraArgs,false); }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Result query(String actor,String tenant,int page,Integer size,AlarmWorkbenchFilter filter,String extraSql,List<Object> extraArgs,boolean customer) {
        var scope=com.fireplatform.shared.EventHistorySql.access(scopes,actor,"alarms.tenant_id","alarms.device_id","alarms.place_id","alarms.location_kind",customer);
        return read(actor,page,size,filter,filter.sql(tenant,null,scope,extraSql,extraArgs));
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public com.fireplatform.shared.Page<AlarmQueryService.AlarmRow> members(String actor,String tenant,String id,int page,Integer size,boolean customer) {
        var p=Pagination.of(page,size,sizes.defaultPageSize());
        var scope=com.fireplatform.shared.EventHistorySql.access(scopes,actor,"alarms.tenant_id","alarms.device_id","alarms.place_id","alarms.location_kind",customer);
        String where=" FROM alarms WHERE tenant_id=? AND is_simulated=FALSE"+scope.and();
        var args=new ArrayList<Object>(); args.add(tenant); args.addAll(scope.bindings()); args.add(id);
        var target=jdbc.query("SELECT group_id"+where+" AND id=?",(r,n)->r.getString(1),args.toArray());
        if(target.isEmpty()) throw com.fireplatform.shared.ApiError.missing();
        if(target.getFirst()==null) where+=" AND id=?";
        else { where+=" AND group_id=?"; args.set(args.size()-1,target.getFirst()); }
        long total=jdbc.queryForObject("SELECT COUNT(*)"+where,Long.class,args.toArray());
        args.addFirst(actor); args.add(p.size()); args.add(p.offset());
        var rows=jdbc.query("SELECT alarms.*,"+AlarmQueryService.REMARK_COLUMN+","+AlarmQueryService.DEVICE_EUI_COLUMN+","+AlarmQueryService.RECOVERY_COLUMN+where+" ORDER BY occurred_at DESC,id LIMIT ? OFFSET ?",(r,n)->AlarmQueryService.row(r),args.toArray());
        return new com.fireplatform.shared.Page<>(rows,total,p.page(),p.size());
    }
    private Result read(String actor,int page,Integer size,AlarmWorkbenchFilter filter,AlarmWorkbenchFilter.Sql plan) {
        var p=Pagination.of(page,size,sizes.defaultPageSize()); var asOf=time.now().withOffsetSameInstant(ZoneOffset.UTC);
        var metrics=jdbc.queryForObject("""
            SELECT COUNT(*),
                   COUNT(CASE WHEN history_only=FALSE AND response_state='UNHANDLED' THEN 1 END),
                   COUNT(CASE WHEN response_state='HANDLED' THEN 1 END),
                   COUNT(CASE WHEN COALESCE(group_physical_state,physical_state)='FIRE' THEN 1 END),
                   COUNT(CASE WHEN COALESCE(group_physical_state,physical_state)='NORMAL' THEN 1 END),
                   COUNT(CASE WHEN conclusion='TRUE_FIRE' THEN 1 END),
                   COUNT(CASE WHEN history_only=TRUE THEN 1 END)
            FROM alarms"""+plan.where(),(rs,n)->new Metrics(rs.getLong(1),rs.getLong(2),rs.getLong(3),rs.getLong(4),rs.getLong(5),rs.getLong(6),rs.getLong(7)),plan.bindings().toArray());
        var pageArgs=new ArrayList<>(plan.bindings()); pageArgs.addFirst(actor); pageArgs.add(p.size()); pageArgs.add(p.offset());
        var items=jdbc.query("SELECT alarms.*,"+AlarmQueryService.REMARK_COLUMN+","+AlarmQueryService.DEVICE_EUI_COLUMN+","+AlarmQueryService.RECOVERY_COLUMN+" FROM alarms"+plan.where()+" ORDER BY COALESCE(group_last_at,"+AlarmWorkbenchFilter.eventTime(false)+") DESC,id LIMIT ? OFFSET ?",(rs,n)->AlarmQueryService.row(rs,true),pageArgs.toArray());
        return new Result(items,metrics.alarmTotal(),p.page(),p.size(),asOf,"Asia/Shanghai",filter,metrics,DEFINITIONS);
    }
}
