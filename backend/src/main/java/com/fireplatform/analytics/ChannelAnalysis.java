package com.fireplatform.analytics;

import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.stereotype.Component;
import static com.fireplatform.analytics.AnalysisData.*;
import static com.fireplatform.analytics.AnalysisTopic.*;

@Component
class ChannelAnalysis implements AnalysisTopic {
    private final AnalysisData data;
    ChannelAnalysis(AnalysisData data){this.data=data;}
    public String key(){return "NOTIFICATIONS";}
    public String permission(){return "notifications:read";}
    private static String outcome(String status,String receipt){
        if("FAILED".equals(status))return "发送失败";
        if(!"SENT".equals(status))return "结果未知";
        return switch(text(receipt)){
            case "HEARD_FULL","CONNECTED_PARTIAL" -> "已接听";
            case "DELIVERED" -> "已送达";
            case "NOT_CONNECTED" -> "未接听";
            case "FAILED" -> "投递失败";
            case "WAITING" -> "待回执";
            default -> "结果未知";
        };
    }
    public List<Table> read(Query q){
        var w=data.history(q,"a").period("a.created_at",q).filter("d.model",q.model())
            .and("a.channel IN ('SMS','VOICE') AND a.status IN ('SENT','FAILED','UNKNOWN','PENDING') AND (f.is_simulated=FALSE OR f.id IS NULL)");
        if(!q.includeTests())w.and("h.conclusion IS NULL OR h.conclusion<>'TEST'");
        var rows=data.rows("""
            SELECT a.id,t.name,a.place_id,a.point_id,a.device_id,a.destination_masked,a.channel,a.created_at,a.status,
                   r.state,r.reason,a.provider_code,COALESCE(f.group_id,f.id),a.tenant_id,h.conclusion,a.event_kind,a.contact_id
            FROM notification_provider_attempts a JOIN tenants t ON t.id=a.tenant_id
            LEFT JOIN devices d ON d.tenant_id=a.tenant_id AND d.id=a.device_id
            LEFT JOIN alarms f ON f.tenant_id=a.tenant_id AND f.id=a.alarm_id AND a.event_kind='FIRE'
            LEFT JOIN alarms h ON h.tenant_id=f.tenant_id AND h.device_id=f.device_id AND h.group_head=TRUE AND (h.group_id=f.group_id OR h.id=f.id)
            LEFT JOIN notification_delivery_receipts r ON r.attempt_id=a.id AND r.tenant_id=a.tenant_id
            """,w,"a.created_at,a.id",(r,n)->{
                var state=outcome(r.getString(9),r.getString(10));
                String reason=state.endsWith("失败")?Objects.toString(r.getString(11),Objects.toString(r.getString(12),"未知")):"";
                return List.of(r.getString(1),r.getString(2),text(r.getString(3)),text(r.getString(4)),text(r.getString(5)),text(r.getString(6)),channel(r.getString(7)),time(r.getObject(8,OffsetDateTime.class)),r.getString(9),state,reason,text(r.getString(13)),r.getString(14),q.has("alarm:read")?text(r.getString(15)):"未授权",r.getString(16),text(r.getString(17)));
            });
        var metrics=new ArrayList<Metric>();var charts=new ArrayList<Chart>();
        for(String c:List.of("短信","语音")){
            var sent=rows.stream().filter(r->r.get(6).equals(c)).toList();String result=c.equals("短信")?"送达":"接听";
            metrics.add(metric(c+"尝试",sent.size(),"次"));metrics.add(metric(c+result+"率",pct(sent.stream().filter(r->r.get(9).equals("已"+result)).count(),sent.size()),"%"));
            charts.add(group(c+"趋势",rows,r->r.get(6).equals(c)?period(r.get(7)):null));
        }
        for(String name:List.of("待回执","结果未知","未接听"))metrics.add(metric(name,rows.stream().filter(r->r.get(9).equals(name)).count(),"次"));
        charts.addAll(List.of(counts("接收结果","次",rows,9),group("失败原因",rows,r->r.get(10)),group("按单位",rows,r->r.get(1)+" · "+r.get(12)),counts("按设备","次",rows,4),counts("按安装点","次",rows,3),group("接收目标（脱敏）",rows,r->r.get(5)+" · "+r.get(15))));
        var groups=new LinkedHashMap<String,List<Integer>>();
        for(int i=0;i<rows.size();i++)if(!rows.get(i).get(11).isBlank())groups.computeIfAbsent(rows.get(i).get(12)+" / "+rows.get(i).get(11),k->new ArrayList<>()).add(i);
        var results=new TreeMap<String,List<Integer>>();var totals=new TreeMap<String,Integer>();var byGroup=new ArrayList<Bar>();
        groups.forEach((id,ids)->{
            var voice=ids.stream().map(rows::get).filter(r->r.get(6).equals("语音")).map(r->r.get(9)).toList();
            int first=voice.indexOf("已接听");String state=voice.isEmpty()?"未拨打":first==0?"首次接听":first>0?"后续接听":voice.stream().allMatch("未接听"::equals)?"均未接听":"无法确认";
            results.computeIfAbsent(state,k->new ArrayList<>()).addAll(ids);totals.merge(state,1,Integer::sum);byGroup.add(bar(id,ids.size(),ids));
        });
        charts.add(new Chart("报警组接听情况（全部目标）","组",results.entrySet().stream().map(e->bar(e.getKey(),totals.get(e.getKey()),e.getValue())).toList()));
        charts.add(new Chart("报警组通知次数","次",byGroup));
        return List.of(new Table("报警通知接收情况","每次尝试只取一份当前回执。比率以所选时段该渠道尝试数为分母。仅统计时段内可见目标，未留存物业身份的不能认定物业已接听。接听不代表已处置。",metrics,charts,
            List.of("尝试编号","单位","位置","安装点","设备编号","接收号码","渠道","时间","供应商状态","接收结果","失败原因","报警组","单位编号","复核结论","类型","目标编号"),rows));
    }
}
