package com.fireplatform.analytics;

import com.fireplatform.alarm.AlarmWorkbenchFilter;
import com.fireplatform.duty.AnomalyQueries;
import com.fireplatform.duty.AnomalyModels.AnomalyEvent;
import java.time.OffsetDateTime;
import java.time.Duration;
import java.util.*;
import org.springframework.stereotype.Component;
import static com.fireplatform.analytics.AnalysisTopic.*;
import static com.fireplatform.analytics.AnalysisData.*;

@Component
class AlarmAnalysis implements AnalysisTopic {
    private final AnalysisData data;
    AlarmAnalysis(AnalysisData data){this.data=data;}
    public String key(){return "ALARMS";}
    public String permission(){return "alarm:read";}
    private static final String FIRST="COALESCE(a.group_first_at,"+AlarmWorkbenchFilter.eventTime(true)+")";
    private static final String REVIEW="""
        (SELECT MIN(r.recorded_at) FROM alarm_review_records r WHERE r.tenant_id=a.tenant_id
          AND r.group_id=COALESCE(a.group_id,a.id) AND r.action='REVIEW' AND r.review_round=a.review_round)
        """;
    public List<Table> read(Query q){
        var w=data.history(q,"a").and("a.is_simulated=FALSE AND a.group_head=TRUE").filter("d.model",q.model());
        w.and(FIRST+"<? AND ("+FIRST+">=? OR "+REVIEW+">=? OR a.response_state='UNHANDLED')",q.to(),q.from(),q.from());
        var facts=data.rows("SELECT a.id,t.name,p.name,a.point_id,a.device_id,a.device_name,d.model,"+FIRST+",a.conclusion,a.response_state,"+REVIEW+",a.group_count,a.history_only,a.group_id,a.tenant_id FROM alarms a JOIN tenants t ON t.id=a.tenant_id LEFT JOIN places p ON p.id=a.place_id LEFT JOIN devices d ON d.id=a.device_id AND d.tenant_id=a.tenant_id",w,FIRST+" DESC,a.id",(rs,n)->{
            var start=rs.getObject(8,OffsetDateTime.class);var reviewed=rs.getObject(11,OffsetDateTime.class);
            boolean pending=!rs.getBoolean(13)&&("UNHANDLED".equals(rs.getString(10))||reviewed!=null&&!reviewed.isBefore(q.to()));
            return List.of(rs.getString(1),rs.getString(2),text(rs.getString(3)),text(rs.getString(4)),rs.getString(5),text(rs.getString(6)),text(rs.getString(7)),time(start),
                Objects.toString(rs.getString(9),"未复核"),time(reviewed),in(start,q)?"是":"否",in(reviewed,q)?"是":"否",pending?"是":reviewed==null&&"HANDLED".equals(rs.getString(10))?"未知":"否",
                text(rs.getLong(12)),reviewed==null||reviewed.isBefore(start)?"":text(Duration.between(start,reviewed).toSeconds()),text(rs.getString(14)),rs.getString(15),rs.getString(10));
        });
        var tests=facts.stream().filter(r->r.get(8).equals("TEST")&&r.get(10).equals("是")).count();
        var included=facts.stream().filter(r->q.includeTests()||!r.get(8).equals("TEST")).toList();
        var groups=included.stream().filter(r->r.get(10).equals("是")).toList();
        long reviewed=groups.stream().filter(r->r.get(17).equals("HANDLED")).count();
        var avg=groups.stream().filter(r->!r.get(14).isEmpty()).mapToLong(r->Long.parseLong(r.get(14))).average();
        var headers=List.of("记录编号","单位","位置","安装点","设备编号","设备","型号","发生时间","有效复核结论","本轮首次复核","时段发生","时段复核","期末待复核","组内上报数","复核耗时秒","报警组","单位编号","处理状态");
        var main=new Table("时段发生报警",q.includeTests()?"含测试，每个归并组一次。":"按当前有效复核结论排除测试；未复核不等于火警。",
            List.of(metric("发生",groups.size(),"组"),metric("其中或另列测试",tests,"组"),metric("未复核",groups.size()-reviewed,"组"),metric("复核率",pct(reviewed,groups.size()),"%"),metric("平均复核时间",avg.isPresent()?Math.round(avg.getAsDouble()):null,"秒")),
            List.of(group("发生趋势",groups,r->period(r.get(7))),counts("复核原因","组",groups,8),group("北京时间分布",groups,r->r.get(7).substring(11,13)+" 时"),
                ranked(counts("高频设备","组",groups,4)),ranked(group("高频安装点",groups,r->r.get(3))),group("单位对比",groups,r->r.get(1)+" · "+r.get(16)),counts("型号分布","组",groups,6)),headers,groups);
        var reviews=included.stream().filter(r->r.get(11).equals("是")||r.get(12).equals("是")).toList();
        var periods=new Table("复核与期末待办","包含以前发生的组；仅有复核时间证据的记录计入本期复核，不能与发生数相加。",
            List.of(metric("时段复核",reviews.stream().filter(r->r.get(11).equals("是")).count(),"组"),metric("期末待复核",reviews.stream().filter(r->r.get(12).equals("是")).count(),"组")),
            List.of(group("复核趋势",reviews,r->r.get(11).equals("是")?period(r.get(9)):null),counts("期末待复核","组",reviews,12)),headers,reviews);
        var raw=data.history(q,"a").and("a.is_simulated=FALSE").filter("d.model",q.model()).period(AlarmWorkbenchFilter.eventTime(true),q);
        if(!q.includeTests())raw.and("NOT EXISTS (SELECT 1 FROM alarms h WHERE h.tenant_id=a.tenant_id AND h.device_id=a.device_id AND h.group_head=TRUE AND (h.id=a.id OR h.group_id=a.group_id) AND h.conclusion='TEST')");
        var rows=data.rows("SELECT a.id,t.name,a.device_id,a.point_id,a.group_id,"+AlarmWorkbenchFilter.eventTime(true)+",a.source_time_known FROM alarms a JOIN tenants t ON t.id=a.tenant_id LEFT JOIN devices d ON d.id=a.device_id AND d.tenant_id=a.tenant_id",raw,"a.occurred_at DESC,a.id",(rs,n)->List.of(rs.getString(1),rs.getString(2),rs.getString(3),text(rs.getString(4)),text(rs.getString(5)),time(rs.getObject(6,OffsetDateTime.class)),Boolean.FALSE.equals(rs.getObject(7))?"接收":rs.getObject(7)==null?"旧记录未核实":"来源"));
        return List.of(main,periods,new Table("原始报警上报","按每次上报的时间和发生地独立筛选。",List.of(metric("上报",rows.size(),"条")),List.of(group("原始上报趋势",rows,r->period(r.get(5)))),List.of("上报编号","单位","设备编号","安装点","报警组","时间","时间依据"),rows));
    }
}

@Component
class FaultAnalysis implements AnalysisTopic {
    private final AnomalyQueries anomalies;private final AnalysisData data;
    FaultAnalysis(AnomalyQueries anomalies,AnalysisData data){this.anomalies=anomalies;this.data=data;}
    public String key(){return "FAULTS";}
    public String permission(){return "device:read";}
    public List<Table> read(Query q){
        var events=anomalies.exportHistory(q.userId(),null,q.scope(),null,null,null,"EXISTS",q.deviceId(),null,false,false);
        var models=new HashMap<String,String>();var units=new HashMap<String,String>();
        var w=new Where().tree(data.scope.units(q.userId(),"d","tenant_id",null,com.fireplatform.shared.ScopeFilter.Selection.all()));
        data.jdbc.query("SELECT d.id,d.model,t.id,t.name FROM devices d JOIN tenants t ON d.tenant_id=t.id"+w.sql,(org.springframework.jdbc.core.RowCallbackHandler)rs->{models.put(rs.getString(1),text(rs.getString(2)));units.put(rs.getString(3),rs.getString(4));},w.args.toArray());
        var rows=new ArrayList<List<String>>();var current=new HashSet<String>();var start=new HashSet<String>();var end=new HashSet<String>();int added=0,recovered=0;
        for(AnomalyEvent a:events){
            String model=models.getOrDefault(a.deviceId(),"");
            if(q.model()!=null&&!q.model().equals(model)||q.pointId()!=null&&!q.pointId().equals(a.pointId()))continue;
            if(!a.recovered())current.add(a.deviceId());
            if(a.firstAt()==null||!a.firstAt().isBefore(q.to())||a.recoveredAt()!=null&&!a.recoveredAt().isAfter(q.from()))continue;
            boolean fresh=in(a.firstAt(),q),resolved=in(a.recoveredAt(),q);
            if(fresh)added++;else start.add(a.deviceId());if(resolved)recovered++;
            if(!a.recovered()||a.recoveredAt()!=null&&!a.recoveredAt().isBefore(q.to()))end.add(a.deviceId());
            rows.add(List.of(a.id(),units.getOrDefault(a.tenantId(),a.tenantId()),text(a.placeId()),text(a.pointId()),text(a.deviceId()),text(a.deviceName()),model,a.typeLabel(),a.origin(),time(a.firstAt()),time(a.recoveredAt()),text(a.occurrenceCount()),fresh?"新增":"以前发生",a.recovered()?"已恢复":"未恢复",hours(a.firstAt(),a.recoveredAt()),a.typeKey(),a.tenantId()));
        }
        var charts=List.of(group("新增趋势",rows,r->r.get(12).equals("新增")?period(r.get(9)):null),group("恢复趋势",rows,r->r.get(10).isEmpty()||r.get(10).compareTo(time(q.to()))>=0?null:period(r.get(10))),
            counts("异常类型","次",rows,7),counts("判定来源","次",rows,8),ranked(counts("设备排名","次",rows,4)),ranked(group("安装点排名",rows,r->r.get(3))),group("单位对比",rows,r->r.get(1)+" · "+r.get(16)),
            group("持续时间",rows,r->r.get(14).equals("未知")?"未恢复或时间未知":Double.parseDouble(r.get(14))<1?"不足1小时":Double.parseDouble(r.get(14))<24?"1至24小时":"至少24小时"));
        return List.of(new Table("时段存在异常","按设备和异常类型归并；新增按首次发生，存在按时段交集。期初和期末只统计有异常依据的设备，无记录不代表正常。",
            List.of(metric("当前异常设备",current.size(),"台"),metric("时段存在",rows.size(),"次"),metric("时段新增",added,"次"),metric("时段恢复",recovered,"次"),metric("期初异常",start.size(),"台"),metric("期末异常",end.size(),"台")),charts,
            List.of("事件编号","单位","位置","安装点","设备编号","名称","型号","异常","依据","首次发生","恢复时间","上报次数","时段分类","当前状态","持续小时","异常代码","单位编号"),rows));
    }
}
