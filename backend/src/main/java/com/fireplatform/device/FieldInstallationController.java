package com.fireplatform.device;

import com.fireplatform.identity.*;
import com.fireplatform.shared.*;
import com.fireplatform.shared.InstallationHistory.Point;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

/** Field-terminal replacement, assignment and point selection endpoints. No tenant header is used. */
@RestController
@RequestMapping("/api/field")
public class FieldInstallationController {
    private final RequestSecurity security;
    private final FieldAccess fieldAccess;
    private final AssignmentService assignments;
    private final DeviceReplacement replacements;
    private final JdbcTemplate jdbc;

    public FieldInstallationController(RequestSecurity security,FieldAccess fieldAccess,AssignmentService assignments,
                                       DeviceReplacement replacements,JdbcTemplate jdbc) {
        this.security=security; this.fieldAccess=fieldAccess; this.assignments=assignments;
        this.replacements=replacements; this.jdbc=jdbc;
    }

    @GetMapping("/devices/{id}/spare")
    @Transactional(readOnly=true)
    public AssignmentService.Spare spare(@PathVariable String id,@RequestParam String serial,HttpServletRequest request) {
        return assignments.spareField(security.require(request,"device:write","field"),id,serial);
    }

    @PostMapping("/devices/{id}/replace")
    public DeviceQueryService.DeviceRow replace(@PathVariable String id,
        @RequestHeader(value="Idempotency-Key",required=false) String key,
        @Valid @RequestBody DeviceReplacement.Input body,HttpServletRequest request) {
        var actor=security.require(request,"device:write","field");
        var outcome=replacements.replaceField(actor,id,key,body,RequestContext.requestId(request));
        return replacements.fieldResult(actor,outcome.deviceId(),outcome.placeId());
    }

    @PostMapping("/devices/{id}/assignments")
    public InstallationController.Segment move(@PathVariable String id,@Valid @RequestBody AssignmentService.Move input,
        @RequestHeader("Idempotency-Key") String key,HttpServletRequest request) {
        var actor=security.require(request,"device:write","field");
        return assignments.moveField(actor,id,key,input,RequestContext.requestId(request));
    }

    @GetMapping("/devices/{id}/assignments")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public InstallationController.History history(@PathVariable String id,HttpServletRequest request) {
        var actor=security.require(request,"device:read","field");
        fieldAccess.require(actor,"device:read");
        String tenant=fieldAccess.tenant(id);
        fieldAccess.requireDevice(actor,tenant,id);
        var access=fieldAccess.places(actor,"a.tenant_id","a.place_id");
        var args=new ArrayList<Object>();
        args.add(tenant); args.add(id); args.addAll(access.bindings());
        String where=" AND a.device_id=? AND (a.current_slot=1 OR (a.kind IN ('POINT','UNKNOWN')"+access.and()+"))";
        var items=jdbc.query(InstallationController.SEGMENTS+where+InstallationController.ORDER,(r,n)->{
            String point=r.getString("point_id");
            boolean current=r.getObject("ended_at",OffsetDateTime.class)==null;
            return InstallationController.segment(r,current && point!=null && fieldAccess.coversPlace(actor,tenant,r.getString("place_id"))
                ?InstallationHistory.point(jdbc,tenant,point,false):null);
        },args.toArray());
        return new InstallationController.History(items.stream().filter(s->s.endedAt()==null).findFirst().orElse(null),items);
    }

    @GetMapping("/devices/{id}/assignment-context")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public InstallationController.AssignmentContext assignmentContext(@PathVariable String id,HttpServletRequest request) {
        var actor=security.require(request,"device:read","field");
        fieldAccess.require(actor,"device:read");
        String tenant=fieldAccess.tenant(id);
        fieldAccess.requireDevice(actor,tenant,id);
        var device=jdbc.query("SELECT place_id,address FROM devices WHERE tenant_id=? AND id=?",
            (r,n)->new InstallationController.AssignmentContext(null,null,r.getString("place_id"),r.getString("address"),0,false),
            tenant,id).stream().findFirst().orElseThrow(ApiError::missing);
        var current=InstallationHistory.current(jdbc,tenant,id);
        if(current!=null && current.pointId()!=null) {
            var point=InstallationHistory.point(jdbc,tenant,current.pointId(),false);
            fieldAccess.requirePlace(actor,tenant,point.placeId());
            return new InstallationController.AssignmentContext(point.id(),point.revision(),point.placeId(),point.address(),point.activeCount(),point.locked());
        }
        if(device.placeId()!=null) fieldAccess.requirePlace(actor,tenant,device.placeId());
        return device;
    }

    @GetMapping("/installation-points")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Page<Point> points(@RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size,
                              @RequestParam(required=false) String keyword,@RequestParam(name="place_id",required=false) String place,
                              @RequestParam(name="tenant_id",required=false) String tenantId,HttpServletRequest request) {
        var actor=security.require(request,"device:read","field");
        fieldAccess.require(actor,"device:read");
        String tenantFilter=tenantId==null || tenantId.isBlank()?null:fieldAccess.requireTenant(actor,tenantId);
        var p=Pagination.of(page,size,20);
        var access=fieldAccess.places(actor,"p.tenant_id","p.place_id");
        boolean retired="true".equals(request.getParameter("retired"));
        String where=" WHERE p.retired_at IS "+(retired?"NOT ":"")+"NULL AND EXISTS (SELECT 1 FROM places l WHERE l.id=p.place_id AND l.tenant_id=p.tenant_id "+(retired?"":"AND l.archived_at IS NULL")+")"+access.and();
        var args=new ArrayList<Object>(); args.addAll(access.bindings());
        if(tenantFilter!=null) { where+=" AND p.tenant_id=?"; args.add(tenantFilter); }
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
}
