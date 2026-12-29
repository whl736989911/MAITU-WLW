package com.fireplatform.device;

import com.fireplatform.deviceservice.DeviceServiceInputs;
import com.fireplatform.deviceservice.DeviceServiceModels;
import com.fireplatform.deviceservice.HikvisionDeviceRegistrationWorkflow;
import com.fireplatform.deviceservice.HikvisionRegistrationConfigService;
import com.fireplatform.identity.RequestSecurity;
import com.fireplatform.shared.RequestContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.Map;
import org.springframework.web.bind.annotation.*;

/**
 * Field/H5 Hikvision registration and management defaults. Field requests never use X-Tenant-Id:
 * the real unit and installation point come from records and independent FieldAccess grants.
 */
@RestController
public class HikvisionDeviceRegistrationController {
    private final RequestSecurity security;
    private final HikvisionDeviceRegistrationWorkflow workflow;
    private final HikvisionRegistrationConfigService configs;

    public HikvisionDeviceRegistrationController(RequestSecurity security,
                                                 HikvisionDeviceRegistrationWorkflow workflow,
                                                 HikvisionRegistrationConfigService configs) {
        this.security = security; this.workflow = workflow; this.configs = configs;
    }

    // ---------------- field / H5 ----------------

    @GetMapping("/api/field/devices/registration-options")
    public HikvisionDeviceRegistrationWorkflow.Options fieldOptions(
            @RequestParam(name = "device_id", required = false) String deviceId, HttpServletRequest request) {
        var actor = security.require(request, "device:read", "field");
        return workflow.fieldOptions(actor, deviceId);
    }

    @PostMapping("/api/field/devices/registrations")
    public DeviceServiceModels.RegistrationDetail fieldSubmit(
            @RequestHeader(value = "Idempotency-Key", required = false) String key,
            @Valid @RequestBody DeviceServiceInputs.CreateRegistration body, HttpServletRequest request) {
        var actor = security.require(request, "device:write", "field");
        return workflow.submitField(actor, key, body, RequestContext.requestId(request));
    }

    @GetMapping("/api/field/devices/registrations/{id}")
    public DeviceServiceModels.RegistrationDetail fieldDetail(@PathVariable String id, HttpServletRequest request) {
        var actor = security.require(request, "device:read", "field");
        return workflow.detailField(actor, id);
    }

    @PostMapping("/api/field/devices/registrations/{id}/resume")
    public DeviceServiceModels.RegistrationDetail fieldResume(
            @PathVariable String id,
            @RequestHeader(value = "Idempotency-Key", required = false) String key, HttpServletRequest request) {
        var actor = security.require(request, "device:write", "field");
        return workflow.resumeField(actor, id, key, RequestContext.requestId(request));
    }

    @PostMapping("/api/field/devices/registrations/{id}/reconcile")
    public DeviceServiceModels.RegistrationDetail fieldReconcile(
            @PathVariable String id,
            @RequestHeader(value = "Idempotency-Key", required = false) String key, HttpServletRequest request) {
        var actor = security.require(request, "device:write", "field");
        return workflow.reconcileField(actor, id, key, RequestContext.requestId(request));
    }

    @PostMapping("/api/field/devices/registrations/{id}/commission")
    public DeviceServiceModels.RegistrationDetail fieldCommission(
            @PathVariable String id,
            @RequestHeader(value = "Idempotency-Key", required = false) String key,
            @Valid @RequestBody DeviceServiceInputs.CommissionRegistration body, HttpServletRequest request) {
        var actor = security.require(request, "device:write", "field");
        return workflow.commissionField(actor, id, key, body, RequestContext.requestId(request));
    }

    // ---------------- management config/list/models ----------------

    @GetMapping("/api/management/hikvision/registration-config")
    public HikvisionRegistrationConfigService.ConfigView config(HttpServletRequest request) {
        security.require(request, "integrations:read", "management");
        return configs.config();
    }

    @PutMapping("/api/management/hikvision/registration-config")
    public HikvisionRegistrationConfigService.ConfigView updateConfig(
            @RequestHeader(value = "Idempotency-Key", required = false) String key,
            @Valid @RequestBody HikvisionRegistrationConfigService.UpdateConfigInput body, HttpServletRequest request) {
        var actor = security.require(request, "integrations:write", "management");
        return configs.updateConfig(actor, key, body, RequestContext.requestId(request));
    }

    @GetMapping("/api/management/hikvision/registration-models")
    public HikvisionRegistrationConfigService.ModelList models(HttpServletRequest request) {
        security.require(request, "integrations:read", "management");
        return configs.models();
    }

    @PostMapping("/api/management/hikvision/registration-models")
    public HikvisionRegistrationConfigService.Model createModel(
            @RequestHeader(value = "Idempotency-Key", required = false) String key,
            @Valid @RequestBody HikvisionRegistrationConfigService.ModelInput body, HttpServletRequest request) {
        var actor = security.require(request, "integrations:write", "management");
        return configs.createModel(actor, key, body, RequestContext.requestId(request));
    }

    @PutMapping("/api/management/hikvision/registration-models/{id}")
    public HikvisionRegistrationConfigService.Model updateModel(
            @PathVariable String id,
            @RequestHeader(value = "Idempotency-Key", required = false) String key,
            @Valid @RequestBody HikvisionRegistrationConfigService.UpdateModelInput body, HttpServletRequest request) {
        var actor = security.require(request, "integrations:write", "management");
        return configs.updateModel(actor, id, key, body, RequestContext.requestId(request));
    }

    @DeleteMapping("/api/management/hikvision/registration-models/{id}")
    public DeviceServiceModels.IdResult deleteModel(
            @PathVariable String id,
            @RequestHeader(value = "Idempotency-Key", required = false) String key,
            @Valid @RequestBody HikvisionRegistrationConfigService.DeleteInput body, HttpServletRequest request) {
        var actor = security.require(request, "integrations:write", "management");
        return configs.deleteModel(actor, id, key, body, RequestContext.requestId(request));
    }

    // ---------------- management registration equivalents ----------------

    @GetMapping("/api/management/hikvision/registration-options")
    public HikvisionDeviceRegistrationWorkflow.Options managementOptions(
            @RequestParam(name = "device_id", required = false) String deviceId, HttpServletRequest request) {
        var actor = security.require(request, "integrations:read", "management");
        return workflow.managementOptions(actor, security.optionalTenant(request), deviceId);
    }

    @PostMapping("/api/management/hikvision/registrations")
    public DeviceServiceModels.RegistrationDetail managementSubmit(
            @RequestHeader(value = "Idempotency-Key", required = false) String key,
            @Valid @RequestBody DeviceServiceInputs.CreateRegistration body, HttpServletRequest request) {
        var actor = security.require(request, "device:write", "management");
        security.require(request, "integrations:write", "management");
        String tenant = security.tenant(request);
        return workflow.submitManagement(actor, tenant, key, body, RequestContext.requestId(request));
    }

    @GetMapping("/api/management/hikvision/registrations/{id}")
    public DeviceServiceModels.RegistrationDetail managementDetail(@PathVariable String id, HttpServletRequest request) {
        var actor = security.require(request, "device:write", "management");
        return workflow.detailManagement(actor, id);
    }

    @PostMapping("/api/management/hikvision/registrations/{id}/resume")
    public DeviceServiceModels.RegistrationDetail managementResume(
            @PathVariable String id,
            @RequestHeader(value = "Idempotency-Key", required = false) String key, HttpServletRequest request) {
        var actor = security.require(request, "device:write", "management");
        security.require(request, "integrations:write", "management");
        return workflow.resumeManagement(actor, id, key, RequestContext.requestId(request));
    }

    @PostMapping("/api/management/hikvision/registrations/{id}/reconcile")
    public DeviceServiceModels.RegistrationDetail managementReconcile(
            @PathVariable String id,
            @RequestHeader(value = "Idempotency-Key", required = false) String key, HttpServletRequest request) {
        var actor = security.require(request, "device:write", "management");
        return workflow.reconcileManagement(actor, id, key, RequestContext.requestId(request));
    }

    @PostMapping("/api/management/hikvision/registrations/{id}/commission")
    public DeviceServiceModels.RegistrationDetail managementCommission(
            @PathVariable String id,
            @RequestHeader(value = "Idempotency-Key", required = false) String key,
            @Valid @RequestBody DeviceServiceInputs.CommissionRegistration body, HttpServletRequest request) {
        var actor = security.require(request, "device:write", "management");
        security.require(request, "integrations:write", "management");
        return workflow.commissionManagement(actor, id, key, body, RequestContext.requestId(request));
    }
}
