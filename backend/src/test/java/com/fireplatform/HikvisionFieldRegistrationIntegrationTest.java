package com.fireplatform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.hikvision.HikvisionClient;
import com.fireplatform.hikvision.HikvisionConfigService;
import com.fireplatform.product.JsonPointerParser;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.http.HttpMethod;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.ResultActions;

@SpringBootTest(properties={"app.roles=all","fire.hikvision.enabled=false","app.storage=h2-dev",
    "spring.datasource.url=jdbc:h2:mem:hikvision-field-registration;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class HikvisionFieldRegistrationIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry registry) {
        IngestionIntegrationTest.environment(registry);
    }
    @Autowired org.springframework.test.web.servlet.MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired Bootstrap bootstrap;
    @Autowired JsonPointerParser parser;
    @Autowired HikvisionClient client;
    @SpyBean HikvisionConfigService configuration;
    IngestionIntegrationTest fixture;
    HttpServer server;
    AtomicInteger adds;
    AtomicInteger lookups;
    AtomicInteger addStatus;
    AtomicReference<String> addDeviceId;
    AtomicReference<String> lookupResponse;
    String fieldUser;
    String fieldToken;
    String unit = "unit-hik";

    @BeforeEach void setup() throws Exception {
        jdbc.update("DELETE FROM hikvision_registration_config");
        jdbc.update("DELETE FROM hikvision_registration_models");
        jdbc.update("DELETE FROM lookup_permissions");
        jdbc.update("DELETE FROM lookup_grants");
        jdbc.update("DELETE FROM lookup_roles");
        jdbc.update("DELETE FROM device_assignments");
        jdbc.update("DELETE FROM installation_points");
        jdbc.update("DELETE FROM hikvision_discovered_devices");
        fixture = new IngestionIntegrationTest();
        fixture.mvc = mvc; fixture.json = json; fixture.jdbc = jdbc; fixture.bootstrap = bootstrap; fixture.parser = parser;
        fixture.reset();
        adds = new AtomicInteger(); lookups = new AtomicInteger(); addStatus = new AtomicInteger(200);
        addDeviceId = new AtomicReference<>(); lookupResponse = new AtomicReference<>("{\"code\":\"0\",\"msg\":\"ok\",\"data\":{\"list\":[]}}");
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/artemis/api/device/v2/add", exchange -> {
            adds.incrementAndGet();
            exchange.getRequestBody().readAllBytes();
            int status = addStatus.get();
            String reply = status == 200
                ? "{\"code\":\"0\",\"msg\":\"ok\",\"data\":{\"deviceID\":\"" + addDeviceId.get() + "\"}}"
                : "{\"code\":\"503\",\"msg\":\"unavailable\",\"data\":{}}";
            byte[] body = reply.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(status, body.length);
            exchange.getResponseBody().write(body); exchange.close();
        });
        server.createContext("/artemis/api/device/v3/getDevice", exchange -> {
            lookups.incrementAndGet();
            exchange.getRequestBody().readAllBytes();
            byte[] body = lookupResponse.get().getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body); exchange.close();
        });
        server.start();
        String endpoint = "http://127.0.0.1:" + server.getAddress().getPort();
        client.configure(endpoint, "fixture-key", "fixture-secret");
        doReturn(new HikvisionConfigService.Runtime(endpoint, "fixture-key", "fixture-secret", true, 86400,
            "800235", true, 1, client.session())).when(configuration).refreshRuntime();
        fieldUser = "field-op";
        jdbc.update("INSERT INTO app_users(id,username,display_name,user_type,password_hash,must_change_password,enabled) "
            + "SELECT ?,?,?,'PLATFORM',password_hash,FALSE,TRUE FROM app_users WHERE id='bootstrap-admin'", fieldUser, fieldUser, "Field operator");
        jdbc.update("INSERT INTO lookup_roles(user_id,audience,role_code) VALUES (?,?,?)", fieldUser, "field", "FIELD_OPERATOR");
        jdbc.update("INSERT INTO lookup_grants(user_id,audience,tenant_id,kind,target_id) VALUES (?,?,?,?,?)",
            fieldUser, "field", "tenant-a", "TENANT", "tenant-a");
        fieldToken = fixture.login(fieldUser, IngestionIntegrationTest.PASSWORD, "field");
    }

    @AfterEach void stopServer() { if (server != null) server.stop(0); }

    private JsonNode body(ResultActions result) throws Exception {
        return json.readTree(result.andReturn().getResponse().getContentAsString());
    }

    private void configureDefaults() throws Exception {
        fixture.call(HttpMethod.PUT, "/api/management/hikvision/registration-config", fixture.root, null,
            "cfg-" + UUID.randomUUID(), Map.of("expected_revision", 0, "vendor_unit_id", unit)).andExpect(status().isOk());
        fixture.call(HttpMethod.POST, "/api/management/hikvision/registration-models", fixture.root, null,
            "model-" + UUID.randomUUID(), Map.of("model", "800235", "device_type", 600002, "communication_type", 1,
                "is_default", true)).andExpect(status().isOk());
    }

    private String oldDevice(String tenant, String placeId, String name, String serial, String address) {
        String id = "old-" + UUID.randomUUID(), point = "point-" + UUID.randomUUID();
        jdbc.update("INSERT INTO devices(id,tenant_id,name,device_eui,model,address,place_id,physical_state,is_simulated,integration_state,revision,identity_slot) "
                + "VALUES (?,?,?,?,?,?,?,'NORMAL',FALSE,'LEGACY_UNVERIFIED',0,'ACTIVE')",
            id, tenant, name, serial, "800235", address, placeId);
        jdbc.update("INSERT INTO installation_points(id,tenant_id,place_id,address,locked,revision) VALUES (?,?,?,?,FALSE,0)",
            point, tenant, placeId, address);
        jdbc.update("INSERT INTO device_assignments(id,tenant_id,device_id,kind,point_id,place_id,address,started_at,action,operation_id,current_slot) "
                + "VALUES (?,?,?,'POINT',?,?,?,CURRENT_TIMESTAMP,'BASELINE',?,1)",
            UUID.randomUUID().toString(), tenant, id, point, placeId, address, UUID.randomUUID().toString());
        return id;
    }

    private Map<String, Object> replacementBody(String serial, String tenantId, String placeId, String oldId) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("mode", "NEW_VENDOR"); body.put("driver_key", "HIKVISION_FIRECLOUD");
        body.put("external_serial", serial); body.put("device_name", "Field new smoke");
        body.put("device_model", "800235"); body.put("device_type", 600002); body.put("communication_type", 1);
        body.put("vendor_unit_id", unit); body.put("tenant_id", tenantId); body.put("place_id", placeId);
        body.put("original_device_id", oldId); body.put("expected_revision", 0); body.put("into_maintenance", true);
        return body;
    }

    private Map<String, Object> standaloneBody(String serial, String tenantId, String placeId, String address) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("mode", "NEW_VENDOR"); body.put("driver_key", "HIKVISION_FIRECLOUD");
        body.put("external_serial", serial); body.put("device_name", "Standalone smoke");
        body.put("device_model", "800235"); body.put("device_type", 600002); body.put("communication_type", 1);
        body.put("vendor_unit_id", unit); body.put("tenant_id", tenantId); body.put("place_id", placeId);
        body.put("location", address); body.put("latitude", 31.2); body.put("longitude", 121.4);
        return body;
    }

    @Test void fieldReplacementUsesOriginalUnitAndLandsMaintenanceSpareWithoutInstallOrOrdinaryMaintenance() throws Exception {
        configureDefaults();
        String oldId = oldDevice("tenant-a", fixture.placeId, "Old smoke", "old-" + UUID.randomUUID(), "Old room");
        String serial = "new-" + UUID.randomUUID();
        String external = "cloud-" + UUID.randomUUID();
        addDeviceId.set(external);

        JsonNode options = body(fixture.call(HttpMethod.GET,
            "/api/field/devices/registration-options?device_id=" + oldId, fieldToken, null, null, null)
            .andExpect(status().isOk()));
        assertThat(options.path("vendor_unit_id").asText()).isEqualTo(unit);
        assertThat(options.path("default_model").path("model").asText()).isEqualTo("800235");
        assertThat(options.path("models").size()).isEqualTo(1);
        assertThat(options.path("original").path("device_id").asText()).isEqualTo(oldId);
        assertThat(options.path("original").path("tenant_id").asText()).isEqualTo("tenant-a");

        fixture.call(HttpMethod.GET, "/api/field/devices/registration-options", fieldToken, "tenant-a", null, null)
            .andExpect(status().isForbidden());
        fixture.call(HttpMethod.GET, "/api/management/hikvision/registration-config", fieldToken, null, null, null)
            .andExpect(status().isForbidden());

        Map<String, Object> forged = replacementBody(serial + "-forged", "tenant-b", fixture.placeId, oldId);
        fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, "forged-" + UUID.randomUUID(), forged)
            .andExpect(status().isBadRequest());
        assertThat(adds.get()).isZero();

        Map<String, Object> occupied = replacementBody("old-" + UUID.randomUUID(), "tenant-a", fixture.placeId, oldId);
        occupied.put("external_serial", jdbc.queryForObject("SELECT device_eui FROM devices WHERE id=?", String.class, oldId));
        fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, "occupied-" + UUID.randomUUID(), occupied)
            .andExpect(status().isConflict());
        assertThat(adds.get()).isZero();

        Map<String, Object> body = replacementBody(serial, "tenant-a", fixture.placeId, oldId);
        String key = "replace-" + UUID.randomUUID();
        JsonNode created = body(fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, key, body)
            .andExpect(status().isOk()));
        String registrationId = created.path("registration").path("id").asText();
        String deviceId = created.path("registration").path("device_id").asText();
        assertThat(created.path("registration").path("status").asText()).isEqualTo("COMMISSIONED");
        assertThat(created.path("registration").path("cloud_state").asText()).isEqualTo("SUCCEEDED");
        assertThat(deviceId).isNotBlank();
        assertThat(adds.get()).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT assignment_kind FROM devices WHERE id=?", String.class, deviceId)).isEqualTo("MAINTENANCE");
        assertThat(jdbc.queryForObject("SELECT tenant_id FROM devices WHERE id=?", String.class, deviceId)).isEqualTo("tenant-a");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM device_assignments WHERE device_id=? AND current_slot=1 AND kind='MAINTENANCE' AND point_id IS NULL AND place_id IS NULL",
            Long.class, deviceId)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM device_place_history WHERE device_id=?", Long.class, deviceId)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM field_maintenance_records WHERE device_id=?", Long.class, deviceId)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM installation_points WHERE tenant_id='tenant-a'", Long.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT landing_kind FROM device_registrations WHERE id=?", String.class, registrationId)).isEqualTo("MAINTENANCE");
        assertThat(jdbc.queryForObject("SELECT replacement_device_id FROM device_registrations WHERE id=?", String.class, registrationId)).isEqualTo(oldId);

        JsonNode repeated = body(fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, "repeat-" + UUID.randomUUID(), body)
            .andExpect(status().isOk()));
        assertThat(repeated.path("registration").path("id").asText()).isEqualTo(registrationId);
        assertThat(repeated.path("registration").path("device_id").asText()).isEqualTo(deviceId);
        assertThat(adds.get()).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE device_eui=?", Long.class, serial)).isEqualTo(1);

        Map<String, Object> changed = new LinkedHashMap<>(body);
        changed.put("external_serial", "other-" + UUID.randomUUID());
        fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, key, changed)
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));

        jdbc.update("DELETE FROM lookup_grants WHERE user_id=?", fieldUser);
        fixture.call(HttpMethod.GET, "/api/field/devices/registrations/" + registrationId, fieldToken, null, null, null)
            .andExpect(status().isNotFound());
    }

    @Test void unknownLookupAndLocalInterruptionContinueSameRegistrationWithoutNewCloudWrite() throws Exception {
        configureDefaults();
        String oldId = oldDevice("tenant-a", fixture.placeId, "Old smoke", "old-" + UUID.randomUUID(), "Old room");

        String serialUnknown = "unknown-" + UUID.randomUUID();
        String externalUnknown = "cloud-" + UUID.randomUUID();
        addDeviceId.set(externalUnknown);
        addStatus.set(503);
        Map<String, Object> unknownBody = replacementBody(serialUnknown, "tenant-a", fixture.placeId, oldId);
        String unknownKey = "unknown-" + UUID.randomUUID();
        JsonNode unknown = body(fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, unknownKey, unknownBody)
            .andExpect(status().isOk()));
        String unknownRegistration = unknown.path("registration").path("id").asText();
        assertThat(unknown.path("registration").path("status").asText()).isEqualTo("UNKNOWN");
        assertThat(unknown.path("registration").path("cloud_state").asText()).isEqualTo("UNKNOWN");
        assertThat(adds.get()).isEqualTo(1);
        assertThat(lookups.get()).isZero();

        JsonNode stillUnknown = body(fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, unknownKey, unknownBody)
            .andExpect(status().isOk()));
        assertThat(stillUnknown.path("registration").path("id").asText()).isEqualTo(unknownRegistration);
        assertThat(stillUnknown.path("registration").path("status").asText()).isEqualTo("UNKNOWN");
        assertThat(adds.get()).isEqualTo(1);
        assertThat(lookups.get()).isEqualTo(1);

        lookupResponse.set("{\"code\":\"0\",\"msg\":\"ok\",\"data\":{\"list\":[{\"deviceID\":\""
            + externalUnknown + "\",\"deviceSerial\":\"" + serialUnknown + "\"}]}}");
        JsonNode recovered = body(fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, unknownKey, unknownBody)
            .andExpect(status().isOk()));
        assertThat(recovered.path("registration").path("id").asText()).isEqualTo(unknownRegistration);
        assertThat(recovered.path("registration").path("status").asText()).isEqualTo("COMMISSIONED");
        assertThat(recovered.path("registration").path("device_id").asText()).isNotBlank();
        assertThat(adds.get()).isEqualTo(1);
        assertThat(lookups.get()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM device_registrations WHERE external_serial=?", Long.class, serialUnknown)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE device_eui=?", Long.class, serialUnknown)).isEqualTo(1);

        String serialInterrupted = "interrupted-" + UUID.randomUUID();
        String externalInterrupted = "cloud-" + UUID.randomUUID();
        addStatus.set(200);
        addDeviceId.set(externalInterrupted);
        jdbc.update("INSERT INTO hikvision_discovered_devices(external_id,resource_kind,serial,name,model,metadata_json,local_device_id,revision,first_seen_at,last_seen_at) "
                + "VALUES (?,'DEVICE',?,?,?,?,'device-a',0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            externalInterrupted, serialInterrupted, "Pre-linked cloud device", "800235", "{}");
        Map<String, Object> interruptedBody = replacementBody(serialInterrupted, "tenant-a", fixture.placeId, oldId);
        String interruptedKey = "interrupted-" + UUID.randomUUID();
        fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, interruptedKey, interruptedBody)
            .andExpect(status().isConflict());
        assertThat(adds.get()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT status FROM device_registrations WHERE external_serial=?", String.class, serialInterrupted))
            .isEqualTo("CLOUD_REGISTERED");
        assertThat(jdbc.queryForObject("SELECT cloud_state FROM device_registrations WHERE external_serial=?", String.class, serialInterrupted))
            .isEqualTo("SUCCEEDED");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM devices WHERE device_eui=?", Long.class, serialInterrupted)).isZero();

        jdbc.update("UPDATE hikvision_discovered_devices SET local_device_id=NULL WHERE external_id=?", externalInterrupted);
        JsonNode recoveredLocal = body(fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, interruptedKey, interruptedBody)
            .andExpect(status().isOk()));
        assertThat(recoveredLocal.path("registration").path("status").asText()).isEqualTo("COMMISSIONED");
        assertThat(recoveredLocal.path("registration").path("device_id").asText()).isNotBlank();
        assertThat(adds.get()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM device_registrations WHERE external_serial=?", Long.class, serialInterrupted)).isEqualTo(1);
        String interruptedDevice = recoveredLocal.path("registration").path("device_id").asText();
        assertThat(jdbc.queryForObject("SELECT assignment_kind FROM devices WHERE id=?", String.class, interruptedDevice)).isEqualTo("MAINTENANCE");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM field_maintenance_records WHERE device_id=?", Long.class, interruptedDevice)).isZero();
    }

    @Test void fieldStandaloneRegistrationUsesAuthorizedPlaceAndPointLockRules() throws Exception {
        configureDefaults();
        String serialLocked = "locked-" + UUID.randomUUID();
        String lockedPoint = "locked-point-" + UUID.randomUUID();
        jdbc.update("INSERT INTO installation_points(id,tenant_id,place_id,address,locked,revision) VALUES (?,?,?,?,TRUE,0)",
            lockedPoint, "tenant-a", fixture.placeId, "Locked room");
        Map<String, Object> locked = standaloneBody(serialLocked, "tenant-a", fixture.placeId, "Locked room");
        locked.put("point_id", lockedPoint); locked.put("point_revision", 0); locked.put("confirm_add", false);
        fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, "locked-" + UUID.randomUUID(), locked)
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("POINT_LOCKED"));
        assertThat(adds.get()).isZero();

        String occupiedPoint = "occupied-point-" + UUID.randomUUID();
        jdbc.update("INSERT INTO installation_points(id,tenant_id,place_id,address,locked,revision) VALUES (?,?,?,?,FALSE,0)",
            occupiedPoint, "tenant-a", fixture.placeId, "Occupied room");
        String existing = "existing-" + UUID.randomUUID();
        jdbc.update("INSERT INTO devices(id,tenant_id,name,device_eui,model,address,place_id,physical_state,is_simulated,integration_state,revision,identity_slot) "
                + "VALUES (?,?,?,?,?,?,?,'NORMAL',FALSE,'LEGACY_UNVERIFIED',0,'ACTIVE')",
            existing, "tenant-a", "Existing", "existing-" + UUID.randomUUID(), "800235", "Occupied room", fixture.placeId);
        jdbc.update("INSERT INTO device_assignments(id,tenant_id,device_id,kind,point_id,place_id,address,started_at,action,operation_id,current_slot) "
                + "VALUES (?,?,?,'POINT',?,?,?,CURRENT_TIMESTAMP,'BASELINE',?,1)",
            UUID.randomUUID().toString(), "tenant-a", existing, occupiedPoint, fixture.placeId, "Occupied room", UUID.randomUUID().toString());
        Map<String, Object> occupied = standaloneBody("occupied-" + UUID.randomUUID(), "tenant-a", fixture.placeId, "Occupied room");
        occupied.put("point_id", occupiedPoint); occupied.put("point_revision", 0); occupied.put("confirm_add", false);
        fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, "occupied-" + UUID.randomUUID(), occupied)
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("POINT_OCCUPIED"));
        assertThat(adds.get()).isZero();

        String serial = "standalone-" + UUID.randomUUID();
        addDeviceId.set("cloud-" + UUID.randomUUID());
        Map<String, Object> valid = standaloneBody(serial, "tenant-a", fixture.placeId, "Occupied room");
        valid.put("point_id", occupiedPoint); valid.put("point_revision", 0); valid.put("confirm_add", true);
        JsonNode created = body(fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null,
            "standalone-" + UUID.randomUUID(), valid).andExpect(status().isOk()));
        String deviceId = created.path("registration").path("device_id").asText();
        assertThat(created.path("registration").path("status").asText()).isEqualTo("COMMISSIONED");
        assertThat(adds.get()).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT assignment_kind FROM devices WHERE id=?", String.class, deviceId)).isEqualTo("POINT");
        assertThat(jdbc.queryForObject("SELECT place_id FROM devices WHERE id=?", String.class, deviceId)).isEqualTo(fixture.placeId);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM device_assignments WHERE device_id=? AND current_slot=1 AND point_id=?",
            Long.class, deviceId, occupiedPoint)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT revision FROM installation_points WHERE id=?", Long.class, occupiedPoint)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM device_place_history WHERE device_id=? AND action='REGISTER'", Long.class, deviceId)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM field_maintenance_records WHERE device_id=? AND kind='ADD'", Long.class, deviceId)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT latitude FROM devices WHERE id=?", java.math.BigDecimal.class, deviceId)).isNotNull();

        String serialNewPoint = "newpoint-" + UUID.randomUUID();
        addDeviceId.set("cloud-" + UUID.randomUUID());
        Map<String, Object> newPoint = standaloneBody(serialNewPoint, "tenant-a", fixture.placeId, "Fresh room");
        JsonNode fresh = body(fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null,
            "newpoint-" + UUID.randomUUID(), newPoint).andExpect(status().isOk()));
        String freshDevice = fresh.path("registration").path("device_id").asText();
        assertThat(fresh.path("registration").path("status").asText()).isEqualTo("COMMISSIONED");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM device_assignments a JOIN installation_points p ON p.id=a.point_id "
            + "WHERE a.device_id=? AND p.address='Fresh room' AND p.place_id=?", Long.class, freshDevice, fixture.placeId)).isEqualTo(1);
        assertThat(adds.get()).isEqualTo(2);

        Map<String, Object> unauthorized = standaloneBody("foreign-" + UUID.randomUUID(), "tenant-b", fixture.placeId, "Foreign room");
        fixture.call(HttpMethod.POST, "/api/field/devices/registrations", fieldToken, null, "foreign-" + UUID.randomUUID(), unauthorized)
            .andExpect(status().isForbidden());
        assertThat(adds.get()).isEqualTo(2);
    }
}
