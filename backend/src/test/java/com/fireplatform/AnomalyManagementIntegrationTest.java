package com.fireplatform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.product.JsonPointerParser;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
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

@SpringBootTest(properties = {"app.roles=all", "app.generic-ingest-enabled=true", "app.storage=h2-dev",
    "app.task-poll-ms=60000", "spring.datasource.url=jdbc:h2:mem:anomalytests;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class AnomalyManagementIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry r) { IngestionIntegrationTest.environment(r); }
    @Autowired MockMvc mvc; @Autowired ObjectMapper json; @Autowired JdbcTemplate jdbc; @Autowired Bootstrap bootstrap; @Autowired JsonPointerParser parser;
    IngestionIntegrationTest f;
    private static final OffsetDateTime T = OffsetDateTime.parse("2026-10-22T00:00:00Z");

    @BeforeEach void reset() throws Exception {
        f = new IngestionIntegrationTest();
        f.mvc = mvc; f.json = json; f.jdbc = jdbc; f.bootstrap = bootstrap; f.parser = parser;
        f.reset();
    }

    @AfterEach void unlink() { jdbc.update("DELETE FROM maintenance_record_anomalies"); }

    private void fault(String id, String tenant, String device, String code, OffsetDateTime observed) {
        jdbc.update("INSERT INTO legacy_ingest_events(id,tenant_id,device_id,kind,method,params_json,business_code,observed_at,created_at) "
            + "VALUES(?,?,?,'FAULT','thing.event.faults',?,?,?,?)", id, tenant, device,
            "{\"deviceStateCode\":\"" + code + "\"}", code, observed, observed);
    }

    private void offline(String id, String tenant, String device, OffsetDateTime observed) {
        jdbc.update("INSERT INTO legacy_ingest_events(id,tenant_id,device_id,kind,method,params_json,observed_at,created_at) "
            + "VALUES(?,?,?,'OFFLINE','offline.scan','{}',?,?)", id, tenant, device, observed, observed);
    }

    private JsonNode get(String path, String token, String tenant) throws Exception {
        return f.body(f.call(HttpMethod.GET, path, token, tenant, null, null).andExpect(status().isOk()));
    }

    private JsonNode post(String path, String token, String tenant, Object body) throws Exception {
        return f.body(f.call(HttpMethod.POST, path, token, tenant, null, body));
    }

    private static JsonNode byType(JsonNode anomalies, String typeKey) {
        for (JsonNode item : anomalies) if (typeKey.equals(item.get("type_key").asText())) return item;
        throw new AssertionError("Missing anomaly type " + typeKey + " in " + anomalies);
    }

    @Test void currentAnomaliesGroupByDeviceAndTypeWithIndependentTimesAndIgnoreManualDisposition() throws Exception {
        fault("cur-1", "tenant-a", "device-a", "1002003", T);
        fault("cur-2", "tenant-a", "device-a", "1002003", T.plusMinutes(3));
        fault("cur-3", "tenant-a", "device-a", "1002027", T.plusMinutes(1));
        fault("cur-4", "tenant-a", "device-a", "1002027", T.plusMinutes(4));
        fault("cur-b", "tenant-b", "device-b", "1002003", T);
        jdbc.update("INSERT INTO duty_fault_handlings(tenant_id,event_id,handled,updated_by,updated_at) VALUES('tenant-a','cur-1',TRUE,'bootstrap-admin',?)", T);
        var body = get("/api/management/duty/anomalies/current-devices?scope_selected=true&scope_tenant_ids=tenant-a", f.root, "tenant-a");
        assertThat(body.get("total").asInt()).isEqualTo(1);
        var device = body.at("/items/0");
        assertThat(device.get("device_id").asText()).isEqualTo("device-a");
        assertThat(device.get("anomalies").size()).isEqualTo(2);
        var tamper = byType(device.get("anomalies"), "FAULT:1002003");
        assertThat(tamper.get("origin").asText()).isEqualTo("REPORTED");
        assertThat(tamper.get("occurrence_count").asInt()).isEqualTo(2);
        assertThat(OffsetDateTime.parse(tamper.get("first_at").asText())).isEqualTo(T);
        assertThat(OffsetDateTime.parse(tamper.get("latest_at").asText())).isEqualTo(T.plusMinutes(3));
        assertThat(tamper.get("recovered").asBoolean()).isFalse();
        var lowBattery = byType(device.get("anomalies"), "LOW_BATTERY");
        assertThat(lowBattery.get("type_label").asText()).isEqualTo("低电量");
        assertThat(lowBattery.get("occurrence_count").asInt()).isEqualTo(2);
        assertThat(OffsetDateTime.parse(lowBattery.get("first_at").asText())).isEqualTo(T.plusMinutes(1));
        assertThat(OffsetDateTime.parse(lowBattery.get("latest_at").asText())).isEqualTo(T.plusMinutes(4));
    }

    @Test void historyDefaultsToOverlapAndSupportsNewModeWithBeijingInclusiveDates() throws Exception {
        fault("hist-may", "tenant-a", "device-a", "1002003", OffsetDateTime.parse("2026-05-24T16:00:00Z"));
        fault("hist-july", "tenant-a", "device-a", "1002003", OffsetDateTime.parse("2026-07-02T16:00:00Z"));
        fault("hist-july1", "tenant-a", "device-a", "1002004", OffsetDateTime.parse("2026-06-30T16:00:00Z"));
        String base = "/api/management/duty/anomalies?scope_selected=true&scope_tenant_ids=tenant-a";
        var juneExists = get(base + "&date_from=2026-06-01&date_to=2026-06-30", f.root, "tenant-a");
        assertThat(juneExists.get("total").asInt()).isEqualTo(1);
        assertThat(juneExists.at("/items/0/type_key").asText()).isEqualTo("FAULT:1002003");
        assertThat(juneExists.at("/items/0/occurrence_count").asInt()).isEqualTo(2);
        var juneNew = get(base + "&date_from=2026-06-01&date_to=2026-06-30&mode=NEW", f.root, "tenant-a");
        assertThat(juneNew.get("total").asInt()).isZero();
        var summerNew = get(base + "&date_from=2026-05-01&date_to=2026-07-31&mode=NEW", f.root, "tenant-a");
        assertThat(summerNew.get("total").asInt()).isEqualTo(2);
        var julyNew = get(base + "&from=2026-06-30T16:00:00Z&to=2026-07-31T16:00:00Z&mode=NEW", f.root, "tenant-a");
        assertThat(julyNew.get("total").asInt()).isEqualTo(1);
        assertThat(julyNew.at("/items/0/type_key").asText()).isEqualTo("FAULT:1002004");
        f.call(HttpMethod.GET, base + "&mode=UNKNOWN", f.root, "tenant-a", null, null).andExpect(status().isBadRequest());
        f.call(HttpMethod.GET, base + "&date_from=2026-07-01&date_to=2026-06-01", f.root, "tenant-a", null, null).andExpect(status().isBadRequest());
        f.call(HttpMethod.GET, base + "&date_from=2026-07-01&from=2026-07-01T00:00:00Z", f.root, "tenant-a", null, null).andExpect(status().isBadRequest());
    }

    @Test void offlineUsesRuleOriginAndNextValidReportRecoverySeparateFromReportedFaults() throws Exception {
        offline("off-1", "tenant-a", "device-a", T);
        fault("after-off", "tenant-a", "device-a", "1002003", T.plusHours(2));
        offline("off-2", "tenant-a", "device-a", T.plusHours(3));
        var body = get("/api/management/duty/anomalies?scope_selected=true&scope_tenant_ids=tenant-a", f.root, "tenant-a");
        assertThat(body.get("total").asInt()).isEqualTo(3);
        var offlineFirst = body.get("items").findValues("type_key").stream().filter(v -> v.asText().equals("OFFLINE")).toList();
        assertThat(offlineFirst).hasSize(2);
        var recovered = java.util.stream.StreamSupport.stream(body.get("items").spliterator(), false)
            .filter(item -> item.get("type_key").asText().equals("OFFLINE") && item.get("recovered").asBoolean()).findFirst().orElseThrow();
        assertThat(recovered.get("origin").asText()).isEqualTo("RULE");
        assertThat(OffsetDateTime.parse(recovered.get("recovered_at").asText())).isEqualTo(T.plusHours(2));
        var current = java.util.stream.StreamSupport.stream(body.get("items").spliterator(), false)
            .filter(item -> item.get("type_key").asText().equals("OFFLINE") && !item.get("recovered").asBoolean()).findFirst().orElseThrow();
        assertThat(OffsetDateTime.parse(current.get("first_at").asText())).isEqualTo(T.plusHours(3));
        assertThat(body.get("items").findValues("type_key").stream().anyMatch(v -> v.asText().equals("FAULT:1002003"))).isTrue();
    }

    @Test void legacyHandlingIsReadOnlyAndPreservesHistoryActorAndNote() throws Exception {
        fault("old-evt", "tenant-a", "device-a", "1002003", T);
        jdbc.update("INSERT INTO duty_fault_handlings(tenant_id,event_id,handled,note,revision,updated_by,updated_at) VALUES('tenant-a','old-evt',TRUE,'历史备注',1,'bootstrap-admin',?)", T);
        jdbc.update("INSERT INTO duty_fault_handling_history(id,tenant_id,event_id,actor_id,handled,note,revision,created_at) VALUES('old-h1','tenant-a','old-evt','bootstrap-admin',TRUE,'历史备注',1,?)", T);
        f.call(HttpMethod.POST, "/api/management/duty/faults/old-evt/handling", f.root, "tenant-a", null,
            Map.of("expected_revision", 1, "handled", false, "note", "不应写入")).andExpect(status().isMethodNotAllowed())
            .andExpect(jsonPath("$.code").value("FAULT_HANDLING_READ_ONLY"));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM duty_fault_handlings WHERE event_id='old-evt' AND handled=TRUE", Integer.class)).isOne();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM duty_fault_handling_history WHERE event_id='old-evt'", Integer.class)).isOne();
        var history = get("/api/management/duty/anomalies/old-evt/handling-history?scope_selected=true&scope_tenant_ids=tenant-a", f.root, "tenant-a");
        assertThat(history).hasSize(1);
        assertThat(history.at("/0/note").asText()).isEqualTo("历史备注");
        assertThat(history.at("/0/updated_by").asText()).isEqualTo("bootstrap-admin");
        assertThat(history.at("/0/handled").asBoolean()).isTrue();
        var legacy = get("/api/management/duty/faults/old-evt/handling-history?scope_selected=true&scope_tenant_ids=tenant-a", f.root, "tenant-a");
        assertThat(legacy).hasSize(1);
        assertThat(legacy.at("/0/note").asText()).isEqualTo("历史备注");
    }

    @Test void maintenanceRecordLinksMultipleAnomaliesWithoutClearingFaults() throws Exception {
        fault("link-1", "tenant-a", "device-a", "1002003", T);
        fault("link-2", "tenant-a", "device-a", "1002027", T.plusMinutes(1));
        fault("link-foreign", "tenant-b", "device-b", "1002003", T);
        jdbc.update("INSERT INTO field_maintenance_records(id,tenant_id,tenant_name,kind,device_id,note) VALUES('maint-rec-1','tenant-a','单位A','ADD','device-a','换电并检查')");
        String path = "/api/management/maintenance/records/maint-rec-1/anomalies";
        var linked = post(path, f.root, "tenant-a", Map.of("anomaly_ids", List.of("link-1", "link-2")));
        assertThat(linked.get("anomalies").size()).isEqualTo(2);
        var replay = post(path, f.root, "tenant-a", Map.of("anomaly_ids", List.of("link-1", "link-2")));
        assertThat(replay.get("anomalies").size()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM maintenance_record_anomalies WHERE record_id='maint-rec-1'", Integer.class)).isEqualTo(2);
        var records = get("/api/management/maintenance/records?scope_selected=true&scope_tenant_ids=tenant-a", f.root, "tenant-a");
        var record = java.util.stream.StreamSupport.stream(records.get("items").spliterator(), false)
            .filter(item -> item.get("id").asText().equals("maint-rec-1")).findFirst().orElseThrow();
        assertThat(record.get("note").asText()).isEqualTo("换电并检查");
        assertThat(record.get("anomalies").size()).isEqualTo(2);
        var current = get("/api/management/duty/anomalies/current-devices?scope_selected=true&scope_tenant_ids=tenant-a", f.root, "tenant-a");
        assertThat(current.at("/items/0/anomalies").size()).isEqualTo(2);
        assertThat(current.at("/items/0/anomalies").findValuesAsText("recovered")).containsOnly("false");
        f.call(HttpMethod.POST, path, f.root, "tenant-a", null, Map.of("anomaly_ids", List.of("link-foreign"))).andExpect(status().isForbidden());
        f.call(HttpMethod.POST, path, f.root, "tenant-a", null, Map.of("anomaly_ids", List.of("missing-anomaly"))).andExpect(status().isForbidden());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM duty_fault_handling_history", Integer.class)).isZero();
    }

    @Test void customerReadsOwnTenantAnomaliesAndSpecialLocationEventsStayHidden() throws Exception {
        fault("cust-normal", "tenant-a", "device-a", "1002027", T);
        fault("cust-special", "tenant-a", "device-a", "1002003", T.plusMinutes(1));
        jdbc.update("UPDATE legacy_ingest_events SET location_kind='MAINTENANCE',location_address='维护位' WHERE id='cust-special'");
        fault("cust-foreign", "tenant-b", "device-b", "1002003", T);
        String customer = f.login("customer-a", IngestionIntegrationTest.INITIAL, "customer");
        f.call(HttpMethod.POST, "/api/auth/change-password", customer, null, null,
            Map.of("current_password", IngestionIntegrationTest.INITIAL, "new_password", IngestionIntegrationTest.PASSWORD)).andExpect(status().isNoContent());
        customer = f.login("customer-a", IngestionIntegrationTest.PASSWORD, "customer");
        var own = get("/api/customer/duty/anomalies/current-devices?scope_selected=true&scope_tenant_ids=tenant-a", customer, null);
        assertThat(own.get("total").asInt()).isEqualTo(1);
        assertThat(own.at("/items/0/anomalies").size()).isEqualTo(1);
        assertThat(own.at("/items/0/anomalies/0/type_key").asText()).isEqualTo("LOW_BATTERY");
        f.call(HttpMethod.GET, "/api/customer/duty/anomalies/current-devices?scope_selected=true&scope_tenant_ids=tenant-b", customer, null, null, null)
            .andExpect(status().isForbidden());
    }
}
