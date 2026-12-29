package com.fireplatform.shared;

import java.time.OffsetDateTime;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;

/** Writes run under the intake/management coordination row, then the device lock. */
public final class DeviceIccids {
    private DeviceIccids() { }
    public record State(String tenant, String device, String iccid, String source, String reported,
                        OffsetDateTime observed, String message, OffsetDateTime watermark, long revision, boolean stored, String serial) { }
    public record Owner(String tenant, String device) { }

    public static State current(JdbcTemplate jdbc, String tenant, String device) {
        return jdbc.queryForObject("""
            SELECT c.device_id,c.iccid,c.source,c.reported,c.observed_at,c.message_id,c.watermark,c.revision,
                   p.iccid,p.revision,p.recorded_at,d.device_eui
            FROM devices d LEFT JOIN device_iccids c ON c.device_id=d.id AND c.tenant_id=d.tenant_id
            LEFT JOIN sim_embedded_profiles p ON p.device_id=d.id AND p.tenant_id=d.tenant_id
            WHERE d.tenant_id=? AND d.id=?
            """, (r,n) -> r.getString(1)==null
                ? new State(tenant,device,r.getString(9),r.getString(9)==null?null:"MANUAL",null,null,null,
                    r.getString(9)==null?null:r.getObject(11,OffsetDateTime.class),r.getLong(10),false,r.getString(12))
                : new State(tenant,device,r.getString(2),r.getString(3),r.getString(4),r.getObject(5,OffsetDateTime.class),
                    r.getString(6),r.getObject(7,OffsetDateTime.class),r.getLong(8),true,r.getString(12)),tenant,device);
    }

    public static List<Owner> others(JdbcTemplate jdbc, String device, String card) {
        return jdbc.query("""
            SELECT tenant_id,device_id FROM device_iccids WHERE iccid=? AND device_id<>?
            UNION ALL SELECT p.tenant_id,p.device_id FROM sim_embedded_profiles p WHERE p.iccid=? AND p.device_id<>?
              AND NOT EXISTS (SELECT 1 FROM device_iccids c WHERE c.device_id=p.device_id)
            LIMIT 2
            """,(r,n)->new Owner(r.getString(1),r.getString(2)),card,device,card,device);
    }

    public static void report(JdbcTemplate jdbc, String tenant, String device, String card, OffsetDateTime at, String message) {
        var old=current(jdbc,tenant,device);
        if(old.watermark()!=null && !at.isAfter(old.watermark()))return;
        if(card.equals(old.reported())) {
            jdbc.update("UPDATE device_iccids SET observed_at=?,message_id=?,watermark=? WHERE device_id=? AND tenant_id=?",at,message,at,device,tenant);
            return;
        }
        boolean register=old.iccid()==null && others(jdbc,device,card).isEmpty();
        save(jdbc,old,register?card:old.iccid(),register?"REPORTED":old.source(),card,at,message,at,"REPORT",null);
    }

    public static void save(JdbcTemplate jdbc, State old, String card, String source, String reported,
                            OffsetDateTime observed, String message, OffsetDateTime watermark, String action, String actor) {
        long revision=old.revision()+1;
        if(old.stored()) {
            int changed=jdbc.update("""
                UPDATE device_iccids SET iccid=?,source=?,reported=?,observed_at=?,message_id=?,watermark=?,revision=?
                WHERE device_id=? AND tenant_id=? AND revision=?
                """,card,source,reported,observed,message,watermark,revision,old.device(),old.tenant(),old.revision());
            if(changed!=1)throw ApiError.conflict("REVISION_CONFLICT","卡号已变化，请刷新核对");
        } else {
            jdbc.update("INSERT INTO device_iccids(device_id,tenant_id,iccid,source,reported,observed_at,message_id,watermark,revision) VALUES(?,?,?,?,?,?,?,?,?)",
                old.device(),old.tenant(),card,source,reported,observed,message,watermark,revision);
        }
        jdbc.update("""
            INSERT INTO device_iccid_changes(device_id,tenant_id,revision,action,before_iccid,after_iccid,reported,observed_at,message_id,actor_user_id)
            VALUES(?,?,?,?,?,?,?,?,?,?)
            """,old.device(),old.tenant(),revision,action,old.iccid(),card,reported,observed,message,actor);
    }
}
