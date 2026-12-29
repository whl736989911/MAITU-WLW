package com.fireplatform.shared;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.Objects;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

/** Called inside the owning write transaction, after locking the asset. Point rows serialize occupancy changes. */
public final class InstallationHistory {
    private InstallationHistory() {}
    public record Point(String id,String tenantId,String placeId,String address,boolean locked,long revision,long activeCount,OffsetDateTime retiredAt) {}
    public record Current(String kind,String pointId,String placeId,String address) {}
    public static final String POINT_SELECT="""
        SELECT p.*, (SELECT COUNT(*) FROM device_assignments a WHERE a.point_id=p.id AND a.ended_at IS NULL) AS active_count
        FROM installation_points p
        """;
    public static Point point(ResultSet rs,int n) throws SQLException {
        return new Point(rs.getString("id"),rs.getString("tenant_id"),rs.getString("place_id"),rs.getString("address"),
            rs.getBoolean("locked"),rs.getLong("revision"),rs.getLong("active_count"),rs.getObject("retired_at",OffsetDateTime.class));
    }
    public static Point point(JdbcTemplate jdbc,String tenant,String id,boolean lock) {
        if(lock && jdbc.queryForList("SELECT id FROM installation_points WHERE tenant_id=? AND id=? AND retired_at IS NULL FOR UPDATE",String.class,tenant,id).isEmpty()) throw ApiError.missing();
        return jdbc.query(POINT_SELECT+" WHERE p.tenant_id=? AND p.id=?",InstallationHistory::point,tenant,id).stream().findFirst().orElseThrow(ApiError::missing);
    }
    public static void unlocked(Point point) {
        if(point.locked()) throw ApiError.conflict("POINT_LOCKED","安装点已锁定，只允许原点等量换机");
    }
    public static void revision(Point point,Long expected) {
        if(expected==null || expected!=point.revision()) throw ApiError.conflict("REVISION_CONFLICT","安装点已变化，请重新核对");
    }
    public static void arrive(JdbcTemplate jdbc,Point point,Long expected,boolean confirmed) {
        unlocked(point);
        revision(point,expected);
        if(point.activeCount()>0 && !confirmed) throw ApiError.conflict("POINT_OCCUPIED","已有在用设备，请确认增装");
        jdbc.update("UPDATE installation_points SET revision=revision+1 WHERE id=?",point.id());
    }
    public static String create(JdbcTemplate jdbc,String tenant,String place,String address) {
        if(place==null || place.isBlank() || address==null || address.isBlank()) throw ApiError.bad("请明确所属位置和安装位置");
        String id=UUID.randomUUID().toString();
        if(jdbc.update("INSERT INTO installation_points(id,tenant_id,place_id,address) SELECT ?,tenant_id,id,? FROM places WHERE tenant_id=? AND id=? AND archived_at IS NULL",id,address,tenant,place)!=1)
            throw ApiError.bad("所属位置不可用");
        return id;
    }
    public static Current current(JdbcTemplate jdbc,String tenant,String device) {
        return jdbc.query("SELECT kind,point_id,place_id,address FROM device_assignments WHERE tenant_id=? AND device_id=? AND current_slot=1",
            (r,n)->new Current(r.getString(1),r.getString(2),r.getString(3),r.getString(4)),tenant,device).stream().findFirst().orElse(null);
    }
    public static void register(JdbcTemplate jdbc,String tenant,String device,String actor,OffsetDateTime at) {
        attach(jdbc,tenant,device,actor,at,null,null,false);
    }
    public static void attach(JdbcTemplate jdbc,String tenant,String device,String actor,OffsetDateTime at,String pointId,Long version,boolean confirmed) {
        var asset=jdbc.queryForObject("SELECT place_id,address FROM devices WHERE tenant_id=? AND id=?",(r,n)->new Current(null,null,r.getString(1),r.getString(2)),tenant,device);
        if(pointId!=null) {
            var target=point(jdbc,tenant,pointId,true);
            if(!target.placeId().equals(asset.placeId()) || !target.address().equals(asset.address())) throw ApiError.bad("安装点与位置不一致");
            arrive(jdbc,target,version,confirmed);
        } else if(asset.placeId()!=null && asset.address()!=null && !asset.address().isBlank()) {
            pointId=create(jdbc,tenant,asset.placeId(),asset.address());
        }
        String kind=pointId==null?"UNKNOWN":"POINT";
        if(pointId==null) jdbc.update("UPDATE devices SET assignment_kind='UNKNOWN' WHERE id=?",device);
        open(jdbc,tenant,device,kind,pointId,asset.placeId(),asset.address(),actor,at,"REGISTER",UUID.randomUUID().toString(),null);
    }
    public static void open(JdbcTemplate jdbc,String tenant,String device,String kind,String pointId,String place,String address,
                            String actor,OffsetDateTime at,String action,String operation,String reason) {
        jdbc.update("INSERT INTO device_assignments(id,tenant_id,device_id,kind,point_id,place_id,address,started_at,action,actor_id,operation_id,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            UUID.randomUUID().toString(),tenant,device,kind,pointId,place,address,at,action,actor,operation,reason);
    }
    public static void close(JdbcTemplate jdbc,String tenant,String device,OffsetDateTime at) {
        if(jdbc.update("UPDATE device_assignments SET ended_at=?,current_slot=NULL WHERE tenant_id=? AND device_id=? AND current_slot=1 AND (started_at IS NULL OR started_at<=?)",at,tenant,device,at)!=1)
            throw ApiError.conflict("ASSIGNMENT_CONFLICT","设备归属或时间已变化，请重新核对");
    }
    public static void leave(JdbcTemplate jdbc,String tenant,String device,OffsetDateTime at,Boolean retire) {
        var source=current(jdbc,tenant,device);
        if(source==null) return;
        if(source.pointId()!=null) {
            var point=point(jdbc,tenant,source.pointId(),true);
            unlocked(point);
            if(point.activeCount()==1 && retire==null) throw ApiError.bad("最后一台移出，请选择保留或撤销原点");
            if(Boolean.TRUE.equals(retire) && point.activeCount()!=1) throw ApiError.conflict("POINT_OCCUPIED","原点还有其他在用设备，不可撤销");
            jdbc.update("UPDATE installation_points SET revision=revision+1,retired_at=? WHERE id=?",Boolean.TRUE.equals(retire)?at:null,point.id());
        }
        close(jdbc,tenant,device,at);
    }
    public static void correct(JdbcTemplate jdbc,Point point,String address,String actor,OffsetDateTime at) {
        unlocked(point);
        if(address==null || address.isBlank()) throw ApiError.bad("安装位置不能为空");
        if(address.equals(point.address())) return;
        jdbc.update("INSERT INTO installation_point_revisions(point_id,revision,address_before,address_after,actor_id,occurred_at) VALUES (?,?,?,?,?,?)",point.id(),point.revision()+1,point.address(),address,actor,at);
        jdbc.update("UPDATE installation_points SET address=?,revision=revision+1 WHERE id=?",address,point.id());
        jdbc.update("UPDATE devices SET address=?,revision=revision+1 WHERE id IN (SELECT device_id FROM device_assignments WHERE point_id=? AND current_slot=1) AND address<>?",address,point.id(),address);
    }
    /** Existing edit/import and batch-move paths have already written the new asset values in this transaction. */
    public static void sync(JdbcTemplate jdbc,String tenant,String device,String actor,OffsetDateTime at) {
        var before=current(jdbc,tenant,device);
        var asset=jdbc.queryForObject("SELECT assignment_kind,place_id,address FROM devices WHERE tenant_id=? AND id=?",(r,n)->new Current(r.getString(1),null,r.getString(2),r.getString(3)),tenant,device);
        if("MAINTENANCE".equals(asset.kind()) || "ARCHIVE".equals(asset.kind())) throw ApiError.conflict("STOCK_DEVICE","请通过库存操作重新安装设备");
        if(before!=null && before.pointId()!=null && Objects.equals(before.placeId(),asset.placeId())) {
            var p=point(jdbc,tenant,before.pointId(),true);
            if(!p.address().equals(asset.address())) {
                if(p.activeCount()!=1) throw ApiError.conflict("SHARED_POINT","同点多机请从安装点统一更正位置");
                correct(jdbc,p,asset.address(),actor,at);
            }
            return;
        }
        if(before!=null) leave(jdbc,tenant,device,at,false);
        if(asset.placeId()==null || asset.address()==null || asset.address().isBlank()) {
            register(jdbc,tenant,device,actor,at);
            return;
        }
        String id=create(jdbc,tenant,asset.placeId(),asset.address());
        jdbc.update("UPDATE devices SET assignment_kind='POINT' WHERE id=?",device);
        open(jdbc,tenant,device,"POINT",id,asset.placeId(),asset.address(),actor,at,"MOVE",UUID.randomUUID().toString(),null);
    }
}
