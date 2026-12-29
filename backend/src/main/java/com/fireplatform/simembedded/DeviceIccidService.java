package com.fireplatform.simembedded;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.ManagementGuard;
import com.fireplatform.shared.*;
import jakarta.validation.constraints.*;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

@Service
public class DeviceIccidService {
    private static final String OPERATION="device-iccid";
    private final JdbcTemplate jdbc;
    private final SimEmbeddedQueries queries;
    private final ManagementGuard guard;
    private final DeviceAccessScope scope;
    private final IdempotencyStore idem;
    private final DatabaseTime clock;
    private final AuditService audit;

    public DeviceIccidService(JdbcTemplate jdbc, SimEmbeddedQueries queries, ManagementGuard guard, DeviceAccessScope scope,
                              IdempotencyStore idem, DatabaseTime clock, AuditService audit) {
        this.jdbc=jdbc;this.queries=queries;this.guard=guard;this.scope=scope;this.idem=idem;this.clock=clock;this.audit=audit;
    }

    public record View(String deviceId, String tenantId, String iccid, String source, long revision, String reported,
                       OffsetDateTime observedAt, String previousDeviceId, String previousSerial, Long previousRevision, boolean blocked) { }
    public record Change(@NotBlank @Size(max=64) String deviceId, @NotNull @Min(0) Long expectedRevision,
                         @NotNull @Pattern(regexp="SUPPLEMENT|ACCEPT") String action,
                         @NotNull @Pattern(regexp="89[0-9]{17,18}") String iccid,
                         @Size(max=64) String previousDeviceId, @Min(0) Long previousRevision) { }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public View read(AuthService.Identity actor, String tenant, String device) {
        queries.device(actor.user().id(),tenant,device,false);
        return view(actor.user().id(),DeviceIccids.current(jdbc,tenant,device));
    }

    private View view(String actor, DeviceIccids.State current) {
        DeviceIccids.State previous=null;
        boolean blocked=false;
        if(current.reported()!=null && !current.reported().equals(current.iccid())) {
            var owners=DeviceIccids.others(jdbc,current.device(),current.reported());
            if(!owners.isEmpty()) {
                var owner=owners.getFirst();
                blocked=owners.size()!=1 || !owner.tenant().equals(current.tenant()) || !scope.contains(actor,owner.tenant(),owner.device());
                if(!blocked) {
                    previous=DeviceIccids.current(jdbc,owner.tenant(),owner.device());
                    blocked=previous.watermark()!=null && !current.observed().isAfter(previous.watermark());
                }
            }
        }
        return new View(current.device(),current.tenant(),current.iccid(),current.source(),current.revision(),current.reported(),
            current.observed(),previous==null?null:previous.device(),previous==null?null:previous.serial(),
            previous==null?null:previous.revision(),blocked);
    }

    @Transactional(isolation=Isolation.READ_COMMITTED)
    public View change(AuthService.Identity actor,String tenant,String key,Change input,String request) {
        guard.begin(actor,"sim-embedded:write",tenant,"management");
        guard.requireCurrent(actor,"device:read",tenant,"management");
        guard.requireCurrent(actor,"sim-embedded:read",tenant,"management");
        String user=actor.user().id();
        idem.validateKey(key);
        queries.device(user,tenant,input.deviceId(),true);
        if(input.previousDeviceId()!=null)queries.device(user,tenant,input.previousDeviceId(),true);
        String hash=idem.fingerprint(List.of(tenant,OPERATION,input));
        View replay=idem.replay(user,OPERATION,key,hash,View.class);
        if(replay!=null)return replay;
        var old=DeviceIccids.current(jdbc,tenant,input.deviceId());
        var state=view(user,old);
        if(old.revision()!=input.expectedRevision() || state.blocked() || !Objects.equals(state.previousDeviceId(),input.previousDeviceId())
            || !Objects.equals(state.previousRevision(),input.previousRevision()))throw conflict();
        var now=clock.now();
        if("SUPPLEMENT".equals(input.action())) {
            if(old.iccid()!=null || old.reported()!=null || !DeviceIccids.others(jdbc,old.device(),input.iccid()).isEmpty())throw conflict();
            DeviceIccids.save(jdbc,old,input.iccid(),"MANUAL",null,null,null,now,"SUPPLEMENT",user);
        } else {
            if(!input.iccid().equals(old.reported()) || input.iccid().equals(old.iccid()))throw conflict();
            if(old.observed().isAfter(now))now=old.observed();
            if(state.previousDeviceId()!=null) {
                var previous=DeviceIccids.current(jdbc,tenant,state.previousDeviceId());
                DeviceIccids.save(jdbc,previous,null,null,null,null,null,now,"RELEASE",user);
                audit.record(user,tenant,OPERATION,previous.device(),"SUCCESS",request);
            }
            DeviceIccids.save(jdbc,old,input.iccid(),"REPORTED",old.reported(),old.observed(),old.message(),now,"ACCEPT",user);
        }
        var result=view(user,DeviceIccids.current(jdbc,tenant,old.device()));
        audit.record(user,tenant,OPERATION,old.device(),"SUCCESS",request);
        idem.save(user,OPERATION,key,hash,result);
        return result;
    }

    private static ApiError conflict() {
        return ApiError.conflict("ICCID_CONFLICT","卡号或关联设备已变化，或存在待核实的登记。请刷新详情后核对。");
    }
}
