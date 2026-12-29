package com.fireplatform.device;

import com.fireplatform.identity.RequestSecurity;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.Page;
import com.fireplatform.shared.RequestContext;
import com.fireplatform.shared.ScopeFilter;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** Ordinary maintenance write plus field history/photo reads and management photo reads. */
@RestController
public class DeviceMaintenanceController {
    private final RequestSecurity security;
    private final DeviceMaintenanceService maintenance;

    public DeviceMaintenanceController(RequestSecurity security, DeviceMaintenanceService maintenance) {
        this.security = security; this.maintenance = maintenance;
    }

    @PostMapping("/api/{audience:management|field}/devices/{id}/maintenance")
    public MaintenanceRecordModels.Entry create(@PathVariable String audience, @PathVariable String id,
            @RequestHeader("Idempotency-Key") String key,
            @Valid @RequestBody DeviceMaintenanceService.CreateBody body, HttpServletRequest request) {
        var actor = security.require(request, "maintenance:write", audience);
        String tenant = null;
        ScopeFilter.Selection selection = ScopeFilter.Selection.all();
        if (audience.equals("management")) {
            tenant = security.tenant(request);
            selection = security.readSelection(request);
        } else if (request.getHeader("X-Tenant-Id") != null) {
            throw ApiError.forbidden("当前端禁止指定 X-Tenant-Id");
        }
        return maintenance.create(actor, audience, tenant, id, key, body, RequestContext.requestId(request), selection);
    }

    @GetMapping("/api/field/maintenance/records")
    public Page<MaintenanceRecordModels.Entry> fieldRecords(
            @RequestParam(defaultValue = "1") int page, @RequestParam(required = false) Integer size,
            HttpServletRequest request) {
        only(request, "page", "size", "mine", "tenant_id", "place_id", "device_id", "point_id", "kind", "from", "to");
        var actor = security.require(request, "maintenance:read", "field");
        rejectTenantHeader(request);
        return maintenance.fieldRecords(actor, page, size, request.getParameter("mine"),
            request.getParameter("tenant_id"), request.getParameter("place_id"), request.getParameter("device_id"),
            request.getParameter("point_id"), request.getParameter("kind"), request.getParameter("from"),
            request.getParameter("to"));
    }

    @GetMapping("/api/field/devices/{id}/maintenance")
    public Page<MaintenanceRecordModels.Entry> fieldDeviceRecords(@PathVariable String id,
            @RequestParam(defaultValue = "1") int page, @RequestParam(required = false) Integer size,
            HttpServletRequest request) {
        only(request, "page", "size");
        var actor = security.require(request, "maintenance:read", "field");
        rejectTenantHeader(request);
        return maintenance.fieldDeviceRecords(actor, id, page, size);
    }

    @GetMapping("/api/field/maintenance/records/{id}")
    public MaintenanceRecordModels.Entry fieldRecord(@PathVariable String id, HttpServletRequest request) {
        only(request);
        var actor = security.require(request, "maintenance:read", "field");
        rejectTenantHeader(request);
        return maintenance.fieldRecord(actor, id);
    }

    @GetMapping("/api/field/maintenance/records/{recordId}/photos/{photoId}")
    public ResponseEntity<byte[]> fieldPhoto(@PathVariable String recordId, @PathVariable String photoId,
                                             HttpServletRequest request) {
        only(request);
        var actor = security.require(request, "maintenance:read", "field");
        rejectTenantHeader(request);
        return photoResponse(maintenance.fieldPhoto(actor, recordId, photoId));
    }

    @GetMapping("/api/management/maintenance/records/{recordId}/photos/{photoId}")
    public ResponseEntity<byte[]> managementPhoto(@PathVariable String recordId, @PathVariable String photoId,
                                                  HttpServletRequest request) {
        only(request);
        var actor = security.require(request, "maintenance:read", "management");
        security.require(request, "device:read", "management");
        return photoResponse(maintenance.managementPhoto(actor, security.optionalTenant(request),
            security.readSelection(request), recordId, photoId));
    }

    private static ResponseEntity<byte[]> photoResponse(MaintenanceRecordModels.PhotoContent photo) {
        ContentDisposition disposition = ContentDisposition.inline()
            .filename(photo.filename(), StandardCharsets.UTF_8).build();
        return ResponseEntity.ok()
            .header(HttpHeaders.CACHE_CONTROL, "no-store")
            .header("X-Content-Type-Options", "nosniff")
            .header(HttpHeaders.CONTENT_DISPOSITION, disposition.toString())
            .contentType(MediaType.parseMediaType(photo.mimeType()))
            .contentLength(photo.content().length)
            .body(photo.content());
    }

    private static void rejectTenantHeader(HttpServletRequest request) {
        if (request.getHeader("X-Tenant-Id") != null) throw ApiError.forbidden("当前端禁止指定 X-Tenant-Id");
    }

    private static void only(HttpServletRequest request, String... allowed) {
        Set<String> names = new HashSet<>(Arrays.asList(allowed));
        if (request.getParameterMap().entrySet().stream()
            .anyMatch(entry -> !names.contains(entry.getKey()) || entry.getValue().length != 1))
            throw ApiError.bad("查询参数无效或重复");
    }
}
