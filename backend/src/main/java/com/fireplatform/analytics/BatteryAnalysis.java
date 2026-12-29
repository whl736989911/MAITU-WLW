package com.fireplatform.analytics;

import com.fireplatform.duty.AnomalyQueries;
import com.fireplatform.duty.DutyTelemetryQueries;
import com.fireplatform.shared.FieldMaintenance;
import com.fireplatform.shared.ApiError;
import java.time.OffsetDateTime;
import java.util.*;
import static com.fireplatform.analytics.AnalysisData.*;
import static com.fireplatform.analytics.AnalysisTopic.*;
import org.springframework.stereotype.Component;

@Component
class BatteryAnalysis implements AnalysisTopic {
    private final AnalysisData data;
    private final AnomalyQueries anomalies;
    private final DutyTelemetryQueries telemetry;
    BatteryAnalysis(AnalysisData data,AnomalyQueries anomalies,DutyTelemetryQueries telemetry){this.data=data;this.anomalies=anomalies;this.telemetry=telemetry;}
    public String key(){return "BATTERY";}
    public String permission(){return "maintenance:read";}
    record Mark(String id,String tenant,String device,String point,String serial,OffsetDateTime at,String action){}
    record Fact(OffsetDateTime at,String kind,String id){}
    public List<Table> read(Query q){
        var w=new Where().tree(data.scope.devices(q.userId(),"m",null,q.scope())).visible(FieldMaintenance.visibility(data.access,q.userId()))
            .and("m.kind='MAINTENANCE' AND m.actual_at<? AND EXISTS (SELECT 1 FROM maintenance_record_items i WHERE i.record_id=m.id AND i.option_id IN ('maintenance-replace-battery','maintenance-refill-battery'))",q.to())
            .filter("m.device_id",q.deviceId()).filter("d.model",q.model());
        var work=data.rows("SELECT m.id,m.tenant_name,m.device_id,m.point_id,m.serial,m.actual_at,EXISTS (SELECT 1 FROM maintenance_record_items i WHERE i.record_id=m.id AND i.option_id='maintenance-replace-battery'),EXISTS (SELECT 1 FROM maintenance_record_items i WHERE i.record_id=m.id AND i.option_id='maintenance-refill-battery') FROM field_maintenance_records m JOIN devices d ON d.id=m.device_id AND d.tenant_id=m.tenant_id",w,"m.actual_at,m.id",(r,n)->new Mark(r.getString(1),r.getString(2),r.getString(3),r.getString(4),text(r.getString(5)),r.getObject(6,OffsetDateTime.class),r.getBoolean(7)?r.getBoolean(8)?"更换及补装":"更换":"补装"));
        var start=new Where().tree(data.scope.devices(q.userId(),"s",null,q.scope())).visible(data.access.historicalPredicate(q.userId(),"s.tenant_id","s.device_id","s.place_id"))
            .and("d.is_simulated=FALSE AND s.action='REGISTER' AND s.kind='POINT' AND s.started_at<? AND NOT EXISTS (SELECT 1 FROM device_assignments prev WHERE prev.device_id=s.device_id AND prev.id<>s.id AND (prev.started_at IS NULL OR prev.started_at<s.started_at))",q.to()).filter("s.device_id",q.deviceId()).filter("d.model",q.model());
        var marks=new ArrayList<>(data.rows("SELECT s.id,t.name,d.id,s.point_id,d.device_eui,s.started_at FROM device_assignments s JOIN devices d ON s.device_id=d.id AND s.tenant_id=d.tenant_id JOIN tenants t ON t.id=s.tenant_id",start,"s.started_at,s.id",(r,n)->new Mark(r.getString(1),r.getString(2),r.getString(3),r.getString(4),r.getString(5),r.getObject(6,OffsetDateTime.class),"首次安装")));
        marks.addAll(work);marks.sort(Comparator.comparing(Mark::at).thenComparing(Mark::id));
        var facts=new HashMap<String,List<Fact>>();
        if(!marks.isEmpty()){
            var from=marks.getFirst().at();
            if(!from.isBefore(q.to()))throw ApiError.bad("装电时间无效");
            for(var a:anomalies.exportHistory(q.userId(),null,q.scope(),null,from,q.to(),"NEW",q.deviceId(),null,false,false)){
                if(a.firstAt()!=null&&a.deviceId()!=null)facts.computeIfAbsent(a.deviceId(),k->new ArrayList<>()).add(new Fact(a.firstAt(),a.typeKey(),a.id()));
            }
            if(q.has("alarm:read")){
                String eventTime=com.fireplatform.alarm.AlarmWorkbenchFilter.eventTime(true);
                var filter=data.history(q,"a").and("a.is_simulated=FALSE AND a.group_head=TRUE AND "+eventTime+">=? AND "+eventTime+"<?",from,q.to());
                if(!q.includeTests())filter.and("a.conclusion IS NULL OR a.conclusion<>'TEST'");
                data.jdbc.query("SELECT a.device_id,"+eventTime+",a.id FROM alarms a"+filter.sql,(org.springframework.jdbc.core.RowCallbackHandler)r->{facts.computeIfAbsent(r.getString(1),k->new ArrayList<>()).add(new Fact(r.getObject(2,OffsetDateTime.class),"ALARM",r.getString(3)));},filter.args.toArray());
            }
            for(int page=1;;page++){
                var samples=telemetry.history(q.userId(),null,q.scope(),null,from,q.to(),page,100,q.deviceId());
                if(samples.total()>MAX_DETAILS)throw ApiError.bad("同期监测超过10000条，请按设备缩小范围");
                for(var s:samples.items())for(var r:s.readings())if(Set.of("rssi","rsrp","signal","signal_strength","signal_quality","csq","snr").contains(r.metric())&&s.observedAt()!=null)
                    facts.computeIfAbsent(s.deviceId(),k->new ArrayList<>()).add(new Fact(s.observedAt(),"SIGNAL",r.metric()+" "+r.value()+text(r.unit())+" · "+time(s.observedAt())));
                if((long)page*samples.size()>=samples.total()||samples.items().isEmpty())break;
            }
        }
        var last=new HashMap<String,Mark>();var rows=new ArrayList<List<String>>();
        for(var m:marks){var before=last.put(m.device(),m);if(before!=null)cycle(q,rows,before,m,facts.getOrDefault(m.device(),List.of()));
            else if(!m.action().equals("首次安装")&&in(m.at(),q)&&(q.pointId()==null||q.pointId().equals(m.point())))rows.add(List.of(m.id(),m.tenant(),text(m.point()),m.serial(),"未知",time(m.at()),m.action(),"未知","未知","未知","未知","未知"));}
        for(var m:last.values())cycle(q,rows,m,null,facts.getOrDefault(m.device(),List.of()));
        var metrics=new ArrayList<Metric>();
        for(String label:List.of("首次低电量","装电间隔")){
            var values=rows.stream().filter(r->(label.equals("首次低电量")?r.get(6).equals(label):!r.get(6).equals("首次低电量"))&&!r.get(7).equals("未知")).mapToDouble(r->Double.parseDouble(r.get(7))).summaryStatistics();
            metrics.add(metric(label+"有效样本",values.getCount(),"段"));metrics.add(metric(label+"平均",values.getCount()==0?null:Math.round(values.getAverage()),"小时"));
        }
        return List.of(new Table("电池使用周期","首次明确低电量与实际装电间隔分开统计，补装不等于耗尽。仅列授权范围内同期证据；缺少起止时间不计均值。",metrics,
            List.of(counts("周期结束原因","段",rows,6),group("装电趋势",rows,r->r.get(6).equals("首次低电量")?null:period(r.get(5)))),
            List.of("依据编号","单位","安装点","设备编号","起点","截止","动作","间隔小时","同期报警组","同期异常","事件编号","信号实测"),rows));
    }
    private void cycle(Query q,List<List<String>> rows,Mark before,Mark next,List<Fact> facts){
        var end=next==null?q.to():next.at();
        var period=facts.stream().filter(f->!f.at().isBefore(before.at())&&f.at().isBefore(end)).sorted(Comparator.comparing(Fact::at)).toList();
        var low=period.stream().filter(f->f.kind().equals("LOW_BATTERY")).findFirst();
        low.ifPresent(f->add(q,rows,before,new Mark(f.id(),before.tenant(),before.device(),before.point(),before.serial(),f.at(),"首次低电量"),period));
        if(next!=null)add(q,rows,before,next,period);
    }
    private void add(Query q,List<List<String>> rows,Mark before,Mark next,List<Fact> period){
        if(!in(next.at(),q)||q.pointId()!=null&&!q.pointId().equals(next.point()))return;
        int alarm=0,fault=0;var signal=new StringJoiner("；");var ids=new StringJoiner("、");
        for(var f:period)if(!f.at().isAfter(next.at())){
            if(f.kind().equals("SIGNAL")){signal.add(f.id());continue;}
            if(f.kind().equals("ALARM"))alarm++;else fault++;ids.add(f.id());
        }
        rows.add(List.of(next.id(),next.tenant(),text(next.point()),next.serial(),time(before.at()),time(next.at()),next.action(),hours(before.at(),next.at()),q.has("alarm:read")?text(alarm):"未授权",text(fault),ids.toString(),signal.length()==0?"未知":signal.toString()));
    }
}
