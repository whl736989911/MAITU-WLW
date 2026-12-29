package com.fireplatform.alarm;

import com.fireplatform.identity.RequestSecurity;
import com.fireplatform.shared.ApiError;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/field")
public class FieldAlarmController {
    private final RequestSecurity security;
    private final FieldAlarmQueries queries;

    public FieldAlarmController(RequestSecurity security, FieldAlarmQueries queries) {
        this.security = security;
        this.queries = queries;
    }

    /** Handoff hint only: the original device's pending-review fire group count; no alarm rows, details or review. */
    @GetMapping("/devices/{id}/pending-fire-count")
    public FieldAlarmQueries.PendingFireCount pendingFireCount(@PathVariable String id, HttpServletRequest request) {
        if (!request.getParameterMap().isEmpty()) throw ApiError.bad("查询参数无效或重复");
        var actor = security.require(request, "device:write", "field");
        return queries.pendingFireCount(actor, id);
    }
}
