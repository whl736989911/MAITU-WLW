package com.fireplatform.analytics;

import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.stereotype.Component;
import static com.fireplatform.analytics.AnalysisData.*;
import static com.fireplatform.analytics.AnalysisTopic.*;

@Component
class CreditAnalysis implements AnalysisTopic {
    private final AnalysisData data;
    CreditAnalysis(AnalysisData data){this.data=data;}
    public String key(){return "CREDITS";}
    public String permission(){return "notification-resources:read";}
    private static final String ACCOUNTS="""
        (SELECT a.*,CASE WHEN a.owner_type='PLACE' THEN a.owner_id ELSE p.place_id END AS place_id
         FROM notification_resource_accounts a LEFT JOIN installation_points p ON a.owner_type='POINT' AND p.id=a.owner_id AND p.tenant_id=a.tenant_id) b
        JOIN tenants t ON t.id=b.tenant_id
        """;
    private Where accounts(Query q){
        var place=data.access.placePredicate(q.userId(),"b.tenant_id","b.place_id");
        var all=data.access.allPredicate(q.userId(),"b.tenant_id");
        var w=new Where().tree(data.scope.devices(q.userId(),"b",null,q.scope())).and("("+all.sql()+") OR (b.place_id IS NOT NULL AND "+place.sql()+")");
        w.args.addAll(all.bindings());w.args.addAll(place.bindings());
        if(q.pointId()!=null)w.and("b.owner_type='POINT' AND b.owner_id=?",q.pointId());
        return w;
    }
    private static Chart trend(List<List<String>> rows,String c,int channel,int at,int quantity){
        var chart=group(c+"趋势",rows,r->r.get(channel).equals(c)?period(r.get(at)):null);
        return new Chart(chart.title(),"次",chart.bars().stream().map(b->bar(b.label(),b.rows().stream().mapToLong(i->Long.parseLong(rows.get(i).get(quantity))).sum(),b.rows())).toList());
    }
    public List<Table> read(Query q){
        var w=data.history(q,"a").period("a.created_at",q).filter("d.model",q.model()).and("a.settlement_state IS NOT NULL");
        var usage=data.rows("""
            SELECT a.id,t.name,a.place_id,a.point_id,a.device_id,a.channel,a.created_at,a.settlement_state,a.resource_account_id,a.tenant_id
            FROM notification_provider_attempts a JOIN tenants t ON t.id=a.tenant_id LEFT JOIN devices d ON d.tenant_id=a.tenant_id AND d.id=a.device_id
            """,w,"a.created_at DESC,a.id",(r,n)->List.of(r.getString(1),r.getString(2),text(r.getString(3)),text(r.getString(4)),text(r.getString(5)),channel(r.getString(6)),time(r.getObject(7,OffsetDateTime.class)),r.getString(8),text(r.getString(9)),r.getString(10),"CHARGED".equals(r.getString(8))?"1":"0"));
        var totals=new ArrayList<Metric>();var trends=new ArrayList<Chart>();
        for(String c:List.of("短信","语音")){
            totals.add(metric(c+"消耗",usage.stream().filter(r->r.get(5).equals(c)&&r.get(7).equals("CHARGED")).count(),"次"));
            trends.add(trend(usage,c,5,6,10));
        }
        trends.add(counts("扣次状态","笔",usage,7));trends.add(group("实际扣次账户",usage,r->r.get(7).equals("CHARGED")?r.get(8):null));
        var result=new ArrayList<Table>();result.add(new Table("实际消耗","按发生时位置和时间，预留与返还不算消耗；不按发送或接听量推算。",totals,trends,
            List.of("尝试编号","单位","位置","安装点","设备编号","渠道","时间","扣次状态","账户编号","单位编号","消耗次数"),usage));
        if(q.model()!=null||q.deviceId()!=null)return result;
        var balances=data.rows("SELECT b.id,t.name,b.owner_name,b.owner_type,b.sms_total-b.sms_used,b.voice_total-b.voice_used,b.enabled,b.tenant_id FROM "+ACCOUNTS,accounts(q),"b.tenant_id,b.id",(r,n)->List.of(r.getString(1),r.getString(2),r.getString(3),r.getString(4),text(r.getLong(5)),text(r.getLong(6)),text(r.getBoolean(7)?r.getLong(5):0),text(r.getBoolean(7)?r.getLong(6):0),r.getString(8)));
        var available=new ArrayList<Metric>();int i=4;for(String label:List.of("短信剩余","语音剩余","启用账户可用短信","启用账户可用语音")){
            int col=i++;available.add(metric(label,balances.stream().mapToLong(r->Long.parseLong(r.get(col))).sum(),"次"));
        }
        result.add(new Table("当前账户","按所选归属账户去重；可用为启用账户扣除预留后的余额，不代表单点能调用所有共享账户。",available,List.of(counts("账户类型","户",balances,3)),List.of("账户编号","单位","归属","类型","短信剩余","语音剩余","短信可用","语音可用","单位编号"),balances));
        var ledger=data.rows("""
            SELECT l.id,t.name,b.owner_name,l.channel,l.kind,l.quantity,l.balance_after,l.created_at,o.recharge_source,
                o.created_by_username,o.target_name,l.account_id,l.order_id,b.tenant_id FROM
            """+ACCOUNTS+" JOIN notification_resource_ledger l ON l.account_id=b.id AND l.tenant_id=b.tenant_id LEFT JOIN notification_resource_orders o ON o.id=l.order_id AND o.tenant_id=l.tenant_id",accounts(q).period("l.created_at",q),"l.created_at DESC,l.id",(r,n)->{
                boolean paid="RECHARGE".equals(r.getString(5));
                String source=switch(text(r.getString(9))){case "CUSTOMER"->"用户充值";case "PLATFORM"->"平台充值";default->"未知";};
                return List.of(r.getString(1),r.getString(2),r.getString(3),channel(r.getString(4)),r.getString(5),text(r.getLong(6)),text(r.getLong(7)),time(r.getObject(8,OffsetDateTime.class)),paid?source:"",paid?text(r.getString(10)):"",text(r.getString(11)),r.getString(12),text(r.getString(13)),r.getString(14),paid?text(r.getLong(6)):"0",paid?"已入账":"");
            });
        var recharged=new ArrayList<Metric>();var charts=new ArrayList<Chart>();
        for(String c:List.of("短信","语音")){
            recharged.add(metric(c+"充值",ledger.stream().filter(r->r.get(3).equals(c)).mapToLong(r->Long.parseLong(r.get(14))).sum(),"次"));charts.add(trend(ledger,c,3,7,14));
        }
        result.add(new Table("充值与次数流水","只统计账本已到账资源。扣次与返还按账户列出，不用余额变化反推实际消耗。",recharged,charts,List.of("流水编号","单位","账户","渠道","类型","数量","变动后余额","时间","充值来源","发起账号","充值目标","账户编号","订单编号","单位编号","充值次数","入账状态"),ledger));
        return result;
    }
}
