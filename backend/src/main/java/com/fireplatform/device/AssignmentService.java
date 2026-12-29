package com.fireplatform.device;

import com.fireplatform.identity.*;
import com.fireplatform.shared.*;
import com.fireplatform.shared.InstallationHistory.Point;
import jakarta.validation.constraints.*;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AssignmentService {
    public record Move(@NotBlank @Pattern(regexp="MOVE|MAINTENANCE|ARCHIVE|RESTORE") String action,
            @NotNull @Min(0) Long expectedRevision,@NotBlank @Size(max=1000) String reason,Boolean retireSource,
            @Size(max=64) String sourcePointId,@Min(0) Long sourcePointRevision,
            @Size(max=64) String pointId,@Min(0) Long pointRevision,@Size(max=64) String placeId,@Size(max=500) String address,Boolean confirmAdd) {}
    public record Spare(String id,String deviceEui,String name,long revision) {}
    private record Asset(String kind,long revision,String placeId) {}
    private record SpareCandidate(String id,String deviceEui,String name,long revision,String tenantId,String assignmentKind,
                                  boolean simulated,boolean archived,String identitySlot,boolean inStock) {}
    private final JdbcTemplate jdbc;
    private final CoordinationFence coordination;
    private final ManagementGuard guard;
    private final FieldAccess fieldAccess;
    private final DeviceAccessScope scopes;
    private final DeviceTransferService transfers;
    private final IdempotencyStore idem;
    private final AuditService audit;
    private final Clock clock;
    public AssignmentService(JdbcTemplate jdbc,CoordinationFence coordination,ManagementGuard guard,FieldAccess fieldAccess,
                             DeviceAccessScope scopes,DeviceTransferService transfers,IdempotencyStore idem,AuditService audit,Clock clock) {
        this.jdbc=jdbc; this.coordination=coordination; this.guard=guard; this.fieldAccess=fieldAccess; this.scopes=scopes;
        this.transfers=transfers; this.idem=idem; this.audit=audit; this.clock=clock;
    }
    static String stockPermission(String kind) {
        return switch(kind) {
            case "MAINTENANCE" -> "installation:maintenance";
            case "ARCHIVE" -> "installation:archive";
            default -> throw ApiError.bad("请选择维护或归档位置");
        };
    }
    @Transactional(readOnly=true)
    public Spare spare(AuthService.Identity actor,String tenant,String id,String serial) {
        scopes.requireDevice(actor.user().id(),tenant,id);
        return spareAuthorized(actor,tenant,id,serial,false);
    }
    @Transactional(readOnly=true)
    public Spare spareField(AuthService.Identity actor,String id,String serial) {
        fieldAccess.require(actor,"device:write");
        String tenant=fieldAccess.tenant(id);
        fieldAccess.requireDevice(actor,tenant,id);
        return spareAuthorized(actor,tenant,id,serial,true);
    }
    private Spare spareAuthorized(AuthService.Identity actor,String tenant,String id,String serial,boolean field) {
        var current=InstallationHistory.current(jdbc,tenant,id);
        if(current==null || current.pointId()==null) throw ApiError.missing();
        requirePlace(actor,tenant,current.placeId(),field);
        return findSpare(tenant,serial);
    }
    Spare findSpare(String tenant,String serial) {
        if(serial==null || serial.isBlank()) throw ApiError.bad("请输入完整设备编号");
        var rows=jdbc.query("""
            SELECT d.id,d.device_eui,d.name,d.revision,d.tenant_id,d.assignment_kind,d.is_simulated,
                   d.archived_at IS NOT NULL AS is_archived,d.identity_slot,
                   EXISTS (SELECT 1 FROM device_assignments a WHERE a.tenant_id=d.tenant_id AND a.device_id=d.id AND a.current_slot=1 AND a.kind='MAINTENANCE') AS in_stock
            FROM devices d WHERE d.device_eui=? AND d.identity_slot='ACTIVE'
            """,(r,n)->new SpareCandidate(r.getString("id"),r.getString("device_eui"),r.getString("name"),r.getLong("revision"),
                r.getString("tenant_id"),r.getString("assignment_kind"),r.getBoolean("is_simulated"),r.getBoolean("is_archived"),
                r.getString("identity_slot"),r.getBoolean("in_stock")),serial);
        if(rows.isEmpty()) {
            long aliases=jdbc.queryForObject("SELECT COUNT(*) FROM device_aliases WHERE alias_value=?",Long.class,serial);
            if(aliases>0) throw ApiError.conflict("SPARE_UNAVAILABLE","该编号已登记，但不是本单位维护中的可用备机");
            throw ApiError.missing();
        }
        if(rows.size()!=1) throw ApiError.conflict("SPARE_UNAVAILABLE","备机不可用，请重新核对");
        var row=rows.getFirst();
        boolean available=tenant.equals(row.tenantId()) && "MAINTENANCE".equals(row.assignmentKind()) && !row.simulated()
            && !row.archived() && "ACTIVE".equals(row.identitySlot()) && row.inStock();
        if(!available) throw ApiError.conflict("SPARE_UNAVAILABLE","该编号已登记，但不是本单位维护中的可用备机");
        try { transfers.requireNoPendingMutation(tenant,row.id()); }
        catch(ApiError pending) { throw ApiError.conflict("SPARE_UNAVAILABLE","备机有尚未证实终态的远程操作，暂不可用"); }
        return new Spare(row.id(),row.deviceEui(),row.name(),row.revision());
    }
    private Point destination(AuthService.Identity actor,String tenant,Move in,boolean field) {
        if(in.pointId()!=null) {
            var point=InstallationHistory.point(jdbc,tenant,in.pointId(),true);
            requirePlace(actor,tenant,point.placeId(),field);
            if(in.placeId()!=null && !point.placeId().equals(in.placeId()) || in.address()!=null && !point.address().equals(in.address())) throw ApiError.bad("所选点位与填写的目标不一致");
            InstallationHistory.arrive(jdbc,point,in.pointRevision(),Boolean.TRUE.equals(in.confirmAdd()));
            return point;
        }
        if(in.placeId()==null || in.address()==null) throw ApiError.bad("请选择目标点或填写新安装位置");
        requirePlace(actor,tenant,in.placeId(),field);
        String id=InstallationHistory.create(jdbc,tenant,in.placeId(),in.address().trim());
        return InstallationHistory.point(jdbc,tenant,id,false);
    }
    private void requireStock(AuthService.Identity actor,String tenant,String kind,boolean field) {
        if(field) fieldAccess.require(actor,stockPermission(kind));
        else guard.requireCurrent(actor,stockPermission(kind),tenant,"management");
    }
    private void requireDevice(AuthService.Identity actor,String tenant,String id,boolean field) {
        if(field) fieldAccess.requireDevice(actor,tenant,id);
        else scopes.requireDevice(actor.user().id(),tenant,id);
    }
    private void requirePlace(AuthService.Identity actor,String tenant,String placeId,boolean field) {
        if(field) fieldAccess.requirePlace(actor,tenant,placeId);
        else scopes.requirePlace(actor.user().id(),tenant,placeId);
    }
    @Transactional
    public InstallationController.Segment move(AuthService.Identity actor,String tenant,String id,String key,Move in,String request) {
        coordination.lock();
        guard.begin(actor,"device:write",tenant,"management");
        return moveAuthorized(actor,tenant,id,key,in,request,false);
    }
    @Transactional
    public InstallationController.Segment moveField(AuthService.Identity actor,String id,String key,Move in,String request) {
        coordination.lock();
        fieldAccess.begin(actor,"device:write");
        String tenant=fieldAccess.tenant(id);
        return moveAuthorized(actor,tenant,id,key,in,request,true);
    }
    private InstallationController.Segment moveAuthorized(AuthService.Identity actor,String tenant,String id,String key,Move in,String request,boolean field) {
        String user=actor.user().id(),hash=idem.fingerprint(List.of(tenant,id,in));
        idem.validateKey(key);
        var replay=replayMove(actor,tenant,key,hash,field);
        if(replay!=null) return replay;
        var asset=jdbc.query("SELECT assignment_kind,revision,place_id FROM devices WHERE tenant_id=? AND id=? AND is_simulated=FALSE AND archived_at IS NULL FOR UPDATE",
            (r,n)->new Asset(r.getString(1),r.getLong(2),r.getString(3)),tenant,id).stream().findFirst().orElseThrow(ApiError::missing);
        replay=replayMove(actor,tenant,key,hash,field);
        if(replay!=null) return replay;
        boolean archived=asset.kind().equals("ARCHIVE"),maintenance=asset.kind().equals("MAINTENANCE");
        if(archived || maintenance) {
            requireStock(actor,tenant,asset.kind(),field);
            if(field) fieldAccess.requireDevice(actor,tenant,id);
        } else {
            requireDevice(actor,tenant,id,field);
            if(asset.placeId()!=null) requirePlace(actor,tenant,asset.placeId(),field);
        }
        if(asset.revision()!=in.expectedRevision()) throw ApiError.conflict("REVISION_CONFLICT","设备已变化，请重新核对");
        if(archived!=in.action().equals("RESTORE") || maintenance && in.action().equals("MAINTENANCE")) throw ApiError.conflict("INVALID_ASSIGNMENT","归档设备须先恢复到维护，不能重复入库");
        transfers.requireNoPendingMutation(tenant,id);
        String kind=switch(in.action()) { case "MOVE" -> "POINT"; case "RESTORE" -> "MAINTENANCE"; default -> in.action(); };
        var from=InstallationHistory.current(jdbc,tenant,id);
        if(in.pointId()!=null && from!=null && in.pointId().equals(from.pointId())) throw ApiError.bad("目标就是原安装点，请使用位置更正");
        if(!kind.equals("POINT")) {
            requireStock(actor,tenant,kind,field);
            if(in.pointId()!=null || in.placeId()!=null || in.address()!=null) throw ApiError.bad("入库不能指定普通安装点");
        }
        String sourcePointId=from==null?null:from.pointId();
        boolean suppliedSource=in.sourcePointId()!=null && !in.sourcePointId().isBlank();
        if(sourcePointId!=null) {
            if(!suppliedSource) throw ApiError.bad("请核对原安装点");
            if(!in.sourcePointId().equals(sourcePointId)) throw ApiError.conflict("SOURCE_POINT_CONFLICT","原安装点不匹配，请重新核对");
            if(in.sourcePointRevision()==null) throw ApiError.bad("请核对原安装点版本");
        } else if(suppliedSource || in.sourcePointRevision()!=null) {
            throw ApiError.bad("原设备不在安装点，不能指定原安装点");
        }
        var lockedPoints=new HashMap<String,Point>();
        var pointIds=new ArrayList<String>();
        if(sourcePointId!=null) pointIds.add(sourcePointId);
        if(kind.equals("POINT") && in.pointId()!=null) pointIds.add(in.pointId());
        pointIds.stream().distinct().sorted().forEach(pointId -> lockedPoints.put(pointId,InstallationHistory.point(jdbc,tenant,pointId,true)));
        if(sourcePointId!=null && lockedPoints.get(sourcePointId).revision()!=in.sourcePointRevision())
            throw ApiError.conflict("REVISION_CONFLICT","原安装点已变化，请重新核对");
        var at=OffsetDateTime.now(clock);
        InstallationHistory.leave(jdbc,tenant,id,at,in.retireSource());
        Point p=kind.equals("POINT")?destination(actor,tenant,in,field):null;
        String place=p==null?null:p.placeId(),address=p==null?null:p.address(),point=p==null?null:p.id();
        String operation=UUID.randomUUID().toString();
        if(jdbc.update("UPDATE devices SET place_id=?,address=?,assignment_kind=?,latitude=NULL,longitude=NULL,revision=revision+1 WHERE id=? AND tenant_id=? AND revision=?",place,Objects.toString(address,""),kind,id,tenant,in.expectedRevision())!=1)
            throw ApiError.conflict("REVISION_CONFLICT","设备已变化，请刷新");
        InstallationHistory.open(jdbc,tenant,id,kind,point,place,address,user,at,in.action(),operation,in.reason().trim());
        if(place!=null && !place.equals(asset.placeId())) {
            jdbc.update("""
                INSERT INTO device_place_history(id,device_id,tenant_id,action,from_place_id,from_place_name,to_place_id,to_place_name,revision_before,revision_after,actor_id,occurred_at)
                SELECT ?,?,?,'MOVE',o.id,o.name,t.id,t.name,?,?,?,? FROM places t LEFT JOIN places o ON o.id=? AND o.tenant_id=t.tenant_id WHERE t.id=? AND t.tenant_id=?
                """,UUID.randomUUID().toString(),id,tenant,asset.revision(),asset.revision()+1,user,at,asset.placeId(),place,tenant);
        }
        var result=jdbc.queryForObject("SELECT a.*,d.name AS device_name,d.device_eui FROM device_assignments a JOIN devices d ON d.id=a.device_id WHERE a.operation_id=? AND a.tenant_id=?",
            (r,n)->InstallationController.segment(r,p==null?null:InstallationHistory.point(jdbc,tenant,point,false)),operation,tenant);
        audit.recordReason(user,tenant,"DEVICE_"+in.action(),id,"SUCCESS",request,in.reason());
        idem.save(user,"device-assignment",key,hash,result);
        return result;
    }
    private InstallationController.Segment replayMove(AuthService.Identity actor,String tenant,String key,String hash,boolean field) {
        var replay=idem.replay(actor.user().id(),"device-assignment",key,hash,InstallationController.Segment.class);
        if(replay==null) return null;
        if(replay.pointId()!=null) requirePlace(actor,tenant,replay.placeId(),field);
        else requireStock(actor,tenant,replay.kind(),field);
        return replay;
    }
}
