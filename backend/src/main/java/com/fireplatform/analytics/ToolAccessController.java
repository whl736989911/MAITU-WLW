package com.fireplatform.analytics;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.identity.*;
import com.fireplatform.shared.*;
import jakarta.servlet.http.HttpServletRequest;
import java.security.SecureRandom;
import java.time.*;
import java.util.*;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.*;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import static com.fireplatform.analytics.AnalysisTopic.*;

@RestController
public class ToolAccessController {
    private static final String MANAGE="tool-access:write", BASE="/api/management/tool-access";
    private static final Map<String,List<String>> SAFE_FIELDS=Map.of(
        "DEVICES",List.of("汇总","单位","位置","安装点","设备编号","设备ID","型号","厂商","物理状态","电量百分比","本次安装","开始","结束","动作"),
        "POINTS",List.of("汇总","单位","位置","安装点","建立时间","撤销时间","设备数"),
        "ALARMS",List.of("汇总","单位","位置","安装点","设备编号","型号","发生时间","本轮首次复核","时段发生","时段复核","期末待复核","组内上报数","复核耗时秒","报警组","处理状态","时间"),
        "FAULTS",List.of("汇总","单位","位置","安装点","设备编号","型号","首次发生","恢复时间","上报次数","时段分类","当前状态","持续小时","异常代码"),
        "MAINTENANCE",List.of("汇总","单位","位置","安装点","设备编号","时间","业务","提交时间","照片数","型号"),
        "BATTERY",List.of("汇总","单位","安装点","设备编号","起点","截止","动作","间隔小时","同期异常"),
        "NOTIFICATIONS",List.of("汇总","单位","位置","安装点","设备编号","渠道","时间","接收结果","接收号码","报警组"),
        "CREDITS",List.of("汇总","单位","位置","安装点","设备编号","渠道","时间","扣次状态","消耗次数","数量","充值来源","充值次数","入账状态","短信剩余","语音剩余","短信可用","语音可用"));
    private static final SecureRandom RANDOM=new SecureRandom();
    private final RequestSecurity security;
    private final ManagementGuard guard;
    private final DeviceAccessScope access;
    private final IdentityExpiryService expiry;
    private final JdbcTemplate jdbc;
    private final AuditService audit;
    private final DatabaseTime clock;
    private final Map<String,AnalysisTopic> topics;
    private final TransactionTemplate reads;
    ToolAccessController(RequestSecurity security,ManagementGuard guard,DeviceAccessScope access,IdentityExpiryService expiry,JdbcTemplate jdbc,AuditService audit,DatabaseTime clock,List<AnalysisTopic> topics,org.springframework.transaction.PlatformTransactionManager manager){
        this.security=security;this.guard=guard;this.access=access;this.expiry=expiry;this.jdbc=jdbc;this.audit=audit;this.clock=clock;
        this.topics=topics.stream().collect(Collectors.toMap(AnalysisTopic::key,t->t));
        reads=new TransactionTemplate(manager);reads.setReadOnly(true);reads.setIsolationLevel(org.springframework.transaction.TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }
    public record Input(String name,String tenantId,String placeId,String deviceId,String topic,List<String> fields,OffsetDateTime expiresAt){}
    public record Change(Long expectedRevision,String status){}
    record Grant(String id,String name,String tenantId,String placeId,String deviceId,String topic,List<String> fields,OffsetDateTime expiresAt,String status,long revision,String creatorId){}
    private List<Grant> grants(String where,String value){
        return jdbc.query("SELECT id,name,tenant_id,place_id,device_id,topic,fields,expires_at,status,revision,creator_id FROM tool_read_grants WHERE "+where+" ORDER BY name,id",(r,n)->new Grant(r.getString(1),r.getString(2),r.getString(3),r.getString(4),r.getString(5),r.getString(6),List.of(r.getString(7).split(",")),r.getObject(8,OffsetDateTime.class),r.getString(9),r.getLong(10),r.getString(11)),value);
    }
    private Set<String> required(String topic){
        var source=topics.get(topic);if(source==null)throw ApiError.bad("未知读取主题");
        return switch(topic){case "MAINTENANCE","BATTERY"->Set.of("maintenance:read","device:read");default->Set.of(source.permission());};
    }
    private void check(String owner,String tenant,String place,String device,String topic){
        expiry.requireCurrent(owner);
        if(jdbc.queryForObject("SELECT COUNT(*) FROM app_users u JOIN user_tenant_grants g ON g.user_id=u.id JOIN tenants t ON t.id=g.tenant_id WHERE u.id=? AND u.enabled AND NOT u.must_change_password AND u.user_type='PLATFORM' AND t.id=? AND t.enabled",Long.class,owner,tenant)!=1)throw ApiError.forbidden("授权范围不可用");
        var current=jdbc.queryForList("SELECT permission FROM effective_user_permissions WHERE user_id=?",String.class,owner);
        if(!current.contains(MANAGE)||!current.containsAll(required(topic)))throw ApiError.forbidden("无权授予该主题");
        if(place!=null){
            if(device!=null||jdbc.queryForObject("SELECT COUNT(*) FROM places WHERE id=? AND tenant_id=?",Long.class,place,tenant)!=1)throw ApiError.bad("位置范围无效");
            access.requirePlace(owner,tenant,place);
        }else if(device!=null){
            if(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE id=? AND tenant_id=?",Long.class,device,tenant)!=1)throw ApiError.missing();
            access.requireDevice(owner,tenant,device);
        }else access.requireAll(owner,tenant);
    }
    @GetMapping(BASE)
    public Object list(HttpServletRequest request){
        var a=security.require(request,MANAGE,"management");String owner=a.user().id();
        var logs=jdbc.queryForList("SELECT l.* FROM tool_read_log l JOIN tool_read_grants g ON g.id=l.grant_id WHERE g.creator_id=? ORDER BY l.occurred_at DESC,l.id LIMIT 100",owner);
        var units=jdbc.queryForList("SELECT t.id,t.name FROM tenants t JOIN user_tenant_grants g ON t.id=g.tenant_id WHERE g.user_id=? AND t.enabled ORDER BY t.name,t.id",owner);
        var available=SAFE_FIELDS.keySet().stream().filter(k->a.permissions().containsAll(required(k))).sorted().toList();
        return Map.of("items",grants("creator_id=?",owner),"units",units,"logs",logs,"fields",available.stream().collect(Collectors.toMap(k->k,SAFE_FIELDS::get)),"topics",available);
    }
    @PostMapping(BASE) @Transactional
    public Object create(HttpServletRequest request,@RequestHeader("Idempotency-Key") String key,@RequestBody Input input){
        var a=security.require(request,MANAGE,"management");String owner=a.user().id();
        var fields=SAFE_FIELDS.getOrDefault(Objects.toString(input.topic(),""),List.of());
        if(input.tenantId()==null||input.tenantId().isBlank()||input.name()==null||input.name().isBlank()||input.name().length()>100
            ||key.isBlank()||key.length()>128||input.fields()==null||input.fields().isEmpty()||input.fields().size()>fields.size()
            ||input.fields().stream().anyMatch(f->f==null||!fields.contains(f))||input.expiresAt()==null||!input.expiresAt().isAfter(clock.now()))
            throw ApiError.bad("请明确名称、单位、主题、允许字段和未来到期时间");
        guard.begin(a,MANAGE,input.tenantId(),"management");check(owner,input.tenantId(),input.placeId(),input.deviceId(),input.topic());
        if(jdbc.queryForObject("SELECT COUNT(*) FROM tool_read_grants WHERE creator_id=? AND request_key=?",Long.class,owner,key)>0)throw ApiError.conflict("TOOL_GRANT_EXISTS","已创建，凭证不能重复展示，请核对或撤销原授权");
        var bytes=new byte[32];RANDOM.nextBytes(bytes);String token=Base64.getUrlEncoder().withoutPadding().encodeToString(bytes),id=UUID.randomUUID().toString();
        jdbc.update("INSERT INTO tool_read_grants(id,creator_id,request_key,name,token_digest,tenant_id,place_id,device_id,topic,fields,expires_at,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,'ACTIVE')",id,owner,key,input.name().trim(),Digests.sha256(token),input.tenantId(),input.placeId(),input.deviceId(),input.topic(),String.join(",",new TreeSet<>(input.fields())),input.expiresAt());
        audit.record(owner,input.tenantId(),"TOOL_GRANT_CREATE",id,"SUCCESS",RequestContext.requestId(request));
        return Map.of("id",id,"credential",token);
    }
    @PutMapping(BASE+"/{id}") @Transactional
    public void change(HttpServletRequest request,@PathVariable String id,@RequestBody Change change){
        var a=security.require(request,MANAGE,"management");guard.begin(a,MANAGE,null,"management");
        var g=grants("id=?",id).stream().filter(x->x.creatorId().equals(a.user().id())).findFirst().orElseThrow(ApiError::missing);
        if(change.expectedRevision()==null||change.status()==null||!Set.of("DISABLED","REVOKED","ACTIVE").contains(change.status()))throw ApiError.bad("授权状态或版本无效");
        if(change.status().equals("ACTIVE"))check(g.creatorId(),g.tenantId(),g.placeId(),g.deviceId(),g.topic());
        if(jdbc.update("UPDATE tool_read_grants SET status=?,revision=revision+1 WHERE id=? AND revision=? AND status<>'REVOKED'",change.status(),id,change.expectedRevision())!=1)throw ApiError.conflict("REVISION_CONFLICT","授权已更改或撤销");
        audit.record(a.user().id(),g.tenantId(),"TOOL_GRANT_"+change.status(),id,"SUCCESS",RequestContext.requestId(request));
    }
    @GetMapping("/api/tools/query")
    public Object read(@RequestHeader(value="Authorization",defaultValue="") String header,@RequestParam LocalDate from,@RequestParam LocalDate to,@RequestParam(defaultValue="0") int table,@RequestParam(defaultValue="1") int page){
        if(!header.matches("Tool [A-Za-z0-9_-]{43}"))throw ApiError.forbidden("需要独立工具授权");
        var g=grants("token_digest=?",Digests.sha256(header.substring(5))).stream().findFirst().orElseThrow(()->ApiError.forbidden("工具授权无效"));
        String logId=UUID.randomUUID().toString();
        jdbc.update("INSERT INTO tool_read_log(id,grant_id,from_date,to_date,table_no,page_no,outcome) VALUES(?,?,?,?,?,?,'DENIED')",logId,g.id(),from,to,table,page);
        if(table<0||page<1||from.isAfter(to)||from.getYear()<1||to.getYear()>9999)throw ApiError.bad("查询条件无效");
        var result=reads.execute(s->project(g,from,to,table,page));
        return new AuthorizedJsonConverter.ToolResult(result,()->{
            requireActive(g,clock.now());
            jdbc.update("UPDATE tool_read_log SET outcome='SUCCESS' WHERE id=?",logId);
        });
    }
    private void requireActive(Grant g,OffsetDateTime now){
        if(!g.expiresAt().isAfter(now)||jdbc.queryForObject("SELECT COUNT(*) FROM tool_read_grants WHERE id=? AND revision=? AND status='ACTIVE'",Long.class,g.id(),g.revision())!=1)throw ApiError.forbidden("工具授权已失效");
        check(g.creatorId(),g.tenantId(),g.placeId(),g.deviceId(),g.topic());
    }
    private Object project(Grant g,LocalDate from,LocalDate to,int index,int page){
        var now=clock.now();
        requireActive(g,now);
        var scope=g.placeId()==null?new ScopeFilter.Selection(List.of(g.tenantId()),List.of()):new ScopeFilter.Selection(List.of(),List.of(g.placeId()));
        // The delegator is only a live upper bound for row visibility, never a session or a source of extra capabilities.
        var q=new Query(g.creatorId(),required(g.topic()),scope,from.atStartOfDay().atOffset(BEIJING),to.plusDays(1).atStartOfDay().atOffset(BEIJING),now,false,null,null,g.deviceId(),Set.of(),false);
        var tables=topics.get(g.topic()).read(q);if(index>=tables.size())throw ApiError.bad("主题明细不存在");
        var t=tables.get(index);var result=new LinkedHashMap<String,Object>();result.put("topic",g.topic());result.put("table",t.title());result.put("as_of",now);
        if(g.fields().contains("汇总"))result.put("metrics",t.metrics());
        var columns=t.columns().stream().filter(g.fields()::contains).toList();
        if(!columns.isEmpty()){
            int start=(int)Math.min(t.total(),(page-1L)*50);
            var rows=t.rows().subList(start,Math.min(start+50,t.total()));
            result.put("columns",columns);result.put("items",rows.stream().map(row->columns.stream().map(c->row.get(t.columns().indexOf(c))).toList()).toList());
        }
        return result;
    }
}
