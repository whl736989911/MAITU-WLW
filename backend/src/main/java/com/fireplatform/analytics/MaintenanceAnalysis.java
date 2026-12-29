package com.fireplatform.analytics;

import com.fireplatform.device.MaintenanceRecordReader;
import com.fireplatform.shared.*;
import java.time.OffsetDateTime;
import java.util.*;
import java.util.stream.Collectors;
import org.springframework.stereotype.Component;
import static com.fireplatform.analytics.AnalysisData.*;
import static com.fireplatform.analytics.AnalysisTopic.*;

@Component
class MaintenanceAnalysis implements AnalysisTopic {
    private final AnalysisData data;
    private final MaintenanceRecordReader reader;
    private static final String ACTUAL="(CASE WHEN m.kind='MAINTENANCE' THEN m.actual_at ELSE m.occurred_at END)";
    private static final List<String> COLUMNS=List.of("记录编号","单位","位置","安装点","当时地址","设备编号","替换后编号","时间","业务","内容或原因","操作账号","备注","提交时间","照片数","型号","单位编号");
    MaintenanceAnalysis(AnalysisData data,MaintenanceRecordReader reader){this.data=data;this.reader=reader;}
    public String key(){return "MAINTENANCE";}
    public String permission(){return "maintenance:read";}
    record Option(String id,String name) {}
    List<Option> options(){
        return data.jdbc.query("SELECT id,kind,name FROM maintenance_options ORDER BY kind,sort_order,id",
            (r,n)->new Option(r.getString(1),("REPLACE".equals(r.getString(2))?"换机 · ":"维护 · ")+r.getString(3)));
    }
    public List<Table> read(Query q){
        if(!q.has("device:read")||!q.has(permission()))throw ApiError.forbidden("需要设备与维护记录读取权限");
        var w=new Where().tree(data.scope.devices(q.userId(),"m",null,q.scope())).visible(FieldMaintenance.visibility(data.access,q.userId()))
            .and("m.kind IN ('MAINTENANCE','REPLACE')").period(ACTUAL,q).filter("m.point_id",q.pointId()).filter("d.model",q.model());
        if(q.deviceId()!=null)w.and("m.device_id=? OR m.next_device_id=?",q.deviceId(),q.deviceId());
        if(!q.options().isEmpty()){
            String marks=String.join(",",Collections.nCopies(q.options().size(),"?"));
            w.and("m.reason_id IN ("+marks+") OR EXISTS (SELECT 1 FROM maintenance_record_items i WHERE i.record_id=m.id AND i.option_id IN ("+marks+"))");
            w.args.addAll(q.options());w.args.addAll(q.options());
        }
        var entries=data.rows("SELECT "+MaintenanceRecordReader.ENTRY_COLUMNS+",m.actor_id,m.actor_type,d.model FROM field_maintenance_records m LEFT JOIN devices d ON d.id=m.device_id AND d.tenant_id=m.tenant_id",w,ACTUAL+" DESC,m.id",(rs,n)->{
            var item=MaintenanceRecordReader.baseEntry(rs);
            boolean show=q.userId().equals(rs.getString(22))||switch(text(rs.getString(23))){
                case "PLATFORM"->q.has("platform-users:read");case "CUSTOMER"->q.has("users:read");default->false;};
            return new Work(item,show?text(item.username()):"未授权",text(rs.getString(24)));
        });
        var ids=entries.stream().map(e->e.item.id()).toList();
        var items=reader.items(ids);var photos=reader.photos(ids);
        var rows=new ArrayList<List<String>>();var devices=new HashSet<String>();var points=new HashSet<String>();
        var actions=new TreeMap<String,List<Integer>>();var damaged=new TreeMap<String,List<Integer>>();
        int replacements=0;
        for(var entry:entries){
            var e=entry.item; boolean replace=e.kind().equals("REPLACE");
            devices.add(e.deviceId());if(e.nextDeviceId()!=null)devices.add(e.nextDeviceId());
            if(e.pointId()!=null)points.add(e.pointId());
            if(replace)replacements++;
            var names=replace?List.of(Objects.toString(e.reasonName(),"原因未记录")):items.getOrDefault(e.id(),List.of()).stream().map(i->i.name()).distinct().toList();
            for(String name:names)actions.computeIfAbsent((replace?"换机 · ":"维护 · ")+name,k->new ArrayList<>()).add(rows.size());
            if(e.pointId()!=null&&"reason-human-damage".equals(e.reasonId()))damaged.computeIfAbsent(e.pointId(),k->new ArrayList<>()).add(rows.size());
            rows.add(List.of(e.id(),text(e.tenantName()),text(e.placeName()),text(e.pointId()),text(e.locationAddress()),text(e.serial()),text(e.nextSerial()),
                time(replace?e.occurredAt():e.actualAt()),replace?"换机":"普通维护",String.join("、",names),entry.account,text(e.note()),time(e.occurredAt()),text(photos.getOrDefault(e.id(),List.of()).size()),entry.model,e.tenantId()));
        }
        var charts=List.of(group("每月工作量",rows,r->period(r.get(7))),group("年度工作量",rows,r->r.get(7).substring(0,4)),
            group("各单位工作量",rows,r->r.get(1)+" · "+r.get(15)),counts("业务类型","次",rows,8),
            breakdown("各项工作（多选分别计数）",actions,1),ranked(group("安装点工作量排名",rows,r->r.get(3))),
            breakdown("反复人为破坏（明确原因至少两次）",damaged,2));
        return List.of(new Table("维护与更换","普通维护按实际时间，换机按完成时间。多项命中合计只算一次，安装点和设备按编号去重；不推断设备恢复。",
            List.of(metric("总工作量",rows.size(),"次"),metric("普通维护",rows.size()-replacements,"次"),metric("换机",replacements,"次"),metric("涉及设备",devices.size(),"台"),metric("涉及安装点",points.size(),"个")),charts,COLUMNS,rows));
    }
    private record Work(com.fireplatform.device.MaintenanceRecordModels.Entry item,String account,String model) {}
    private Chart breakdown(String title,Map<String,List<Integer>> map,int minimum){
        return ranked(new Chart(title,"次",map.entrySet().stream().filter(e->e.getValue().size()>=minimum).map(e->bar(e.getKey(),e.getValue().size(),e.getValue())).toList()));
    }
    Map<String,List<byte[]>> photos(List<Table> selected){
        var images=new LinkedHashMap<String,List<byte[]>>();int bytes=0;
        for(Table t:selected) if(t.columns().equals(COLUMNS)){
            var photos=reader.photos(t.rows().stream().map(r->r.getFirst()).toList());
            for(var row:t.rows()) for(var photo:photos.getOrDefault(row.getFirst(),List.of())){
                bytes+=photo.size();if(bytes>32*1024*1024)throw ApiError.bad("照片合计超过32 MB，请缩小范围或取消附图");
                images.computeIfAbsent(row.getFirst(),k->new ArrayList<>()).add(reader.photo(row.get(15),row.getFirst(),photo.id()).content());
            }
        }
        return images;
    }
}
