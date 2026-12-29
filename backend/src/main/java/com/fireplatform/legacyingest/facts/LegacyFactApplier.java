package com.fireplatform.legacyingest.facts;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.legacyingest.LegacyEventSink;
import com.fireplatform.legacyingest.LegacyNormalizedEvent;
import com.fireplatform.legacyingest.ingest.ReportedIccid;
import com.fireplatform.shared.DeviceIccids;
import com.fireplatform.alarm.AlarmLifecycle;
import com.fireplatform.identity.CoordinationFence;
import com.fireplatform.integration.BusinessFactPublisher;
import com.fireplatform.integration.NormalizedBusinessFact;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.OffsetDateTime;
import java.util.Base64;
import java.util.HexFormat;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
public class LegacyFactApplier implements LegacyEventSink {
    private record Device(String tenantId, String name, String address, OffsetDateTime lastMessageAt, String legacyProductId) { }
    private record Identity(String productVersionId,String legacyProductId,String productDigest) { }
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final CoordinationFence coordination;
    private final AlarmLifecycle alarms;
    private final com.fireplatform.configuration.AlarmBaseConfigurationEventConsumer configuration;
    private final BusinessFactPublisher facts;
    public LegacyFactApplier(JdbcTemplate jdbc, ObjectMapper json, CoordinationFence coordination, AlarmLifecycle alarms, com.fireplatform.configuration.AlarmBaseConfigurationEventConsumer configuration, BusinessFactPublisher facts) {
        this.jdbc = jdbc; this.json = json; this.coordination = coordination; this.alarms = alarms; this.configuration = configuration; this.facts = facts;
    }


    @Override @Transactional
    public void accept(String messageId, LegacyNormalizedEvent event) {
        apply(messageId, event);
    }

    @Override @Transactional
    public void acceptHistory(String messageId, LegacyNormalizedEvent event) {
        apply(messageId,event,true);
    }

    @Transactional
    public void apply(String messageId, LegacyNormalizedEvent event) {
        apply(messageId,event,false);
    }

    private void apply(String messageId,LegacyNormalizedEvent event,boolean history) {
        // Capture, ownership cutover and fact application use the same lock order.
        coordination.lock();
        if(event.pendingDecoder() || event.events()==null || event.events().isEmpty())return;
        var rows = jdbc.query("""
            SELECT tenant_id,name,address,last_message_at,
                   (SELECT legacy_product_id FROM product_versions WHERE id=devices.product_version_id)
            FROM devices WHERE id=? AND is_simulated=FALSE FOR UPDATE
            """, (r,n) -> new Device(r.getString(1),r.getString(2),r.getString(3),r.getObject(4,OffsetDateTime.class),r.getString(5)), event.deviceId());
        if (rows.isEmpty()) return;
        var device = rows.getFirst();
        if(!java.util.Objects.equals(device.tenantId(),event.tenantId()))return;
        if(!"hikvision_firecloud".equalsIgnoreCase(event.platform())) {
            var rejected=com.fireplatform.legacyingest.LegacyOwnershipBoundary.check(jdbc,event.deviceId(),event.observedAt(),event.events());
            if(rejected!=null)return;
        }
        var receipts=jdbc.queryForList("SELECT received_at FROM legacy_ingest_messages WHERE id=? AND device_id=? AND tenant_id=? AND applied_at IS NULL",
            OffsetDateTime.class,messageId,event.deviceId(),event.tenantId());
        if(receipts.isEmpty())return;
        OffsetDateTime received=receipts.getFirst();
        OffsetDateTime latest=null;
        boolean hikvision="hikvision_firecloud".equalsIgnoreCase(event.platform());
        boolean outputs=!history && !hikvision && facts!=null && jdbc.queryForObject("SELECT COUNT(*) FROM application_outputs WHERE tenant_id=? AND enabled=TRUE",Long.class,device.tenantId())>0;
        Identity identity=outputs?identity(event.deviceId()):null;
        String rawBase64=outputs?rawPayload(messageId):null;
        int eventIndex=0;
        for (var e : event.events()) {
            int index=eventIndex++;
            String kind = e.kind() == null ? "OTHER" : e.kind();
            String params = e.paramsJson() == null ? "{}" : e.paramsJson();
            // For a batch, the envelope may simply repeat the first item's timestamp.
            OffsetDateTime observed = e.observedAt()==null && event.events().size()==1 ? event.observedAt() : e.observedAt();
            boolean recovery = kind.equals("RECOVERY");
            String storedKind = recovery ? "ALARM" : kind;
            String businessCode = businessCode(e.method(), params, storedKind);
            boolean trusted=observed!=null && !observed.isAfter(received);
            boolean activeReport=hikvision ? switch(kind) {
                case "PARAM" -> "HIKVISION_MONITOR".equals(e.method());
                case "ALARM" -> "HIKVISION_ALARM".equals(e.method());
                case "FAULT" -> switch(businessCode) {
                    case "300003","300004","300005","300116" -> true;
                    default -> false;
                };
                default -> false;
            } : switch(kind) {
                case "PARAM","HEARTBEAT","ALARM","FAULT","RECOVERY" -> true;
                default -> false;
            };
            String storedMethod = recovery ? (trusted ? "RECOVERY" : "RECOVERY_UNVERIFIED") : e.method();
            OffsetDateTime eventTime = trusted ? observed : received;
            // Ingress resolves reliable transport duplicates. Independent receipts may share time and code.
            String businessKey = hikvision
                ? sha256(event.deviceId() + "\u0000" + eventTime.toInstant().toEpochMilli() + "\u0000" + businessCode + "\u0000" + storedKind + "\u0000" + storedMethod + "\u0000" + sourceEventId(params))
                : sha256("receipt:" + messageId + ":" + index);
            if(hikvision && Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM legacy_ingest_events WHERE tenant_id=? AND device_id=? AND business_key=?)",
                    Boolean.class,device.tenantId(),event.deviceId(),businessKey)))continue;
            if(!history && trusted && activeReport && (latest==null || observed.isAfter(latest)))latest=observed;
            String eventId = UUID.randomUUID().toString();
            var occurrence=com.fireplatform.shared.OccurrenceLocations.resolve(jdbc,device.tenantId(),event.deviceId(),trusted?observed:null,OffsetDateTime.now());
            jdbc.update("INSERT INTO legacy_ingest_events(id,tenant_id,message_id,device_id,kind,method,params_json,observed_at,created_at,business_key,business_code,location_kind,assignment_id,point_id,place_id,location_address,history_only) VALUES (?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,?,?,?,?,?,?,?,?)", eventId, device.tenantId(), messageId, event.deviceId(), storedKind, storedMethod, params, observed, businessKey, businessCode, occurrence.kind(), occurrence.assignmentId(), occurrence.pointId(), occurrence.placeId(), "POINT".equals(occurrence.kind())?occurrence.address():null, history || !trusted || "HIKVISION_HISTORY_MONITOR".equals(e.method()));
            if(!history && trusted && "HEARTBEAT".equals(kind) && event.events().size()==1)
                dailyHeartbeat(event.tenantId(),event.deviceId(),eventId,observed);
            // Keep evidence, but untrusted chronology cannot clear fires or publish recovery facts.
            if (history && !hikvision && kind.equals("ALARM") && fireSemantic(e.method(),params))
                alarms.fire(device.tenantId(),event.deviceId(),device.name(),device.address(),observed,received,true);
            if (history || recovery && !trusted) continue;
            String factAlarm=null;
            if (!recovery && storedKind.equals("FAULT")) configuration.onLegacyFaultEvidence(device.tenantId(), eventId, event.deviceId(), businessCode, eventTime);
            if (recovery) {
                var active = jdbc.query("SELECT id FROM alarms WHERE tenant_id=? AND device_id=? AND history_only=FALSE AND is_simulated=FALSE AND physical_state='FIRE' AND (source_time_known=FALSE OR COALESCE(last_event_at,occurred_at)<=?) ORDER BY COALESCE(last_event_at,occurred_at),id FOR UPDATE", (r,n)->r.getString(1), device.tenantId(), event.deviceId(), observed);
                for (String alarmId : active) alarms.recoverAlarm(device.tenantId(),event.deviceId(),alarmId,observed);
                jdbc.update("UPDATE devices SET physical_state=? WHERE id=?",alarms.hasActiveFire(device.tenantId(),event.deviceId())?"FIRE":"NORMAL",event.deviceId());
            } else if (kind.equals("ALARM") && fireSemantic(e.method(),params)) {
                jdbc.update("UPDATE devices SET physical_state='FIRE' WHERE id=?",event.deviceId());
                factAlarm=alarms.fire(device.tenantId(),event.deviceId(),device.name(),device.address(),observed,received);
            }
            if(outputs) publishFact(messageId,index,event,e,kind,observed,received,factAlarm,identity,rawBase64,params,recovery);
        }
        if(latest!=null && (device.lastMessageAt()==null || latest.isAfter(device.lastMessageAt()))) {
            boolean coherent=true;
            for(var item:event.events()) {
                var at=item.observedAt()==null && event.events().size()==1?event.observedAt():item.observedAt();
                if(at==null || !at.isEqual(latest)){coherent=false;break;}
            }
            var battery=coherent?event.battery():null;
            if(battery!=null && (battery.signum()<0 || battery.compareTo(java.math.BigDecimal.valueOf(100))>0))battery=null;
            jdbc.update("UPDATE devices SET integration_state='CONNECTED',last_message_at=?,battery_percent=COALESCE(?,battery_percent) WHERE id=?",latest,battery,event.deviceId());
            if(coherent && !hikvision && device.legacyProductId()!=null) {
                String card=ReportedIccid.extract(event,device.legacyProductId());
                if(card!=null)DeviceIccids.report(jdbc,event.tenantId(),event.deviceId(),card,latest,messageId);
            }
        }
        jdbc.update("UPDATE legacy_ingest_messages SET applied_at=? WHERE id=?",OffsetDateTime.now(java.time.ZoneOffset.UTC),messageId);
    }

    private void dailyHeartbeat(String tenant,String device,String id,OffsetDateTime at) {
        var day=at.atZoneSameInstant(java.time.ZoneId.of("Asia/Shanghai")).toLocalDate();
        var previous=jdbc.queryForList("SELECT observed_at FROM legacy_ingest_events WHERE tenant_id=? AND device_id=? AND heartbeat_day=? AND superseded_heartbeat=FALSE",
            OffsetDateTime.class,tenant,device,day);
        boolean older=!previous.isEmpty() && !at.isAfter(previous.getFirst());
        if(!older && !previous.isEmpty())jdbc.update("UPDATE legacy_ingest_events SET superseded_heartbeat=TRUE WHERE tenant_id=? AND device_id=? AND heartbeat_day=? AND superseded_heartbeat=FALSE",tenant,device,day);
        jdbc.update("UPDATE legacy_ingest_events SET heartbeat_day=?,superseded_heartbeat=? WHERE id=?",day,older,id);
    }
    private Identity identity(String deviceId) {
        var rows=jdbc.query("SELECT d.product_version_id,pv.legacy_product_id FROM devices d LEFT JOIN product_versions pv ON pv.id=d.product_version_id WHERE d.id=?",(r,n)->new String[]{r.getString(1),r.getString(2)},deviceId);
        if(rows.isEmpty())return null;
        String productVersionId=rows.getFirst()[0],legacyProductId=rows.getFirst()[1],digest=null;
        if(legacyProductId!=null) {
            var values=jdbc.queryForList("SELECT source_sha256 FROM legacy_product_decoders WHERE legacy_product_id=? ORDER BY revision DESC LIMIT 1",String.class,legacyProductId);
            if(!values.isEmpty())digest=values.getFirst();
        }
        return new Identity(productVersionId,legacyProductId,digest);
    }
    private String rawPayload(String messageId) {
        var rows=jdbc.queryForList("SELECT payload_raw FROM legacy_ingest_messages WHERE id=?",String.class,messageId);
        if(rows.isEmpty()||rows.getFirst()==null)return null;
        byte[] bytes=rows.getFirst().getBytes(StandardCharsets.UTF_8);
        return bytes.length==0||bytes.length>1_048_576?null:Base64.getEncoder().encodeToString(bytes);
    }
    private void publishFact(String messageId,int index,LegacyNormalizedEvent event,LegacyNormalizedEvent.LegacyEvent item,String kind,OffsetDateTime observed,OffsetDateTime received,String alarmId,Identity identity,String rawBase64,String params,boolean recovery) {
        if(facts==null)return;
        String factType=recovery?"RECOVERY":kind.equals("ALARM")&&fireSemantic(item.method(),params)?"FIRE":kind;
        String legacyProductId=identity==null?null:identity.legacyProductId();
        facts.publish(new NormalizedBusinessFact("LEGACY:"+messageId+":"+index,event.tenantId(),event.deviceId(),
            identity==null?null:identity.productVersionId(),legacyProductId,event.platform(),
            legacyProductId==null?null:NormalizedBusinessFact.LEGACY_PRODUCT,legacyProductId,event.platform(),
            identity==null?null:identity.productDigest(),messageId,factType,observed,received,alarmId,
            params,rawBase64,"application/json",true,true));
    }
    private String businessCode(String method, String params, String kind) {
        try {
            JsonNode node = json.readTree(params);
            for (String key : new String[]{"deviceStateCode", "code", "eventCode"}) {
                JsonNode value = node.get(key);
                if (value != null && !value.isNull() && !value.asText().isBlank()) return value.asText().trim();
            }
        } catch (Exception ignored) { }
        if (method != null && !method.isBlank()) return method;
        return kind;
    }
    private String sourceEventId(String params) {
        try {
            JsonNode value=json.readTree(params).get("source_event_id");
            return value==null||value.isNull()||value.asText().isBlank()?"":value.asText().trim();
        } catch(Exception ignored) { return ""; }
    }

    private static String sha256(String value) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))); }
        catch (Exception e) { throw new IllegalStateException(e); }
    }

    private boolean fireSemantic(String method, String params) {
        try {
            JsonNode node = json.readTree(params);
            if ("FIRE".equals(node.path("eventType").asText())) return true;
            JsonNode code = node.get("deviceStateCode");
            if(code!=null)return "1001001".equals(code.asText().trim());
            return "thing.event.fire".equalsIgnoreCase(method);
        } catch (Exception ignored) { return false; }
    }
}
