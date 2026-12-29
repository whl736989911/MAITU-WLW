package com.fireplatform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.alarm.AlarmLifecycle;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.product.JsonPointerParser;
import java.time.OffsetDateTime;
import java.util.ArrayList;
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
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.support.TransactionTemplate;

/** 067/069/070: archived old-device alarm handoff for property and the field pending-count hint. */
@SpringBootTest(properties={"app.roles=all","app.generic-ingest-enabled=true","app.storage=h2-dev","app.task-poll-ms=60000",
    "spring.datasource.url=jdbc:h2:mem:oldalarmhandoff;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1;LOCK_TIMEOUT=10000"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class OldAlarmHandoffIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry registry) { IngestionIntegrationTest.environment(registry); }

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired Bootstrap bootstrap;
    @Autowired JsonPointerParser parser;
    @Autowired AlarmLifecycle lifecycle;

    IngestionIntegrationTest f;
    TransactionTemplate tx;

    @BeforeEach void reset() throws Exception {
        f = new IngestionIntegrationTest();
        f.mvc = mvc; f.json = json; f.jdbc = jdbc; f.bootstrap = bootstrap; f.parser = parser;
        f.reset();
        jdbc.update("DELETE FROM alarm_change_outbox");
        jdbc.update("DELETE FROM alarm_change_heads");
        tx = new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
    }

    @Test void archivedOldDeviceKeepsOldAlarmForPropertyButHidesArchiveStatusAndNewArchiveAlarm() throws Exception {
        String customer = customerToken();
        String oldPlace = place("旧点位"), otherPlace = place("其他点位");
        String pointId = point(oldPlace, "旧点位地址");
        OffsetDateTime installAt = OffsetDateTime.parse("2025-12-01T00:00:00Z");
        jdbc.update("UPDATE devices SET place_id=?, address='旧点位地址', assignment_kind='POINT' WHERE tenant_id='tenant-a' AND id='device-a'", oldPlace);
        assignment("device-a", "POINT", pointId, oldPlace, "旧点位地址", installAt, "BASELINE", "op-install");

        String oldAlarm = fire("device-a", OffsetDateTime.parse("2026-01-01T00:00:00Z"));
        assertThat(jdbc.queryForMap("SELECT location_kind,point_id,place_id,address FROM alarms WHERE id=?", oldAlarm))
            .containsEntry("location_kind", "POINT").containsEntry("point_id", pointId).containsEntry("place_id", oldPlace);

        // Same archive/point boundary state as a completed in-place replacement (SwapTransaction contract).
        OffsetDateTime swapAt = OffsetDateTime.parse("2026-01-01T01:00:00Z");
        replaceWithArchivedOldDevice(pointId, oldPlace, "旧点位地址", swapAt);
        String archiveAlarm = fire("device-a", OffsetDateTime.parse("2026-01-01T02:00:00Z"));
        String newDeviceAlarm = fire("device-new", OffsetDateTime.parse("2026-01-01T03:00:00Z"));
        assertThat(jdbc.queryForMap("SELECT location_kind,point_id,place_id FROM alarms WHERE id=?", archiveAlarm))
            .containsEntry("location_kind", "ARCHIVE").containsEntry("point_id", null).containsEntry("place_id", null);

        // Property still sees old alarm (at its occurrence point) and the new device's normal alarm, never archive-only facts.
        var pending = f.body(f.call(HttpMethod.GET, "/api/customer/alarm-workbench?group_view=PENDING&page=1&size=20", customer, null, null, null)
            .andExpect(status().isOk()).andExpect(jsonPath("$.total").value(2)));
        assertThat(itemIds(pending)).containsExactlyInAnyOrder(oldAlarm, newDeviceAlarm);
        f.call(HttpMethod.GET, "/api/customer/alarms/" + oldAlarm, customer, null, null, null)
            .andExpect(status().isOk()).andExpect(jsonPath("$.response_state").value("UNHANDLED")).andExpect(jsonPath("$.address").value("旧点位地址"));
        f.call(HttpMethod.GET, "/api/customer/alarms/" + archiveAlarm, customer, null, null, null).andExpect(status().isNotFound());

        // Archived device current status / device alarms are closed to property; old alarm is not transferred to the new device.
        f.call(HttpMethod.GET, "/api/customer/devices/device-a", customer, null, null, null).andExpect(status().isNotFound());
        f.call(HttpMethod.GET, "/api/customer/devices/device-a/alarms?page=1&size=20", customer, null, null, null).andExpect(status().isNotFound());
        var newDeviceAlarms = f.body(f.call(HttpMethod.GET, "/api/customer/devices/device-new/alarms?page=1&size=20", customer, null, null, null)
            .andExpect(status().isOk()));
        assertThat(itemIds(newDeviceAlarms)).containsExactly(newDeviceAlarm);

        // Property can still review the old alarm; archive-located new alarm cannot be targeted.
        f.call(HttpMethod.POST, "/api/customer/alarms/" + archiveAlarm + "/review", customer, null, UUID.randomUUID().toString(),
            Map.of("expected_revision", 0, "conclusion", "TRUE_FIRE")).andExpect(status().isNotFound());
        f.call(HttpMethod.POST, "/api/customer/alarms/" + oldAlarm + "/review", customer, null, UUID.randomUUID().toString(),
            Map.of("expected_revision", 0, "conclusion", "TRUE_FIRE", "remark", "旧警交接复核")).andExpect(status().isOk())
            .andExpect(jsonPath("$.response_state").value("HANDLED")).andExpect(jsonPath("$.conclusion").value("TRUE_FIRE"));
        var history = f.body(f.call(HttpMethod.GET, "/api/customer/alarms/" + oldAlarm + "/review-history", customer, null, null, null).andExpect(status().isOk()));
        assertThat(history.at("/items").size()).isOne();
        assertThat(history.at("/items/0/action").asText()).isEqualTo("REVIEW");
        assertThat(history.at("/items/0/actor_label").asText()).isEqualTo("本人");
        f.call(HttpMethod.GET, "/api/customer/alarms/" + oldAlarm, customer, null, null, null)
            .andExpect(status().isOk()).andExpect(jsonPath("$.response_state").value("HANDLED"));

        var remaining = f.body(f.call(HttpMethod.GET, "/api/customer/alarm-workbench?group_view=PENDING&page=1&size=20", customer, null, null, null)
            .andExpect(status().isOk()).andExpect(jsonPath("$.total").value(1)));
        assertThat(itemIds(remaining)).containsExactly(newDeviceAlarm);

        // Authorized management still sees special-position archive fires (069); property never does.
        var managementAll = f.body(f.call(HttpMethod.GET, "/api/management/alarm-workbench?group_view=ALL&page=1&size=20", f.root, "tenant-a", null, null)
            .andExpect(status().isOk()));
        assertThat(itemIds(managementAll)).contains(archiveAlarm, oldAlarm, newDeviceAlarm);

        // Revoking the property's place coverage removes even the old alarm on the next read.
        String customerId = jdbc.queryForObject("SELECT id FROM app_users WHERE username='customer-a' AND tenant_id='tenant-a'", String.class);
        jdbc.update("DELETE FROM user_device_scope_places WHERE user_id=? AND tenant_id='tenant-a'", customerId);
        assertThat(jdbc.update("UPDATE user_device_scopes SET mode='PLACE_SUBTREE' WHERE user_id=? AND tenant_id='tenant-a'", customerId)).isOne();
        jdbc.update("INSERT INTO user_device_scope_places(user_id,tenant_id,place_id) VALUES (?,'tenant-a',?)", customerId, otherPlace);
        f.call(HttpMethod.GET, "/api/customer/alarms/" + oldAlarm, customer, null, null, null).andExpect(status().isNotFound());
        var revoked = f.body(f.call(HttpMethod.GET, "/api/customer/alarm-workbench?group_view=ALL&page=1&size=20", customer, null, null, null)
            .andExpect(status().isOk()));
        assertThat(itemIds(revoked)).isEmpty();
    }

    @Test void fieldPendingFireCountReturnsOnlyCountAndNeverGrantsAlarmDetailOrReview() throws Exception {
        String oldPlace = place("现场旧点位");
        String pointId = point(oldPlace, "现场旧点位地址");
        jdbc.update("UPDATE devices SET place_id=?, address='现场旧点位地址', assignment_kind='POINT' WHERE tenant_id='tenant-a' AND id='device-a'", oldPlace);
        assignment("device-a", "POINT", pointId, oldPlace, "现场旧点位地址", OffsetDateTime.parse("2025-12-01T00:00:00Z"), "BASELINE", "op-field-install");
        fieldUser("field-op", "FIELD_OPERATOR", "tenant-a");
        fieldUser("field-reader", "FIELD_READER", "tenant-a");

        String first = fire("device-a", OffsetDateTime.parse("2026-01-01T00:00:00Z"));
        String second = fire("device-a", OffsetDateTime.parse("2026-01-02T00:00:00Z"));
        tx.executeWithoutResult(status -> {
            jdbc.queryForObject("SELECT id FROM devices WHERE tenant_id='tenant-a' AND id='device-a' FOR UPDATE", String.class);
            lifecycle.fire("tenant-a", "device-a", "园区A烟感01", "现场旧点位地址", OffsetDateTime.parse("2026-01-03T00:00:00Z"), null, true);
        });

        JsonNode fieldLogin = f.body(f.call(HttpMethod.POST, "/api/auth/login", null, null, null,
            Map.of("username", "field-op", "password", IngestionIntegrationTest.PASSWORD, "audience", "field")).andExpect(status().isOk()));
        assertThat(fieldLogin.get("permissions").size()).isEqualTo(4);
        assertThat(fieldLogin.get("permissions").toString()).contains("device:read", "device:write", "maintenance:read", "maintenance:write").doesNotContain("alarm:");

        String field = fieldLogin.get("access_token").asText();
        var countBody = f.body(f.call(HttpMethod.GET, "/api/field/devices/device-a/pending-fire-count", field, null, null, null)
            .andExpect(status().isOk()).andExpect(jsonPath("$.count").value(2)));
        assertThat(countBody.size()).isOne();
        assertThat(countBody.toString()).doesNotContain("现场旧点位地址", first, second);
        assertThat(countBody.has("items")).isFalse();

        // Replacement permission is not alarm read/detail/review authority.
        f.call(HttpMethod.GET, "/api/customer/alarms", field, null, null, null).andExpect(status().isForbidden());
        f.call(HttpMethod.GET, "/api/customer/alarms/" + first, field, null, null, null).andExpect(status().isForbidden());
        f.call(HttpMethod.POST, "/api/customer/alarms/" + first + "/review", field, null, UUID.randomUUID().toString(),
            Map.of("expected_revision", 0, "conclusion", "TRUE_FIRE")).andExpect(status().isForbidden());
        f.call(HttpMethod.GET, "/api/management/devices/device-a/alarms?page=1&size=20", field, null, null, null).andExpect(status().isForbidden());
        f.call(HttpMethod.GET, "/api/field/devices/missing/pending-fire-count", field, null, null, null).andExpect(status().isNotFound());
        f.call(HttpMethod.GET, "/api/field/devices/device-b/pending-fire-count", field, null, null, null).andExpect(status().isNotFound());
        f.call(HttpMethod.GET, "/api/field/devices/device-a/pending-fire-count?tenant_id=tenant-a", field, null, null, null).andExpect(status().isBadRequest());

        String reader = f.login("field-reader", IngestionIntegrationTest.PASSWORD, "field");
        f.call(HttpMethod.GET, "/api/field/devices/device-a/pending-fire-count", reader, null, null, null).andExpect(status().isForbidden());

        // Property review updates the shared pending state; the field hint follows it without gaining review rights.
        String customer = customerToken();
        f.call(HttpMethod.POST, "/api/customer/alarms/" + first + "/review", customer, null, UUID.randomUUID().toString(),
            Map.of("expected_revision", 0, "conclusion", "TRUE_FIRE")).andExpect(status().isOk());
        f.call(HttpMethod.GET, "/api/field/devices/device-a/pending-fire-count", field, null, null, null)
            .andExpect(status().isOk()).andExpect(jsonPath("$.count").value(1));

        // After the swap the old device is ARCHIVE: the swap grant alone no longer reaches its status/count.
        OffsetDateTime swapAt = OffsetDateTime.parse("2026-01-04T00:00:00Z");
        replaceWithArchivedOldDevice(pointId, oldPlace, "现场旧点位地址", swapAt);
        String archiveAlarm = fire("device-a", OffsetDateTime.parse("2026-01-04T01:00:00Z"));
        f.call(HttpMethod.GET, "/api/field/devices/device-a/pending-fire-count", field, null, null, null).andExpect(status().isNotFound());
        jdbc.update("INSERT INTO lookup_permissions(user_id,audience,permission) VALUES ('field-op','field','installation:archive')");
        var archivedCount = f.body(f.call(HttpMethod.GET, "/api/field/devices/device-a/pending-fire-count", field, null, null, null)
            .andExpect(status().isOk()).andExpect(jsonPath("$.count").value(2)));
        assertThat(archivedCount.size()).isOne();
        assertThat(archivedCount.toString()).doesNotContain(archiveAlarm, first, second);
        f.call(HttpMethod.POST, "/api/customer/alarms/" + archiveAlarm + "/review", field, null, UUID.randomUUID().toString(),
            Map.of("expected_revision", 0, "conclusion", "TRUE_FIRE")).andExpect(status().isForbidden());
    }

    private String customerToken() throws Exception {
        String initial = f.login("customer-a", IngestionIntegrationTest.INITIAL, "customer");
        f.call(HttpMethod.POST, "/api/auth/change-password", initial, null, null,
            Map.of("current_password", IngestionIntegrationTest.INITIAL, "new_password", IngestionIntegrationTest.PASSWORD)).andExpect(status().isNoContent());
        return f.login("customer-a", IngestionIntegrationTest.PASSWORD, "customer");
    }

    private String place(String name) throws Exception {
        return f.body(f.call(HttpMethod.POST, "/api/management/places", f.root, "tenant-a", UUID.randomUUID().toString(),
            Map.of("name", name)).andExpect(status().isOk())).get("id").asText();
    }

    private String point(String place, String address) throws Exception {
        String id = "point-" + UUID.randomUUID();
        jdbc.update("INSERT INTO installation_points(id,tenant_id,place_id,address,locked,revision) VALUES (?, 'tenant-a', ?, ?, FALSE, 0)", id, place, address);
        return id;
    }

    private void assignment(String device, String kind, String point, String place, String address, OffsetDateTime startedAt, String action, String operation) {
        jdbc.update("INSERT INTO device_assignments(id,tenant_id,device_id,kind,point_id,place_id,address,started_at,action,operation_id) VALUES (?,?,?,?,?,?,?,?,?,?)",
            "asg-" + UUID.randomUUID(), "tenant-a", device, kind, point, place, address, startedAt, action, operation);
    }

    private void replaceWithArchivedOldDevice(String point, String place, String address, OffsetDateTime swapAt) {
        jdbc.update("UPDATE device_assignments SET ended_at=?, current_slot=NULL WHERE tenant_id='tenant-a' AND device_id='device-a' AND current_slot=1", swapAt);
        jdbc.update("UPDATE devices SET assignment_kind='ARCHIVE', place_id=NULL, address='' WHERE tenant_id='tenant-a' AND id='device-a'");
        assignment("device-a", "ARCHIVE", null, null, null, swapAt, "REPLACE_OUT", "op-replace");
        jdbc.update("INSERT INTO devices(id,tenant_id,name,device_eui,model,address,physical_state,is_simulated,integration_state,place_id,assignment_kind) "
            + "VALUES ('device-new','tenant-a','新更换烟感','fixture-new','legacy-model',?,'NORMAL',FALSE,'LEGACY_UNVERIFIED',?,'POINT')", address, place);
        assignment("device-new", "POINT", point, place, address, swapAt, "REPLACE_IN", "op-replace");
    }

    private String fire(String device, OffsetDateTime at) {
        return tx.execute(status -> {
            jdbc.queryForObject("SELECT id FROM devices WHERE tenant_id='tenant-a' AND id=? FOR UPDATE", String.class, device);
            return lifecycle.fire("tenant-a", device, device, "旧点位地址", at);
        });
    }

    private void fieldUser(String userId, String role, String tenant) {
        jdbc.update("INSERT INTO app_users(id,username,display_name,user_type,tenant_id,password_hash,must_change_password,enabled) "
            + "SELECT ?, ?, ?, 'PLATFORM', NULL, password_hash, FALSE, TRUE FROM app_users WHERE id='bootstrap-admin'", userId, userId, userId);
        jdbc.update("INSERT INTO lookup_roles(user_id,audience,role_code) VALUES (?, 'field', ?)", userId, role);
        jdbc.update("INSERT INTO lookup_grants(user_id,audience,tenant_id,kind,target_id,place_id,device_id) VALUES (?, 'field', ?, 'TENANT', ?, NULL, NULL)", userId, tenant, tenant);
    }

    private static List<String> itemIds(JsonNode result) {
        List<String> ids = new ArrayList<>();
        result.at("/items").forEach(item -> ids.add(item.get("id").asText()));
        return ids;
    }
}
