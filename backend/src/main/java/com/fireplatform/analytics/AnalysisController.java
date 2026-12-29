package com.fireplatform.analytics;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.bulkio.DataTransferService;
import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.identity.*;
import com.fireplatform.shared.*;
import jakarta.servlet.http.HttpServletRequest;
import java.time.*;
import java.util.*;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import static com.fireplatform.analytics.AnalysisTopic.*;

@RestController
@RequestMapping("/api/management/analysis")
public class AnalysisController {
    private final RequestSecurity security;
    private final DatabaseTime clock;
    private final DataTransferService transfers;
    private final Map<String,AnalysisTopic> topics;
    private final MaintenanceAnalysis maintenance;
    private final ReportFiles files;
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    AnalysisController(RequestSecurity security,DatabaseTime clock,DataTransferService transfers,List<AnalysisTopic> topics,
                       MaintenanceAnalysis maintenance,ReportFiles files,JdbcTemplate jdbc,ObjectMapper json) {
        this.security=security;this.clock=clock;this.transfers=transfers;this.maintenance=maintenance;this.files=files;this.jdbc=jdbc;this.json=json;
        this.topics=topics.stream().collect(Collectors.toMap(AnalysisTopic::key,t->t));
    }
    public record Input(String topic,String from,String to,boolean includeTests,String model,String pointId,String deviceId,
                        List<String> options,String format,boolean comprehensive,boolean notifications,boolean photos,
                        Integer table,Integer chart,Integer bar,String snapshot) {}
    private static String field(String value,int length){
        if(value==null||value.isBlank())return null;
        if(value.length()>length)throw ApiError.bad("分析筛选值过长");return value.trim();
    }
    private boolean allowed(AnalysisTopic t,AuthService.Identity a){
        return a.permissions().contains(t.permission()) && switch(t.key()){
            case "BATTERY","MAINTENANCE" -> a.permissions().containsAll(List.of("maintenance:read","device:read"));
            default -> true;};
    }
    private Query query(HttpServletRequest request,Input input){
        var topic=topics.get(Objects.toString(input.topic(),""));if(topic==null)throw ApiError.bad("未知分析主题");
        var actor=security.require(request,topic.permission(),"management");
        if(!allowed(topic,actor))throw ApiError.forbidden("没有该主题权限");
        if(request.getHeader("X-Tenant-Id")!=null)throw ApiError.bad("请使用读取范围筛选");
        var scope=security.readSelection(request);
        if(scope.empty())throw ApiError.bad("请先选择单位或位置");
        var options=new TreeSet<String>();
        if(input.options()!=null){
            if(input.options().size()>200)throw ApiError.bad("选择项过多");
            for(String option:input.options())if(field(option,64)==null||!options.add(option))throw ApiError.bad("分析选项无效");
        }
        if(!options.isEmpty()&&!input.topic().equals("MAINTENANCE"))throw ApiError.bad("维护筛选仅适用于维护主题");
        if(input.photos()&&(!allowed(maintenance,actor)||!input.comprehensive()&&!input.topic().equals("MAINTENANCE")))throw ApiError.forbidden("不能附加维护照片");
        try {
            var from=LocalDate.parse(Objects.toString(input.from(),"")).atStartOfDay().atOffset(BEIJING);
            var to=LocalDate.parse(Objects.toString(input.to(),"")).plusDays(1).atStartOfDay().atOffset(BEIJING);
            if(!from.isBefore(to)||from.getYear()<1||to.getYear()>10000)throw ApiError.bad("分析日期范围无效");
            return new Query(actor.user().id(),actor.permissions(),scope,from,to,clock.now(),input.includeTests(),field(input.model(),200),field(input.pointId(),64),field(input.deviceId(),64),options,input.photos());
        } catch(DateTimeException e){throw ApiError.bad("请使用有效的起止日期");}
    }
    private static <T> T at(List<T> list,int index){if(index<0||index>=list.size())throw ApiError.bad("明细选择无效");return list.get(index);}
    private static String snapshot(List<Table> tables){
        // Keep row identity and group membership stable when a correction reorders a chart between requests.
        try {
            var hash=java.security.MessageDigest.getInstance("SHA-256");
            for(var t:tables){
                for(var r:t.rows())for(String cell:r){
                    byte[] bytes=cell.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                    for(int shift=24;shift>=0;shift-=8)hash.update((byte)(bytes.length>>shift));
                    hash.update(bytes);
                }
                for(var c:t.charts())for(var b:c.bars()){
                    hash.update(b.label().getBytes(java.nio.charset.StandardCharsets.UTF_8));hash.update((byte)0);
                    for(int i:b.rows()){hash.update((byte)(i>>8));hash.update((byte)i);}hash.update((byte)255);
                }
            }
            return HexFormat.of().formatHex(hash.digest());
        }catch(java.security.NoSuchAlgorithmException e){throw new IllegalStateException(e);}
    }
    private static Table detail(List<Table> tables,Input input){
        if(input.table()==null||(input.chart()==null)!=(input.bar()==null))throw ApiError.bad("明细选择不完整");
        if(input.snapshot()!=null&&!snapshot(tables).equals(input.snapshot()))throw ApiError.conflict("ANALYSIS_CHANGED","数据已变化，请刷新图表重新选择");
        var table=at(tables,input.table());if(input.chart()==null)return table;
        var chart=at(table.charts(),input.chart());var bar=at(chart.bars(),input.bar());
        return new Table(chart.title()+" · "+bar.label(),table.note(),List.of(metric(chart.title(),bar.value(),chart.unit())),List.of(),table.columns(),bar.rows().stream().distinct().map(table.rows()::get).toList());
    }
    @GetMapping
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Object read(HttpServletRequest request,@RequestParam String topic,@RequestParam String from,@RequestParam String to,
            @RequestParam(name="include_tests",defaultValue="false") boolean tests,@RequestParam(required=false) String model,
            @RequestParam(name="point_id",required=false) String point,@RequestParam(name="device_id",required=false) String device,
            @RequestParam(required=false) List<String> options,@RequestParam(required=false) Integer table,@RequestParam(required=false) Integer chart,
            @RequestParam(required=false) Integer bar,@RequestParam(required=false) String snapshot,
            @RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="20") int size){
        var input=new Input(topic,from,to,tests,model,point,device,options,null,false,false,false,table,chart,bar,snapshot);
        var q=query(request,input);var tables=topics.get(topic).read(q);
        if(table==null&&chart==null&&bar==null)return Map.of("as_of",q.asOf(),"topic",topic,"tables",tables,"snapshot",snapshot(tables),"options",topic.equals("MAINTENANCE")?maintenance.options():List.of());
        var rows=detail(tables,input).rows();if(page<1||size<1||size>100)throw ApiError.bad("分页无效");
        int start=(int)Math.min(rows.size(),(page-1L)*size);
        return Map.of("items",rows.subList(start,Math.min(rows.size(),start+size)),"total",rows.size(),"page",page,"size",size);
    }
    @PostMapping("/reports")
    @Transactional(isolation=Isolation.REPEATABLE_READ)
    public Object reports(HttpServletRequest request,@RequestHeader("Idempotency-Key") String key,@RequestBody Input input) throws com.fasterxml.jackson.core.JsonProcessingException {
        var q=query(request,input);
        var formats=switch(Objects.toString(input.format(),"")){
            case "BOTH"->List.of("PDF","XLSX");case "PDF","XLSX"->List.of(input.format());default->throw ApiError.bad("报告格式无效");};
        String hash=Digests.sha256(json.writeValueAsString(List.of(input,q.scope())));
        var actor=security.require(request,"exports:write","management");
        var results=transfers.reports(actor,key,hash,formats,()->{
            List<Table> tables=new ArrayList<>();
            if(input.comprehensive()){
                if(input.table()!=null||input.chart()!=null||input.bar()!=null)throw ApiError.bad("分项明细不能生成综合报告");
                for(String name:List.of("DEVICES","POINTS","ALARMS","FAULTS","MAINTENANCE","BATTERY","NOTIFICATIONS","CREDITS")){
                    var t=topics.get(name);
                    if(!allowed(t,actor)||!input.notifications()&&Set.of("NOTIFICATIONS","CREDITS").contains(name))continue;
                    security.require(request,t.permission(),"management");
                    if(t instanceof PointAnalysis points)tables.add(points.inventory(q));
                    else tables.addAll(t.read(q));
                }
            }else{
                var result=topics.get(input.topic()).read(q);
                if(input.table()!=null||input.chart()!=null||input.bar()!=null)tables.add(detail(result,input));else tables.addAll(result);
            }
            if(tables.isEmpty())throw ApiError.bad("所选报告没有可读取的主题");
            int count=tables.stream().mapToInt(Table::total).sum();
            if(count>MAX_DETAILS)throw ApiError.bad("报告明细合计超过10000行，请缩小范围");
            Map<String,List<byte[]>> photos=q.photos()?maintenance.photos(tables):Map.of();
            String description=describe(q);
            return new DataTransferService.ReportSnapshot(count,format->files.render(format,description,q,tables,photos));
        });
        return Map.of("items",results);
    }
    private String describe(Query q){
        var names=new ArrayList<String>();
        for(String id:q.scope().tenantIds())names.add("单位："+jdbc.queryForObject("SELECT name FROM tenants WHERE id=?",String.class,id)+" ("+id+")");
        for(String id:q.scope().placeIds())names.add("位置及下级："+jdbc.queryForObject("SELECT t.name || ' / ' || p.name FROM places p JOIN tenants t ON t.id=p.tenant_id WHERE p.id=?",String.class,id)+" ("+id+")");
        if(names.isEmpty())names.add("全部授权范围");
        if(q.deviceId()!=null)names.add("设备："+q.deviceId());if(q.pointId()!=null)names.add("安装点："+q.pointId());
        if(q.model()!=null)names.add("型号："+q.model());
        if(!q.options().isEmpty())names.add("维护筛选："+maintenance.options().stream().filter(o->q.options().contains(o.id())).map(MaintenanceAnalysis.Option::name).collect(Collectors.joining("、")));
        return String.join("；",names)+"（仅计入有权读取的对象）";
    }
}
