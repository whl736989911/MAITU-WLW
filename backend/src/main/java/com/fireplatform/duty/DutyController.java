package com.fireplatform.duty;

import com.fireplatform.identity.RequestSecurity;
import com.fireplatform.shared.ApiError;
import jakarta.servlet.http.HttpServletRequest;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Set;
import org.springframework.web.bind.annotation.*;

@RestController
public class DutyController {
    private static final Set<String> LIST_PARAMS=Set.of("page","size","keyword","from","to","date_from","date_to","mode","device_id","type_key","current_only","point_id","scope_selected","scope_tenant_ids","scope_place_ids");
    private static final Set<String> SCOPE_PARAMS=Set.of("scope_selected","scope_tenant_ids","scope_place_ids","point_id");
    private final RequestSecurity security; private final DutyQueries queries; private final DutyTelemetryQueries telemetry; private final FaultHandlingService handling; private final DutyAnalyticsQueries analytics; private final AnomalyQueries anomalies;
    public DutyController(RequestSecurity security,DutyQueries queries,DutyTelemetryQueries telemetry,FaultHandlingService handling,DutyAnalyticsQueries analytics,AnomalyQueries anomalies){this.security=security;this.queries=queries;this.telemetry=telemetry;this.handling=handling;this.analytics=analytics;this.anomalies=anomalies;}

    @GetMapping("/api/{audience:management|customer}/duty/anomalies")
    public com.fireplatform.shared.Page<AnomalyModels.AnomalyEvent> anomalyHistory(@PathVariable String audience,
        @RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size,
        @RequestParam(required=false) String keyword,@RequestParam(required=false) String from,@RequestParam(required=false) String to,
        @RequestParam(name="date_from",required=false) String dateFrom,@RequestParam(name="date_to",required=false) String dateTo,
        @RequestParam(required=false) String mode,@RequestParam(name="device_id",required=false) String deviceId,
        @RequestParam(name="type_key",required=false) String typeKey,
        @RequestParam(name="current_only",defaultValue="false") boolean currentOnly,HttpServletRequest request) {
        var identity=security.require(request,"device:read",audience);
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!LIST_PARAMS.contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("异常查询参数无效或重复");
        var range=timeRange(from,to,dateFrom,dateTo);
        return anomalies.history(identity.user().id(),security.optionalTenant(request),security.readSelection(request).atPoint(request.getParameter("point_id")),keyword,
            range.from(),range.to(),AnomalyEngine.normalizeMode(mode),trim(deviceId),trim(typeKey),currentOnly,page,size,"customer".equals(audience));
    }

    @GetMapping("/api/{audience:management|customer}/duty/anomalies/current-devices")
    public com.fireplatform.shared.Page<AnomalyModels.CurrentAnomalyDevice> currentAnomalyDevices(@PathVariable String audience,
        @RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size,
        @RequestParam(required=false) String keyword,HttpServletRequest request) {
        var identity=security.require(request,"device:read",audience);
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!Set.of("page","size","keyword","point_id").contains(e.getKey())&&!SCOPE_PARAMS.contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("当前异常查询参数无效或重复");
        return anomalies.currentDevices(identity.user().id(),security.optionalTenant(request),security.readSelection(request).atPoint(request.getParameter("point_id")),keyword,page,size,"customer".equals(audience));
    }

    @GetMapping("/api/{audience:management|customer}/duty/anomalies/{id}")
    public AnomalyModels.AnomalyDetail anomalyDetail(@PathVariable String audience,@PathVariable String id,HttpServletRequest request) {
        var identity=security.require(request,"device:read",audience);
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!SCOPE_PARAMS.contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("异常详情查询参数无效或重复");
        return anomalies.detail(identity.user().id(),security.optionalTenant(request),security.readSelection(request).atPoint(request.getParameter("point_id")),id,"customer".equals(audience));
    }

    @GetMapping("/api/{audience:management|customer}/duty/anomalies/{id}/handling-history")
    public java.util.List<FaultHandlingService.Handling> anomalyHandlingHistory(@PathVariable String audience,@PathVariable String id,HttpServletRequest request) {
        var identity=security.require(request,"device:read",audience);
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!SCOPE_PARAMS.contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("异常处置历史查询参数无效或重复");
        return anomalies.handlingHistory(identity.user().id(),security.optionalTenant(request),security.readSelection(request).atPoint(request.getParameter("point_id")),id,"customer".equals(audience));
    }

    @GetMapping("/api/{audience:management|customer}/duty/faults")
    public com.fireplatform.shared.Page<DutyQueries.FaultEvent> faults(@PathVariable String audience,
        @RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size,
        @RequestParam(required=false) String keyword,@RequestParam(required=false) String from,@RequestParam(required=false) String to,
        @RequestParam(name="handling_state",required=false) String handlingState,HttpServletRequest request) {
        var identity=security.require(request,"device:read",audience);
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!(LIST_PARAMS.contains(e.getKey())||e.getKey().equals("handling_state")||e.getKey().equals("point_id"))||e.getValue().length!=1)) throw ApiError.bad("故障查询参数无效或重复");
        OffsetDateTime start=parse(from),end=parse(to); if(start!=null&&end!=null&&!start.isBefore(end))throw ApiError.bad("结束时间必须晚于开始时间");
        var selection=security.readSelection(request);
        return queries.faults(identity.user().id(),security.optionalTenant(request),selection.atPoint(request.getParameter("point_id")),keyword,start,end,handlingState,page,size,"customer".equals(audience));
    }
    @GetMapping("/api/{audience:management|customer}/duty/device-faults")
    public com.fireplatform.shared.Page<DutyQueries.DeviceFaultSummary> deviceFaults(@PathVariable String audience,
        @RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size,
        @RequestParam(required=false) String keyword,@RequestParam(required=false) String from,@RequestParam(required=false) String to,
        HttpServletRequest request) {
        var identity=security.require(request,"device:read",audience);
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!LIST_PARAMS.contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("设备故障查询参数无效或重复");
        OffsetDateTime start=parse(from),end=parse(to);if(start!=null&&end!=null&&!start.isBefore(end))throw ApiError.bad("结束时间必须晚于开始时间");
        return queries.deviceFaults(identity.user().id(),security.optionalTenant(request),security.readSelection(request),keyword,start,end,page,size,"customer".equals(audience));
    }
    @GetMapping("/api/{audience:management|customer}/duty/device-faults/{deviceId}/events")
    public com.fireplatform.shared.Page<DutyQueries.FaultEvent> deviceFaultEvents(@PathVariable String audience,@PathVariable String deviceId,
        @RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size,
        @RequestParam(required=false) String from,@RequestParam(required=false) String to,@RequestParam(name="handling_state",required=false) String handlingState,HttpServletRequest request) {
        var identity=security.require(request,"device:read",audience);
        var allowed=Set.of("page","size","from","to","handling_state","scope_selected","scope_tenant_ids","scope_place_ids");
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!allowed.contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("设备故障记录查询参数无效或重复");
        OffsetDateTime start=parse(from),end=parse(to);if(start!=null&&end!=null&&!start.isBefore(end))throw ApiError.bad("结束时间必须晚于开始时间");
        return queries.faultsForDevice(identity.user().id(),security.optionalTenant(request),security.readSelection(request),deviceId,null,start,end,handlingState,page,size,"customer".equals(audience));
    }
    @GetMapping("/api/{audience:management|customer}/duty/faults/{id}")
    public DutyQueries.FaultEvent fault(@PathVariable String audience,@PathVariable String id,HttpServletRequest request) {
        var identity=security.require(request,"device:read",audience);
        return queries.fault(identity.user().id(),security.optionalTenant(request),security.readSelection(request),id,"customer".equals(audience));
    }
    /** Manual anomaly closure is retired (010/066); old disposition history stays readable via GET only. */
    @PostMapping("/api/{audience:management|customer}/duty/faults/{id}/handling")
    public void retiredHandling(@PathVariable String audience,@PathVariable String id,HttpServletRequest request) {
        security.require(request,"device:read",audience);
        throw new ApiError(405,"FAULT_HANDLING_READ_ONLY","旧人工处置仅保留只读历史，不再人工关闭异常");
    }
    @GetMapping("/api/{audience:management|customer}/duty/faults/{id}/handling-history")
    public java.util.List<FaultHandlingService.Handling> handlingHistory(@PathVariable String audience,@PathVariable String id,HttpServletRequest request){
        var identity=security.require(request,"device:read",audience);
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!Set.of("scope_selected","scope_tenant_ids","scope_place_ids").contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("故障处置历史范围参数无效");
        boolean customer="customer".equals(audience);
        var event=queries.fault(identity.user().id(),security.optionalTenant(request),security.readSelection(request),id,customer);
        return handling.history(identity.user().id(),event.tenantId(),id,customer);
    }
    @GetMapping("/api/{audience:management|customer}/duty/analytics")
    public DutyAnalyticsQueries.Analytics analytics(@PathVariable String audience,@RequestParam(defaultValue="7") int days,HttpServletRequest request){
        var identity=security.require(request,"summary:read",audience);
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!Set.of("days","scope_selected","scope_tenant_ids","scope_place_ids").contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("运维分析范围参数无效");
        return analytics.read(identity.user().id(),security.optionalTenant(request),security.readSelection(request),days,"customer".equals(audience));
    }
    @GetMapping("/api/{audience:management|customer}/duty/telemetry/metrics")
    public java.util.List<DutyTelemetryQueries.Metric> metrics(@PathVariable String audience,HttpServletRequest request){
        var identity=security.require(request,"device:read",audience);
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!Set.of("scope_selected","scope_tenant_ids","scope_place_ids").contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("监测指标范围参数无效");
        return telemetry.metrics(identity.user().id(),security.optionalTenant(request),security.readSelection(request));
    }
    @GetMapping("/api/{audience:management|customer}/duty/parameters")
    public com.fireplatform.shared.Page<DutyTelemetryQueries.Sample> parameters(@PathVariable String audience,
        @RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size,@RequestParam(required=false) String metric,
        @RequestParam(required=false) String from,@RequestParam(required=false) String to,HttpServletRequest request) {
        var identity=security.require(request,"device:read",audience);
        var allowed=Set.of("page","size","metric","from","to","scope_selected","scope_tenant_ids","scope_place_ids");
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!allowed.contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("监测查询参数无效或重复");
        OffsetDateTime start=parse(from),end=parse(to);if(start!=null&&end!=null&&!start.isBefore(end))throw ApiError.bad("结束时间必须晚于开始时间");
        return telemetry.history(identity.user().id(),security.optionalTenant(request),security.readSelection(request),metric,start,end,page,size);
    }
    @GetMapping("/api/{audience:management|customer}/duty/parameters/current")
    public com.fireplatform.shared.Page<DutyTelemetryQueries.Sample> currentParameters(@PathVariable String audience,
        @RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size,@RequestParam(required=false) String metric,HttpServletRequest request) {
        var identity=security.require(request,"device:read",audience);
        var allowed=Set.of("page","size","metric","scope_selected","scope_tenant_ids","scope_place_ids");
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!allowed.contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("当前监测查询参数无效或重复");
        return telemetry.current(identity.user().id(),security.optionalTenant(request),security.readSelection(request),metric,page,size);
    }
    @GetMapping("/api/{audience:management|customer}/duty/parameters/analytics")
    public DutyTelemetryQueries.Analytics parameterAnalytics(@PathVariable String audience,@RequestParam String metric,@RequestParam(defaultValue="7") int days,HttpServletRequest request){
        var identity=security.require(request,"device:read",audience);
        if(request.getParameterMap().entrySet().stream().anyMatch(e->!Set.of("metric","days","device_id","scope_selected","scope_tenant_ids","scope_place_ids").contains(e.getKey())||e.getValue().length!=1))throw ApiError.bad("监测分析参数无效或重复");
        return telemetry.analytics(identity.user().id(),security.optionalTenant(request),security.readSelection(request),metric,days,request.getParameter("device_id"));
    }
    private record Range(OffsetDateTime from,OffsetDateTime to) { }
    private static Range timeRange(String from,String to,String dateFrom,String dateTo){
        LocalDate startDate=date(dateFrom),endDate=date(dateTo);
        if(startDate!=null||endDate!=null){
            if(notBlank(from)||notBlank(to))throw ApiError.bad("时间范围参数不能混用");
            LocalDate start=startDate,end=endDate;
            if(start!=null&&end!=null&&start.isAfter(end))throw ApiError.bad("结束日期不得早于开始日期");
            OffsetDateTime fromAt=start==null?null:start.atStartOfDay().atOffset(ZoneOffset.ofHours(8));
            OffsetDateTime toAt=end==null?null:end.plusDays(1).atStartOfDay().atOffset(ZoneOffset.ofHours(8));
            if(fromAt!=null&&toAt!=null&&!fromAt.isBefore(toAt))throw ApiError.bad("结束时间必须晚于开始时间");
            return new Range(fromAt,toAt);
        }
        OffsetDateTime start=parse(from),end=parse(to);
        if(start!=null&&end!=null&&!start.isBefore(end))throw ApiError.bad("结束时间必须晚于开始时间");
        return new Range(start,end);
    }
    private static LocalDate date(String value){
        if(!notBlank(value))return null;
        if(!value.matches("\\d{4}-\\d{2}-\\d{2}"))throw ApiError.bad("日期须为YYYY-MM-DD");
        try{return LocalDate.parse(value);}catch(java.time.format.DateTimeParseException e){throw ApiError.bad("日期须为YYYY-MM-DD");}
    }
    private static boolean notBlank(String value){return value!=null&&!value.isBlank();}
    private static String trim(String value){return value==null||value.isBlank()?null:value.trim();}
    private static OffsetDateTime parse(String value){if(value==null||value.isBlank())return null;try{return OffsetDateTime.parse(value);}catch(RuntimeException e){throw ApiError.bad("时间必须为带时区的ISO-8601时间");}}
}
