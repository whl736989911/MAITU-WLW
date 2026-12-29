package com.fireplatform.identity;

import com.fasterxml.jackson.databind.annotation.JsonDeserialize;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.AuditService;
import com.fireplatform.shared.Limits;
import com.fireplatform.shared.RequestContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

/** Additional terminals for internal accounts. Primary access is managed by UserAccessService. */
@RestController
@RequestMapping("/api/management/platform-users/{id}/terminals/{terminal:customer|field}")
public class TerminalAccessController {
    public record Grant(String role, List<String> tenantIds, List<String> placeIds, List<String> deviceIds, List<String> permissions, long revision) {}
    public record Change(@NotBlank String role,
        @NotNull @Size(max=100) List<@NotBlank @Size(max=64) String> tenantIds,
        @NotNull @Size(max=200) List<@NotBlank @Size(max=64) String> placeIds,
        @NotNull @Size(max=Limits.MAX_SCOPE_DEVICES) List<@NotBlank @Size(max=64) String> deviceIds,
        @NotNull @Min(0) @JsonDeserialize(using=AccessRevisionDeserializer.class) Long expectedRevision,
        @NotBlank String reason,
        @Size(max=2) List<@NotBlank @Size(max=64) String> permissions) {}
    private final RequestSecurity security;
    private final ManagementGuard guard;
    private final ManagementBounds bounds;
    private final DeviceScopes scopes;
    private final IdentityQueries users;
    private final JdbcTemplate jdbc;
    private final SecretCommandStore commands;
    private final AuditService audit;

    public TerminalAccessController(RequestSecurity security, ManagementGuard guard, ManagementBounds bounds,
            DeviceScopes scopes, IdentityQueries users, JdbcTemplate jdbc, SecretCommandStore commands, AuditService audit) {
        this.security=security; this.guard=guard; this.bounds=bounds; this.scopes=scopes;
        this.users=users; this.jdbc=jdbc; this.commands=commands; this.audit=audit;
    }

    @GetMapping
    @Transactional(readOnly=true, isolation=org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Grant get(@PathVariable String id, @PathVariable String terminal, HttpServletRequest request) {
        var actor=security.require(request,"platform-users:read","management");
        var target=users.target(id,"PLATFORM",null,false);
        bounds.check(actor,target);
        var roles=jdbc.queryForList("SELECT role_code FROM lookup_roles WHERE user_id=? AND audience=?",String.class,id,terminal);
        var units=new ArrayList<String>(); var places=new ArrayList<String>(); var devices=new ArrayList<String>();
        jdbc.query("SELECT kind,target_id FROM lookup_grants WHERE user_id=? AND audience=? ORDER BY target_id",rs->{
            switch (rs.getString(1)) {
                case "TENANT" -> units.add(rs.getString(2));
                case "PLACE" -> places.add(rs.getString(2));
                case "DEVICE" -> devices.add(rs.getString(2));
            }
        },id,terminal);
        var permissions=jdbc.queryForList("SELECT permission FROM lookup_permissions WHERE user_id=? AND audience=? ORDER BY permission",
            String.class,id,terminal);
        return new Grant(roles.isEmpty()?"NONE":roles.getFirst(),units,places,devices,permissions,target.revision());
    }

    @PutMapping
    @Transactional
    public Grant replace(@PathVariable String id, @PathVariable String terminal, @Valid @RequestBody Change change,
            @RequestHeader(value="Idempotency-Key",required=false) String key, HttpServletRequest request) {
        var actor=security.require(request,"platform-users:read","management");
        guard.begin(actor,"platform-users:assign-roles",null,"management");
        guard.requireCurrent(actor,"platform-users:assign-scope",null,"management");
        guard.requireCurrent(actor,"device:read",null,"management");
        var target=users.target(id,"PLATFORM",null,true);
        bounds.protect(actor,target);
        bounds.check(actor,target);
        String operator=actor.user().id(), reason=AccessInputs.reason(change.reason());
        boolean revoke=change.role().equals("NONE");
        if (terminal.equals("field")) {
            if (!revoke && !Set.of("FIELD_READER","FIELD_OPERATOR").contains(change.role())) throw ApiError.bad("角色不属于目标端");
        } else if (!revoke && !"CUSTOMER_READER".equals(change.role())) throw ApiError.bad("角色不属于目标端");
        if (!terminal.equals("field") && change.permissions()!=null && !change.permissions().isEmpty())
            throw ApiError.bad("仅现场端可配置位置浏览权限");
        if (revoke && !(change.tenantIds().isEmpty() && change.placeIds().isEmpty() && change.deviceIds().isEmpty()
                && (change.permissions()==null || change.permissions().isEmpty())))
            throw ApiError.bad("撤销登录时不能保留授权范围");
        List<String> permissions=terminal.equals("field") && !revoke && change.permissions()!=null ? ordered(change.permissions()) : List.of();
        if (permissions.stream().anyMatch(p -> !Set.of("installation:maintenance","installation:archive").contains(p)))
            throw ApiError.bad("现场位置浏览权限无效");
        List<String> rolePermissions=terminal.equals("field")
            ? ("FIELD_OPERATOR".equals(change.role())
                ? List.of("device:read","device:write","maintenance:read","maintenance:write") : List.of("device:read"))
            : List.of("device:read");
        if (!revoke && !actor.permissions().containsAll(rolePermissions))
            throw new ApiError(403,"PERMISSION_DELEGATION_FORBIDDEN","角色所需权限超出操作者授权范围");
        if (!revoke) {
            for (String permission : new java.util.LinkedHashSet<>(concat(rolePermissions, permissions)))
                guard.requireCurrent(actor,permission,null,"management");
        }
        String hash=commands.hashBusiness(key,List.of(id,terminal,change));
        var replay=commands.replay(operator,"terminal-access",key,hash,null,Grant.class);
        if (replay!=null) return replay;
        if (target.revision()!=change.expectedRevision()) throw ApiError.conflict("REVISION_CONFLICT","账号已更新，请重新核对");
        RoleAdminService.requireNextRevision(target.revision());
        var result=new Grant(change.role(),ordered(change.tenantIds()),ordered(change.placeIds()),ordered(change.deviceIds()),permissions,target.revision()+1);
        jdbc.update("DELETE FROM lookup_roles WHERE user_id=? AND audience=?",id,terminal);
        if (!revoke) {
            jdbc.update("INSERT INTO lookup_roles(user_id,audience,role_code) VALUES(?,?,?)",id,terminal,change.role());
            for (String permission : permissions) jdbc.update("INSERT INTO lookup_permissions(user_id,audience,permission) VALUES(?,?,?)",id,terminal,permission);
            save(operator,id,terminal,"TENANT",result.tenantIds());
            save(operator,id,terminal,"PLACE",result.placeIds());
            save(operator,id,terminal,"DEVICE",result.deviceIds());
        }
        jdbc.update("UPDATE app_users SET revision=revision+1 WHERE id=?",id);
        jdbc.update("UPDATE sessions SET revoked=TRUE WHERE user_id=? AND audience=?",id,terminal);
        audit.recordReason(operator,null,"TERMINAL-"+terminal+"-"+change.role(),id,"SUCCESS",RequestContext.requestId(request),reason);
        commands.save(operator,"terminal-access",key,hash,null,result);
        return result;
    }

    private static List<String> ordered(List<String> ids) { return ids.stream().distinct().sorted().toList(); }

    private static List<String> concat(List<String> first,List<String> second) {
        var all=new ArrayList<String>(first); all.addAll(second); return all;
    }

    private void save(String actor,String id,String terminal,String kind,List<String> ids) {
        if (ids.isEmpty()) return;
        boolean unit=kind.equals("TENANT"), place=kind.equals("PLACE");
        var filter=unit ? scopes.allPredicate(actor,"t.id") : place ? scopes.placePredicate(actor,"x.tenant_id","x.id")
            : scopes.predicate(actor,"x.tenant_id","x.id");
        String source=unit ? "tenants t" : (place ? "places" : "devices")+" x JOIN tenants t ON t.id=x.tenant_id";
        String column=unit ? "t.id" : "x.id";
        var args=new ArrayList<Object>(List.of(id,terminal,kind,actor));
        args.addAll(ids); args.addAll(filter.bindings());
        int saved=jdbc.update("INSERT INTO lookup_grants(user_id,audience,kind,tenant_id,target_id,place_id,device_id) "
            +"SELECT ?,?,?,t.id,"+column+","+(place?"x.id":"NULL")+","+(kind.equals("DEVICE")?"x.id":"NULL")
            +" FROM "+source+" JOIN user_tenant_grants g ON g.tenant_id=t.id AND g.user_id=? WHERE t.enabled=TRUE AND "
            +column+" IN ("+String.join(",",java.util.Collections.nCopies(ids.size(),"?"))+")"
            +(unit?"":" AND x.archived_at IS NULL")+(kind.equals("DEVICE")?" AND x.is_simulated=FALSE":"")+filter.and(),args.toArray());
        if (saved!=ids.size()) throw ApiError.forbidden("目标不存在、已停用或超出可授权范围");
    }
}
