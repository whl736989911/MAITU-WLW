package com.fireplatform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.product.JsonPointerParser;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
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
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties = {"app.roles=all", "app.storage=h2-dev", "fire.hikvision.enabled=false",
    "fire.legacy.ingest-token=maintenance-entry-fixture-token",
    "app.data-transfer-key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    "spring.datasource.url=jdbc:h2:mem:maintenance-entry;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class MaintenanceEntryIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry registry) {
        IngestionIntegrationTest.environment(registry);
    }

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired Bootstrap bootstrap;
    @Autowired JsonPointerParser parser;
    IngestionIntegrationTest fixture;
    String profile;
    private final byte[] jpeg = new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 0x01, (byte) 0xFF, (byte) 0xD9};

    @BeforeEach void setup() throws Exception {
        jdbc.update("DELETE FROM maintenance_record_photos");
        jdbc.update("DELETE FROM maintenance_record_items");
        fixture = new IngestionIntegrationTest();
        fixture.mvc = mvc; fixture.json = json; fixture.jdbc = jdbc; fixture.bootstrap = bootstrap; fixture.parser = parser;
        fixture.reset();
        resetOptions();
        String product = "maint-product-" + UUID.randomUUID();
        profile = "maint-profile-" + UUID.randomUUID();
        jdbc.update("INSERT INTO products(id,name,manufacturer,model,description,state) VALUES(?,?,?,?,?,'ACTIVE')",
            product, "Maintenance smoke protocol", "Controlled fixture", "Maintenance CAT1 smoke", "Maintenance fixture");
        jdbc.update("INSERT INTO product_versions(id,product_id,version_number,status,revision,schema_json,capabilities_json,parser_tested,schema_format,legacy_product_id,created_at) "
                + "VALUES(?,?,1,'DRAFT',0,'{}','{}',FALSE,'LEGACY_ATTR_JS_V1',?,CURRENT_TIMESTAMP)",
            profile, product, "maint-protocol-" + UUID.randomUUID());
    }

    @Test void optionCatalogCrudPermissionsDefaultsReorderAndDeleteRules() throws Exception {
        var replace = array(fixture.call(HttpMethod.GET, "/api/management/maintenance-options?kind=REPLACE", fixture.root, null, null, null)
            .andExpect(status().isOk()));
        assertThat(replace).hasSize(4);
        assertThat(replace.get(0).path("id").asText()).isEqualTo("reason-device-fault");
        assertThat(replace.get(0).path("is_default").asBoolean()).isTrue();
        assertThat(replace.get(0).path("sort_order").asInt()).isEqualTo(10);
        var maintenance = array(fixture.call(HttpMethod.GET, "/api/management/maintenance-options?kind=MAINTENANCE", fixture.root, null, null, null)
            .andExpect(status().isOk()));
        assertThat(maintenance).hasSize(8);
        assertThat(maintenance.get(7).path("name").asText()).isEqualTo("其他");
        assertThat(maintenance.get(7).path("requires_note").asBoolean()).isTrue();
        assertThat(maintenance.get(0).path("requires_note").asBoolean()).isFalse();

        var limited = platformUser("maint-limited-" + UUID.randomUUID().toString().substring(0, 8),
            List.of("maintenance:read", "maintenance:write", "device:read"), List.of("tenant-a"));
        fixture.call(HttpMethod.POST, "/api/management/maintenance-options", limited.token(), null, null,
            Map.of("kind", "MAINTENANCE", "name", "越权新增", "requires_note", false, "enabled", true))
            .andExpect(status().isForbidden());
        // A maintenance-only form caller may read enabled options, never disabled ones.
        var limitedAll = array(fixture.call(HttpMethod.GET, "/api/management/maintenance-options?kind=MAINTENANCE", limited.token(), null, null, null)
            .andExpect(status().isOk()));
        assertThat(limitedAll).hasSize(8);

        var settingsUser = platformUser("option-settings-" + UUID.randomUUID().toString().substring(0, 8),
            List.of("settings:read", "settings:write"), List.of());
        var created = body(fixture.call(HttpMethod.POST, "/api/management/maintenance-options", settingsUser.token(), null, null,
            Map.of("kind", "MAINTENANCE", "name", "专项检查", "requires_note", true, "enabled", true))
            .andExpect(status().isOk()));
        String createdId = created.path("id").asText();
        assertThat(created.path("revision").asLong()).isEqualTo(1);
        assertThat(created.path("requires_note").asBoolean()).isTrue();
        fixture.call(HttpMethod.POST, "/api/management/maintenance-options", settingsUser.token(), null, null,
            Map.of("kind", "MAINTENANCE", "name", "更换电池")).andExpect(status().isConflict());
        fixture.call(HttpMethod.POST, "/api/management/maintenance-options", settingsUser.token(), null, null,
            Map.of("kind", "MAINTENANCE", "name", "非法默认", "is_default", true)).andExpect(status().isBadRequest());

        // Disabled options disappear from maintenance/replacement-form reads but stay on the settings page.
        var disabled = body(fixture.call(HttpMethod.PUT, "/api/management/maintenance-options/reason-other", settingsUser.token(), null, null,
            Map.of("expected_revision", 1, "name", "其他", "requires_note", false, "enabled", false, "is_default", false))
            .andExpect(status().isOk()));
        assertThat(disabled.path("enabled").asBoolean()).isFalse();
        assertThat(disabled.path("revision").asLong()).isEqualTo(2);
        assertThat(array(fixture.call(HttpMethod.GET, "/api/management/maintenance-options?kind=REPLACE", limited.token(), null, null, null)
            .andExpect(status().isOk()))).hasSize(3);
        assertThat(array(fixture.call(HttpMethod.GET, "/api/management/maintenance-options?kind=REPLACE", settingsUser.token(), null, null, null)
            .andExpect(status().isOk()))).hasSize(4);

        // Reorder requires all non-deleted items of the group and current revisions.
        var all = new ArrayList<>(array(fixture.call(HttpMethod.GET, "/api/management/maintenance-options?kind=MAINTENANCE", settingsUser.token(), null, null, null)
            .andExpect(status().isOk())));
        all.sort((a, b) -> b.path("sort_order").asInt() - a.path("sort_order").asInt());
        List<Map<String, Object>> reorderItems = all.stream().map(item -> Map.<String, Object>of(
            "id", item.path("id").asText(), "expected_revision", item.path("revision").asLong())).toList();
        var reordered = array(fixture.call(HttpMethod.POST, "/api/management/maintenance-options/reorder", settingsUser.token(), null, null,
            Map.of("kind", "MAINTENANCE", "items", reorderItems)).andExpect(status().isOk()));
        assertThat(reordered.stream().map(item -> item.path("id").asText()).toList())
            .containsExactlyElementsOf(all.stream().map(item -> item.path("id").asText()).toList());
        long createdRevision = java.util.stream.StreamSupport.stream(reordered.spliterator(), false)
            .filter(item -> item.path("id").asText().equals(createdId)).findFirst().orElseThrow().path("revision").asLong();
        var staleReorder = new HashMap<String, Object>();
        staleReorder.put("kind", "MAINTENANCE");
        staleReorder.put("items", all.stream().map(item -> Map.<String, Object>of(
            "id", item.path("id").asText(), "expected_revision", item.path("revision").asLong())).toList());
        fixture.call(HttpMethod.POST, "/api/management/maintenance-options/reorder", settingsUser.token(), null, null,
            staleReorder).andExpect(status().isConflict());
        fixture.call(HttpMethod.POST, "/api/management/maintenance-options/reorder", settingsUser.token(), null, null,
            Map.of("kind", "MAINTENANCE", "items", List.of(Map.of("id", createdId, "expected_revision", 1))))
            .andExpect(status().isBadRequest());

        fixture.call(HttpMethod.DELETE, "/api/management/maintenance-options/" + createdId, settingsUser.token(), null, null,
            Map.of("expected_revision", createdRevision)).andExpect(status().isOk());
        assertThat(array(fixture.call(HttpMethod.GET, "/api/management/maintenance-options?kind=MAINTENANCE", settingsUser.token(), null, null, null)
            .andExpect(status().isOk()))).hasSize(8);

        // Deleting the default replacement reason promotes the next enabled option; the last usable reason cannot be deleted.
        fixture.call(HttpMethod.DELETE, "/api/management/maintenance-options/reason-device-fault", settingsUser.token(), null, null,
            Map.of("expected_revision", 1)).andExpect(status().isOk());
        var afterDefaultDelete = array(fixture.call(HttpMethod.GET, "/api/management/maintenance-options?kind=REPLACE", settingsUser.token(), null, null, null)
            .andExpect(status().isOk()));
        assertThat(afterDefaultDelete.stream().map(item -> item.path("id").asText()).toList())
            .containsExactly("reason-device-lost", "reason-human-damage", "reason-other");
        assertThat(afterDefaultDelete.stream().filter(item -> item.path("is_default").asBoolean())
            .map(item -> item.path("id").asText()).toList()).containsExactly("reason-device-lost");
        // Enable the disabled "other", then delete all but the last enabled reason.
        fixture.call(HttpMethod.PUT, "/api/management/maintenance-options/reason-other", settingsUser.token(), null, null,
            Map.of("expected_revision", 2, "name", "其他", "requires_note", false, "enabled", true, "is_default", false))
            .andExpect(status().isOk());
        fixture.call(HttpMethod.DELETE, "/api/management/maintenance-options/reason-device-lost", settingsUser.token(), null, null,
            Map.of("expected_revision", 2)).andExpect(status().isOk());
        fixture.call(HttpMethod.DELETE, "/api/management/maintenance-options/reason-human-damage", settingsUser.token(), null, null,
            Map.of("expected_revision", 2)).andExpect(status().isOk());
        var last = array(fixture.call(HttpMethod.GET, "/api/management/maintenance-options?kind=REPLACE", settingsUser.token(), null, null, null)
            .andExpect(status().isOk()));
        assertThat(last).hasSize(1);
        assertThat(last.get(0).path("id").asText()).isEqualTo("reason-other");
        fixture.call(HttpMethod.DELETE, "/api/management/maintenance-options/reason-other", settingsUser.token(), null, null,
            Map.of("expected_revision", last.get(0).path("revision").asLong())).andExpect(status().isBadRequest());
    }

    private static void assertSameReceipt(JsonNode created, JsonNode replay) {
        // Idempotency storage can deserialize an offset timestamp as UTC.
        for (var receipt : List.of(created, replay)) {
            for (var field : List.of("occurred_at", "actual_at")) {
                ((com.fasterxml.jackson.databind.node.ObjectNode) receipt).put(field, OffsetDateTime.parse(receipt.path(field).asText()).toInstant().toString());
            }
            for (var photo : receipt.path("photos")) {
                ((com.fasterxml.jackson.databind.node.ObjectNode) photo).put("created_at", OffsetDateTime.parse(photo.path("created_at").asText()).toInstant().toString());
            }
        }
        assertThat(replay).isEqualTo(created);
    }

    @Test void managementMaintenanceKeepsSnapshotsPhotosIdempotencyAndExport() throws Exception {
        String serial = "M1" + UUID.randomUUID();
        var created = body(fixture.call(HttpMethod.POST, "/api/management/vendor-devices", fixture.root, "tenant-a",
            UUID.randomUUID().toString(), installed(serial, fixture.placeId)).andExpect(status().isOk()));
        String deviceId = created.path("id").asText();
        long revision = created.path("revision").asLong();
        String point = jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=? AND current_slot=1", String.class, deviceId);
        String event = UUID.randomUUID().toString();
        OffsetDateTime observed = OffsetDateTime.parse("2026-12-01T00:00:00Z");
        jdbc.update("INSERT INTO legacy_ingest_events(id,tenant_id,device_id,kind,method,params_json,business_code,observed_at,created_at) "
                + "VALUES(?,?,?,'FAULT','thing.event.faults',?,?,?,?)", event, "tenant-a", deviceId,
            "{\"deviceStateCode\":\"1002003\"}", "1002003", observed, observed);
        var maintenanceOptions = array(fixture.call(HttpMethod.GET, "/api/management/maintenance-options?kind=MAINTENANCE", fixture.root, null, null, null)
            .andExpect(status().isOk()));
        long batteryRevision = maintenanceOptions.stream().filter(o -> o.path("id").asText().equals("maintenance-replace-battery"))
            .findFirst().orElseThrow().path("revision").asLong();
        long otherRevision = maintenanceOptions.stream().filter(o -> o.path("id").asText().equals("maintenance-other"))
            .findFirst().orElseThrow().path("revision").asLong();
        String actualTime = "2026-01-31T23:30:00+08:00";
        String photoData = Base64.getEncoder().encodeToString(jpeg);
        List<Map<String, Object>> items = List.of(
            Map.of("id", "maintenance-replace-battery", "revision", batteryRevision),
            Map.of("id", "maintenance-other", "revision", otherRevision));
        List<Map<String, Object>> photos = List.of(Map.of("name", "现场.jpg", "content_type", "image/jpeg", "data_base64", photoData));
        var body = new LinkedHashMap<String, Object>();
        body.put("expected_revision", revision); body.put("actual_time", actualTime); body.put("items", items);
        body.put("note", "电池丢失，补装"); body.put("anomaly_ids", List.of(event)); body.put("photos", photos);
        String path = "/api/management/devices/" + deviceId + "/maintenance";

        var missingNote = new LinkedHashMap<>(body);
        missingNote.remove("note");
        fixture.call(HttpMethod.POST, path, fixture.root, "tenant-a", UUID.randomUUID().toString(), missingNote)
            .andExpect(status().isBadRequest()).andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.code").value("NOTE_REQUIRED"));
        var badPhoto = new LinkedHashMap<>(body);
        badPhoto.put("photos", List.of(Map.of("name", "bad.jpg", "content_type", "image/jpeg",
            "data_base64", Base64.getEncoder().encodeToString("not-an-image".getBytes(java.nio.charset.StandardCharsets.UTF_8)))));
        fixture.call(HttpMethod.POST, path, fixture.root, "tenant-a", UUID.randomUUID().toString(), badPhoto)
            .andExpect(status().isBadRequest()).andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.code").value("PHOTO_INVALID"));
        fixture.call(HttpMethod.POST, path, fixture.root, "tenant-b", UUID.randomUUID().toString(), body)
            .andExpect(status().isNotFound());
        var stale = new LinkedHashMap<>(body); stale.put("expected_revision", revision + 1);
        fixture.call(HttpMethod.POST, path, fixture.root, "tenant-a", UUID.randomUUID().toString(), stale)
            .andExpect(status().isConflict());

        String key = UUID.randomUUID().toString();
        var result = body(fixture.call(HttpMethod.POST, path, fixture.root, "tenant-a", key, body).andExpect(status().isOk()));
        String recordId = result.path("id").asText();
        assertThat(result.path("kind").asText()).isEqualTo("MAINTENANCE");
        assertThat(result.path("tenant_id").asText()).isEqualTo("tenant-a");
        assertThat(result.path("device_id").asText()).isEqualTo(deviceId);
        assertThat(result.path("point_id").asText()).isEqualTo(point);
        assertThat(result.path("location_address").asText()).isNotBlank();
        assertThat(result.path("actor_name").asText()).isNotBlank();
        assertThat(OffsetDateTime.parse(result.path("actual_at").asText()).toInstant())
            .isEqualTo(OffsetDateTime.parse(actualTime).toInstant());
        assertThat(OffsetDateTime.parse(result.path("occurred_at").asText()).toInstant())
            .isAfter(OffsetDateTime.parse(actualTime).toInstant());
        assertThat(result.path("items").findValuesAsText("name")).containsExactly("更换电池", "其他");
        assertThat(result.path("photos")).hasSize(1);
        assertThat(result.at("/photos/0/content_type").asText()).isEqualTo("image/jpeg");
        assertThat(result.at("/photos/0/size").asInt()).isEqualTo(jpeg.length);
        assertThat(result.path("anomalies")).hasSize(1);
        assertThat(result.at("/anomalies/0/id").asText()).isEqualTo(event);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM maintenance_record_anomalies WHERE record_id=?", Integer.class, recordId)).isOne();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM duty_fault_handlings", Integer.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT ciphertext FROM maintenance_record_photos WHERE record_id=?", String.class, recordId))
            .doesNotContain(photoData).doesNotContain("JFIF");

        // Same key/content replays the original result; a changed body conflicts and never adds a second record.
        assertSameReceipt(result, fixture.body(fixture.call(HttpMethod.POST, path, fixture.root, "tenant-a", key, body).andExpect(status().isOk())));
        var changed = new LinkedHashMap<>(body); changed.put("note", "改了备注");
        fixture.call(HttpMethod.POST, path, fixture.root, "tenant-a", key, changed)
            .andExpect(status().isConflict()).andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM field_maintenance_records WHERE device_id=? AND kind='MAINTENANCE'", Integer.class, deviceId)).isOne();

        // Renaming/deleting a live option never rewrites the recorded name snapshot.
        fixture.call(HttpMethod.PUT, "/api/management/maintenance-options/maintenance-replace-battery", fixture.root, null, null,
            Map.of("expected_revision", batteryRevision, "name", "更换电池（新）", "requires_note", false, "enabled", true, "is_default", false))
            .andExpect(status().isOk());
        var oldOptionConflict = new LinkedHashMap<>(body);
        oldOptionConflict.put("items", List.of(Map.of("id", "maintenance-replace-battery", "revision", batteryRevision)));
        oldOptionConflict.put("photos", List.of());
        fixture.call(HttpMethod.POST, path, fixture.root, "tenant-a", UUID.randomUUID().toString(), oldOptionConflict)
            .andExpect(status().isConflict()).andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.code").value("OPTION_UNAVAILABLE"));
        fixture.call(HttpMethod.DELETE, "/api/management/maintenance-options/maintenance-replace-battery", fixture.root, null, null,
            Map.of("expected_revision", 2)).andExpect(status().isOk());
        var listed = body(fixture.call(HttpMethod.GET, "/api/management/maintenance/records?deviceId=" + deviceId
            + "&kind=MAINTENANCE&scope_selected=true&scope_tenant_ids=tenant-a", fixture.root, "tenant-a", null, null).andExpect(status().isOk()));
        assertThat(listed.at("/items/0/items").findValuesAsText("name")).containsExactly("更换电池", "其他");
        assertThat(listed.at("/items/0/actual_at").asText()).isNotBlank();
        assertThat(listed.at("/items/0/photos")).hasSize(1);

        MockHttpServletResponse download = fixture.call(HttpMethod.GET,
            "/api/management/maintenance/records/" + recordId + "/photos/" + result.at("/photos/0/id").asText(),
            fixture.root, "tenant-a", null, null).andExpect(status().isOk()).andReturn().getResponse();
        assertThat(download.getContentType()).startsWith("image/jpeg");
        assertThat(download.getContentAsByteArray()).isEqualTo(jpeg);
        fixture.call(HttpMethod.GET, "/api/management/maintenance/records/" + recordId + "/photos/" + result.at("/photos/0/id").asText(),
            fixture.root, "tenant-b", null, null).andExpect(status().isNotFound());

        byte[] exported = fixture.call(HttpMethod.GET, "/api/management/maintenance/records/export?kind=MAINTENANCE&serial=" + serial,
            fixture.root, "tenant-a", null, null).andExpect(status().isOk()).andReturn().getResponse().getContentAsByteArray();
        try (var book = new org.apache.poi.xssf.usermodel.XSSFWorkbook(new java.io.ByteArrayInputStream(exported))) {
                var row = book.getSheetAt(0).getRow(1);
                assertThat(row.getCell(2).getStringCellValue()).isEqualTo("普通维护");
                assertThat(row.getCell(5).getStringCellValue()).isEqualTo(serial);
                assertThat(row.getCell(14).getStringCellValue()).isNotBlank();
                assertThat(row.getCell(16).getStringCellValue()).contains("更换电池");
                assertThat(row.getCell(17).getStringCellValue()).isEqualTo("1");
        }
    }

    @Test void stockMaintenanceNeedsSeparatePermissionEvenAfterReinstallation() throws Exception {
        String serial = "ST-" + UUID.randomUUID();
        var asset = body(fixture.call(HttpMethod.POST, "/api/management/vendor-devices", fixture.root, "tenant-a",
            UUID.randomUUID().toString(), installed(serial, fixture.placeId)).andExpect(status().isOk()));
        String id = asset.path("id").asText();
        var operator = fieldOperator("field-" + serial.substring(3, 11), List.of("tenant-a"), List.of(), List.of());
        var limited = platformUser("limited-" + serial.substring(3, 11),
            List.of("maintenance:read", "maintenance:write", "device:read"), List.of("tenant-a"));
        String path = "/api/management/devices/" + id + "/maintenance";
        var input = Map.of("expected_revision", asset.path("revision").asLong(), "actual_time", "2026-01-22T09:30:00+08:00",
            "items", List.of(Map.of("id", "maintenance-inspect", "revision", 1)));
        jdbc.update("UPDATE devices SET assignment_kind='MAINTENANCE',place_id=NULL WHERE id=?", id);
        fixture.call(HttpMethod.POST, path, limited.token(), "tenant-a", UUID.randomUUID().toString(), input)
            .andExpect(status().isNotFound());
        var record = body(fixture.call(HttpMethod.POST, path, fixture.root, "tenant-a", UUID.randomUUID().toString(), input)
            .andExpect(status().isOk()));
        jdbc.update("UPDATE devices SET assignment_kind='POINT',place_id=? WHERE id=?", fixture.placeId, id);
        fixture.call(HttpMethod.GET, "/api/field/maintenance/records/" + record.path("id").asText(), operator.token(), null, null, null)
            .andExpect(status().isNotFound());
        String records = "/api/management/maintenance/records?kind=MAINTENANCE&deviceId=" + id;
        assertThat(body(fixture.call(HttpMethod.GET, records, limited.token(), "tenant-a", null, null)
            .andExpect(status().isOk())).path("total").asInt()).isZero();
        assertThat(body(fixture.call(HttpMethod.GET, records, fixture.root, "tenant-a", null, null)
            .andExpect(status().isOk())).path("total").asInt()).isOne();
    }
    @Test void fieldMaintenanceHistoryUsesOccurrencePlaceAndCurrentFieldGrants() throws Exception {
        String childPlace = body(fixture.call(HttpMethod.POST, "/api/management/places", fixture.root, "tenant-a",
            UUID.randomUUID().toString(), Map.of("name", "Child place " + UUID.randomUUID(), "parent_place_id", fixture.placeId))
            .andExpect(status().isOk())).path("id").asText();
        String otherPlace = body(fixture.call(HttpMethod.POST, "/api/management/places", fixture.root, "tenant-a",
            UUID.randomUUID().toString(), Map.of("name", "Other place " + UUID.randomUUID()))
            .andExpect(status().isOk())).path("id").asText();
        String serial = "F1" + UUID.randomUUID();
        var created = body(fixture.call(HttpMethod.POST, "/api/management/vendor-devices", fixture.root, "tenant-a",
            UUID.randomUUID().toString(), installed(serial, childPlace)).andExpect(status().isOk()));
        String deviceId = created.path("id").asText();
        long deviceRevision = created.path("revision").asLong();
        String point = jdbc.queryForObject("SELECT point_id FROM device_assignments WHERE device_id=? AND current_slot=1", String.class, deviceId);
        FieldAccount field = fieldOperator("field-maint-" + UUID.randomUUID().toString().substring(0, 8),
            List.of("tenant-a"), List.of(fixture.placeId), List.of());
        var fieldOptions = array(fixture.call(HttpMethod.GET, "/api/field/maintenance-options?kind=REPLACE", field.token(), null, null, null)
            .andExpect(status().isOk()));
        assertThat(fieldOptions).hasSize(4);
        fixture.call(HttpMethod.GET, "/api/field/maintenance-options?kind=MAINTENANCE", field.token(), "tenant-a", null, null)
            .andExpect(status().isForbidden());

        var body = new LinkedHashMap<String, Object>();
        body.put("expected_revision", deviceRevision); body.put("actual_time", "2026-02-01T10:05:00+08:00");
        body.put("items", List.of(Map.of("id", "maintenance-inspect", "revision", 1)));
        body.put("note", "现场检查");
        body.put("photos", List.of(Map.of("name", "field.jpg", "content_type", "image/jpeg",
            "data_base64", Base64.getEncoder().encodeToString(jpeg))));
        String path = "/api/field/devices/" + deviceId + "/maintenance";
        String key = UUID.randomUUID().toString();
        var createdRecord = body(fixture.call(HttpMethod.POST, path, field.token(), null, key, body).andExpect(status().isOk()));
        String recordId = createdRecord.path("id").asText();
        assertThat(createdRecord.path("tenant_id").asText()).isEqualTo("tenant-a");
        assertThat(createdRecord.path("point_id").asText()).isEqualTo(point);
        assertThat(createdRecord.path("username").asText()).isEqualTo(field.username());
        assertThat(createdRecord.path("actor_name").asText()).isNotBlank();
        assertThat(createdRecord.path("photos")).hasSize(1);
        assertSameReceipt(createdRecord, fixture.body(fixture.call(HttpMethod.POST, path, field.token(), null, key, body).andExpect(status().isOk())));
        var changed = new LinkedHashMap<>(body); changed.put("note", "不同草稿");
        fixture.call(HttpMethod.POST, path, field.token(), null, key, changed).andExpect(status().isConflict());
        fixture.call(HttpMethod.POST, path, field.token(), "tenant-a", UUID.randomUUID().toString(), body)
            .andExpect(status().isForbidden());

        // A management record for the same device/place; field history is occurrence-place scoped and supports mine/narrowing.
        var managementBody = new LinkedHashMap<String, Object>();
        managementBody.put("expected_revision", deviceRevision); managementBody.put("actual_time", "2026-02-01T11:00:00+08:00");
        managementBody.put("items", List.of(Map.of("id", "maintenance-clean", "revision", 1)));
        fixture.call(HttpMethod.POST, "/api/management/devices/" + deviceId + "/maintenance", fixture.root, "tenant-a",
            UUID.randomUUID().toString(), managementBody).andExpect(status().isOk());

        assertThat(body(fixture.call(HttpMethod.GET, "/api/field/maintenance/records?mine=true", field.token(), null, null, null)
            .andExpect(status().isOk())).path("total").asInt()).isOne();
        assertThat(body(fixture.call(HttpMethod.GET, "/api/field/maintenance/records", field.token(), null, null, null)
            .andExpect(status().isOk())).path("total").asInt()).isEqualTo(3); // ADD and both maintenance entries
        assertThat(body(fixture.call(HttpMethod.GET, "/api/field/maintenance/records?mine=true&tenant_id=tenant-a&place_id=" + fixture.placeId,
            field.token(), null, null, null).andExpect(status().isOk())).path("total").asInt()).isOne();
        fixture.call(HttpMethod.GET, "/api/field/maintenance/records?tenant_id=tenant-b", field.token(), null, null, null)
            .andExpect(status().isForbidden());
        fixture.call(HttpMethod.GET, "/api/field/maintenance/records?place_id=" + otherPlace, field.token(), null, null, null)
            .andExpect(status().isNotFound());
        assertThat(body(fixture.call(HttpMethod.GET, "/api/field/maintenance/records?device_id=" + deviceId, field.token(), null, null, null)
            .andExpect(status().isOk())).path("total").asInt()).isEqualTo(3); // ADD and both maintenance entries
        assertThat(body(fixture.call(HttpMethod.GET, "/api/field/devices/" + deviceId + "/maintenance", field.token(), null, null, null)
            .andExpect(status().isOk())).path("total").asInt()).isEqualTo(3); // ADD and both maintenance entries

        // Device moves outside the granted place; old records stay visible because their occurrence place is still authorized.
        long sourcePointRevision = jdbc.queryForObject("SELECT revision FROM installation_points WHERE id=?", Long.class, point);
        fixture.call(HttpMethod.POST, "/api/management/devices/" + deviceId + "/assignments", fixture.root, "tenant-a",
            UUID.randomUUID().toString(), Map.of("action", "MOVE", "expected_revision", deviceRevision, "reason", "移至授权外",
                "retire_source", true, "place_id", otherPlace, "address", "授权外地址",
                "source_point_id", point, "source_point_revision", sourcePointRevision)).andExpect(status().isOk());
        long movedRevision = jdbc.queryForObject("SELECT revision FROM devices WHERE id=?", Long.class, deviceId);
        assertThat(body(fixture.call(HttpMethod.GET, "/api/field/maintenance/records?mine=true", field.token(), null, null, null)
            .andExpect(status().isOk())).path("total").asInt()).isOne();
        assertThat(body(fixture.call(HttpMethod.GET, "/api/field/maintenance/records?place_id=" + fixture.placeId, field.token(), null, null, null)
            .andExpect(status().isOk())).path("total").asInt()).isEqualTo(3); // ADD and both maintenance entries
        fixture.call(HttpMethod.GET, "/api/field/maintenance/records/" + recordId, field.token(), null, null, null)
            .andExpect(status().isOk());
        MockHttpServletResponse photo = fixture.call(HttpMethod.GET,
            "/api/field/maintenance/records/" + recordId + "/photos/" + createdRecord.at("/photos/0/id").asText(),
            field.token(), null, null, null).andExpect(status().isOk()).andReturn().getResponse();
        assertThat(photo.getContentAsByteArray()).isEqualTo(jpeg);
        // Current device now sits outside the field grant, so a new write is refused rather than silently retargeted.
        var afterMove = new LinkedHashMap<>(body);
        afterMove.put("expected_revision", movedRevision);
        afterMove.put("photos", List.of());
        fixture.call(HttpMethod.POST, path, field.token(), null, UUID.randomUUID().toString(), afterMove)
            .andExpect(status().isNotFound());

        // Revoking the field place grant hides the old occurrence too; old field token is revoked as well.
        long userRevision = jdbc.queryForObject("SELECT revision FROM app_users WHERE id=?", Long.class, field.id());
        fixture.call(HttpMethod.PUT, "/api/management/platform-users/" + field.id() + "/terminals/field", fixture.root, null,
            UUID.randomUUID().toString(), Map.of("role", "FIELD_OPERATOR", "tenant_ids", List.of(), "place_ids", List.of(),
                "device_ids", List.of(), "permissions", List.of(), "expected_revision", userRevision, "reason", "收回现场范围"))
            .andExpect(status().isOk());
        fixture.call(HttpMethod.GET, "/api/field/maintenance/records?mine=true", field.token(), null, null, null)
            .andExpect(status().isUnauthorized());
        String nextToken = fixture.login(field.username(), field.password(), "field");
        assertThat(body(fixture.call(HttpMethod.GET, "/api/field/maintenance/records?mine=true", nextToken, null, null, null)
            .andExpect(status().isOk())).path("total").asInt()).isZero();
        fixture.call(HttpMethod.GET, "/api/field/maintenance/records/" + recordId, nextToken, null, null, null)
            .andExpect(status().isNotFound());
        fixture.call(HttpMethod.GET, "/api/field/maintenance/records/" + recordId + "/photos/" + createdRecord.at("/photos/0/id").asText(),
            nextToken, null, null, null).andExpect(status().isNotFound());
    }

    private List<JsonNode> array(org.springframework.test.web.servlet.ResultActions result) throws Exception {
        JsonNode node = fixture.body(result);
        assertThat(node.isArray()).isTrue();
        var items = new ArrayList<JsonNode>();
        node.forEach(items::add);
        return items;
    }

    private JsonNode body(org.springframework.test.web.servlet.ResultActions result) throws Exception {
        return fixture.body(result);
    }

    private record PlatformUser(String id, String username, String password, String token) { }
    private record FieldAccount(String id, String username, String password, String token) { }

    private PlatformUser platformUser(String username, List<String> permissions, List<String> tenantIds) throws Exception {
        String initial = "Init-" + UUID.randomUUID(), password = "User-" + UUID.randomUUID();
        var created = fixture.body(fixture.call(HttpMethod.POST, "/api/management/platform-users", fixture.root, null,
            UUID.randomUUID().toString(), Map.of("username", username, "name", username, "initial_password", initial,
                "permissions", permissions, "tenant_ids", tenantIds)).andExpect(status().isOk()));
        String id = created.path("id").asText();
        String token = fixture.login(username, initial, "management");
        fixture.call(HttpMethod.POST, "/api/auth/change-password", token, null, null,
            Map.of("current_password", initial, "new_password", password)).andExpect(status().isNoContent());
        token = fixture.login(username, password, "management");
        return new PlatformUser(id, username, password, token);
    }

    private FieldAccount fieldOperator(String username, List<String> tenantIds, List<String> placeIds,
                                       List<String> permissions) throws Exception {
        String initial = "Init-" + UUID.randomUUID(), password = "Field-" + UUID.randomUUID();
        var created = fixture.body(fixture.call(HttpMethod.POST, "/api/management/platform-users", fixture.root, null,
            UUID.randomUUID().toString(), Map.of("username", username, "name", username, "initial_password", initial,
                "permissions", List.of("device:read"), "tenant_ids", tenantIds)).andExpect(status().isOk()));
        String id = created.path("id").asText();
        String management = fixture.login(username, initial, "management");
        fixture.call(HttpMethod.POST, "/api/auth/change-password", management, null, null,
            Map.of("current_password", initial, "new_password", password)).andExpect(status().isNoContent());
        var grant = new HashMap<String, Object>();
        grant.put("role", "FIELD_OPERATOR"); grant.put("tenant_ids", placeIds.isEmpty() ? tenantIds : List.of()); grant.put("place_ids", placeIds);
        grant.put("device_ids", List.of()); grant.put("permissions", permissions);
        grant.put("expected_revision", 1); grant.put("reason", "现场维护");
        fixture.call(HttpMethod.PUT, "/api/management/platform-users/" + id + "/terminals/field", fixture.root, null,
            "field-grant", grant).andExpect(status().isOk());
        return new FieldAccount(id, username, password, fixture.login(username, password, "field"));
    }

    private Map<String, Object> installed(String serial, String place) {
        var input = new LinkedHashMap<String, Object>();
        input.put("source", "LEGACY_REALTIME"); input.put("name", "Maintenance smoke"); input.put("serial", serial);
        input.put("place_id", place); input.put("legacy_profile_id", profile); input.put("address", "现场安装位置");
        return input;
    }

    private void resetOptions() {
        jdbc.update("DELETE FROM maintenance_options");
        option("reason-device-fault", "REPLACE", "设备故障", true, false, 10);
        option("reason-device-lost", "REPLACE", "设备丢失", false, false, 20);
        option("reason-human-damage", "REPLACE", "人为破坏", false, false, 30);
        option("reason-other", "REPLACE", "其他", false, false, 40);
        option("maintenance-replace-battery", "MAINTENANCE", "更换电池", false, false, 10);
        option("maintenance-refill-battery", "MAINTENANCE", "补装电池", false, false, 20);
        option("maintenance-clean", "MAINTENANCE", "清洁设备", false, false, 30);
        option("maintenance-refix", "MAINTENANCE", "重新固定", false, false, 40);
        option("maintenance-reinstall", "MAINTENANCE", "重新安装", false, false, 50);
        option("maintenance-test", "MAINTENANCE", "设备测试", false, false, 60);
        option("maintenance-inspect", "MAINTENANCE", "现场检查", false, false, 70);
        option("maintenance-other", "MAINTENANCE", "其他", false, true, 80);
    }

    private void option(String id, String kind, String name, boolean isDefault, boolean requiresNote, int sortOrder) {
        jdbc.update("INSERT INTO maintenance_options(id,kind,name,revision,is_default,requires_note,enabled,sort_order,"
                + "built_in,deleted,created_at) VALUES(?,?,?,1,?,?,TRUE,?,TRUE,FALSE,CURRENT_TIMESTAMP)",
            id, kind, name, isDefault, requiresNote, sortOrder);
    }
}
