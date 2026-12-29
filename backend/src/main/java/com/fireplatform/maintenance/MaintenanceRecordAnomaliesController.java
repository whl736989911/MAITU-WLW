package com.fireplatform.maintenance;

import com.fireplatform.duty.AnomalyModels;
import com.fireplatform.duty.AnomalyQueries;
import com.fireplatform.identity.RequestSecurity;
import com.fireplatform.shared.ApiError;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import org.springframework.web.bind.annotation.*;

/** Adds anomaly associations to an existing maintenance record. Never clears or closes any anomaly. */
@RestController
@RequestMapping("/api/management/maintenance/records")
public class MaintenanceRecordAnomaliesController {
    public record LinkBody(@NotNull @Size(min = 1, max = 100) List<@NotBlank @Size(max = 64) String> anomaly_ids) { }
    public record LinkResult(String recordId, List<String> anomalyIds, List<AnomalyModels.LinkedAnomaly> anomalies) { }

    private final RequestSecurity security;
    private final MaintenanceRecordAnomalies links;
    private final AnomalyQueries anomalies;

    public MaintenanceRecordAnomaliesController(RequestSecurity security, MaintenanceRecordAnomalies links, AnomalyQueries anomalies) {
        this.security = security; this.links = links; this.anomalies = anomalies;
    }

    @PostMapping("/{id}/anomalies")
    public LinkResult link(@PathVariable String id, @Valid @RequestBody LinkBody body, HttpServletRequest request) {
        var identity = security.require(request, "maintenance:write", "management");
        security.require(request, "maintenance:read", "management");
        security.require(request, "device:read", "management");
        String tenant = security.tenant(request);
        var selection = security.readSelection(request);
        List<String> ids = links.link(identity, tenant, selection, id, body.anomaly_ids());
        var visible = anomalies.linked(identity.user().id(), tenant, selection, ids, false);
        var summaries = visible.stream().map(MaintenanceRecordAnomalies::summary).toList();
        if (summaries.size() != ids.size()) throw ApiError.forbidden("关联异常读取未确认");
        return new LinkResult(id, ids, summaries);
    }
}
