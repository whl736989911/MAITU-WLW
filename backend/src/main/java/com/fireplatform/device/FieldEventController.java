package com.fireplatform.device;

import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.DeviceScopes;
import com.fireplatform.identity.FieldAccess;
import com.fireplatform.identity.RequestSecurity;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.Page;
import com.fireplatform.shared.Pagination;
import com.fireplatform.shared.ScopeFilter;
import jakarta.servlet.http.HttpServletRequest;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/field/devices")
@Transactional(readOnly=true, isolation=Isolation.REPEATABLE_READ)
public class FieldEventController {
    public record Event(String id,String deviceId,String name,String serial,String locationKind,String address,
                        OffsetDateTime occurredAt,String state,boolean historyOnly) {}
    private final JdbcTemplate jdbc;
    private final RequestSecurity security;
    private final DeviceScopes scopes;
    private final FieldAccess field;
    private final ScopeFilter filters;

    public FieldEventController(JdbcTemplate jdbc,RequestSecurity security,DeviceScopes scopes,FieldAccess field,ScopeFilter filters) {
        this.jdbc=jdbc; this.security=security; this.scopes=scopes; this.field=field; this.filters=filters;
    }

    @GetMapping("/attention")
    public Page<Event> attention(@RequestParam String kind,@RequestParam(name="tenant_id",required=false) String tenant,
            @RequestParam(name="place_id",required=false) String place,@RequestParam(defaultValue="1") int page,HttpServletRequest request) {
        if ((tenant!=null && (tenant.isBlank() || tenant.length()>64)) || (place!=null && (tenant==null || place.isBlank() || place.length()>64)))
            throw ApiError.bad("请确认查询单位和位置");
        return events(reader(request),null,tenant,place,kind,page);
    }

    @GetMapping("/{id}/events")
    public Page<Event> history(@PathVariable String id,@RequestParam String kind,@RequestParam(defaultValue="1") int page,HttpServletRequest request) {
        var actor=reader(request);
        String tenant=field.tenant(id);
        field.requireDevice(actor,tenant,id);
        return events(actor,id,tenant,null,kind,page);
    }

    private AuthService.Identity reader(HttpServletRequest request) {
        security.require(request,"device:read","field");
        return security.require(request,"maintenance:read","field");
    }

    private Page<Event> events(AuthService.Identity actor,String device,String tenant,String place,String kind,int page) {
        boolean fire="FIRE".equals(kind);
        if (!fire && !"FAULT".equals(kind)) throw ApiError.bad("请选择火警或故障记录");
        var p=Pagination.of(page,5,5);
        var current=scopes.lookup(actor);
        var historical=field.places(actor,"e.tenant_id","e.place_id");
        var selection=filters.historyEvents("e",new ScopeFilter.Selection(List.of(),place==null?List.of():List.of(place)));
        var from=new StringBuilder(fire ? " FROM alarms e" : " FROM legacy_ingest_events e LEFT JOIN hikvision_fault_state hf ON hf.normalized_event_id=e.id");
        from.append(" JOIN devices d ON d.id=e.device_id AND d.tenant_id=e.tenant_id WHERE d.is_simulated=FALSE AND d.archived_at IS NULL")
            .append(fire ? " AND e.event_type='FIRE' AND e.group_head=TRUE AND e.is_simulated=FALSE" : " AND e.kind='FAULT'")
            .append(current.and());
        var args=new ArrayList<>(current.bindings());
        if (tenant!=null) { from.append(" AND e.tenant_id=?"); args.add(tenant); }
        if (device!=null) { from.append(" AND e.device_id=?"); args.add(device); }
        else from.append(" AND e.history_only=FALSE").append(fire ? " AND e.response_state='UNHANDLED'" : " AND COALESCE(hf.source_recovered,FALSE)=FALSE");
        // A grant on the device's new location cannot reveal facts from an earlier location.
        from.append(" AND (e.location_kind IS NULL OR (e.location_kind='POINT' AND (").append(historical.sql()).append("))");
        args.addAll(historical.bindings());
        if (actor.permissions().contains("installation:maintenance") || actor.permissions().contains("installation:archive")) {
            from.append("""
                 OR (e.location_kind IN ('MAINTENANCE','ARCHIVE') AND EXISTS (
                   SELECT 1 FROM lookup_grants g JOIN lookup_permissions p ON p.user_id=g.user_id AND p.audience=g.audience
                   WHERE g.user_id=? AND g.audience='field' AND g.tenant_id=e.tenant_id AND g.kind='TENANT'
                     AND p.permission=CASE e.location_kind WHEN 'ARCHIVE' THEN 'installation:archive' ELSE 'installation:maintenance' END))
                """);
            args.add(actor.user().id());
        }
        from.append(')').append(selection.and()); args.addAll(selection.bindings());
        long total=jdbc.queryForObject("SELECT COUNT(*)"+from,Long.class,args.toArray());
        if (total==0) return new Page<>(List.of(),0,p.page(),p.size());
        args.add(p.size()); args.add(p.offset());
        String columns=fire ? "e.address,CASE WHEN e.source_time_known=TRUE THEN e.occurred_at END,e.response_state"
            : "e.location_address,e.observed_at,CASE WHEN hf.source_recovered=TRUE THEN 'RECOVERED' ELSE 'UNCONFIRMED' END";
        var rows=jdbc.query("SELECT e.id,d.id,d.name,d.device_eui,e.location_kind,"+columns+",e.history_only"+from+" ORDER BY 7 DESC NULLS LAST,e.id LIMIT ? OFFSET ?",
            (rs,n)->new Event(rs.getString(1),rs.getString(2),rs.getString(3),rs.getString(4),rs.getString(5),rs.getString(6),rs.getObject(7,OffsetDateTime.class),rs.getString(8),rs.getBoolean(9)),args.toArray());
        return new Page<>(rows,total,p.page(),p.size());
    }
}
