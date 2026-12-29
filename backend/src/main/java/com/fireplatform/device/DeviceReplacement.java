package com.fireplatform.device;

import com.fireplatform.identity.*;
import com.fireplatform.shared.*;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class DeviceReplacement {
    public record Input(@NotNull @Min(0) Long expectedRevision,
                        @NotBlank @Pattern(regexp="[\\x21-\\x7e]{1,64}") String serial,
                        @NotBlank @Size(max=64) String spareId,@NotNull @Min(0) Long spareRevision,
                        @NotBlank @Size(max=64) String pointId,@NotNull @Min(0) Long pointRevision,
                        @NotBlank @Size(max=64) String reasonId,@NotNull @Min(0) Long reasonRevision,
                        @Size(max=1000) String note) {}
    public record FieldOutcome(String tenant,String deviceId,String placeId) {}
    private record Mutation(String deviceId,String placeId) {}
    private record Applied(Mutation mutation,boolean replay) {}
    private interface Replays { Mutation find(); }
    private record Locked(String id,String deviceEui,String assignmentKind,long revision,String placeId,String address,
                          String identitySlot,boolean simulated,OffsetDateTime archivedAt,BigDecimal latitude,BigDecimal longitude) {}
    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final AuditService audit;
    private final CoordinationFence coordination;
    private final ManagementGuard guard;
    private final FieldAccess fieldAccess;
    private final DeviceAccessScope scopes;
    private final IdempotencyStore idem;
    private final DeviceQueryService devices;
    private final DeviceTransferService transfers;
    private final MaintenanceOptions options;

    public DeviceReplacement(JdbcTemplate jdbc,CoordinationFence coordination,ManagementGuard guard,FieldAccess fieldAccess,
                             DeviceAccessScope scopes,IdempotencyStore idem,DeviceQueryService devices,DeviceTransferService transfers,
                             MaintenanceOptions options,Clock clock,AuditService audit) {
        this.jdbc=jdbc; this.clock=clock; this.audit=audit; this.coordination=coordination; this.guard=guard;
        this.fieldAccess=fieldAccess; this.scopes=scopes; this.idem=idem; this.devices=devices; this.transfers=transfers;
        this.options=options;
    }

    @Transactional
    public DeviceQueryService.DeviceRow replace(AuthService.Identity actor,String tenant,String id,String key,Input in,String request) {
        coordination.lock();
        guard.begin(actor,"device:write",tenant,"management");
        String user=actor.user().id();
        idem.validateKey(key);
        String hash=idem.fingerprint(List.of(tenant,id,in));
        var replayed=new DeviceQueryService.DeviceRow[1];
        Replays replays=() -> {
            var found=idem.replay(user,"device-replace",key,hash,DeviceQueryService.DeviceRow.class);
            if(found==null) return null;
            replayed[0]=found;
            return new Mutation(found.id(),found.placeId());
        };
        var applied=mutate(actor,tenant,id,in,false,replays,request);
        if(applied.replay()) return replayed[0];
        var result=devices.device(user,tenant,applied.mutation().deviceId(),false);
        idem.save(user,"device-replace",key,hash,result);
        return result;
    }

    @Transactional
    public FieldOutcome replaceField(AuthService.Identity actor,String id,String key,Input in,String request) {
        coordination.lock();
        fieldAccess.begin(actor,"device:write");
        String tenant=fieldAccess.tenant(id);
        String user=actor.user().id();
        idem.validateKey(key);
        String hash=idem.fingerprint(List.of(tenant,id,in));
        var replayed=new FieldOutcome[1];
        Replays replays=() -> {
            var found=idem.replay(user,"field-device-replace",key,hash,FieldOutcome.class);
            if(found==null) return null;
            replayed[0]=found;
            return new Mutation(found.deviceId(),found.placeId());
        };
        var applied=mutate(actor,tenant,id,in,true,replays,request);
        if(applied.replay()) return replayed[0];
        var outcome=new FieldOutcome(tenant,applied.mutation().deviceId(),applied.mutation().placeId());
        idem.save(user,"field-device-replace",key,hash,outcome);
        return outcome;
    }

    /** Read-only result projection for field terminals; DeviceQueryService.lookup requires a read-only snapshot. */
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public DeviceQueryService.DeviceRow fieldResult(AuthService.Identity actor,String deviceId,String placeId) {
        fieldAccess.require(actor,"device:write");
        String tenant=fieldAccess.tenant(deviceId);
        fieldAccess.requireDevice(actor,tenant,deviceId);
        fieldAccess.requirePlace(actor,tenant,placeId);
        var page=devices.lookup(new DeviceAccessScope.Filter("d.tenant_id=? AND d.id=?",List.of(tenant,deviceId)),deviceId,1,1,null);
        if(page.items().isEmpty()) throw ApiError.missing();
        return page.items().getFirst();
    }

    private Applied mutate(AuthService.Identity actor,String tenant,String id,Input in,boolean field,Replays replays,String request) {
        var replay=replays.find();
        if(replay!=null) { authorizeResult(actor,tenant,replay,field); return new Applied(replay,true); }
        if(in.spareId()==null || in.spareId().isBlank() || in.pointId()==null || in.pointId().isBlank()
            || in.reasonId()==null || in.reasonId().isBlank() || in.spareRevision()==null || in.pointRevision()==null || in.reasonRevision()==null)
            throw ApiError.bad("请核对换机点位、备机、更换原因和版本");
        if(in.spareId().equals(id)) throw ApiError.bad("请选择不同的真实设备");
        Locked old=null,spare=null;
        // Lock both device rows in a stable order so concurrent moves/replacements cannot deadlock.
        if(id.compareTo(in.spareId())<=0) {
            old=lockDevice(tenant,id);
            spare=lockDevice(tenant,in.spareId());
        } else {
            spare=lockDevice(tenant,in.spareId());
            old=lockDevice(tenant,id);
        }
        // Another request with the same key may have committed while this one waited on the row lock.
        replay=replays.find();
        if(replay!=null) { authorizeResult(actor,tenant,replay,field); return new Applied(replay,true); }
        if(old==null || old.archivedAt()!=null) throw ApiError.missing();
        requireDevice(actor,tenant,id,field);
        if(old.simulated()) throw ApiError.conflict("SIMULATED_DEVICE","模拟设备不能作为原设备换机");
        if(old.revision()!=in.expectedRevision()) throw ApiError.conflict("REVISION_CONFLICT","原设备已变化，请重新核对");
        if(!old.assignmentKind().equals("POINT") || old.placeId()==null) throw ApiError.conflict("POINT_REQUIRED","请先补全原设备的安装位置");
        var current=InstallationHistory.current(jdbc,tenant,id);
        if(current==null || current.pointId()==null) throw ApiError.conflict("POINT_REQUIRED","请先补全原设备的安装位置");
        if(!in.pointId().equals(current.pointId())) throw ApiError.conflict("INVALID_ASSIGNMENT","换机必须在原安装点进行，不能同时更换安装点");
        var point=InstallationHistory.point(jdbc,tenant,in.pointId(),true);
        if(!point.placeId().equals(old.placeId()) || current.placeId()!=null && !point.placeId().equals(current.placeId()))
            throw ApiError.conflict("INVALID_ASSIGNMENT","原设备实际归属与安装点不一致，请重新核对");
        requirePlace(actor,tenant,point.placeId(),field);
        if(point.revision()!=in.pointRevision()) throw ApiError.conflict("REVISION_CONFLICT","安装点已变化，请重新核对");
        if(spare==null) throw ApiError.conflict("SPARE_UNAVAILABLE","备机不可用，请重新核对");
        if(old.id().equals(spare.id())) throw ApiError.bad("请选择不同的真实设备");
        if(!in.serial().equals(spare.deviceEui())) throw ApiError.conflict("SPARE_UNAVAILABLE","备机编号与所选设备不一致，请重新核对");
        if(!spare.assignmentKind().equals("MAINTENANCE") || spare.simulated() || spare.archivedAt()!=null
            || !"ACTIVE".equals(spare.identitySlot()) || spare.revision()!=in.spareRevision())
            throw ApiError.conflict("SPARE_UNAVAILABLE","备机不可用或已变化，请重新核对");
        if(jdbc.queryForObject("SELECT COUNT(*) FROM device_assignments WHERE tenant_id=? AND device_id=? AND current_slot=1 AND kind='MAINTENANCE'",Long.class,tenant,spare.id())!=1)
            throw ApiError.conflict("SPARE_UNAVAILABLE","备机当前不在维护位置，请重新核对");
        transfers.requireNoPendingMutation(tenant,id);
        try { transfers.requireNoPendingMutation(tenant,spare.id()); }
        catch(ApiError pending) { throw ApiError.conflict("SPARE_UNAVAILABLE",pending.getMessage()); }
        var reason=options.replacementOption(in.reasonId(),in.reasonRevision());
        String note=in.note()==null?null:in.note().trim();
        if(note!=null && note.isEmpty()) note=null;
        if(reason.requiresNote() && note==null) throw ApiError.bad("请填写更换备注");
        String user=actor.user().id();
        String operation=UUID.randomUUID().toString();
        // Capture the old device's point/place on the maintenance record before moving it to ARCHIVE.
        FieldMaintenance.replaced(jdbc,user,tenant,id,spare.id(),operation,in.reasonId(),reason.name(),note);
        var at=OffsetDateTime.now(clock);
        InstallationHistory.close(jdbc,tenant,id,at);
        InstallationHistory.close(jdbc,tenant,spare.id(),at);
        if(jdbc.update("UPDATE devices SET assignment_kind='ARCHIVE',place_id=NULL,address='',latitude=NULL,longitude=NULL,revision=revision+1 WHERE tenant_id=? AND id=? AND revision=? AND assignment_kind='POINT' AND archived_at IS NULL AND identity_slot='ACTIVE'",tenant,id,in.expectedRevision())!=1)
            throw ApiError.conflict("REVISION_CONFLICT","原设备已更新");
        if(jdbc.update("""
            UPDATE devices SET assignment_kind='POINT',place_id=?,address=?,latitude=?,longitude=?,revision=revision+1
            WHERE tenant_id=? AND id=? AND revision=? AND assignment_kind='MAINTENANCE' AND archived_at IS NULL AND identity_slot='ACTIVE'
            """,point.placeId(),point.address(),old.latitude(),old.longitude(),tenant,spare.id(),in.spareRevision())!=1)
            throw ApiError.conflict("SPARE_UNAVAILABLE","替换设备已变化");
        if(jdbc.update("UPDATE installation_points SET revision=revision+1 WHERE tenant_id=? AND id=? AND revision=? AND retired_at IS NULL",tenant,point.id(),in.pointRevision())!=1)
            throw ApiError.conflict("REVISION_CONFLICT","安装点已变化，请重新核对");
        InstallationHistory.open(jdbc,tenant,id,"ARCHIVE",null,null,null,user,at,"REPLACE_OUT",operation,reason.name());
        InstallationHistory.open(jdbc,tenant,spare.id(),"POINT",point.id(),point.placeId(),point.address(),user,at,"REPLACE_IN",operation,reason.name());
        audit.recordReason(user,tenant,"DEVICE_REPLACE",id,"SUCCESS",request,reason.name());
        return new Applied(new Mutation(spare.id(),point.placeId()),false);
    }

    private void authorizeResult(AuthService.Identity actor,String tenant,Mutation mutation,boolean field) {
        requireDevice(actor,tenant,mutation.deviceId(),field);
        if(mutation.placeId()!=null) requirePlace(actor,tenant,mutation.placeId(),field);
    }

    private Locked lockDevice(String tenant,String id) {
        return jdbc.query("""
            SELECT id,device_eui,assignment_kind,revision,place_id,address,identity_slot,is_simulated,archived_at,latitude,longitude
            FROM devices WHERE tenant_id=? AND id=? FOR UPDATE
            """,(r,n)->new Locked(r.getString("id"),r.getString("device_eui"),r.getString("assignment_kind"),r.getLong("revision"),
                r.getString("place_id"),r.getString("address"),r.getString("identity_slot"),r.getBoolean("is_simulated"),
                r.getObject("archived_at",OffsetDateTime.class),r.getBigDecimal("latitude"),r.getBigDecimal("longitude")),
            tenant,id).stream().findFirst().orElse(null);
    }

    private void requireDevice(AuthService.Identity actor,String tenant,String id,boolean field) {
        if(field) fieldAccess.requireDevice(actor,tenant,id);
        else scopes.requireDevice(actor.user().id(),tenant,id);
    }

    private void requirePlace(AuthService.Identity actor,String tenant,String placeId,boolean field) {
        if(field) fieldAccess.requirePlace(actor,tenant,placeId);
        else scopes.requirePlace(actor.user().id(),tenant,placeId);
    }
}
