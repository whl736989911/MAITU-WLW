package com.fireplatform.legacyingest.ingest;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.DefaultApplicationArguments;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties = {
    "app.roles=all", "app.storage=h2-dev", "fire.legacy.ingest-token=vector-token",
    "spring.datasource.url=jdbc:h2:mem:legacyingestreject;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@AutoConfigureMockMvc
@ActiveProfiles("test")
class LegacyIngestRejectTest {
    private static final String LORAWAN = """
        {"app":"backend","devaddr":"00000001","deveui":"0000000000000001","data":"B2B000130000E1","fcnt":327,
         "port":1,"datetime":"2026-10-30T07:07:22Z","datr":"SF12BW125","freq":473.3,"codr":"4/5",
         "mac":"0200000000000001","lsnr":-10.5,"rssi":-145,"best_gw":"0200000000000001","battery":100,
         "appargs":"","pid":334,"netid":"470同频"}
        """;

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.fireplatform.bootstrap.Bootstrap bootstrap;
    @Autowired LegacyIngestService ingest;

    @BeforeEach
    void prepareDatabase() {
        bootstrap.run(new DefaultApplicationArguments());
        jdbc.update("DELETE FROM legacy_ingest_events");
        jdbc.update("DELETE FROM legacy_ingest_quarantines");
        jdbc.update("DELETE FROM legacy_ingest_messages");
        jdbc.update("DELETE FROM tenants WHERE id='UNASSIGNED'");
        jdbc.update("MERGE INTO tenants (id,name) KEY(id) VALUES ('t1','测试租户')");
        jdbc.update("MERGE INTO devices (id,tenant_id,name,device_eui,model,address,physical_state,is_simulated) " +
            "KEY(id) VALUES ('d1','t1','测试烟感','0000000000000001','TBS-110','1号楼','UNKNOWN',FALSE)");
        jdbc.update("UPDATE devices SET ownership_from=NULL,last_message_at=NULL,battery_percent=NULL WHERE id='d1'");
    }

    @Test
    void nonJsonBodyReturnsBadRequest() throws Exception {
        postBody("lorawan_turbo", "this is not json").andExpect(status().isBadRequest());
    }

    @Test
    void nonObjectJsonReturnsBadRequest() throws Exception {
        postBody("lorawan_turbo", "[1,2]").andExpect(status().isBadRequest());
        postBody("lorawan_turbo", "\"text\"").andExpect(status().isBadRequest());
    }

    @Test
    void missingDeviceIdentifierReturnsBadRequest() throws Exception {
        postBody("lorawan_turbo", "{\"data\":\"B2B000130000E1\",\"fcnt\":1}")
            .andExpect(status().isBadRequest());
        postBody("formttl", "{\"parseMsg\":[]}").andExpect(status().isBadRequest());
    }

    @Test
    void unknownPlatformReturnsBadRequest() throws Exception {
        postBody("not_a_platform", LORAWAN).andExpect(status().isBadRequest());
    }

    @Test
    void unknownDeviceIsStoredAsFailedWithRawPayload() throws Exception {
        jdbc.update("MERGE INTO tenants (id,name) KEY(id) VALUES ('UNASSIGNED','未分配')");
        String raw = LORAWAN.replace("0000000000000001", "FFFFFFFFFFFFFFFF");
        postBody("lorawan_turbo", raw).andExpect(status().isOk())
            .andExpect(jsonPath("$.state").value("FAILED"))
            .andExpect(jsonPath("$.failure_code").value("UNKNOWN_DEVICE"));
        assertThat(jdbc.queryForObject("SELECT payload_raw FROM legacy_ingest_messages", String.class)).isEqualTo(raw);
    }

    @Test
    void unknownDeviceWithoutPlaceholderTenantIsQuarantinedWithRawPayload() throws Exception {
        String raw = LORAWAN.replace("0000000000000001", "FFFFFFFFFFFFFFFF");
        postBody("lorawan_turbo", raw).andExpect(status().isOk())
            .andExpect(jsonPath("$.state").value("FAILED"))
            .andExpect(jsonPath("$.failure_code").value("UNKNOWN_DEVICE"));
        assertThat(jdbc.queryForObject("SELECT payload_raw FROM legacy_ingest_messages", String.class)).isEqualTo(raw);
        assertThat(jdbc.queryForObject("SELECT tenant_id FROM legacy_ingest_messages", String.class)).isNull();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_quarantines", Long.class)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM tenants WHERE id='UNASSIGNED'", Long.class)).isZero();
    }

    @Test
    void sameBodyWithoutReliableKeyAtNewReceiptIsNotSwallowed() throws Exception {
        String raw = "{\"deveui\":\"0000000000000001\",\"data\":\"B2B000130000E1\",\"port\":1}";
        java.time.OffsetDateTime firstTime = java.time.OffsetDateTime.now(java.time.ZoneOffset.UTC).minusMinutes(20);
        java.time.OffsetDateTime laterTime = firstTime.plusMinutes(10);
        var first = ingest.ingest("HTTP_NOTIFY", "lorawan_turbo", null, raw, firstTime);
        var later = ingest.ingest("HTTP_NOTIFY", "lorawan_turbo", null, raw, laterTime);
        assertThat(first.duplicate()).isFalse();
        assertThat(later.duplicate()).isFalse();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_messages", Long.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_messages WHERE observed_at IS NULL", Long.class)).isEqualTo(2);
        var replay = ingest.ingest("HTTP_NOTIFY", "lorawan_turbo", null, raw, firstTime);
        assertThat(replay.duplicate()).isTrue();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_messages", Long.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_messages WHERE duplicate_count=1", Long.class)).isEqualTo(1);
    }

    @Test
    void sameFcntWithDifferentSourceTimeOrContentIsNotSwallowedButExactReplayIs() throws Exception {
        postBody("lorawan_turbo", LORAWAN).andExpect(status().isOk()).andExpect(jsonPath("$.duplicate").value(false));
        String later = LORAWAN.replace("2026-10-30T07:07:22Z", "2026-10-30T07:17:22Z");
        postBody("lorawan_turbo", later).andExpect(status().isOk()).andExpect(jsonPath("$.duplicate").value(false));
        String changed = LORAWAN.replace("\"rssi\":-145", "\"rssi\":-140");
        postBody("lorawan_turbo", changed).andExpect(status().isOk()).andExpect(jsonPath("$.duplicate").value(false));
        postBody("lorawan_turbo", LORAWAN).andExpect(status().isOk()).andExpect(jsonPath("$.duplicate").value(true));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_messages", Long.class)).isEqualTo(3);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_messages WHERE duplicate_count=1", Long.class)).isEqualTo(1);
        assertThat(jdbc.queryForList("SELECT external_key FROM legacy_ingest_messages", String.class))
            .allSatisfy(key -> assertThat(key).doesNotContain("\u0000"));
    }

    @Test
    void reusedAepSerialSeparatesDevicesTimesAndPayloadsButNotExactRetries() throws Exception {
        String raw = """
            {"deviceId":"0000000000000001","upPacketSN":42,"messageType":"dataReport",
             "timestamp":1793564579861,"payload":{"battery_value":85}}
            """;
        for (String report : java.util.List.of(raw, raw.replace("0000000000000001","0000000000000002"),
                raw.replace("1793564579861","1793564580861"), raw.replace(":85",":75"))) {
            postBody("aep_turbo", report).andExpect(status().isOk()).andExpect(jsonPath("$.duplicate").value(false));
        }
        postBody("aep_turbo", raw).andExpect(status().isOk()).andExpect(jsonPath("$.duplicate").value(true));
        assertThat(jdbc.queryForList("SELECT duplicate_count FROM legacy_ingest_messages", Long.class))
            .containsExactlyInAnyOrder(1L, 0L, 0L, 0L);
    }
    @Test
    void verifiedAliasRequiresMatchingImeiAndFreshReliableTime() throws Exception {
        jdbc.update("DELETE FROM device_aliases WHERE alias_value='aep-vendor-test'");
        jdbc.update("DELETE FROM devices WHERE id='d-aep-test'");
        jdbc.update("INSERT INTO devices(id,tenant_id,name,device_eui,model,address,physical_state,is_simulated) " +
            "VALUES ('d-aep-test','t1','AEP烟感','860000000000123','AEP','A座','UNKNOWN',FALSE)");
        java.time.OffsetDateTime boundary = java.time.OffsetDateTime.of(2026, 1, 1, 0, 0, 0, 0, java.time.ZoneOffset.UTC);
        jdbc.update("INSERT INTO device_aliases(id,tenant_id,device_id,kind,alias_value,origin,created_at,verified_platform) " +
            "VALUES ('aep-alias-test','t1','d-aep-test','VENDOR_ID','aep-vendor-test','MANUAL',?, 'aep_turbo')", boundary);

        postBody("aep_turbo", aepReport(null, "860000000000123"))
            .andExpect(jsonPath("$.failure_code").value("AEP_BINDING_TIME_UNKNOWN"));
        postBody("aep_turbo", aepReport("2025-12-31T23:59:59Z", "860000000000123"))
            .andExpect(jsonPath("$.failure_code").value("PRE_AEP_BINDING"));
        postBody("aep_turbo", aepReport("2026-01-01T00:00:01Z", null))
            .andExpect(jsonPath("$.failure_code").value("AEP_IMEI_MISMATCH"));
        postBody("aep_turbo", aepReport("2026-01-01T00:00:01Z", "860000000000123"))
            .andExpect(jsonPath("$.state").value("PENDING_DECODER"));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_messages WHERE state='FAILED'", Long.class)).isEqualTo(3);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_quarantines", Long.class)).isEqualTo(3);
        assertThat(jdbc.queryForObject("SELECT device_id FROM legacy_ingest_messages WHERE state='PENDING_DECODER'", String.class))
            .isEqualTo("d-aep-test");
    }

    @Test
    void ambiguousAliasAndPhysicalIdentifierDoesNotChooseAnOwner() throws Exception {
        String value = "conflict-" + java.util.UUID.randomUUID();
        String byEui = "direct-" + java.util.UUID.randomUUID(), byAlias = "alias-" + java.util.UUID.randomUUID();
        try {
            jdbc.update("INSERT INTO devices(id,tenant_id,name,device_eui,model,address,physical_state,is_simulated) " +
                "VALUES (?,'t1','By EUI',?,'M','A','UNKNOWN',FALSE)", byEui, value);
            jdbc.update("INSERT INTO devices(id,tenant_id,name,device_eui,model,address,physical_state,is_simulated) " +
                "VALUES (?,'t1','By Alias',?,'M','A','UNKNOWN',FALSE)", byAlias, byAlias);
            jdbc.update("INSERT INTO device_aliases(id,tenant_id,device_id,kind,alias_value,origin,created_at) " +
                "VALUES (?, 't1', ?, 'VENDOR_ID', ?, 'MANUAL', CURRENT_TIMESTAMP)",
                java.util.UUID.randomUUID().toString(), byAlias, value);
            postBody("lorawan_turbo", "{\"deveui\":\"" + value + "\",\"data\":\"B2B000130000E1\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.state").value("FAILED"))
                .andExpect(jsonPath("$.failure_code").value("UNKNOWN_DEVICE"));
            assertThat(jdbc.queryForObject("SELECT device_id FROM legacy_ingest_messages", String.class)).isNull();
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_quarantines", Long.class)).isEqualTo(1L);
        } finally {
            jdbc.update("DELETE FROM device_aliases WHERE alias_value=?", value);
            jdbc.update("DELETE FROM devices WHERE id IN (?,?)", byEui, byAlias);
        }
    }

    @Test
    void ownershipBoundaryQuarantinesUndatedAndPreCutoverReports() throws Exception {
        java.time.OffsetDateTime cutover = java.time.OffsetDateTime.of(2026, 10, 30, 8, 0, 0, 0, java.time.ZoneOffset.UTC);
        jdbc.update("UPDATE devices SET ownership_from=? WHERE id='d1'", cutover);
        try {
            postBody("formttl", heartbeat(null, 10)).andExpect(jsonPath("$.failure_code").value("OWNERSHIP_TIME_UNKNOWN"));
            postBody("formttl", heartbeat("2026-10-30T07:00:00Z", 20)).andExpect(jsonPath("$.failure_code").value("PRE_OWNERSHIP_HISTORY"));
            postBody("formttl", heartbeat("2026-10-30T08:00:01Z", 30)).andExpect(jsonPath("$.state").value("NORMALIZED"));
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_messages WHERE state='FAILED' AND tenant_id IS NULL AND device_id IS NULL", Long.class)).isEqualTo(2);
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_quarantines", Long.class)).isEqualTo(2);
            assertThat(jdbc.queryForObject("SELECT device_id FROM legacy_ingest_messages WHERE state='NORMALIZED'", String.class)).isEqualTo("d1");
        } finally {
            jdbc.update("UPDATE devices SET ownership_from=NULL WHERE id='d1'");
        }
    }

    @Test
    void futureSourceTimeIsStoredButNeverAdvancesDeviceActivity() throws Exception {
        postBody("formttl", heartbeat("2099-01-01T00:00:00Z", 77))
            .andExpect(status().isOk()).andExpect(jsonPath("$.state").value("NORMALIZED"));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_messages WHERE observed_at > ?",
            Long.class, java.time.OffsetDateTime.now())).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT last_message_at FROM devices WHERE id='d1'", java.time.OffsetDateTime.class)).isNull();
        assertThat(jdbc.queryForObject("SELECT battery_percent FROM devices WHERE id='d1'", java.math.BigDecimal.class)).isNull();
    }

    @Test
    void duplicateDeviceFrameIncrementsCounterWithoutAddingEvents() throws Exception {
        postBody("lorawan_turbo", LORAWAN).andExpect(status().isOk());
        long initialEvents = jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_events", Long.class);
        postBody("lorawan_turbo", LORAWAN).andExpect(status().isOk())
            .andExpect(jsonPath("$.duplicate").value(true));
        assertThat(jdbc.queryForObject("SELECT duplicate_count FROM legacy_ingest_messages", Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM legacy_ingest_events", Long.class)).isEqualTo(initialEvents);
    }

    @Test
    void omittedObservedAtIsStoredAsNull() throws Exception {
        String raw = "{\"deveui\":\"0000000000000001\",\"data\":\"B2B000130000E1\",\"fcnt\":991}";
        postBody("lorawan_turbo", raw).andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT observed_at FROM legacy_ingest_messages", Object.class)).isNull();
        assertThat(jdbc.queryForObject("SELECT last_message_at FROM devices WHERE id='d1'", java.time.OffsetDateTime.class)).isNull();
    }

    private static String aepReport(String timestamp, String imei) {
        var body = new StringBuilder("{\"deviceId\":\"aep-vendor-test\",\"messageType\":\"dataReport\"");
        if (timestamp != null) body.append(",\"timestamp\":\"").append(timestamp).append('"');
        body.append(",\"payload\":{\"battery\":100");
        if (imei != null) body.append(",\"IMEI\":\"").append(imei).append('"');
        body.append("}}");
        return body.toString();
    }

    private static String heartbeat(String time, int battery) {
        return "{\"deviceId\":\"0000000000000001\",\"parseMsg\":[{\"method\":\"thing.event.heartbeat\","
            + "\"params\":[{\"battery\":" + battery + (time == null ? "" : ",\"time\":\"" + time + "\"") + "}]}]}";
    }

    private org.springframework.test.web.servlet.ResultActions postBody(String platform, String body) throws Exception {
        return mvc.perform(post("/api/notify/v1/vector-token/{platform}/telemetry", platform)
            .contentType(MediaType.APPLICATION_JSON).content(body));
    }
}
