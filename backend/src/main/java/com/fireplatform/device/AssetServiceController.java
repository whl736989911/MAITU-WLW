package com.fireplatform.device;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.identity.*;
import com.fireplatform.shared.*;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/management")
public class AssetServiceController {
    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private final JdbcTemplate jdbc;
    private final DatabaseTime time;
    private final RequestSecurity security;
    private final DeviceQueryService devices;
    private final DeviceAccessScope access;
    private final ScopeFilter scopes;
    private final CoordinationFence fence;
    private final ManagementGuard guard;
    private final IdempotencyStore idem;
    private final AuditService audit;

    public AssetServiceController(JdbcTemplate jdbc, DatabaseTime time, RequestSecurity security, DeviceQueryService devices,
            DeviceAccessScope access, ScopeFilter scopes, CoordinationFence fence, ManagementGuard guard, IdempotencyStore idem, AuditService audit) {
        this.jdbc=jdbc; this.time=time; this.security=security; this.devices=devices; this.access=access;
        this.scopes=scopes; this.fence=fence; this.guard=guard; this.idem=idem; this.audit=audit;
    }
    public enum Action { INSTALL, ACCEPT, REPAIR, SERVICE }
    public record Change(@NotNull Action action, @NotNull @PositiveOrZero Long revision, @NotNull @PositiveOrZero Long deviceRevision,
        @NotNull LocalDate installedOn, @NotBlank @Size(max=100) String installer, @Min(1) @Max(3650) int intervalDays,
        @NotNull LocalDate expiresOn, @NotBlank @Size(max=500) String note) {}
    public record Entry(long revision, String action, String phase, OffsetDateTime recordedAt, LocalDate installedOn, String installer,
        int intervalDays, LocalDate expiresOn, LocalDate nextCheck, OffsetDateTime acceptedReport, String note) {
        public Entry {
            recordedAt=recordedAt.withOffsetSameInstant(ZoneOffset.UTC);
            if(acceptedReport!=null) acceptedReport=acceptedReport.withOffsetSameInstant(ZoneOffset.UTC);
        }
    }
    private AuthService.Identity reader(HttpServletRequest req) {
        security.require(req,"device:read","management");
        return security.require(req,"maintenance:read","management");
    }
    private List<Entry> history(String tenant,String id,int limit,long offset) {
        return jdbc.query("SELECT * FROM asset_service_history WHERE tenant_id=? AND device_id=? ORDER BY revision DESC LIMIT ? OFFSET ?",
            (r,n) -> new Entry(r.getLong("revision"),r.getString("action"),r.getString("phase"),r.getObject("recorded_at",OffsetDateTime.class),
                r.getObject("installed_on",LocalDate.class),r.getString("installer"),r.getInt("interval_days"),r.getObject("expires_on",LocalDate.class),
                r.getObject("next_check",LocalDate.class),r.getObject("accepted_report",OffsetDateTime.class),r.getString("note")),tenant,id,limit,offset);
    }
    public record Origin(String manufacturer,List<String> drivers,boolean boundSource,OffsetDateTime earliestLegacyEvent) {}

    @GetMapping("/devices/{id}/asset-origin")
    @Transactional(readOnly=true,isolation=org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Origin origin(@PathVariable String id,HttpServletRequest req) {
        var actor=security.require(req,"device:read","management");
        String tenant=security.tenant(req);
        access.requireDevice(actor.user().id(),tenant,id);
        var rows=jdbc.query("""
            SELECT p.manufacturer,EXISTS(SELECT 1 FROM active_source_bindings a WHERE a.device_id=d.id) AS bound_source,
              (SELECT MIN(e.observed_at) FROM legacy_ingest_events e WHERE e.tenant_id=d.tenant_id AND e.device_id=d.id
                AND (d.ownership_from IS NULL OR e.observed_at>=d.ownership_from)) AS earliest
            FROM devices d LEFT JOIN products p ON p.id=d.product_id WHERE d.tenant_id=? AND d.id=?
            """,(r,n)->new Origin(r.getString("manufacturer"),List.of(),r.getBoolean("bound_source"),r.getObject("earliest",OffsetDateTime.class)),tenant,id);
        if(rows.isEmpty()) throw ApiError.missing();
        var row=rows.getFirst();
        var drivers=jdbc.queryForList("SELECT DISTINCT driver_key FROM device_source_bindings WHERE tenant_id=? AND device_id=? AND state='ACTIVE' ORDER BY driver_key",String.class,tenant,id);
        return new Origin(row.manufacturer(),drivers,row.boundSource(),row.earliestLegacyEvent());
    }

    @GetMapping("/devices/{id}/service-history")
    public List<Entry> list(@PathVariable String id, @RequestParam(defaultValue="1") int page, HttpServletRequest req) {
        var actor=reader(req); String tenant=security.tenant(req);
        devices.device(actor.user().id(),tenant,id,false);
        return history(tenant,id,20,Pagination.of(page,20,20).offset());
    }
    @PostMapping("/devices/{id}/service-history")
    @Transactional
    public Entry append(@PathVariable String id,@RequestHeader("Idempotency-Key") String key,@Valid @RequestBody Change change,HttpServletRequest req) {
        var actor=reader(req); String tenant=security.tenant(req), user=actor.user().id();
        fence.lock();
        guard.begin(actor,"maintenance:write",tenant,"management");
        guard.requireCurrent(actor,"device:read",tenant,"management");
        guard.requireCurrent(actor,"maintenance:read",tenant,"management");
        access.requireDevice(user,tenant,id);
        idem.validateKey(key);
        String hash=idem.fingerprint(List.of(tenant,id,change));
        var replay=idem.replay(user,"asset-service",key,hash,Entry.class);
        if(replay!=null) return replay;
        var device=devices.device(user,tenant,id,true);
        var prior=history(tenant,id,1,0);
        var last=prior.isEmpty()?null:prior.getFirst();
        if(device.revision()!=change.deviceRevision() || change.revision()!=(last==null?0:last.revision()))
            throw ApiError.conflict("REVISION_CONFLICT","设备或履历已变化，请重新核对");
        var now=time.now(); var today=now.atZoneSameInstant(ZONE).toLocalDate();
        if(change.installedOn().isAfter(today) || change.installedOn().getYear()<1900 || !change.expiresOn().isAfter(change.installedOn()) || change.expiresOn().getYear()>9999)
            throw ApiError.bad("安装日期不能晚于今天，寿命截止日须晚于安装日");
        var action=change.action();
        if(last==null && action!=Action.INSTALL) throw ApiError.bad("请先登记安装资料");
        if(last!=null && action!=Action.INSTALL && (!last.installedOn().equals(change.installedOn()) || !last.installer().equals(change.installer()) || last.intervalDays()!=change.intervalDays() || !last.expiresOn().equals(change.expiresOn())))
            throw ApiError.bad("请单独更新安装资料");
        OffsetDateTime evidence=last==null?null:last.acceptedReport();
        String phase=last==null?"PENDING":last.phase();
        LocalDate due=last==null?change.installedOn().plusDays(change.intervalDays()):last.nextCheck();
        switch(action) {
            case INSTALL -> {
                if(last!=null && (!last.installedOn().equals(change.installedOn()) || last.intervalDays()!=change.intervalDays())) {
                    var completed=jdbc.queryForObject("SELECT MAX(recorded_at) FROM asset_service_history WHERE device_id=? AND tenant_id=? AND action='SERVICE'",OffsetDateTime.class,id,tenant);
                    var anchor=completed==null?change.installedOn():completed.atZoneSameInstant(ZONE).toLocalDate();
                    due=(anchor.isBefore(change.installedOn())?change.installedOn():anchor).plusDays(change.intervalDays());
                    if(!last.installedOn().equals(change.installedOn())) { evidence=null; if(!phase.equals("REPAIR")) phase="PENDING"; }
                }
            }
            case ACCEPT -> {
                var report=device.lastMessageAt();
                var repaired=jdbc.queryForObject("SELECT MAX(recorded_at) FROM asset_service_history WHERE device_id=? AND tenant_id=? AND action='SERVICE'",OffsetDateTime.class,id,tenant);
                if(repaired!=null && (report==null || !report.isAfter(repaired))) throw ApiError.bad("请等待维护完成后的有效上报");
                if(device.isSimulated() || report==null || report.isAfter(now) || report.atZoneSameInstant(ZONE).toLocalDate().isBefore(change.installedOn()) ||
                    phase.equals("ACTIVE") || phase.equals("REPAIR") || evidence!=null && !report.isAfter(evidence))
                    throw ApiError.bad("验收需要安装后的新有效上报，维修中请先登记完工");
                evidence=report; phase="ACTIVE";
            }
            case REPAIR -> {
                if(phase.equals("REPAIR")) throw ApiError.bad("设备已在维修中");
                phase="REPAIR";
            }
            case SERVICE -> {
                due=today.plusDays(change.intervalDays());
                if(phase.equals("REPAIR")) phase="PENDING";
            }
        }
        var entry=new Entry(change.revision()+1,action.name(),phase,now,change.installedOn(),change.installer().trim(),change.intervalDays(),change.expiresOn(),due,evidence,change.note().trim());
        jdbc.update("INSERT INTO asset_service_history(device_id,tenant_id,revision,action,actor_id,recorded_at,installed_on,installer,interval_days,expires_on,next_check,phase,accepted_report,note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            id,tenant,entry.revision(),entry.action(),user,now,entry.installedOn(),entry.installer(),entry.intervalDays(),entry.expiresOn(),due,phase,evidence,entry.note());
        audit.record(user,tenant,"ASSET_"+action.name(),id,"SUCCESS",RequestContext.requestId(req));
        idem.save(user,"asset-service",key,hash,entry);
        return entry;
    }

    public record Attention(String id,String tenantId,String tenantName,String name,String serial,String reason,LocalDate nextCheck,LocalDate expiresOn) {}
    @GetMapping("/asset-attention")
    @Transactional(readOnly=true,isolation=org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Page<Attention> attention(@RequestParam(defaultValue="1") int page,HttpServletRequest req) {
        var actor=security.require(req,"device:read","management");
        String user=actor.user().id();
        var tree=scopes.devices(user,"d",security.optionalTenant(req),security.readSelection(req));
        var filter=access.predicate(user,"d.tenant_id","d.id");
        boolean maintenance=actor.permissions().contains("maintenance:read");
        var today=time.now().atZoneSameInstant(ZONE).toLocalDate();
        var args=new ArrayList<Object>();
        String reason="CASE ";
        if(maintenance) {
            reason+="WHEN h.expires_on<=? THEN 'EXPIRED' WHEN h.phase='REPAIR' THEN 'REPAIR' WHEN h.next_check<=? THEN 'DUE' ";
            args.add(today); args.add(today);
        }
        reason+="WHEN d.last_message_at IS NULL THEN 'UNACTIVATED' ";
        if(maintenance) {
            reason+="WHEN h.phase='PENDING' THEN 'ACCEPT' WHEN h.expires_on<=? THEN 'EXPIRING' WHEN h.next_check<=? THEN 'UPCOMING' WHEN h.revision IS NULL THEN 'INSTALL' ";
            args.add(today.plusDays(30)); args.add(today.plusDays(7));
        }
        String query=" FROM (SELECT d.id,d.tenant_id,t.name AS tenant_name,d.name,d.device_eui,"+reason+"END AS reason"+
            (maintenance?",h.next_check,h.expires_on":"")+" FROM devices d JOIN tenants t ON t.id=d.tenant_id "+
            (maintenance?"LEFT JOIN asset_service_history h ON h.device_id=d.id AND h.tenant_id=d.tenant_id AND h.revision=(SELECT MAX(x.revision) FROM asset_service_history x WHERE x.device_id=d.id) ":"")+
            "WHERE d.archived_at IS NULL AND d.is_simulated=FALSE"+tree.and()+filter.and()+") a WHERE reason IS NOT NULL";
        args.addAll(tree.bindings()); args.addAll(filter.bindings());
        var paging=Pagination.of(page,10,10);
        long count=jdbc.queryForObject("SELECT COUNT(*)"+query,Long.class,args.toArray());
        args.add(paging.offset());
        var rows=jdbc.query("SELECT *"+query+" ORDER BY CASE reason WHEN 'EXPIRED' THEN 0 WHEN 'REPAIR' THEN 1 WHEN 'DUE' THEN 2 WHEN 'INSTALL' THEN 4 ELSE 3 END,id LIMIT 10 OFFSET ?",
            (r,n)->new Attention(r.getString("id"),r.getString("tenant_id"),r.getString("tenant_name"),r.getString("name"),r.getString("device_eui"),r.getString("reason"),
                maintenance?r.getObject("next_check",LocalDate.class):null,maintenance?r.getObject("expires_on",LocalDate.class):null),args.toArray());
        return new Page<>(rows,count,page,10);
    }
}
