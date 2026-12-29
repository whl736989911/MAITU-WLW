package com.fireplatform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.product.JsonPointerParser;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpMethod;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties={"app.roles=all","app.storage=h2-dev","fire.hikvision.enabled=false",
    "fire.legacy.ingest-token=direct-device-fixture-token",
    "spring.datasource.url=jdbc:h2:mem:legacy-direct-create;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class LegacyDirectDeviceCreationIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry registry) { IngestionIntegrationTest.environment(registry); }
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired Bootstrap bootstrap;
    @Autowired JsonPointerParser parser;
    IngestionIntegrationTest fixture;
    String profile;

    @BeforeEach void setup() throws Exception {
        fixture=new IngestionIntegrationTest();
        fixture.mvc=mvc;fixture.json=json;fixture.jdbc=jdbc;fixture.bootstrap=bootstrap;fixture.parser=parser;
        fixture.reset();
        String product="direct-product-"+UUID.randomUUID();profile="direct-profile-"+UUID.randomUUID();
        jdbc.update("INSERT INTO products(id,name,manufacturer,model,description,state) VALUES(?,?,?,?,?,'ACTIVE')",
            product,"Direct smoke protocol","Controlled fixture","Direct CAT1 smoke","Native manufacturer report fixture");
        jdbc.update("INSERT INTO product_versions(id,product_id,version_number,status,revision,schema_json,capabilities_json,parser_tested,schema_format,legacy_product_id,created_at) VALUES(?,?,1,'DRAFT',0,'{}','{}',FALSE,'LEGACY_ATTR_JS_V1',?,CURRENT_TIMESTAMP)",
            profile,product,"direct-protocol-"+UUID.randomUUID());
    }

    @Test void fieldReplacementIsAtomicAndRecordsFollowScopeAndExport() throws Exception {
        String serial="001"+UUID.randomUUID(), next="002"+UUID.randomUUID();
        var original=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),
            installed(serial,fixture.placeId)).andExpect(status().isOk()));
        var spareDevice=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),
            installed(next,fixture.placeId)).andExpect(status().isOk()));
        String id=original.path("id").asText(), spare=spareDevice.path("id").asText(), path="/api/management/devices/"+id+"/replace";
        String point=jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=? AND current_slot=1",String.class,id);
        String sparePoint=jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=? AND current_slot=1",String.class,spare);
        long sparePointRevision=jdbc.queryForObject("SELECT revision FROM installation_points WHERE id=?",Long.class,sparePoint);
        // Registered spare must first be moved into the unit's MAINTENANCE position; no implicit registration on replace.
        fixture.call(HttpMethod.POST,"/api/management/devices/"+spare+"/assignments",fixture.root,"tenant-a","stock-spare",
            Map.of("action","MAINTENANCE","expected_revision",0,"reason","入库备机","retire_source",true,
                "source_point_id",sparePoint,"source_point_revision",sparePointRevision)).andExpect(status().isOk());
        long spareRevision=jdbc.queryForObject("SELECT revision FROM devices WHERE id=?",Long.class,spare);
        // A locked point allows equal-count replacement.
        fixture.call(HttpMethod.POST,"/api/management/installation-points/"+point,fixture.root,"tenant-a","lock-point",
            Map.of("action","LOCK","expected_revision",0,"reason","固定点位")).andExpect(status().isOk());
        long pointRevision=jdbc.queryForObject("SELECT revision FROM installation_points WHERE id=?",Long.class,point);
        var managementContext=fixture.body(fixture.call(HttpMethod.GET,"/api/management/devices/"+id+"/assignment-context",fixture.root,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(managementContext.path("point_id").asText()).isEqualTo(point);
        assertThat(managementContext.path("point_revision").asLong()).isEqualTo(pointRevision);
        assertThat(managementContext.path("place_id").asText()).isEqualTo(fixture.placeId);
        assertThat(managementContext.path("active_count").asInt()).isOne();
        assertThat(managementContext.path("locked").asBoolean()).isTrue();
        // Unknown numbers are 404 so the client can enter registration; registered-but-unavailable numbers are 409.
        fixture.call(HttpMethod.GET,"/api/management/devices/"+id+"/spare?serial="+next.substring(0,12),fixture.root,"tenant-a",null,null).andExpect(status().isNotFound());
        fixture.call(HttpMethod.GET,"/api/management/devices/"+id+"/spare?serial="+serial,fixture.root,"tenant-a",null,null).andExpect(status().isConflict());
        fixture.call(HttpMethod.GET,"/api/management/devices/"+id+"/spare?serial=fixture-a",fixture.root,"tenant-a",null,null).andExpect(status().isConflict());
        var available=fixture.body(fixture.call(HttpMethod.GET,"/api/management/devices/"+id+"/spare?serial="+next,fixture.root,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(available.path("id").asText()).isEqualTo(spare);
        assertThat(available.path("revision").asLong()).isEqualTo(spareRevision);
        String key=UUID.randomUUID().toString();
        Map<String,Object> input=Map.of("expected_revision",0,"serial",next,"spare_id",spare,"spare_revision",spareRevision,
            "point_id",point,"point_revision",pointRevision,"reason_id","reason-device-fault","reason_revision",1,"note","现场更换");
        var unknown=new java.util.HashMap<>(input); unknown.put("serial","999"+UUID.randomUUID());
        fixture.call(HttpMethod.POST,path,fixture.root,"tenant-a","unknown-serial",unknown).andExpect(status().isConflict());
        var occupied=new java.util.HashMap<>(input); occupied.put("serial","fixture-a"); occupied.put("spare_id","device-a"); occupied.put("spare_revision",0);
        fixture.call(HttpMethod.POST,path,fixture.root,"tenant-a","occupied-spare",occupied).andExpect(status().isConflict());
        var stale=new java.util.HashMap<>(input); stale.put("expected_revision",2);
        fixture.call(HttpMethod.POST,path,fixture.root,"tenant-a","stale-revision",stale).andExpect(status().isConflict());
        var stalePoint=new java.util.HashMap<>(input); stalePoint.put("point_revision",pointRevision+5);
        fixture.call(HttpMethod.POST,path,fixture.root,"tenant-a","stale-point",stalePoint).andExpect(status().isConflict());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE id=? AND archived_at IS NULL",Integer.class,id)).isOne();
        var replacement=fixture.body(fixture.call(HttpMethod.POST,path,fixture.root,"tenant-a",key,input).andExpect(status().isOk()));
        assertThat(replacement.path("place_id").asText()).isEqualTo(fixture.placeId);
        assertThat(replacement.path("device_eui").asText()).isEqualTo(next);
        assertThat(replacement.path("physical_state").asText()).isEqualTo("UNKNOWN");
        assertThat(fixture.body(fixture.call(HttpMethod.POST,path,fixture.root,"tenant-a",key,input).andExpect(status().isOk()))).isEqualTo(replacement);
        assertThat(jdbc.queryForObject("SELECT assignment_kind FROM devices WHERE id=?",String.class,id)).isEqualTo("ARCHIVE");
        assertThat(jdbc.queryForObject("SELECT archived_at IS NULL AND identity_slot='ACTIVE' FROM devices WHERE id=?",Boolean.class,id)).isTrue();
        assertThat(jdbc.queryForObject("""
            SELECT COUNT(*)=1 FROM device_assignments archived
            JOIN device_assignments installed ON installed.operation_id=archived.operation_id AND installed.started_at=archived.started_at
            JOIN device_assignments former ON former.device_id=archived.device_id AND former.ended_at=installed.started_at
                AND former.kind='POINT' AND former.point_id=installed.point_id
            WHERE archived.device_id=? AND installed.device_id=? AND archived.kind='ARCHIVE' AND archived.point_id IS NULL
                AND installed.kind='POINT' AND archived.action='REPLACE_OUT' AND installed.action='REPLACE_IN'
            """,Boolean.class,id,spare)).isTrue();
        var record=jdbc.queryForMap("SELECT operation_id,reason_id,reason_name,note,point_id FROM field_maintenance_records WHERE kind='REPLACE' AND device_id=?",id);
        assertThat(record.get("reason_id")).isEqualTo("reason-device-fault");
        assertThat(record.get("reason_name")).isEqualTo("设备故障");
        assertThat(record.get("note")).isEqualTo("现场更换");
        assertThat(record.get("point_id")).isEqualTo(point);
        assertThat(record.get("operation_id")).isEqualTo(jdbc.queryForObject("SELECT operation_id FROM device_assignments WHERE device_id=? AND action='REPLACE_OUT'",String.class,id));
        // Same key/content replay stays available after the old device is archived and still receives reports.
        assertThat(fixture.body(fixture.call(HttpMethod.POST,path,fixture.root,"tenant-a",key,input).andExpect(status().isOk()))).isEqualTo(replacement);
        String current=replacement.path("id").asText(), event=UUID.randomUUID().toString();
        jdbc.update("INSERT INTO legacy_ingest_events(id,tenant_id,device_id,kind,method,params_json,created_at) VALUES(?,'tenant-a',?,'FAULT','thing.event.fault','{}',CURRENT_TIMESTAMP)",event,current);
        fixture.call(HttpMethod.POST,"/api/management/duty/faults/"+event+"/handling",fixture.root,"tenant-a","review-once",
            Map.of("expected_revision",0,"handled",true,"note","已核验")).andExpect(status().isMethodNotAllowed());
        fixture.call(HttpMethod.POST,"/api/management/installation-points/"+point,fixture.root,"tenant-a","unlock-point",
            Map.of("action","UNLOCK","expected_revision",pointRevision+1,"reason","换机完成")).andExpect(status().isOk());
        fixture.call(HttpMethod.POST,"/api/management/devices/"+current+"/archive",fixture.root,"tenant-a","archive-new",
            Map.of("expected_revision",replacement.path("revision").asLong(),"reason","退役")).andExpect(status().isOk());
        String records="/api/management/maintenance/records", filter="?scope_selected=true&scope_place_ids="+fixture.placeId+"&username=admin";
        var data=fixture.body(fixture.call(HttpMethod.GET,records+filter,fixture.root,null,null,null).andExpect(status().isOk()));
        assertThat(data.path("total").asInt()).isEqualTo(4);
        assertThat(data.path("items").findValuesAsText("kind")).containsExactlyInAnyOrder("ADD","ADD","REPLACE","ARCHIVE");
        for(String exclude:java.util.List.of("?scope_selected=true","?scope_tenant_ids=tenant-b&scope_selected=true&serial="+next,filter+"&serial=absent",filter+"&to=2000-01-01T00:00:00Z","?username=not-present&serial="+next))
            assertThat(fixture.body(fixture.call(HttpMethod.GET,records+exclude,fixture.root,null,null,null).andExpect(status().isOk())).path("total").asInt()).isZero();
        var file=fixture.call(HttpMethod.GET,records+"/export"+filter+"&kind=REPLACE&serial="+next,fixture.root,null,null,null)
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsByteArray();
        try(var book=new org.apache.poi.xssf.usermodel.XSSFWorkbook(new java.io.ByteArrayInputStream(file))) {
            var sheet=book.getSheetAt(0);
            assertThat(sheet.getLastRowNum()).isOne();
            assertThat(sheet.getRow(1).getCell(5).getStringCellValue()).isEqualTo(serial);
            assertThat(sheet.getRow(1).getCell(6).getStringCellValue()).isEqualTo(next);
        }
    }

    @Test void stockAndPointChangesAreAtomicAndNeverMergeOnText() throws Exception {
        String serial="A"+UUID.randomUUID(), spare="B"+UUID.randomUUID();
        String base="/api/management/devices/", points="/api/management/installation-points/";
        var first=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a","first",installed(serial,fixture.placeId)).andExpect(status().isOk()));
        var second=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a","second",installed(spare,fixture.placeId)).andExpect(status().isOk()));
        String a=first.path("id").asText(), b=second.path("id").asText();
        String pa=jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=?",String.class,a);
        String pb=jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=?",String.class,b);
        assertThat(pa).isNotBlank().isNotEqualTo(pb);
        fixture.call(HttpMethod.GET,base+a+"/spare?serial="+spare,fixture.root,"tenant-a",null,null).andExpect(status().isConflict());
        fixture.call(HttpMethod.POST,base+a+"/replace",fixture.root,"tenant-a","occupied",
            Map.of("expected_revision",0,"serial",spare,"spare_id",b,"spare_revision",0,"point_id",pa,"point_revision",0,
                "reason_id","reason-device-fault","reason_revision",1)).andExpect(status().isConflict());
        var move=Map.of("action","MOVE","point_id",pa,"point_revision",0,"source_point_id",pb,"source_point_revision",0,
            "expected_revision",0,"reason","增装","retire_source",true);
        fixture.call(HttpMethod.POST,base+b+"/assignments",fixture.root,"tenant-a","missing-confirm",move).andExpect(status().isConflict());
        var noSource=new java.util.HashMap<String,Object>(move); noSource.remove("source_point_id"); noSource.remove("source_point_revision");
        fixture.call(HttpMethod.POST,base+b+"/assignments",fixture.root,"tenant-a","missing-source",noSource).andExpect(status().isBadRequest());
        var wrongSource=new java.util.HashMap<String,Object>(move); wrongSource.put("source_point_id",pa);
        fixture.call(HttpMethod.POST,base+b+"/assignments",fixture.root,"tenant-a","wrong-source",wrongSource).andExpect(status().isConflict());
        var staleSource=new java.util.HashMap<String,Object>(move); staleSource.put("source_point_revision",9);
        fixture.call(HttpMethod.POST,base+b+"/assignments",fixture.root,"tenant-a","stale-source",staleSource).andExpect(status().isConflict());
        var confirmed=new java.util.HashMap<String,Object>(move);
        confirmed.put("confirm_add",true);
        for(int i=0;i<2;i++) fixture.call(HttpMethod.POST,base+b+"/assignments",fixture.root,"tenant-a","add",confirmed).andExpect(status().isOk());
        var detail=fixture.body(fixture.call(HttpMethod.GET,points+pa,fixture.root,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(detail.at("/point/active_count").asInt()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT retired_at IS NOT NULL FROM installation_points WHERE id=?",Boolean.class,pb)).isTrue();
        var stock=Map.of("action","MAINTENANCE","expected_revision",1,"reason","检修","retire_source",false,
            "source_point_id",pa,"source_point_revision",3);
        var lockedStock=new java.util.HashMap<String,Object>(stock); lockedStock.put("source_point_revision",2);
        fixture.call(HttpMethod.POST,points+pa,fixture.root,"tenant-a","lock",Map.of("action","LOCK","expected_revision",1,"reason","固定")).andExpect(status().isOk());
        fixture.call(HttpMethod.POST,base+b+"/assignments",fixture.root,"tenant-a","locked",lockedStock).andExpect(status().isConflict());
        fixture.call(HttpMethod.POST,points+pa,fixture.root,"tenant-a","unlock",Map.of("action","UNLOCK","expected_revision",2,"reason","检修")).andExpect(status().isOk());
        fixture.call(HttpMethod.POST,base+b+"/assignments",fixture.root,"tenant-a","out",stock).andExpect(status().isOk());
        fixture.call(HttpMethod.GET,base+a+"/spare?serial="+spare.substring(0,12),fixture.root,"tenant-a",null,null).andExpect(status().isNotFound());
        var available=fixture.body(fixture.call(HttpMethod.GET,base+a+"/spare?serial="+spare,fixture.root,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(available.path("id").asText()).isEqualTo(b);
        fixture.call(HttpMethod.POST,points+pa,fixture.root,"tenant-a","relock",Map.of("action","LOCK","expected_revision",4,"reason","原点换机")).andExpect(status().isOk());
        var input=Map.of("expected_revision",0,"serial",spare,"spare_id",b,"spare_revision",2,"point_id",pa,"point_revision",5,
            "reason_id","reason-device-fault","reason_revision",1);
        for(int i=0;i<2;i++) fixture.call(HttpMethod.POST,base+a+"/replace",fixture.root,"tenant-a","swap",input).andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM device_assignments WHERE device_id=? AND point_id=? AND ended_at IS NULL",Integer.class,b,pa)).isOne();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM field_maintenance_records WHERE kind='REPLACE' AND device_id=? AND next_device_id=?",Integer.class,a,b)).isOne();
        var history=fixture.body(fixture.call(HttpMethod.GET,"/api/management/maintenance/records?point_id="+pa,fixture.root,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(history.path("items").findValuesAsText("kind")).containsExactlyInAnyOrder("ADD","REPLACE");
        assertThat(history.path("items").findValuesAsText("point_id")).containsOnly(pa);
        var oldFile=fixture.call(HttpMethod.GET,"/api/management/maintenance/records/export?point_id="+pb,fixture.root,"tenant-a",null,null)
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsByteArray();
        try(var book=new org.apache.poi.xssf.usermodel.XSSFWorkbook(new java.io.ByteArrayInputStream(oldFile))) {
            var sheet=book.getSheetAt(0);
            assertThat(sheet.getLastRowNum()).isOne();
            assertThat(sheet.getRow(1).getCell(5).getStringCellValue()).isEqualTo(spare);
            assertThat(sheet.getRow(1).getCell(11).getStringCellValue()).isEqualTo(pb);
        }
        fixture.call(HttpMethod.POST,base+a+"/assignments",fixture.root,"tenant-a","restore",Map.of("action","RESTORE","expected_revision",1,"reason","维修后可用","retire_source",false)).andExpect(status().isOk());
        var stale=new java.util.HashMap<String,Object>(stock); stale.put("expected_revision",1); stale.remove("source_point_id"); stale.remove("source_point_revision");
        fixture.call(HttpMethod.POST,base+a+"/assignments",fixture.root,"tenant-a","stale",stale).andExpect(status().isConflict());
    }
    @Test void unlinkedFaultCannotBeReviewedOrCreateMaintenanceHistory() throws Exception {
        String event=UUID.randomUUID().toString();
        jdbc.update("INSERT INTO legacy_ingest_events(id,tenant_id,kind,method,params_json,created_at) VALUES(?,'tenant-a','FAULT','thing.event.fault','{}',CURRENT_TIMESTAMP)",event);
        fixture.call(HttpMethod.POST,"/api/management/duty/faults/"+event+"/handling",fixture.root,"tenant-a",UUID.randomUUID().toString(),
            Map.of("expected_revision",0,"handled",true,"note","现场复核")).andExpect(status().isMethodNotAllowed());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM field_maintenance_records WHERE event_id=?",Integer.class,event)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM duty_fault_handling_history WHERE event_id=?",Integer.class,event)).isZero();
    }

    @Test void locallyCreatedDeviceAcceptsOriginalManufacturerAlarmWithoutUpstreamDeviceImport() throws Exception {
        String serial="direct-"+UUID.randomUUID(), key="direct-create-"+UUID.randomUUID();
        Map<String,Object> input=registration(serial,fixture.placeId);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM product_versions WHERE status='PUBLISHED'",Long.class)).isZero();
        JsonNode created=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",key,input).andExpect(status().isOk()));
        String id=created.path("id").asText();
        assertThat(created.path("physical_state").asText()).isEqualTo("UNKNOWN");
        assertThat(created.path("integration_state").asText()).isEqualTo("PENDING_INTEGRATION");
        assertThat(fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",key,input).andExpect(status().isOk())).path("id").asText()).isEqualTo(id);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE device_eui=?",Long.class,serial)).isEqualTo(1);

        OffsetDateTime observed=OffsetDateTime.now().minusSeconds(1);
        String raw=manufacturerAlarm(serial,observed);
        mvc.perform(post("/api/notify/v1/wrong-direct-token/formttl/telemetry").contentType("application/json").content(raw)).andExpect(status().isForbidden());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarms WHERE device_id=?",Long.class,id)).isZero();
        JsonNode receipt=json.readTree(mvc.perform(post("/api/notify/v1/direct-device-fixture-token/formttl/telemetry").contentType("application/json").content(raw))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        assertThat(receipt.path("state").asText()).isEqualTo("NORMALIZED");
        assertThat(jdbc.queryForObject("SELECT payload_raw FROM legacy_ingest_messages WHERE id=?",String.class,receipt.path("id").asText())).isEqualTo(raw);
        assertThat(jdbc.queryForObject("SELECT device_id FROM legacy_ingest_messages WHERE id=?",String.class,receipt.path("id").asText())).isEqualTo(id);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarms WHERE device_id=? AND tenant_id='tenant-a' AND physical_state='FIRE'",Long.class,id)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarms WHERE device_id='device-a'",Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT place_id FROM devices WHERE id=?",String.class,id)).isEqualTo(fixture.placeId);
        assertThat(jdbc.queryForObject("SELECT integration_state FROM devices WHERE id=?",String.class,id)).isEqualTo("CONNECTED");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM hikvision_discovered_devices WHERE serial=?",Long.class,serial)).isZero();
    }

    @Test void foreignPlaceAndUnregisteredReportsCannotCreateOrClaimAssets() throws Exception {
        String serial="unregistered-"+UUID.randomUUID();
        String foreignPlace=fixture.body(fixture.call(HttpMethod.POST,"/api/management/places",fixture.root,"tenant-b",UUID.randomUUID().toString(),
            Map.of("name","Foreign fixture place")).andExpect(status().isOk())).path("id").asText();
        fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),registration(serial,foreignPlace)).andExpect(status().isBadRequest());
        JsonNode receipt=json.readTree(mvc.perform(post("/api/notify/v1/direct-device-fixture-token/formttl/telemetry").contentType("application/json").content(manufacturerAlarm(serial,OffsetDateTime.now())))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        assertThat(receipt.path("failure_code").asText()).isEqualTo("UNKNOWN_DEVICE");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE device_eui=?",Long.class,serial)).isZero();
        assertThat(jdbc.queryForObject("SELECT device_id FROM legacy_ingest_messages WHERE id=?",String.class,receipt.path("id").asText())).isNull();
        assertThat(jdbc.queryForObject("SELECT tenant_id FROM legacy_ingest_messages WHERE id=?",String.class,receipt.path("id").asText())).isNull();
    }

    @Test void aepAssociationChecksRecentImeiEvidenceAndOnlyRoutesFreshAepReports() throws Exception {
        jdbc.update("UPDATE product_versions SET legacy_product_id='500' WHERE id=?",profile);
        String imei="860000000000019", upstream=UUID.randomUUID().toString().replace("-","");
        String id=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),registration(imei,fixture.placeId))
            .andExpect(status().isOk())).path("id").asText();
        String path="/api/management/vendor-devices/"+id+"/aep-onboarding", key=UUID.randomUUID().toString();
        var input=Map.of("upstream_device_id",upstream,"expected_revision",0);
        OffsetDateTime evidenceAt=OffsetDateTime.now().minusSeconds(3);
        assertThat(aepReport(upstream,"860000000000027",evidenceAt).path("failure_code").asText()).isEqualTo("UNKNOWN_DEVICE");
        fixture.call(HttpMethod.POST,path,fixture.root,"tenant-a",key,input).andExpect(status().isBadRequest());

        var evidence=aepReport(upstream,imei,evidenceAt.plusSeconds(1));
        assertThat(evidence.path("failure_code").asText()).isEqualTo("UNKNOWN_DEVICE");
        fixture.call(HttpMethod.POST,path,fixture.root,"tenant-b",key,input).andExpect(status().isNotFound());
        fixture.call(HttpMethod.POST,path,fixture.root,"tenant-a",key,Map.of("upstream_device_id",upstream,"expected_revision",1))
            .andExpect(status().isConflict());
        var bound=fixture.body(fixture.call(HttpMethod.POST,path,fixture.root,"tenant-a",key,input).andExpect(status().isOk()));
        assertThat(bound.path("revision").asInt()).isEqualTo(1);
        assertThat(bound.path("upstream_ids").get(0).asText()).isEqualTo(upstream);
        assertThat(fixture.body(fixture.call(HttpMethod.POST,path,fixture.root,"tenant-a",key,input)
            .andExpect(status().isOk()))).isEqualTo(bound);
        assertThat(fixture.body(fixture.call(HttpMethod.GET,path,fixture.root,"tenant-a",null,null)
            .andExpect(status().isOk()))).isEqualTo(bound);
        assertThat(jdbc.queryForObject("SELECT device_id FROM legacy_ingest_messages WHERE id=?",String.class,evidence.path("id").asText())).isNull();
        assertThat(jdbc.queryForObject("SELECT last_message_at FROM devices WHERE id=?",OffsetDateTime.class,id)).isNull();

        assertThat(nativeReport(manufacturerAlarm(upstream,OffsetDateTime.now())).path("failure_code").asText()).isEqualTo("UNKNOWN_DEVICE");
        assertThat(aepReport(upstream,imei,evidenceAt.minusSeconds(1)).path("failure_code").asText()).isEqualTo("PRE_AEP_BINDING");
        assertThat(aepReport(upstream,imei,null).path("failure_code").asText()).isEqualTo("AEP_BINDING_TIME_UNKNOWN");
        var after=OffsetDateTime.now();
        assertThat(aepReport(upstream,"860000000000027",after).path("failure_code").asText()).isEqualTo("AEP_IMEI_MISMATCH");
        var matched=aepReport(upstream,imei,after);
        assertThat(matched.path("state").asText()).isEqualTo("PENDING_DECODER");
        assertThat(jdbc.queryForObject("SELECT device_id FROM legacy_ingest_messages WHERE id=?",String.class,matched.path("id").asText())).isEqualTo(id);
        assertThat(jdbc.queryForObject("SELECT last_message_at FROM devices WHERE id=?",OffsetDateTime.class,id)).isNull();
        assertThat(jdbc.queryForObject("SELECT applied_at FROM legacy_ingest_messages WHERE id=?",OffsetDateTime.class,matched.path("id").asText())).isNull();
        var detail=fixture.body(fixture.call(HttpMethod.GET,"/api/management/devices/"+id,fixture.root,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(detail.at("/device/connectivity").asText()).isEqualTo("UNACTIVATED");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarms WHERE device_id=?",Long.class,id)).isZero();
        assertThat(jdbc.queryForObject("SELECT physical_state FROM devices WHERE id=?",String.class,id)).isEqualTo("UNKNOWN");
    }

    private JsonNode aepReport(String upstream,String imei,OffsetDateTime at) throws Exception {
        var body=json.createObjectNode().put("deviceId",upstream).put("messageType","dataReport");
        if(at!=null)body.put("timestamp",at.toInstant().toEpochMilli());
        body.putObject("payload").put("battery",100).put("IMEI",imei);
        return json.readTree(mvc.perform(post("/api/notify/v1/direct-device-fixture-token/aep_turbo/telemetry")
            .contentType("application/json").content(json.writeValueAsString(body)))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
    }

    @Test void repairedDeviceCanBeRegisteredAgainWithoutRewritingHistoryOrAcceptingLateReports() throws Exception {
        String serial="repaired-"+UUID.randomUUID(), upstream="radio-"+UUID.randomUUID();
        var input=new LinkedHashMap<String,Object>(registration(serial,fixture.placeId));input.put("upstream_device_id",upstream);
        String original=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),input).andExpect(status().isOk())).path("id").asText();
        nativeReport(manufacturerAlarm(upstream,OffsetDateTime.now().minusMinutes(1)));
        String originalAlarm=jdbc.queryForObject("SELECT id FROM alarms WHERE device_id=?",String.class,original);
        archive(original);

        String key=UUID.randomUUID().toString();
        String replacement=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",key,input).andExpect(status().isOk())).path("id").asText();
        assertThat(replacement).isNotEqualTo(original);
        assertThat(fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",key,input).andExpect(status().isOk())).path("id").asText()).isEqualTo(replacement);
        assertThat(jdbc.queryForObject("SELECT archived_at FROM devices WHERE id=?",OffsetDateTime.class,original)).isNotNull();
        assertThat(jdbc.queryForObject("SELECT device_id FROM alarms WHERE id=?",String.class,originalAlarm)).isEqualTo(original);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM device_aliases WHERE device_id=?",Long.class,replacement)).isEqualTo(2);
        OffsetDateTime boundary=jdbc.queryForObject("SELECT ownership_from FROM devices WHERE id=?",OffsetDateTime.class,replacement);
        assertThat(boundary).isNotNull();

        assertThat(nativeReport(manufacturerAlarm(upstream,boundary.minusSeconds(1))).path("failure_code").asText()).isEqualTo("PRE_OWNERSHIP_HISTORY");
        var untimed=(com.fasterxml.jackson.databind.node.ObjectNode)json.readTree(manufacturerAlarm(upstream,boundary));
        untimed.remove("ts");
        assertThat(nativeReport(json.writeValueAsString(untimed)).path("failure_code").asText()).isEqualTo("OWNERSHIP_TIME_UNKNOWN");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarms WHERE device_id=?",Long.class,replacement)).isZero();
        assertThat(jdbc.queryForObject("SELECT physical_state FROM devices WHERE id=?",String.class,replacement)).isEqualTo("UNKNOWN");
        assertThat(nativeReport(manufacturerAlarm(upstream,boundary.plusSeconds(1))).path("state").asText()).isEqualTo("NORMALIZED");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarms WHERE device_id=?",Long.class,replacement)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT device_id FROM alarms WHERE id=?",String.class,originalAlarm)).isEqualTo(original);

        archive(replacement);
        String third=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),input).andExpect(status().isOk())).path("id").asText();
        assertThat(third).isNotEqualTo(original).isNotEqualTo(replacement);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE device_eui=? AND archived_at IS NULL",Long.class,serial)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarms WHERE device_id IN (?,?)",Long.class,original,replacement)).isEqualTo(2);
    }

    @Test void reRegisteredDeviceReceivesItsHistoricalVendorAliasWithoutReenteringOpaqueSourceId() throws Exception {
        String serial="repair-imei-"+UUID.randomUUID(),upstream="opaque-source-"+UUID.randomUUID();
        var originalInput=new LinkedHashMap<String,Object>(registration(serial,fixture.placeId));
        originalInput.put("upstream_device_id",upstream);
        String original=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),originalInput).andExpect(status().isOk())).path("id").asText();
        nativeReport(manufacturerAlarm(upstream,OffsetDateTime.now().minusMinutes(1)));
        String originalAlarm=jdbc.queryForObject("SELECT id FROM alarms WHERE device_id=?",String.class,original);
        archive(original);
        String otherPlace=fixture.body(fixture.call(HttpMethod.POST,"/api/management/places",fixture.root,"tenant-b",UUID.randomUUID().toString(),Map.of("name","Reinstalled location")).andExpect(status().isOk())).path("id").asText();
        String replacement=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-b",UUID.randomUUID().toString(),registration(serial,otherPlace)).andExpect(status().isOk())).path("id").asText();
        OffsetDateTime boundary=jdbc.queryForObject("SELECT ownership_from FROM devices WHERE id=?",OffsetDateTime.class,replacement);
        assertThat(nativeReport(manufacturerAlarm(upstream,boundary.minusSeconds(1))).path("failure_code").asText()).isEqualTo("PRE_OWNERSHIP_HISTORY");
        var untimed=(com.fasterxml.jackson.databind.node.ObjectNode)json.readTree(manufacturerAlarm(upstream,boundary));
        untimed.remove("ts");
        assertThat(nativeReport(json.writeValueAsString(untimed)).path("failure_code").asText()).isEqualTo("OWNERSHIP_TIME_UNKNOWN");
        var reported=OffsetDateTime.now().truncatedTo(java.time.temporal.ChronoUnit.MILLIS);
        JsonNode receipt=nativeReport(manufacturerAlarm(upstream,reported));
        assertThat(receipt.path("state").asText()).isEqualTo("NORMALIZED");
        assertThat(jdbc.queryForObject("SELECT device_id FROM legacy_ingest_messages WHERE id=?",String.class,receipt.path("id").asText())).isEqualTo(replacement);
        assertThat(jdbc.queryForObject("SELECT tenant_id FROM alarms WHERE device_id=?",String.class,replacement)).isEqualTo("tenant-b");
        assertThat(jdbc.queryForObject("SELECT last_message_at FROM devices WHERE id=?",OffsetDateTime.class,replacement).toInstant()).isEqualTo(reported.toInstant());
        assertThat(jdbc.queryForObject("SELECT integration_state FROM devices WHERE id=?",String.class,replacement)).isEqualTo("CONNECTED");
        assertThat(jdbc.queryForObject("SELECT device_id FROM alarms WHERE id=?",String.class,originalAlarm)).isEqualTo(original);
        assertThat(jdbc.queryForObject("SELECT device_id FROM device_aliases WHERE alias_value=?",String.class,upstream)).isEqualTo(original);
        var conflicting=new LinkedHashMap<String,Object>(registration("another-radio-"+UUID.randomUUID(),fixture.placeId));
        conflicting.put("upstream_device_id",upstream);
        fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),conflicting).andExpect(status().isConflict());
    }

    @Test void ambiguousHistoricalVendorAliasesCannotChooseAnOwnerOrCreateAnAlarm() throws Exception {
        String upstream="shared-history-"+UUID.randomUUID(),serialA="history-a-"+UUID.randomUUID(),serialB="history-b-"+UUID.randomUUID();
        String otherPlace=fixture.body(fixture.call(HttpMethod.POST,"/api/management/places",fixture.root,"tenant-b",UUID.randomUUID().toString(),Map.of("name","Historical location")).andExpect(status().isOk())).path("id").asText();
        for(String tenant:java.util.List.of("tenant-a","tenant-b")) {
            var input=new LinkedHashMap<String,Object>(registration(tenant.equals("tenant-a")?serialA:serialB,tenant.equals("tenant-a")?fixture.placeId:otherPlace));
            input.put("upstream_device_id",upstream);
            String original=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,tenant,UUID.randomUUID().toString(),input).andExpect(status().isOk())).path("id").asText();
            fixture.call(HttpMethod.POST,"/api/management/devices/"+original+"/archive",fixture.root,tenant,UUID.randomUUID().toString(),Map.of("expected_revision",0,"reason","Removed for repair")).andExpect(status().isOk());
        }
        String replacementA=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),registration(serialA,fixture.placeId)).andExpect(status().isOk())).path("id").asText();
        String replacementB=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),registration(serialB,fixture.placeId)).andExpect(status().isOk())).path("id").asText();
        OffsetDateTime boundary=jdbc.queryForObject("SELECT ownership_from FROM devices WHERE id=?",OffsetDateTime.class,replacementB);
        JsonNode receipt=nativeReport(manufacturerAlarm(upstream,boundary.plusSeconds(1)));
        assertThat(receipt.path("failure_code").asText()).isEqualTo("UNKNOWN_DEVICE");
        assertThat(jdbc.queryForObject("SELECT device_id FROM legacy_ingest_messages WHERE id=?",String.class,receipt.path("id").asText())).isNull();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarms WHERE device_id IN (?,?)",Long.class,replacementA,replacementB)).isZero();
    }

    @Test void activePhysicalIdentifierAndReportAliasCannotBeClaimedByAnotherRegistration() throws Exception {
        String serial="active-"+UUID.randomUUID(), upstream="active-radio-"+UUID.randomUUID();
        var input=new LinkedHashMap<String,Object>(registration(serial,fixture.placeId));input.put("upstream_device_id",upstream);
        String active=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),input).andExpect(status().isOk())).path("id").asText();
        fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),input).andExpect(status().isConflict());
        fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),registration(upstream,fixture.placeId)).andExpect(status().isConflict());
        input.put("serial","another-"+UUID.randomUUID());
        fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),input).andExpect(status().isConflict());
        assertThat(jdbc.queryForObject("SELECT device_id FROM device_aliases WHERE tenant_id='tenant-a' AND kind='VENDOR_ID' AND alias_value=?",String.class,upstream)).isEqualTo(active);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE device_eui=?",Long.class,input.get("serial"))).isZero();
    }

    @Test void batchReRegistrationRollsBackHistoricalAliasReassignmentIfAnotherRowConflicts() throws Exception {
        String serial="batch-repair-"+UUID.randomUUID(), activeSerial="batch-active-"+UUID.randomUUID();
        var input=registration(serial,fixture.placeId);
        String old=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),input).andExpect(status().isOk())).path("id").asText();
        archive(old);
        fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),registration(activeSerial,fixture.placeId)).andExpect(status().isOk());
        var repairedRow=Map.of("name","Repaired smoke","serial",serial,"place_id",fixture.placeId,"legacy_profile_id",profile);
        var blockedRow=Map.of("name","Duplicate active smoke","serial",activeSerial,"place_id",fixture.placeId,"legacy_profile_id",profile);
        fixture.call(HttpMethod.POST,"/api/management/vendor-devices/import",fixture.root,"tenant-a",UUID.randomUUID().toString(),Map.of("source","LEGACY_REALTIME","rows",java.util.List.of(repairedRow,blockedRow))).andExpect(status().isConflict());
        assertThat(jdbc.queryForObject("SELECT device_id FROM device_aliases WHERE tenant_id='tenant-a' AND kind='EUI' AND alias_value=?",String.class,serial)).isEqualTo(old);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE device_eui=? AND archived_at IS NULL",Long.class,serial)).isZero();
        var result=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices/import",fixture.root,"tenant-a",UUID.randomUUID().toString(),Map.of("source","LEGACY_REALTIME","rows",java.util.List.of(repairedRow))).andExpect(status().isOk()));
        String replacement=result.path("items").get(0).path("id").asText();
        assertThat(replacement).isNotEqualTo(old);
        assertThat(jdbc.queryForObject("SELECT device_id FROM device_aliases WHERE tenant_id='tenant-a' AND kind='EUI' AND alias_value=?",String.class,serial)).isEqualTo(replacement);
    }

    private void archive(String id) throws Exception {
        long revision=jdbc.queryForObject("SELECT revision FROM devices WHERE id=?",Long.class,id);
        fixture.call(HttpMethod.POST,"/api/management/devices/"+id+"/archive",fixture.root,"tenant-a",UUID.randomUUID().toString(),
            Map.of("expected_revision",revision,"reason","Removed for repair")).andExpect(status().isOk());
    }

    private JsonNode nativeReport(String body) throws Exception {
        return json.readTree(mvc.perform(post("/api/notify/v1/direct-device-fixture-token/formttl/telemetry").contentType("application/json").content(body))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
    }

    private Map<String,Object> installed(String serial,String place) {
        var input=new LinkedHashMap<String,Object>(registration(serial,place));
        input.put("address","西门一层");
        return input;
    }
    private Map<String,Object> registration(String serial,String place) {
        return Map.of("source","LEGACY_REALTIME","name","Direct local smoke","serial",serial,"place_id",place,
            "legacy_profile_id",profile);
    }
    @Test void fieldReplacementReplayAndMoveKeepStockPermissionsAndPointContext() throws Exception {
        String serial="F1"+UUID.randomUUID(), spareSerial="F2"+UUID.randomUUID();
        var original=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),
            installed(serial,fixture.placeId)).andExpect(status().isOk()));
        var spareDevice=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),
            installed(spareSerial,fixture.placeId)).andExpect(status().isOk()));
        String id=original.path("id").asText(), spare=spareDevice.path("id").asText();
        String point=jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=? AND current_slot=1",String.class,id);
        String sparePoint=jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=? AND current_slot=1",String.class,spare);
        long sparePointRevision=jdbc.queryForObject("SELECT revision FROM installation_points WHERE id=?",Long.class,sparePoint);
        fixture.call(HttpMethod.POST,"/api/management/devices/"+spare+"/assignments",fixture.root,"tenant-a","field-stock-spare",
            Map.of("action","MAINTENANCE","expected_revision",0,"reason","入库备机","retire_source",true,
                "source_point_id",sparePoint,"source_point_revision",sparePointRevision)).andExpect(status().isOk());
        long spareRevision=jdbc.queryForObject("SELECT revision FROM devices WHERE id=?",Long.class,spare);
        String username="field-op-"+UUID.randomUUID().toString().substring(0,8);
        var account=fieldOperator(username,List.of("tenant-a"),List.of(),List.of());
        var page=fixture.body(fixture.call(HttpMethod.GET,"/api/field/installation-points?tenant_id=tenant-a",account.token(),null,null,null).andExpect(status().isOk()));
        assertThat(page.path("total").asInt()).isGreaterThanOrEqualTo(1);
        assertThat(page.path("items").findValuesAsText("id")).contains(point);
        fixture.call(HttpMethod.GET,"/api/field/installation-points?tenant_id=tenant-b",account.token(),null,null,null).andExpect(status().isForbidden());
        var context=fixture.body(fixture.call(HttpMethod.GET,"/api/field/devices/"+id+"/assignment-context",account.token(),null,null,null).andExpect(status().isOk()));
        assertThat(context.path("point_id").asText()).isEqualTo(point);
        assertThat(context.path("point_revision").asLong()).isZero();
        assertThat(context.path("place_id").asText()).isEqualTo(fixture.placeId);
        assertThat(context.path("active_count").asInt()).isOne();
        assertThat(context.path("locked").asBoolean()).isFalse();
        fixture.call(HttpMethod.GET,"/api/field/devices/"+id+"/spare?serial="+spareSerial.substring(0,8),account.token(),null,null,null).andExpect(status().isNotFound());
        fixture.call(HttpMethod.GET,"/api/field/devices/"+id+"/spare?serial="+serial,account.token(),null,null,null).andExpect(status().isConflict());
        var found=fixture.body(fixture.call(HttpMethod.GET,"/api/field/devices/"+id+"/spare?serial="+spareSerial,account.token(),null,null,null).andExpect(status().isOk()));
        assertThat(found.path("id").asText()).isEqualTo(spare);
        String key=UUID.randomUUID().toString();
        Map<String,Object> input=Map.of("expected_revision",0,"serial",spareSerial,"spare_id",spare,"spare_revision",spareRevision,
            "point_id",point,"point_revision",0,"reason_id","reason-device-fault","reason_revision",1);
        var replaced=fixture.body(fixture.call(HttpMethod.POST,"/api/field/devices/"+id+"/replace",account.token(),null,key,input).andExpect(status().isOk()));
        assertThat(replaced.path("device_eui").asText()).isEqualTo(spareSerial);
        assertThat(replaced.path("place_id").asText()).isEqualTo(fixture.placeId);
        // Field replay is allowed without stock browse permissions even after the old device is archived.
        var replayed=fixture.body(fixture.call(HttpMethod.POST,"/api/field/devices/"+id+"/replace",account.token(),null,key,input).andExpect(status().isOk()));
        assertThat(replayed.path("id").asText()).isEqualTo(replaced.path("id").asText());
        assertThat(replayed.path("device_eui").asText()).isEqualTo(spareSerial);
        assertThat(replayed.path("place_id").asText()).isEqualTo(fixture.placeId);
        var changed=new java.util.HashMap<String,Object>(input); changed.put("note","不同内容");
        fixture.call(HttpMethod.POST,"/api/field/devices/"+id+"/replace",account.token(),null,key,changed).andExpect(status().isConflict());
        fixture.call(HttpMethod.GET,"/api/field/devices/"+id+"/assignments",account.token(),null,null,null).andExpect(status().isNotFound());
        String next=replaced.path("id").asText();
        var current=fixture.body(fixture.call(HttpMethod.GET,"/api/field/devices/"+next+"/assignments",account.token(),null,null,null).andExpect(status().isOk()));
        assertThat(current.at("/current/device_id").asText()).isEqualTo(next);
        assertThat(current.at("/current/point_id").asText()).isEqualTo(point);
        assertThat(current.path("items").findValuesAsText("kind")).containsOnly("POINT");
        var nextContext=fixture.body(fixture.call(HttpMethod.GET,"/api/field/devices/"+next+"/assignment-context",account.token(),null,null,null).andExpect(status().isOk()));
        long pointRevision=nextContext.path("point_revision").asLong();
        assertThat(pointRevision).isEqualTo(1L);
        assertThat(nextContext.path("active_count").asInt()).isOne();
        fixture.call(HttpMethod.POST,"/api/field/devices/"+next+"/assignments",account.token(),null,"denied-stock",
            Map.of("action","MAINTENANCE","expected_revision",replaced.path("revision").asLong(),"reason","检修","retire_source",false,
                "source_point_id",point,"source_point_revision",pointRevision)).andExpect(status().isForbidden());
        // Granting only the maintenance-library key allows stock moves in both directions without archive browse.
        long maintenanceRevision=jdbc.queryForObject("SELECT revision FROM app_users WHERE id=?",Long.class,account.id());
        var maintenanceGrant=new java.util.HashMap<String,Object>();
        maintenanceGrant.put("role","FIELD_OPERATOR"); maintenanceGrant.put("tenant_ids",List.of("tenant-a")); maintenanceGrant.put("place_ids",List.of());
        maintenanceGrant.put("device_ids",List.of()); maintenanceGrant.put("permissions",List.of("installation:maintenance")); maintenanceGrant.put("expected_revision",maintenanceRevision); maintenanceGrant.put("reason","增加维护库权限");
        fixture.call(HttpMethod.PUT,"/api/management/platform-users/"+account.id()+"/terminals/field",fixture.root,null,"field-maintenance-grant",maintenanceGrant).andExpect(status().isOk());
        String maintenanceToken=fixture.login(account.username(),account.password(),"field");
        fixture.call(HttpMethod.POST,"/api/field/devices/"+next+"/assignments",maintenanceToken,null,"field-out",
            Map.of("action","MAINTENANCE","expected_revision",replaced.path("revision").asLong(),"reason","检修","retire_source",false,
                "source_point_id",point,"source_point_revision",pointRevision)).andExpect(status().isOk());
        long outRevision=jdbc.queryForObject("SELECT revision FROM devices WHERE id=?",Long.class,next);
        long retainedPointRevision=jdbc.queryForObject("SELECT revision FROM installation_points WHERE id=?",Long.class,point);
        fixture.call(HttpMethod.POST,"/api/field/devices/"+next+"/assignments",maintenanceToken,null,"field-back",
            Map.of("action","MOVE","expected_revision",outRevision,"reason","回装原点","retire_source",false,
                "point_id",point,"point_revision",retainedPointRevision)).andExpect(status().isOk());
        // Revoking write permission invalidates the replay authority; read-only field access remains.
        long userRevision=jdbc.queryForObject("SELECT revision FROM app_users WHERE id=?",Long.class,account.id());
        var reader=new java.util.HashMap<String,Object>();
        reader.put("role","FIELD_READER"); reader.put("tenant_ids",List.of("tenant-a")); reader.put("place_ids",List.of());
        reader.put("device_ids",List.of()); reader.put("permissions",List.of()); reader.put("expected_revision",userRevision); reader.put("reason","只读巡检");
        fixture.call(HttpMethod.PUT,"/api/management/platform-users/"+account.id()+"/terminals/field",fixture.root,null,"field-reader",reader).andExpect(status().isOk());
        String readerToken=fixture.login(account.username(),account.password(),"field");
        fixture.call(HttpMethod.POST,"/api/field/devices/"+id+"/replace",readerToken,null,key,input).andExpect(status().isForbidden());
        fixture.call(HttpMethod.GET,"/api/field/devices/"+next+"/assignments",readerToken,null,null,null).andExpect(status().isOk());
    }

    @Test void concurrentSpareReplacementLeavesExactlyOneOwner() throws Exception {
        String s1="C1"+UUID.randomUUID(), s2="C2"+UUID.randomUUID(), spareSerial="C3"+UUID.randomUUID();
        String base="/api/management/devices/";
        var one=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),installed(s1,fixture.placeId)).andExpect(status().isOk()));
        var two=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),installed(s2,fixture.placeId)).andExpect(status().isOk()));
        var spare=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),installed(spareSerial,fixture.placeId)).andExpect(status().isOk()));
        String id1=one.path("id").asText(), id2=two.path("id").asText(), spareId=spare.path("id").asText();
        String p1=jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=? AND current_slot=1",String.class,id1);
        String p2=jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=? AND current_slot=1",String.class,id2);
        String sparePoint=jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=? AND current_slot=1",String.class,spareId);
        long sparePointRevision=jdbc.queryForObject("SELECT revision FROM installation_points WHERE id=?",Long.class,sparePoint);
        fixture.call(HttpMethod.POST,base+spareId+"/assignments",fixture.root,"tenant-a","race-stock",
            Map.of("action","MAINTENANCE","expected_revision",0,"reason","入库备机","retire_source",true,
                "source_point_id",sparePoint,"source_point_revision",sparePointRevision)).andExpect(status().isOk());
        long spareRevision=jdbc.queryForObject("SELECT revision FROM devices WHERE id=?",Long.class,spareId);
        var fieldRival=fieldOperator("swap-field-"+UUID.randomUUID().toString().substring(0,8),List.of("tenant-a"),List.of(),List.of());
        var in1=Map.of("expected_revision",0,"serial",spareSerial,"spare_id",spareId,"spare_revision",spareRevision,
            "point_id",p1,"point_revision",0,"reason_id","reason-device-fault","reason_revision",1);
        var in2=Map.of("expected_revision",0,"serial",spareSerial,"spare_id",spareId,"spare_revision",spareRevision,
            "point_id",p2,"point_revision",0,"reason_id","reason-device-fault","reason_revision",1);
        try(var pool=java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var start=new java.util.concurrent.CountDownLatch(1);
            var a=pool.submit(()->{start.await();return fixture.call(HttpMethod.POST,base+id1+"/replace",fixture.root,"tenant-a",UUID.randomUUID().toString(),in1).andReturn().getResponse().getStatus();});
            var b=pool.submit(()->{start.await();return fixture.call(HttpMethod.POST,"/api/field/devices/"+id2+"/replace",fieldRival.token(),null,UUID.randomUUID().toString(),in2).andReturn().getResponse().getStatus();});
            start.countDown();
            var statuses=List.of(a.get(30,java.util.concurrent.TimeUnit.SECONDS),b.get(30,java.util.concurrent.TimeUnit.SECONDS));
            assertThat(statuses).containsExactlyInAnyOrder(200,409);
        }
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE id=? AND assignment_kind='POINT' AND archived_at IS NULL",Integer.class,spareId)).isOne();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE id IN (?,?) AND assignment_kind='ARCHIVE'",Integer.class,id1,id2)).isOne();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM device_assignments WHERE device_id=? AND current_slot=1 AND kind='POINT'",Integer.class,spareId)).isOne();
        // Concurrent retries with the same key both return the original result rather than one conflict.
        String s3="C4"+UUID.randomUUID(), spare2="C5"+UUID.randomUUID();
        var old3=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),installed(s3,fixture.placeId)).andExpect(status().isOk()));
        var spareDevice2=fixture.body(fixture.call(HttpMethod.POST,"/api/management/vendor-devices",fixture.root,"tenant-a",UUID.randomUUID().toString(),installed(spare2,fixture.placeId)).andExpect(status().isOk()));
        String id3=old3.path("id").asText(), spareId2=spareDevice2.path("id").asText();
        String p3=jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=? AND current_slot=1",String.class,id3);
        String sparePoint2=jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=? AND current_slot=1",String.class,spareId2);
        long sparePoint2Revision=jdbc.queryForObject("SELECT revision FROM installation_points WHERE id=?",Long.class,sparePoint2);
        fixture.call(HttpMethod.POST,base+spareId2+"/assignments",fixture.root,"tenant-a","race-stock-2",
            Map.of("action","MAINTENANCE","expected_revision",0,"reason","入库备机","retire_source",true,
                "source_point_id",sparePoint2,"source_point_revision",sparePoint2Revision)).andExpect(status().isOk());
        long spareRevision2=jdbc.queryForObject("SELECT revision FROM devices WHERE id=?",Long.class,spareId2);
        String sameKey=UUID.randomUUID().toString();
        var in3=Map.of("expected_revision",0,"serial",spare2,"spare_id",spareId2,"spare_revision",spareRevision2,
            "point_id",p3,"point_revision",0,"reason_id","reason-device-fault","reason_revision",1);
        try(var pool=java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var start=new java.util.concurrent.CountDownLatch(1);
            var a=pool.submit(()->{start.await();return fixture.call(HttpMethod.POST,base+id3+"/replace",fixture.root,"tenant-a",sameKey,in3).andReturn().getResponse().getStatus();});
            var b=pool.submit(()->{start.await();return fixture.call(HttpMethod.POST,base+id3+"/replace",fixture.root,"tenant-a",sameKey,in3).andReturn().getResponse().getStatus();});
            start.countDown();
            assertThat(List.of(a.get(30,java.util.concurrent.TimeUnit.SECONDS),b.get(30,java.util.concurrent.TimeUnit.SECONDS))).containsOnly(200);
        }
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM field_maintenance_records WHERE kind='REPLACE' AND device_id=?",Integer.class,id3)).isOne();
    }

    private record FieldAccount(String id,String username,String password,String token) {}
    private FieldAccount fieldOperator(String username,List<String> tenantIds,List<String> placeIds,List<String> permissions) throws Exception {
        String initial="Init-"+UUID.randomUUID(), password="Field-"+UUID.randomUUID();
        var created=fixture.body(fixture.call(HttpMethod.POST,"/api/management/platform-users",fixture.root,null,UUID.randomUUID().toString(),
            Map.of("username",username,"name",username,"initial_password",initial,"permissions",List.of("device:read"),"tenant_ids",tenantIds)).andExpect(status().isOk()));
        String id=created.path("id").asText();
        String management=fixture.login(username,initial,"management");
        fixture.call(HttpMethod.POST,"/api/auth/change-password",management,null,null,Map.of("current_password",initial,"new_password",password)).andExpect(status().isNoContent());
        var grant=new java.util.HashMap<String,Object>();
        grant.put("role","FIELD_OPERATOR"); grant.put("tenant_ids",tenantIds); grant.put("place_ids",placeIds); grant.put("device_ids",List.of());
        grant.put("permissions",permissions); grant.put("expected_revision",1); grant.put("reason","现场维护");
        fixture.call(HttpMethod.PUT,"/api/management/platform-users/"+id+"/terminals/field",fixture.root,null,"field-grant",grant).andExpect(status().isOk());
        return new FieldAccount(id,username,password,fixture.login(username,password,"field"));
    }

    private String manufacturerAlarm(String serial,OffsetDateTime at) throws Exception {
        var params=new LinkedHashMap<String,Object>();
        params.put("deviceStateCode","1001001");params.put("battery",88);params.put("smoke_value",12);
        return json.writeValueAsString(Map.of("deviceId",serial,"messageType","Alarm","deviceStateCode","1001001",
            "ts",at.toInstant().toEpochMilli(),"tenant_id","tenant-b","place_id","untrusted-vendor-place","params",json.writeValueAsString(params)));
    }
}
