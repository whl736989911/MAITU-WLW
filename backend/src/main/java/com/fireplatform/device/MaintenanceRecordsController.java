package com.fireplatform.device;

import com.fireplatform.duty.AnomalyModels;
import com.fireplatform.duty.AnomalyQueries;
import com.fireplatform.identity.RequestSecurity;
import com.fireplatform.maintenance.MaintenanceRecordAnomalies;
import com.fireplatform.shared.*;
import jakarta.servlet.http.HttpServletRequest;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/management/maintenance/records")
public class MaintenanceRecordsController {
    private static final Map<String,String> KINDS=Map.of("ADD","新增设备","REPLACE","更换设备","ARCHIVE","删除设备（归档）","FAULT","复核故障","MAINTENANCE","普通维护");
    private static final int EXPORT_LIMIT=10000;
    private static final DateTimeFormatter TIME=DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss").withZone(ZoneId.of("Asia/Shanghai"));
    private final JdbcTemplate jdbc;
    private final RequestSecurity security;
    private final ScopeFilter scopes;
    private final DeviceAccessScope access;
    private final MaintenanceRecordAnomalies links;
    private final AnomalyQueries anomalies;
    private final MaintenanceRecordReader reader;

    public MaintenanceRecordsController(JdbcTemplate jdbc,RequestSecurity security,ScopeFilter scopes,DeviceAccessScope access,
                                        MaintenanceRecordAnomalies links,AnomalyQueries anomalies,MaintenanceRecordReader reader) {
        this.jdbc=jdbc; this.security=security; this.scopes=scopes; this.access=access;
        this.links=links; this.anomalies=anomalies; this.reader=reader;
    }

    private record Query(String user,String username,String where,List<Object> args) {}

    private static OffsetDateTime time(String input) {
        if(input==null) return null;
        try { return OffsetDateTime.parse(input); }
        catch(DateTimeParseException e) { throw ApiError.bad("时间须包含时区"); }
    }

    private Query query(HttpServletRequest request) {
        var actor=security.require(request,"maintenance:read","management");
        security.require(request,"device:read","management");
        String user=actor.user().id();
        var tree=scopes.devices(user,"m",security.optionalTenant(request),security.readSelection(request));
        var visibleRecords=FieldMaintenance.visibility(access,user);
        StringBuilder where=new StringBuilder(" FROM field_maintenance_records m WHERE (").append(tree.sql()).append(')')
            .append(visibleRecords.and());
        var args=new ArrayList<>(tree.bindings());
        args.addAll(visibleRecords.bindings());
        boolean platform=actor.permissions().contains("platform-users:read"), customer=actor.permissions().contains("users:read");
        String visible="CASE WHEN m.actor_id=?"+(platform?" OR m.actor_type='PLATFORM'":"")+(customer?" OR m.actor_type='CUSTOMER'":"")+" THEN m.username END";
        String username=LiteralLike.normalizedKeyword(request.getParameter("username"));
        if(!username.isEmpty()) {
            where.append(" AND LOWER(").append(visible).append(") LIKE LOWER(?) ESCAPE '!'");
            args.add(user); args.add(LiteralLike.contains(username));
        }
        String serial=LiteralLike.normalizedKeyword(request.getParameter("serial"));
        if(!serial.isEmpty()) {
            where.append(" AND (LOWER(m.serial) LIKE LOWER(?) ESCAPE '!' OR LOWER(m.next_serial) LIKE LOWER(?) ESCAPE '!')");
            String like=LiteralLike.contains(serial); args.add(like); args.add(like);
        }
        String pointId=request.getParameter("point_id");
        if(pointId!=null) {
            if(pointId.isBlank() || pointId.length()>64) throw ApiError.bad("无效安装点");
            where.append(" AND m.point_id=?"); args.add(pointId);
        }
        String deviceId=request.getParameter("deviceId");
        if(deviceId!=null) {
            where.append(" AND (m.device_id=? OR m.next_device_id=?)");
            args.add(deviceId); args.add(deviceId);
        }
        String kind=request.getParameter("kind");
        if(kind!=null) {
            if(!KINDS.containsKey(kind)) throw ApiError.bad("无效维护类型");
            where.append(" AND m.kind=?"); args.add(kind);
        }
        var from=time(request.getParameter("from")); var to=time(request.getParameter("to"));
        if(from!=null && to!=null && !from.isBefore(to)) throw ApiError.bad("开始时间必须早于结束时间");
        if(from!=null) { where.append(" AND m.occurred_at>=?"); args.add(from); }
        if(to!=null) { where.append(" AND m.occurred_at<?"); args.add(to); }
        return new Query(user,visible,where.toString(),args);
    }

    private List<MaintenanceRecordModels.Entry> rows(Query query,int limit,long offset) {
        var args=new ArrayList<Object>(); args.add(query.user()); args.addAll(query.args()); args.add(limit); args.add(offset);
        List<MaintenanceRecordModels.Entry> entries=jdbc.query("SELECT "+MaintenanceRecordReader.ENTRY_COLUMNS+","+query.username()
            +query.where()+" ORDER BY m.occurred_at DESC,m.id LIMIT ? OFFSET ?",
            (rs,n)->{
                String username=rs.getString(4), actorName=rs.getString(5);
                return new MaintenanceRecordModels.Entry(rs.getString(1),rs.getObject(2,OffsetDateTime.class),
                    rs.getObject(3,OffsetDateTime.class),username,actorName,rs.getString(6),rs.getString(7),
                    rs.getString(8),rs.getString(9),rs.getString(10),rs.getString(11),rs.getString(12),
                    rs.getString(13),rs.getString(14),rs.getString(15),rs.getString(16),rs.getString(17),
                    rs.getString(18),rs.getString(19),rs.getString(20),rs.getString(21),List.of(),List.of(),List.of());
            },args.toArray());
        return entries;
    }

    /** Attach linked anomaly summaries without changing or closing any anomaly fact. */
    private List<MaintenanceRecordModels.Entry> withAnomalies(HttpServletRequest request, Query query,
                                                             List<MaintenanceRecordModels.Entry> entries) {
        if(entries.isEmpty()) return entries;
        entries=reader.withRelations(entries);
        var linked=links.links(entries.stream().map(MaintenanceRecordModels.Entry::id).toList());
        var ids=linked.values().stream().flatMap(List::stream).distinct().toList();
        if(ids.isEmpty()) return entries;
        var visible=anomalies.linked(query.user(),security.optionalTenant(request),security.readSelection(request),ids,false);
        Map<String,AnomalyModels.LinkedAnomaly> byId=visible.stream().collect(Collectors.toMap(AnomalyModels.AnomalyEvent::id,MaintenanceRecordAnomalies::summary,(first,ignored)->first));
        return entries.stream().map(e->new MaintenanceRecordModels.Entry(e.id(),e.occurredAt(),e.actualAt(),e.username(),
            e.actorName(),e.kind(),e.tenantName(),e.placeName(),e.serial(),e.nextSerial(),e.deviceName(),e.note(),
            e.eventId(),e.pointId(),e.locationAddress(),e.tenantId(),e.deviceId(),e.nextDeviceId(),e.operationId(),
            e.reasonId(),e.reasonName(),e.items(),e.photos(),
            linked.getOrDefault(e.id(),List.of()).stream().map(byId::get).filter(Objects::nonNull).toList())).toList();
    }

    @GetMapping
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Page<MaintenanceRecordModels.Entry> list(HttpServletRequest request,@RequestParam(defaultValue="1") int page,@RequestParam(required=false) Integer size) {
        var query=query(request);
        var p=Pagination.of(page,size,20);
        long total=jdbc.queryForObject("SELECT COUNT(*)"+query.where(),Long.class,query.args().toArray());
        return new Page<>(withAnomalies(request,query,rows(query,p.size(),p.offset())),total,page,p.size());
    }

    @GetMapping("/export")
    public ResponseEntity<byte[]> export(HttpServletRequest request) throws IOException {
        security.require(request,"exports:read","management");
        var query=query(request);
        var entries=withAnomalies(request,query,rows(query,EXPORT_LIMIT+1,0));
        if(entries.size()>EXPORT_LIMIT) throw ApiError.bad("单次最多导出 10000 条，请缩小筛选范围");
        try(var book=new XSSFWorkbook(); var out=new ByteArrayOutputStream()) {
            var sheet=book.createSheet("维护记录");
            String[] titles={"操作时间（北京时间）","操作账号","操作类型","单位","所属位置","设备编号","更换后编号","设备名称","说明","故障事件编号","安装位置","安装点编号","关联异常",
                "实际维护时间（北京时间）","操作人名称","更换原因","维护内容","照片数"};
            sheet.createFreezePane(0,1);
            var header=sheet.createRow(0);
            for(int i=0;i<titles.length;i++) { header.createCell(i).setCellValue(titles[i]); sheet.setColumnWidth(i,256*(i==8?48:26)); }
            int index=1;
            for(var e:entries) {
                var row=sheet.createRow(index++);
                String linkedAnomalies=e.anomalies().stream().map(a->a.typeLabel()+(a.recovered()?"（已恢复）":"（当前）")+":"+a.id()).collect(Collectors.joining("；"));
                String items=e.items().stream().map(MaintenanceRecordModels.Item::name).collect(Collectors.joining("、"));
                String[] values={TIME.format(e.occurredAt()),e.username(),KINDS.get(e.kind()),e.tenantName(),e.placeName(),
                    e.serial(),e.nextSerial(),e.deviceName(),e.note(),e.eventId(),e.locationAddress(),e.pointId(),linkedAnomalies,
                    e.actualAt()==null?"":TIME.format(e.actualAt()),e.actorName()==null?"":e.actorName(),
                    e.reasonName()==null?"":e.reasonName(),items,String.valueOf(e.photos().size())};
                for(int i=0;i<values.length;i++) row.createCell(i).setCellValue(values[i]);
            }
            book.write(out);
            return ResponseEntity.ok().header("Cache-Control","no-store").header("Content-Disposition","attachment; filename=maintenance.xlsx")
                .header("Content-Type","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").body(out.toByteArray());
        }
    }
}
