package com.fireplatform.identity;

import com.fasterxml.jackson.databind.annotation.JsonDeserialize;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.AuditService;
import com.fireplatform.shared.Limits;
import com.fireplatform.shared.RequestContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/management/platform-users/{id}/super-admin")
public class SuperAdminController {
    public record Change(@NotNull Boolean enabled, @NotNull @Min(0) @JsonDeserialize(using=AccessRevisionDeserializer.class) Long expectedRevision, @NotBlank String reason) {}
    public record Status(boolean enabled, boolean canManage, long revision) {}
    private final JdbcTemplate jdbc;
    private final RequestSecurity security;
    private final ManagementGuard guard;
    private final IdentityQueries users;
    private final IdentityExpiryService expiry;
    private final SecretCommandStore commands;
    private final AuditService audit;

    public SuperAdminController(JdbcTemplate jdbc, RequestSecurity security, ManagementGuard guard, IdentityQueries users,
            IdentityExpiryService expiry, SecretCommandStore commands, AuditService audit) {
        this.jdbc=jdbc; this.security=security; this.guard=guard; this.users=users;
        this.expiry=expiry; this.commands=commands; this.audit=audit;
    }

    @GetMapping
    public Status status(@PathVariable String id, HttpServletRequest request) {
        var actor=security.require(request,"platform-users:read","management");
        var target=users.target(id,"PLATFORM",null,false);
        return new Status(target.isProtected(),!actor.user().id().equals(id) && isAdmin(actor.user().id()),target.revision());
    }

    private boolean isAdmin(String id) {
        return Boolean.TRUE.equals(jdbc.queryForObject("SELECT is_protected FROM app_users WHERE id=?",Boolean.class,id));
    }

    @PutMapping
    @Transactional
    public Status change(@PathVariable String id, @Valid @RequestBody Change input,
            @RequestHeader(value="Idempotency-Key",required=false) String key, HttpServletRequest request) {
        var actor=security.require(request,"platform-users:write","management");
        guard.begin(actor,"platform-users:assign-roles",null,"management");
        String operator=actor.user().id();
        if (!isAdmin(operator)) throw ApiError.forbidden("仅超级管理员可交接");
        // The acting admin must remain an enabled, current management login after every transition.
        if (operator.equals(id)) throw ApiError.conflict("SELF_MANAGEMENT_FORBIDDEN","请由另一名有效超级管理员执行交接");
        expiry.requireCurrent(operator);
        var target=users.target(id,"PLATFORM",null,true);
        String reason=AccessInputs.reason(input.reason());
        String hash=commands.hashBusiness(key,List.of(id,input));
        var replay=commands.replay(operator,"super-admin",key,hash,null,Status.class);
        if (replay!=null) return replay;
        if (target.revision()!=input.expectedRevision() || target.isProtected()==input.enabled())
            throw ApiError.conflict("REVISION_CONFLICT","身份或账号已变化，请重新核对");
        RoleAdminService.requireNextRevision(target.revision());
        if (input.enabled()) {
            expiry.requireCurrent(id);
            if (!target.enabled() || target.mustChangePassword()) throw ApiError.conflict("ADMIN_NOT_READY","接任账号须已启用并完成首次改密");
        }
        jdbc.update("DELETE FROM access_user_roles WHERE user_id=?",id);
        jdbc.update("DELETE FROM user_permissions WHERE user_id=?",id);
        jdbc.update("DELETE FROM user_device_scopes WHERE user_id=?",id);
        jdbc.update("DELETE FROM user_tenant_grants WHERE user_id=?",id);
        if (input.enabled()) {
            jdbc.batchUpdate("INSERT INTO user_permissions(user_id,permission) VALUES (?,?)", Limits.PLATFORM_PERMISSIONS, 128,
                (s,p)->{s.setString(1,id);s.setString(2,p);});
            jdbc.update("INSERT INTO user_tenant_grants(user_id,tenant_id) SELECT ?,id FROM tenants",id);
            jdbc.update("INSERT INTO user_device_scopes(user_id,tenant_id,mode,revision) SELECT ?,id,'ALL_TENANT',1 FROM tenants",id);
        }
        jdbc.update("UPDATE app_users SET is_protected=?,revision=revision+1 WHERE id=?",input.enabled(),id);
        jdbc.update("UPDATE sessions SET revoked=TRUE WHERE user_id=? AND audience='management'",id);
        audit.recordReason(operator,null,input.enabled()?"SUPER-ADMIN-GRANT":"SUPER-ADMIN-REVOKE",id,"SUCCESS",RequestContext.requestId(request),reason);
        var result=new Status(input.enabled(),true,target.revision()+1);
        commands.save(operator,"super-admin",key,hash,null,result);
        return result;
    }
}
