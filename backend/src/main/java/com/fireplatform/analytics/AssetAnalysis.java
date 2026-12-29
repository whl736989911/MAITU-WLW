package com.fireplatform.analytics;

import com.fireplatform.shared.FieldMaintenance;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.stereotype.Component;
import static com.fireplatform.analytics.AnalysisTopic.*;
import static com.fireplatform.analytics.AnalysisData.*;

@Component
class AssetAnalysis implements AnalysisTopic {
    final AnalysisData data;
    AssetAnalysis(AnalysisData data){this.data=data;}
    public String key(){return "DEVICES";}
    public String permission(){return "device:read";}
    static String vendor(String d){
        return "CASE WHEN EXISTS (SELECT 1 FROM device_source_bindings b WHERE b.device_id="+d+".id AND b.driver_key='HIKVISION_FIRECLOUD') OR EXISTS (SELECT 1 FROM hikvision_discovered_devices h WHERE h.local_device_id="+d+".id) THEN '海康' "
            +"WHEN EXISTS (SELECT 1 FROM device_aliases x WHERE x.device_id="+d+".id AND x.kind='EUI') OR "+d+".integration_state='LEGACY_UNVERIFIED' THEN '旧厂商' ELSE '未知' END";
    }
    List<List<String>> active(Query q){
        var w=new Where().tree(data.scope.devices(q.userId(),"d",null,q.scope())).visible(data.access.predicate(q.userId(),"d.tenant_id","d.id"))
            .and("d.is_simulated=FALSE AND d.archived_at IS NULL AND d.assignment_kind='POINT'").filter("d.model",q.model()).filter("d.id",q.deviceId()).filter("s.point_id",q.pointId());
        return data.rows("SELECT d.id,t.name,p.name,s.point_id,d.device_eui,d.model,"+vendor("d")+",d.physical_state,d.battery_percent,s.started_at,d.tenant_id,d.name FROM devices d JOIN tenants t ON t.id=d.tenant_id LEFT JOIN places p ON p.id=d.place_id LEFT JOIN device_assignments s ON s.device_id=d.id AND s.tenant_id=d.tenant_id AND s.current_slot=1",w,"d.tenant_id,d.id",(r,n)->List.of(r.getString(1),r.getString(2),text(r.getString(3)),text(r.getString(4)),r.getString(5),text(r.getString(6)),r.getString(7),text(r.getString(8)),text(r.getObject(9)),time(r.getObject(10,OffsetDateTime.class)),r.getString(11),r.getString(12)));
    }
    public List<Table> read(Query q){
        var rows=active(q);long hik=rows.stream().filter(r->r.get(6).equals("海康")).count();
        var tables=new ArrayList<Table>();
        tables.add(new Table("在用设备","当前存量不随时段改变。新设备占比是设备构成，不代表计划完成率；无来源依据记未知。",
            List.of(metric("在用设备",rows.size(),"台"),metric("旧厂商",rows.stream().filter(r->r.get(6).equals("旧厂商")).count(),"台"),metric("海康",hik,"台"),metric("新设备占比",pct(hik,rows.size()),"%")),
            List.of(counts("厂商构成","台",rows,6),counts("型号","台",rows,5),group("单位对比",rows,r->r.get(1)+" · "+r.get(10)),counts("物理状态","台",rows,7)),
            List.of("设备ID","单位","位置","安装点","设备编号","型号","厂商","物理状态","电量百分比","本次安装","单位编号","设备名称"),rows));
        var w=new Where().tree(data.scope.devices(q.userId(),"s",null,q.scope())).visible(data.access.historicalPredicate(q.userId(),"s.tenant_id","s.device_id","s.place_id"))
            .and("s.kind='POINT' AND d.is_simulated=FALSE AND (s.started_at IS NULL OR s.started_at<?) AND (s.ended_at IS NULL OR s.ended_at>=?)",q.to(),q.from())
            .filter("d.model",q.model()).filter("s.device_id",q.deviceId()).filter("s.point_id",q.pointId());
        var periods=data.rows("SELECT s.id,t.name,s.place_id,s.point_id,d.device_eui,d.model,"+vendor("d")+",s.started_at,s.ended_at,s.action,s.device_id FROM device_assignments s JOIN devices d ON d.id=s.device_id AND d.tenant_id=s.tenant_id JOIN tenants t ON t.id=s.tenant_id",w,"s.started_at,s.id",(r,n)->{
            var from=r.getObject(8,OffsetDateTime.class);var to=r.getObject(9,OffsetDateTime.class);
            return List.of(r.getString(1),r.getString(2),text(r.getString(3)),text(r.getString(4)),r.getString(5),text(r.getString(6)),r.getString(7),time(from),time(to),r.getString(10),
                from==null?"未知":from.isBefore(q.from())?"是":"否",from==null||q.to().isAfter(q.asOf())?"未知":to==null||!to.isBefore(q.to())?"是":"否",r.getString(11));});
        var charts=new ArrayList<Chart>();
        for(String v:List.of("海康","旧厂商","未知")){
            charts.add(group(v+" · 进入安装点",periods,r->r.get(6).equals(v)&&r.get(7).compareTo(time(q.from()))>=0?period(r.get(7)):null));
            charts.add(group(v+" · 离开安装点",periods,r->r.get(6).equals(v)&&r.get(8).compareTo(time(q.to()))<0?period(r.get(8)):null));
        }
        tables.add(new Table("安装变动与时点对比","按实际安装区间，移机单列动作；无起始依据的不计入已证实存量。历史状态无可靠证据时未知。",
            List.of(metric("期初有据在用",periods.stream().filter(r->r.get(10).equals("是")).map(r->r.get(12)).distinct().count(),"台"),metric("期末有据在用",q.to().isAfter(q.asOf())?null:periods.stream().filter(r->r.get(11).equals("是")).map(r->r.get(12)).distinct().count(),"台")),charts,
            List.of("安装段","单位","位置","安装点","设备编号","型号","厂商","开始","结束","动作","期初在用","期末在用","设备ID"),periods));
        if(q.has("maintenance:read"))tables.add(replacements(q));
        return tables;
    }
    Table replacements(Query q){
        var w=new Where().tree(data.scope.devices(q.userId(),"m",null,q.scope())).visible(FieldMaintenance.visibility(data.access,q.userId())).and("m.kind='REPLACE'")
            .period("m.occurred_at",q).filter("m.point_id",q.pointId()).filter("d.model",q.model());
        if(q.deviceId()!=null)w.and("m.device_id=? OR m.next_device_id=?",q.deviceId(),q.deviceId());
        if(!q.options().isEmpty())w.and("m.reason_id IN ("+String.join(",",Collections.nCopies(q.options().size(),"?"))+")",q.options().toArray());
        var rows=data.rows("SELECT m.id,m.tenant_name,m.place_name,m.point_id,m.serial,m.next_serial,m.reason_name,m.occurred_at,d.model,"+vendor("d")+","+vendor("n")+",s.started_at,s.ended_at FROM field_maintenance_records m LEFT JOIN devices d ON d.id=m.device_id AND d.tenant_id=m.tenant_id LEFT JOIN devices n ON n.id=m.next_device_id AND n.tenant_id=m.tenant_id LEFT JOIN device_assignments z ON z.operation_id=m.operation_id AND z.device_id=m.device_id AND z.action='REPLACE_OUT' LEFT JOIN device_assignments s ON s.device_id=m.device_id AND s.point_id=m.point_id AND s.ended_at=z.started_at AND s.kind='POINT'",w,"m.occurred_at DESC,m.id",(r,i)->List.of(r.getString(1),r.getString(2),text(r.getString(3)),text(r.getString(4)),text(r.getString(5)),text(r.getString(6)),text(r.getString(7)),time(r.getObject(8,OffsetDateTime.class)),text(r.getString(9)),r.getString(10),r.getString(11),hours(r.getObject(12,OffsetDateTime.class),r.getObject(13,OffsetDateTime.class))));
        var durations=rows.stream().filter(r->!r.get(11).equals("未知")).mapToDouble(r->Double.parseDouble(r.get(11))).summaryStatistics();
        java.util.function.Predicate<List<String>> upgrade=r->r.get(9).equals("旧厂商")&&r.get(10).equals("海康");
        var charts=new ArrayList<Chart>();charts.add(group("旧机换新趋势",rows,r->upgrade.test(r)?period(r.get(7)):null));charts.add(counts("更换原因","次",rows,6));
        for(int col:List.of(3,8,9)){
            var bars=group("在点平均小时 · "+(col==3?"安装点":col==8?"型号":"厂商"),rows,r->r.get(11).equals("未知")?null:r.get(col));
            charts.add(new Chart(bars.title(),"小时",bars.bars().stream().map(b->bar(b.label(),b.rows().stream().mapToDouble(i->Double.parseDouble(rows.get(i).get(11))).average().orElseThrow(),b.rows())).toList()));
        }
        return new Table("换下设备使用周期","仅已完成的连续安装段；当前使用中和起止不明不计均值。按旧机归类，不代表寿命。",
            List.of(metric("旧机换新",rows.stream().filter(upgrade).count(),"次"),metric("有效样本",durations.getCount(),"段"),metric("平均",durations.getCount()==0?null:Math.round(durations.getAverage()),"小时"),metric("最长",durations.getCount()==0?null:durations.getMax(),"小时"),metric("最短",durations.getCount()==0?null:durations.getMin(),"小时")),charts,
            List.of("换机编号","单位","位置","安装点","设备编号","新机编号","原因","时间","旧机型号","原厂商","新厂商","在点使用小时"),rows);
    }
}

@Component
class PointAnalysis implements AnalysisTopic {
    private final AssetAnalysis assets;
    PointAnalysis(AssetAnalysis assets){this.assets=assets;}
    public String key(){return "POINTS";}
    public String permission(){return "device:read";}
    public List<Table> read(Query q){
        var points=inventory(q);
        return q.has("maintenance:read")?List.of(points,assets.replacements(q)):List.of(points);
    }
    Table inventory(Query q){
        var data=assets.data;var w=new Where().tree(data.scope.devices(q.userId(),"p",null,q.scope())).filter("p.id",q.pointId());
        var place=data.access.placePredicate(q.userId(),"p.tenant_id","p.place_id");
        var device=data.access.historicalPredicate(q.userId(),"s.tenant_id","s.device_id","s.place_id");
        String match="EXISTS (SELECT 1 FROM device_assignments s JOIN devices d ON d.id=s.device_id AND d.tenant_id=s.tenant_id WHERE s.point_id=p.id AND s.tenant_id=p.tenant_id AND d.is_simulated=FALSE"+device.and();
        if(q.model()==null&&q.deviceId()==null){match="("+place.sql()+") OR "+match;w.args.addAll(place.bindings());}
        w.args.addAll(device.bindings());
        if(q.model()!=null){match+=" AND d.model=?";w.args.add(q.model());}if(q.deviceId()!=null){match+=" AND s.device_id=?";w.args.add(q.deviceId());}w.and(match+")");
        var counts=new HashMap<String,Integer>();for(var row:assets.active(q))counts.merge(row.get(3),1,Integer::sum);
        var rows=data.rows("SELECT p.id,t.name,l.name,p.address,p.created_at,p.retired_at,p.tenant_id FROM installation_points p JOIN tenants t ON t.id=p.tenant_id JOIN places l ON l.id=p.place_id",w,"p.created_at,p.id",(r,i)->List.of(r.getString(1),r.getString(2),r.getString(3),r.getString(4),time(r.getObject(5,OffsetDateTime.class)),time(r.getObject(6,OffsetDateTime.class)),text(counts.getOrDefault(r.getString(1),0)),r.getString(7)));
        var charts=new ArrayList<Chart>();for(int col:List.of(4,5))charts.add(group(col==4?"新增趋势":"撤销趋势",rows,r->r.get(col).compareTo(time(q.from()))>=0&&r.get(col).compareTo(time(q.to()))<0?period(r.get(col)):null));
        charts.add(group("设备数量分布",rows,r->r.get(5).isEmpty()?r.get(6)+" 台":null));charts.add(group("单位与位置",rows,r->r.get(5).isEmpty()?r.get(1)+" / "+r.get(2):null));
        return new Table("安装点档案","当前总数不含已撤销点。变动按所选时段，设备数量限可见设备。",List.of(metric("安装点总数",rows.stream().filter(r->r.get(5).isEmpty()).count(),"个")),charts,List.of("安装点","单位","位置","地址","建立时间","撤销时间","设备数","单位编号"),rows);
    }
}
