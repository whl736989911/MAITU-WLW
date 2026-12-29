package com.fireplatform.identity;

import com.fireplatform.shared.Page;
import com.fireplatform.shared.RequestContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.*;

@RestController
public class AccountManagementController {
    private final RequestSecurity security; private final IdentityQueries queries; private final AccountManagementService commands;
    public AccountManagementController(RequestSecurity security,IdentityQueries queries,AccountManagementService commands) { this.security=security; this.queries=queries; this.commands=commands; }
    @GetMapping("/api/management/accounts")
    public Page<IdentityQueries.Account> accounts(@RequestParam(defaultValue="1") int page,
            @RequestParam(required=false) Integer size, @RequestParam(defaultValue="") String keyword, HttpServletRequest request) {
        var actor=security.identity(request);
        boolean internal=actor.permissions().contains("platform-users:read");
        boolean customers=actor.permissions().contains("users:read");
        if (!internal && !customers) throw com.fireplatform.shared.ApiError.forbidden("没有账号读取权限");
        return queries.accounts(actor.user().id(),internal,customers,security.readSelection(request),page,size,keyword);
    }

    @GetMapping("/api/management/users") public Page<IdentityQueries.ManagedUser> customers(@RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size,@RequestParam(defaultValue="") String keyword,HttpServletRequest request) {
        var actor=security.require(request,"users:read", "management");
        return queries.authorizedCustomers(actor.user().id(),security.optionalTenant(request),security.readSelection(request),page,size,keyword);
    }
    @PostMapping("/api/management/users") public IdentityQueries.ManagedUser createCustomer(@RequestHeader(value="Idempotency-Key",required=false) String key,@Valid @RequestBody ManagementInputs.CreateCustomer body,HttpServletRequest request) {
        var actor=security.require(request,"users:write", "management"); return commands.createCustomer(actor,security.tenant(request),key,body,RequestContext.requestId(request));
    }
    @PutMapping("/api/management/users/{id}") public IdentityQueries.ManagedUser updateCustomer(@PathVariable String id,@RequestHeader(value="Idempotency-Key",required=false) String key,@Valid @RequestBody ManagementInputs.UpdateCustomer body,HttpServletRequest request) {
        var actor=security.require(request,"users:write", "management"); return commands.updateCustomer(actor,security.tenant(request),id,key,body,RequestContext.requestId(request));
    }
    @PostMapping("/api/management/users/{id}/reset-password") public IdentityQueries.ManagedUser resetCustomer(@PathVariable String id,@RequestHeader(value="Idempotency-Key",required=false) String key,@Valid @RequestBody ManagementInputs.ResetPassword body,HttpServletRequest request) {
        var actor=security.require(request,"users:reset-password", "management"); return commands.reset(actor,"CUSTOMER",security.tenant(request),id,key,body,RequestContext.requestId(request));
    }
    @GetMapping("/api/management/platform-users") public Page<IdentityQueries.ManagedUser> platforms(@RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size,@RequestParam(defaultValue="") String keyword,HttpServletRequest request) {
        security.require(request,"platform-users:read","management"); return queries.users("PLATFORM",null,page,size,keyword);
    }
    @PostMapping("/api/management/platform-users") public IdentityQueries.ManagedUser createPlatform(@RequestHeader(value="Idempotency-Key",required=false) String key,@Valid @RequestBody ManagementInputs.CreatePlatform body,HttpServletRequest request) {
        var actor=security.require(request,"platform-users:write","management"); return commands.createPlatform(actor,key,body,RequestContext.requestId(request));
    }
    @PutMapping("/api/management/platform-users/{id}") public IdentityQueries.ManagedUser updatePlatform(@PathVariable String id,@RequestHeader(value="Idempotency-Key",required=false) String key,@Valid @RequestBody ManagementInputs.UpdatePlatform body,HttpServletRequest request) {
        var actor=security.require(request,"platform-users:write","management"); return commands.updatePlatform(actor,id,key,body,RequestContext.requestId(request));
    }
    @PostMapping("/api/management/platform-users/{id}/reset-password") public IdentityQueries.ManagedUser resetPlatform(@PathVariable String id,@RequestHeader(value="Idempotency-Key",required=false) String key,@Valid @RequestBody ManagementInputs.ResetPassword body,HttpServletRequest request) {
        var actor=security.require(request,"platform-users:reset-password","management"); return commands.reset(actor,"PLATFORM",null,id,key,body,RequestContext.requestId(request));
    }
    @DeleteMapping("/api/management/users/{id}") public AccountManagementService.DeletionResult deleteCustomer(@PathVariable String id,@RequestHeader(value="Idempotency-Key",required=false) String key,@Valid @RequestBody IdentityLifecycleInput body,HttpServletRequest request) {
        var actor=security.require(request,"users:write", "management"); return commands.deleteIfNoHistory(actor,"CUSTOMER",security.tenant(request),id,key,body,RequestContext.requestId(request));
    }
    @DeleteMapping("/api/management/platform-users/{id}") public AccountManagementService.DeletionResult deletePlatform(@PathVariable String id,@RequestHeader(value="Idempotency-Key",required=false) String key,@Valid @RequestBody IdentityLifecycleInput body,HttpServletRequest request) {
        var actor=security.require(request,"platform-users:write","management"); return commands.deleteIfNoHistory(actor,"PLATFORM",null,id,key,body,RequestContext.requestId(request));
    }
}
