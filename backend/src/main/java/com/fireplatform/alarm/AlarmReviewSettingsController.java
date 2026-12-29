package com.fireplatform.alarm;

import com.fireplatform.identity.RequestSecurity;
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
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class AlarmReviewSettingsController {
    public record SaveItem(@Size(max = 32) String code, @NotBlank @Size(max = 100) String label,
            Boolean require_remark, Boolean enabled, @Min(0) @Max(100000) Integer sort_order) { }
    public record Save(@NotNull @Min(0) Long expected_revision,
            @NotEmpty @Size(max = 200) List<@Valid SaveItem> items) { }

    private final RequestSecurity security;
    private final AlarmReviewSettingsService settings;

    public AlarmReviewSettingsController(RequestSecurity security, AlarmReviewSettingsService settings) {
        this.security = security;
        this.settings = settings;
    }

    @GetMapping("/api/{audience:management|customer}/alarm-review-reasons")
    public AlarmReviewSettingsService.ReviewCatalog reasons(@PathVariable String audience, HttpServletRequest request) {
        security.require(request, "alarm:read", audience);
        return settings.catalog();
    }

    @GetMapping("/api/management/alarm-review-settings")
    public AlarmReviewSettingsService.ReviewSettings get(HttpServletRequest request) {
        security.require(request, "alarm-base:read", "management");
        return settings.settings();
    }

    @PutMapping("/api/management/alarm-review-settings")
    public AlarmReviewSettingsService.ReviewSettings save(@RequestHeader(value = "Idempotency-Key", required = false) String key,
            @Valid @RequestBody Save body, HttpServletRequest request) {
        var identity = security.require(request, "alarm-base:write", "management");
        var items = body.items().stream()
            .map(item -> new AlarmReviewSettingsService.SaveSettingsItem(item.code(), item.label(), item.require_remark(), item.enabled(), item.sort_order()))
            .toList();
        return settings.save(identity, key, new AlarmReviewSettingsService.SaveSettings(body.expected_revision(), items), RequestContext.requestId(request));
    }
}
