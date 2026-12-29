package com.fireplatform.device;

import com.fireplatform.identity.*;
import com.fireplatform.shared.*;
import com.fireplatform.shared.InstallationHistory.Point;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/management")
public class InstallationController {
    public record Segment(String id,String deviceId,String deviceName,String deviceEui,String kind,String pointId,String placeId,
                          String address,OffsetDateTime startedAt,OffsetDateTime endedAt,String action,String reason,String operationId,Point point) {}
    public record History(Segment current,List<Segment> items) {}
    public record Revision(long revision,String addressBefore,String addressAfter,OffsetDateTime occurredAt) {}
    public record AssignmentContext(String pointId,Long pointRevision,String placeId,String address,long activeCount,boolean locked) {}
    public record File(Point point,List<Segment> items,List<Revision> corrections) {}
    public record Change(@NotBlank String action,@NotNull @Min(0) Long expectedRevision,@NotBlank @Size(max=1000) String reason,@Size(max=500) String address) {}
    public record Target(@NotBlank @Size(max=64) String id,@NotNull @Min(0) Long expectedRevision) {}
    public record Locks(@NotEmpty @Size(max=100) List<@NotNull @Valid Target> points,@NotNull Boolean locked,@NotBlank @Size(max=1000) String reason) {}
    private final JdbcTemplate jdbc;
    private final RequestSecurity security;
    private final DeviceAccessScope scopes;
    private final ManagementGuard guard;
    private final DeviceQueryService queries;
    private final IdempotencyStore idem;
    private final AuditService audit;
    private final Clock clock;
    private final AssignmentService assignments;

    public InstallationController(JdbcTemplate jdbc,RequestSecurity security,DeviceAccessScope scopes,ManagementGuard guard,
                                  DeviceQueryService queries,IdempotencyStore idem,AuditService audit,Clock clock,AssignmentService assignments) {
        this.jdbc=jdbc; this.security=security; this.scopes=scopes; this.guard=guard; this.queries=queries;
        this.idem=idem; this.audit=audit; this.clock=clock; this.assignments=assignments;
    }
    @GetMapping("/installation-points")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Page<Point> list(@RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size,
                            @RequestParam(required=false) String keyword,@RequestParam(name="place_id",required=false) String place,HttpServletRequest request) {
        var actor=security.require(request,"device:read","management");
        String tenant=security.tenant(request);
        var p=Pagination.of(page,size,20);
        var access=scopes.placePredicate(actor.user().id(),"p.tenant_id","p.place_id");
        boolean retired="true".equals(request.getParameter("retired"));
        String where=" WHERE p.tenant_id=? AND p.retired_at IS "+(retired?"NOT ":"")+"NULL AND EXISTS (SELECT 1 FROM places l WHERE l.id=p.place_id AND l.tenant_id=p.tenant_id "+(retired?"":"AND l.archived_at IS NULL")+")"+access.and();
        var args=new ArrayList<Object>(); args.add(tenant); args.addAll(access.bindings());
        if(place!=null && !place.isBlank()) { where+=" AND p.place_id=?"; args.add(place); }
        String text=LiteralLike.normalizedKeyword(keyword);
        if(!text.isEmpty()) {
            where+=" AND (LOWER(p.address) LIKE LOWER(?) ESCAPE '!' OR p.id=?)";
            args.add(LiteralLike.contains(text)); args.add(text);
        }
        long total=jdbc.queryForObject("SELECT COUNT(*) FROM installation_points p"+where,Long.class,args.toArray());
        args.add(p.size()); args.add(p.offset());
        return new Page<>(jdbc.query(InstallationHistory.POINT_SELECT+where+" ORDER BY p.address,p.id LIMIT ? OFFSET ?",InstallationHistory::point,args.toArray()),total,p.page(),p.size());
    }
    @GetMapping("/installation-stock")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Page<DeviceQueryService.DeviceRow> stock(@RequestParam String kind,@RequestParam(defaultValue="1") int page,
            @RequestParam(required=false) Integer size,@RequestParam(required=false) String keyword,HttpServletRequest request) {
        security.require(request,"device:read","management");
        security.require(request,AssignmentService.stockPermission(kind),"management");
        return queries.lookup(new DeviceAccessScope.Filter("d.tenant_id=? AND d.assignment_kind=?",List.of(security.tenant(request),kind)),null,page,size,keyword);
    }
    static final String SEGMENTS="""
        SELECT a.*,d.name AS device_name,d.device_eui FROM device_assignments a
        JOIN devices d ON d.id=a.device_id AND d.tenant_id=a.tenant_id WHERE a.tenant_id=?
        """;
    static final String ORDER=" ORDER BY a.started_at DESC NULLS LAST,a.id";
    static Segment segment(ResultSet r,Point point) throws SQLException {
        return new Segment(r.getString("id"),r.getString("device_id"),r.getString("device_name"),r.getString("device_eui"),
            r.getString("kind"),r.getString("point_id"),r.getString("place_id"),r.getString("address"),r.getObject("started_at",OffsetDateTime.class),
            r.getObject("ended_at",OffsetDateTime.class),r.getString("action"),r.getString("reason"),r.getString("operation_id"),point);
    }
    @GetMapping("/installation-points/{id}")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public File file(@PathVariable String id,HttpServletRequest request) {
        var actor=security.require(request,"device:read","management");
        String tenant=security.tenant(request);
        var p=InstallationHistory.point(jdbc,tenant,id,false);
        scopes.requirePlace(actor.user().id(),tenant,p.placeId());
        var rows=jdbc.query(SEGMENTS+" AND a.point_id=?"+ORDER,(r,n)->segment(r,null),tenant,id);
        var corrections=jdbc.query("SELECT revision,address_before,address_after,occurred_at FROM installation_point_revisions WHERE point_id=? ORDER BY revision DESC",
            (r,n)->new Revision(r.getLong(1),r.getString(2),r.getString(3),r.getObject(4,OffsetDateTime.class)),id);
        return new File(p,rows,corrections);
    }
    @GetMapping("/devices/{id}/assignments")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public History history(@PathVariable String id,HttpServletRequest request) {
        var actor=security.require(request,"device:read","management");
        String tenant=security.tenant(request);
        var access=scopes.historicalPredicate(actor.user().id(),"a.tenant_id","a.device_id","a.place_id");
        String where=" AND a.device_id=? AND ((a.kind IN ('POINT','UNKNOWN')"+access.and()+")";
        for(String kind:List.of("MAINTENANCE","ARCHIVE")) if(actor.permissions().contains(AssignmentService.stockPermission(kind))) where+=" OR a.kind='"+kind+"'";
        var args=new ArrayList<Object>(); args.add(tenant); args.add(id); args.addAll(access.bindings());
        var items=jdbc.query(SEGMENTS+where+")"+ORDER,(r,n)->{
            String point=r.getString("point_id");
            return segment(r,point==null || r.getObject("ended_at")!=null || !scopes.coversPlace(actor.user().id(),tenant,r.getString("place_id")) ? null : InstallationHistory.point(jdbc,tenant,point,false));
        },args.toArray());
        if(items.isEmpty() && !scopes.contains(actor.user().id(),tenant,id)) throw ApiError.missing();
        return new History(items.stream().filter(s->s.endedAt()==null).findFirst().orElse(null),items);
    }
    @PostMapping("/devices/{id}/assignments")
    public Segment move(@PathVariable String id,@Valid @RequestBody AssignmentService.Move input,@RequestHeader("Idempotency-Key") String key,HttpServletRequest request) {
        return assignments.move(security.require(request,"device:write","management"),security.tenant(request),id,key,input,RequestContext.requestId(request));
    }
    @GetMapping("/devices/{id}/spare")
    public AssignmentService.Spare spare(@PathVariable String id,@RequestParam String serial,HttpServletRequest request) {
        return assignments.spare(security.require(request,"device:write","management"),security.tenant(request),id,serial);
    }
    @GetMapping("/devices/{id}/assignment-context")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public AssignmentContext assignmentContext(@PathVariable String id,HttpServletRequest request) {
        var actor=security.require(request,"device:read","management");
        String tenant=security.tenant(request);
        var device=jdbc.query("SELECT assignment_kind,place_id,address FROM devices WHERE tenant_id=? AND id=? AND archived_at IS NULL",
            (r,n)->new String[]{r.getString(1),r.getString(2),r.getString(3)},tenant,id).stream().findFirst().orElseThrow(ApiError::missing);
        String kind=device[0];
        if("MAINTENANCE".equals(kind) || "ARCHIVE".equals(kind)) security.require(request,AssignmentService.stockPermission(kind),"management");
        else scopes.requireDevice(actor.user().id(),tenant,id);
        var current=InstallationHistory.current(jdbc,tenant,id);
        if(current!=null && current.pointId()!=null) {
            var point=InstallationHistory.point(jdbc,tenant,current.pointId(),false);
            scopes.requirePlace(actor.user().id(),tenant,point.placeId());
            return new AssignmentContext(point.id(),point.revision(),point.placeId(),point.address(),point.activeCount(),point.locked());
        }
        if(device[1]!=null) scopes.requirePlace(actor.user().id(),tenant,device[1]);
        return new AssignmentContext(null,null,device[1],device[2],0,false);
    }
    @PostMapping("/installation-points/{id}")
    @Transactional
    public Point update(@PathVariable String id,@Valid @RequestBody Change change,@RequestHeader("Idempotency-Key") String key,HttpServletRequest request) {
        return update(List.of(new Target(id,change.expectedRevision())),change.action(),change.address(),change.reason(),key,request)[0];
    }
    @PostMapping("/installation-points/locks")
    @Transactional
    public Point[] locks(@Valid @RequestBody Locks input,@RequestHeader("Idempotency-Key") String key,HttpServletRequest request) {
        return update(input.points(),input.locked()?"LOCK":"UNLOCK",null,input.reason(),key,request);
    }
    private Point[] update(List<Target> targets,String action,String address,String reason,String key,HttpServletRequest request) {
        String permission=switch(action) {
            case "LOCK" -> "installation:lock";
            case "UNLOCK" -> "installation:unlock";
            case "CORRECT" -> "device:write";
            default -> throw ApiError.bad("无效安装点操作");
        };
        var actor=security.require(request,permission,"management");
        String tenant=security.tenant(request),user=actor.user().id();
        guard.begin(actor,permission,tenant,"management");
        idem.validateKey(key);
        String hash=idem.fingerprint(Arrays.asList(tenant,action,targets,address,reason));
        var replay=idem.replay(user,"point-change",key,hash,Point[].class);
        if(replay!=null) {
            for(var item:replay) scopes.requirePlace(user,tenant,item.placeId());
            return replay;
        }
        var points=new LinkedHashMap<String,Point>();
        for(var target:targets) {
            if(points.containsKey(target.id())) throw ApiError.bad("重复安装点");
            var point=InstallationHistory.point(jdbc,tenant,target.id(),true);
            scopes.requirePlace(user,tenant,point.placeId());
            InstallationHistory.revision(point,target.expectedRevision());
            if(action.equals("CORRECT")) InstallationHistory.correct(jdbc,point,address==null?null:address.trim(),user,OffsetDateTime.now(clock));
            else jdbc.update("UPDATE installation_points SET locked=?,revision=revision+1 WHERE id=? AND locked<>?",action.equals("LOCK"),point.id(),action.equals("LOCK"));
            audit.recordReason(user,tenant,"POINT_"+action,point.id(),"SUCCESS",RequestContext.requestId(request),reason);
            points.put(point.id(),InstallationHistory.point(jdbc,tenant,point.id(),false));
        }
        var result=points.values().toArray(Point[]::new);
        idem.save(user,"point-change",key,hash,result);
        return result;
    }
}
