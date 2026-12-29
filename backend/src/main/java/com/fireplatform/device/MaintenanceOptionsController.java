package com.fireplatform.device;

import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.FieldAccess;
import com.fireplatform.identity.RequestSecurity;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.RequestContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import org.springframework.web.bind.annotation.*;

/** Replacement reasons and ordinary maintenance contents are independent platform catalogs. */
@RestController
public class MaintenanceOptionsController {
    public record NewBody(@NotBlank String kind, @NotBlank @Size(max = 100) String name,
                          Boolean requires_note, Boolean enabled, Boolean is_default,
                          @Min(0) @Max(100000) Integer sort_order) { }
    public record ChangeBody(@NotNull @Min(0) Long expected_revision, @NotBlank @Size(max = 100) String name,
                             Boolean requires_note, Boolean enabled, Boolean is_default) { }
    public record DeleteBody(@NotNull @Min(0) Long expected_revision) { }
    public record ReorderItem(@NotBlank @Size(max = 64) String id, @NotNull @Min(0) Long expected_revision) { }
    public record ReorderBody(@NotBlank String kind, @NotEmpty @Size(max = 200) List<@Valid ReorderItem> items) { }

    private final RequestSecurity security;
    private final FieldAccess fieldAccess;
    private final MaintenanceOptions options;

    public MaintenanceOptionsController(RequestSecurity security, FieldAccess fieldAccess, MaintenanceOptions options) {
        this.security = security; this.fieldAccess = fieldAccess; this.options = options;
    }

    @GetMapping("/api/{audience:management|field}/maintenance-options")
    public List<MaintenanceOptions.Option> list(@PathVariable String audience, @RequestParam String kind,
                                                HttpServletRequest request) {
        if (audience.equals("field")) {
            var actor = security.require(request, "maintenance:read", "field");
            fieldAccess.require(actor, "maintenance:read");
            return options.catalog(kind, true);
        }
        AuthService.Identity actor = security.identity(request);
        if (!actor.audience().equals("management")) throw ApiError.forbidden("登录入口与资源受众不匹配");
        boolean settings = actor.permissions().contains("settings:read") || actor.permissions().contains("settings:write");
        boolean operational = settings || actor.permissions().contains("maintenance:read")
            || actor.permissions().contains("maintenance:write") || actor.permissions().contains("device:write");
        if (!operational) throw ApiError.forbidden("没有此操作权限");
        // Maintenance/replacement forms only receive enabled options; the settings page may inspect disabled ones.
        return options.catalog(kind, !settings);
    }

    @PostMapping("/api/management/maintenance-options")
    public MaintenanceOptions.Option create(@RequestHeader(value = "Idempotency-Key", required = false) String key,
                                            @Valid @RequestBody NewBody body, HttpServletRequest request) {
        var actor = security.require(request, "settings:write", "management");
        return options.create(actor, key, new MaintenanceOptions.NewOption(body.kind(), body.name(),
            body.requires_note(), body.enabled(), body.is_default(), body.sort_order()), RequestContext.requestId(request));
    }

    @PutMapping("/api/management/maintenance-options/{id}")
    public MaintenanceOptions.Option update(@PathVariable String id,
                                            @RequestHeader(value = "Idempotency-Key", required = false) String key,
                                            @Valid @RequestBody ChangeBody body, HttpServletRequest request) {
        var actor = security.require(request, "settings:write", "management");
        return options.update(actor, id, key, new MaintenanceOptions.ChangeOption(body.expected_revision(), body.name(),
            body.requires_note(), body.enabled(), body.is_default()), RequestContext.requestId(request));
    }

    @DeleteMapping("/api/management/maintenance-options/{id}")
    public void delete(@PathVariable String id, @Valid @RequestBody DeleteBody body, HttpServletRequest request) {
        var actor = security.require(request, "settings:write", "management");
        options.delete(actor, id, body.expected_revision(), RequestContext.requestId(request));
    }

    @PostMapping("/api/management/maintenance-options/reorder")
    public List<MaintenanceOptions.Option> reorder(
            @RequestHeader(value = "Idempotency-Key", required = false) String key,
            @Valid @RequestBody ReorderBody body, HttpServletRequest request) {
        var actor = security.require(request, "settings:write", "management");
        var entries = body.items().stream()
            .map(item -> new MaintenanceOptions.ReorderEntry(item.id(), item.expected_revision())).toList();
        return options.reorder(actor, key, body.kind(), entries, RequestContext.requestId(request));
    }
}
