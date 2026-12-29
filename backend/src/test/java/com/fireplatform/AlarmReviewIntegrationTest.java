package com.fireplatform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.alarm.AlarmLifecycle;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.product.JsonPointerParser;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpMethod;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.support.TransactionTemplate;

import static com.fireplatform.IngestionIntegrationTest.PASSWORD;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties = {"app.roles=api", "app.generic-ingest-enabled=true", "app.storage=h2-dev",
    "spring.datasource.url=jdbc:h2:mem:alarm-review;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1;LOCK_TIMEOUT=10000"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class AlarmReviewIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry registry) { IngestionIntegrationTest.environment(registry); }

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired Bootstrap bootstrap;
    @Autowired JsonPointerParser parser;
    @Autowired AlarmLifecycle lifecycle;
    @Autowired DatabaseTime time;

    IngestionIntegrationTest f;
    TransactionTemplate tx;
    String root;

    @BeforeEach void reset() throws Exception {
        f = new IngestionIntegrationTest();
        f.mvc = mvc; f.json = json; f.jdbc = jdbc; f.bootstrap = bootstrap; f.parser = parser;
        f.reset();
        jdbc.update("UPDATE numeric_settings SET setting_value=20,revision=0 WHERE setting_key='default_page_size'");
        tx = new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
        root = f.root;
        resetReviewCatalog();
    }

    private void resetReviewCatalog() {
        jdbc.update("DELETE FROM alarm_review_reasons");
        insertReason("TRUE_FIRE", "火警", false, true, 10, true, false);
        insertReason("TEST", "测试", false, true, 20, true, false);
        insertReason("COOKING", "做饭", false, true, 30, true, false);
        insertReason("DUST", "灰尘", false, true, 40, true, false);
        insertReason("BURNING_PAPER", "烧纸", false, true, 50, true, false);
        insertReason("OTHER", "其他", true, true, 60, true, false);
        insertReason("FALSE_ALARM", "误报（历史）", false, false, 900, true, true);
        insertReason("DEVICE_ALARM", "设备报警（历史）", false, false, 910, true, true);
        jdbc.update("UPDATE alarm_review_catalog SET revision=0,updated_by=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=1");
    }

    private void insertReason(String code, String label, boolean requireRemark, boolean enabled, int sortOrder,
            boolean builtIn, boolean legacy) {
        jdbc.update("INSERT INTO alarm_review_reasons(code,label,require_remark,enabled,sort_order,built_in,legacy) VALUES (?,?,?,?,?,?,?)",
            code, label, requireRemark, enabled, sortOrder, builtIn, legacy);
    }

    private String fire(String device) { return fire("tenant-a", device, OffsetDateTime.now()); }

    private String fire(String tenant, String device, OffsetDateTime at) {
        return tx.execute(status -> {
            jdbc.queryForObject("SELECT id FROM devices WHERE tenant_id=? AND id=? FOR UPDATE", String.class, tenant, device);
            return lifecycle.fire(tenant, device, "Fixture " + device, "Fixture address", at);
        });
    }

    private String addDevice(String id, String name) {
        jdbc.update("INSERT INTO devices(id,tenant_id,name,device_eui,model,address,physical_state,is_simulated,integration_state) "
            + "VALUES (?,'tenant-a',?,'fixture-"+id+"','legacy-model','A区','NORMAL',FALSE,'LEGACY_UNVERIFIED')", id, name);
        return id;
    }

    private String customerToken() throws Exception {
        String token = f.login("customer-a", IngestionIntegrationTest.INITIAL, "customer");
        f.call(HttpMethod.POST, "/api/auth/change-password", token, null, null,
            Map.of("current_password", IngestionIntegrationTest.INITIAL, "new_password", PASSWORD)).andExpect(status().isNoContent());
        return f.login("customer-a", PASSWORD, "customer");
    }

    private ResultActions review(String id, long revision, String conclusion, String remark, String key) throws Exception {
        var body = new LinkedHashMap<String, Object>();
        body.put("expected_revision", revision);
        body.put("conclusion", conclusion);
        if (remark != null) body.put("remark", remark);
        return f.call(HttpMethod.POST, "/api/management/alarms/" + id + "/review", root, "tenant-a", key, body);
    }

    private ResultActions correct(String id, long revision, String conclusion, String remark, String key) throws Exception {
        var body = new LinkedHashMap<String, Object>();
        body.put("expected_revision", revision);
        body.put("conclusion", conclusion);
        if (remark != null) body.put("remark", remark);
        return f.call(HttpMethod.POST, "/api/management/alarms/" + id + "/corrections", root, "tenant-a", key, body);
    }

    private ResultActions batch(String key, List<Map<String, Object>> items, String conclusion, String remark) throws Exception {
        var body = new LinkedHashMap<String, Object>();
        body.put("items", items);
        body.put("conclusion", conclusion);
        if (remark != null) body.put("remark", remark);
        return f.call(HttpMethod.POST, "/api/management/alarms/batch-review", root, "tenant-a", key, body);
    }

    private static Map<String, Object> target(String id, long revision) {
        return Map.of("id", id, "expected_revision", revision);
    }

    private JsonNode body(ResultActions result) throws Exception { return json.readTree(result.andReturn().getResponse().getContentAsString()); }

    private JsonNode history(String id) throws Exception {
        return body(f.call(HttpMethod.GET, "/api/management/alarms/" + id + "/review-history", root, "tenant-a", null, null).andExpect(status().isOk()));
    }

    private Map<String, Object> item(String code, String label, boolean requireRemark, boolean enabled, int sort) {
        var item = new LinkedHashMap<String, Object>();
        if (code != null) item.put("code", code);
        item.put("label", label);
        item.put("require_remark", requireRemark);
        item.put("enabled", enabled);
        item.put("sort_order", sort);
        return item;
    }

    @Test void catalogDefaultsLegacyCodesAndSettingsSaveWithRevisionConflict() throws Exception {
        var catalog = body(f.call(HttpMethod.GET, "/api/management/alarm-review-reasons", root, "tenant-a", null, null).andExpect(status().isOk()));
        assertThat(catalog.get("revision").asLong()).isZero();
        assertThat(catalog.get("items").size()).isEqualTo(8);
        var byCode = new LinkedHashMap<String, JsonNode>();
        for (JsonNode item : catalog.get("items")) byCode.put(item.get("code").asText(), item);
        assertThat(byCode.keySet()).containsExactly("TRUE_FIRE", "TEST", "COOKING", "DUST", "BURNING_PAPER", "OTHER", "FALSE_ALARM", "DEVICE_ALARM");
        assertThat(byCode.get("OTHER").get("require_remark").asBoolean()).isTrue();
        for (String code : List.of("TRUE_FIRE", "TEST", "COOKING", "DUST", "BURNING_PAPER")) {
            assertThat(byCode.get(code).get("require_remark").asBoolean()).isFalse();
            assertThat(byCode.get(code).get("enabled").asBoolean()).isTrue();
        }
        for (String code : List.of("FALSE_ALARM", "DEVICE_ALARM")) {
            assertThat(byCode.get(code).get("legacy").asBoolean()).isTrue();
            assertThat(byCode.get(code).get("enabled").asBoolean()).isFalse();
        }
        String customer = customerToken();
        var customerCatalog = body(f.call(HttpMethod.GET, "/api/customer/alarm-review-reasons", customer, null, null, null).andExpect(status().isOk()));
        assertThat(customerCatalog.get("items").size()).isEqualTo(8);

        var settings = body(f.call(HttpMethod.GET, "/api/management/alarm-review-settings", root, null, null, null).andExpect(status().isOk()));
        assertThat(settings.get("revision").asLong()).isZero();
        assertThat(settings.get("items").size()).isEqualTo(6);
        List<Map<String, Object>> items = new ArrayList<>();
        items.add(item("TRUE_FIRE", "火警", false, true, 10));
        items.add(item("TEST", "功能测试", false, true, 20));
        items.add(item("COOKING", "做饭", false, true, 30));
        items.add(item("DUST", "灰尘", false, false, 40));
        items.add(item("BURNING_PAPER", "烧纸", false, true, 50));
        items.add(item("OTHER", "其他", true, true, 60));
        items.add(item(null, "燃气泄漏", true, true, 70));
        var save = new LinkedHashMap<String, Object>();
        save.put("expected_revision", 0);
        save.put("items", items);
        var saved = body(f.call(HttpMethod.PUT, "/api/management/alarm-review-settings", root, null, "review-settings-1", save).andExpect(status().isOk()));
        assertThat(saved.get("revision").asLong()).isEqualTo(1);
        var savedByCode = new LinkedHashMap<String, JsonNode>();
        for (JsonNode item : saved.get("items")) savedByCode.put(item.get("code").asText(), item);
        assertThat(savedByCode).hasSize(7);
        assertThat(savedByCode.get("TEST").get("label").asText()).isEqualTo("功能测试");
        assertThat(savedByCode.get("DUST").get("enabled").asBoolean()).isFalse();
        String generated = saved.get("items").get(6).get("code").asText();
        assertThat(generated).matches("C_[0-9A-F]{10}");
        assertThat(savedByCode.get(generated).get("label").asText()).isEqualTo("燃气泄漏");
        assertThat(savedByCode.get("FALSE_ALARM")).isNull();

        f.call(HttpMethod.PUT, "/api/management/alarm-review-settings", root, null, "review-settings-stale", save)
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("REVISION_CONFLICT"));

        var retry = new LinkedHashMap<String, Object>();
        retry.put("expected_revision", 1);
        List<Map<String, Object>> allDisabled = new ArrayList<>();
        for (JsonNode item : saved.get("items")) allDisabled.add(item(item.get("code").asText(), item.get("label").asText(), item.get("require_remark").asBoolean(), false, item.get("sort_order").asInt()));
        retry.put("items", allDisabled);
        f.call(HttpMethod.PUT, "/api/management/alarm-review-settings", root, null, "review-settings-disabled", retry)
            .andExpect(status().isBadRequest());

        var legacy = new LinkedHashMap<String, Object>();
        legacy.put("expected_revision", 1);
        legacy.put("items", List.of(item("FALSE_ALARM", "试图改判", false, true, 10)));
        f.call(HttpMethod.PUT, "/api/management/alarm-review-settings", root, null, "review-settings-legacy", legacy)
            .andExpect(status().isBadRequest());

        jdbc.update("DELETE FROM user_permissions WHERE user_id='bootstrap-admin' AND permission='alarm-base:write'");
        f.call(HttpMethod.PUT, "/api/management/alarm-review-settings", root, null, "review-settings-denied", save)
            .andExpect(status().isForbidden());
    }

    @Test void reviewResolvesRepresentativeSyncsRoundCalculatesExpiryAndCancelsReminders() throws Exception {
        String first = fire("device-a");
        String head = fire("device-a");
        String session = jdbc.queryForObject("SELECT group_id FROM alarms WHERE id=?", String.class, head);
        assertThat(session).isNotBlank();
        assertThat(jdbc.queryForObject("SELECT group_head FROM alarms WHERE id=?", Boolean.class, first)).isFalse();
        assertThat(jdbc.queryForObject("SELECT group_head FROM alarms WHERE id=?", Boolean.class, head)).isTrue();
        jdbc.update("UPDATE alarm_sessions SET review_seconds=300 WHERE id=?", session);
        for (String id : List.of(first, head)) {
            jdbc.update("INSERT INTO alarm_reminder_schedule(tenant_id,alarm_id,cycle_number,period_hours,cycle_started_at,next_due_at,status,revision,updated_at) "
                + "VALUES ('tenant-a',?,0,24,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'WAITING',1,CURRENT_TIMESTAMP)", id);
        }
        var before = time.now();
        var response = body(review(first, 0, "TEST", "first note", "review-1").andExpect(status().isOk()));
        var after = time.now();
        assertThat(response.get("id").asText()).isEqualTo(head);
        assertThat(response.get("revision").asLong()).isEqualTo(1);
        assertThat(response.get("response_state").asText()).isEqualTo("HANDLED");
        assertThat(response.get("conclusion").asText()).isEqualTo("TEST");
        for (String id : List.of(first, head)) {
            var row = jdbc.queryForMap("SELECT response_state,conclusion,remark,revision,continuing FROM alarms WHERE id=?", id);
            assertThat(row.get("response_state")).isEqualTo("HANDLED");
            assertThat(row.get("conclusion")).isEqualTo("TEST");
            assertThat(row.get("remark")).isEqualTo("first note");
            assertThat(((Number) row.get("revision")).longValue()).isEqualTo(1);
            assertThat(row.get("continuing")).isEqualTo(false);
        }
        var sessionRow = jdbc.queryForMap("SELECT reviewed_at,review_until,revision FROM alarm_sessions WHERE id=?", session);
        var reviewedAt = ((OffsetDateTime) sessionRow.get("reviewed_at"));
        var reviewUntil = ((OffsetDateTime) sessionRow.get("review_until"));
        assertThat(reviewedAt).isNotNull();
        assertThat(reviewUntil).isEqualTo(reviewedAt.plusSeconds(300));
        assertThat(reviewedAt).isBetween(before, after);

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_trace_entries WHERE alarm_id IN (?,?) AND action='REVIEWED'", Long.class, first, head)).isEqualTo(2);
        var record = jdbc.queryForMap("SELECT * FROM alarm_review_records");
        assertThat(record.get("alarm_id")).isEqualTo(head);
        assertThat(record.get("group_id")).isEqualTo(session);
        assertThat(((Number) record.get("review_round")).longValue()).isEqualTo(1);
        assertThat(record.get("action")).isEqualTo("REVIEW");
        assertThat(record.get("before_conclusion")).isNull();
        assertThat(record.get("after_conclusion")).isEqualTo("TEST");
        assertThat(jdbc.queryForList("SELECT status FROM alarm_reminder_schedule WHERE tenant_id='tenant-a' ORDER BY alarm_id", String.class))
            .hasSize(2).allMatch("CANCELLED"::equals);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_log WHERE action='REVIEW_ALARM' AND target_id=? AND outcome='SUCCESS'", Long.class, first)).isEqualTo(1);

        review(head, 1, "TEST", "again", "review-2").andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ALREADY_REVIEWED"));
        review(first, 1, "TEST", "again-member", "review-2b").andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ALREADY_REVIEWED"));

        var corrected = body(correct(first, 1, "OTHER", "corrected note", "correction-1").andExpect(status().isOk()));
        assertThat(corrected.get("id").asText()).isEqualTo(head);
        assertThat(corrected.get("revision").asLong()).isEqualTo(2);
        assertThat(corrected.get("conclusion").asText()).isEqualTo("OTHER");
        var afterCorrection = jdbc.queryForMap("SELECT reviewed_at,review_until,revision FROM alarm_sessions WHERE id=?", session);
        assertThat(afterCorrection.get("reviewed_at")).isEqualTo(reviewedAt);
        assertThat(afterCorrection.get("review_until")).isEqualTo(reviewUntil);
        for (String id : List.of(first, head)) {
            var row = jdbc.queryForMap("SELECT response_state,conclusion,remark,revision,continuing FROM alarms WHERE id=?", id);
            assertThat(row.get("response_state")).isEqualTo("HANDLED");
            assertThat(row.get("conclusion")).isEqualTo("OTHER");
            assertThat(row.get("remark")).isEqualTo("corrected note");
            assertThat(((Number) row.get("revision")).longValue()).isEqualTo(2);
            assertThat(row.get("continuing")).isEqualTo(false);
        }
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_review_records WHERE action='CORRECT'", Long.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_trace_entries WHERE alarm_id IN (?,?) AND action='CORRECTED'", Long.class, first, head)).isEqualTo(2);

        var corrections = history(first);
        assertThat(corrections.get("items").size()).isEqualTo(2);
        var firstEntry = corrections.get("items").get(0);
        var secondEntry = corrections.get("items").get(1);
        assertThat(firstEntry.get("action").asText()).isEqualTo("REVIEW");
        assertThat(firstEntry.get("after_conclusion").asText()).isEqualTo("TEST");
        assertThat(firstEntry.get("after_remark").asText()).isEqualTo("first note");
        assertThat(firstEntry.get("actor_id").asText()).isEqualTo("bootstrap-admin");
        assertThat(secondEntry.get("action").asText()).isEqualTo("CORRECT");
        assertThat(secondEntry.get("before_conclusion").asText()).isEqualTo("TEST");
        assertThat(secondEntry.get("before_remark").asText()).isEqualTo("first note");
        assertThat(secondEntry.get("after_conclusion").asText()).isEqualTo("OTHER");
        assertThat(secondEntry.get("after_remark").asText()).isEqualTo("corrected note");
        assertThat(secondEntry.get("actor_name").asText()).isNotBlank();

        correct(first, 1, "OTHER", "corrected note", "correction-1").andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(2));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_review_records", Long.class)).isEqualTo(2);
        correct(first, 1, "OTHER", "different", "correction-1").andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));
        review(first, 0, "TEST", "first note", "review-1").andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(1));
    }

    @Test void newReportInheritsDuringValidityAndExpiryOpensANewReviewRound() throws Exception {
        String a = fire("device-a");
        String session = jdbc.queryForObject("SELECT group_id FROM alarms WHERE id=?", String.class, a);
        jdbc.update("UPDATE alarm_sessions SET review_seconds=300 WHERE id=?", session);
        review(a, 0, "TEST", "first", "round-1-review").andExpect(status().isOk());
        var original = jdbc.queryForMap("SELECT reviewed_at,review_until FROM alarm_sessions WHERE id=?", session);
        OffsetDateTime originalReviewedAt = (OffsetDateTime) original.get("reviewed_at");

        String b = fire("device-a");
        var inherited = jdbc.queryForMap("SELECT group_head,response_state,conclusion,remark,review_round,continuing FROM alarms WHERE id=?", b);
        assertThat(inherited.get("group_head")).isEqualTo(true);
        assertThat(inherited.get("response_state")).isEqualTo("HANDLED");
        assertThat(inherited.get("conclusion")).isEqualTo("TEST");
        assertThat(inherited.get("remark")).isEqualTo("first");
        assertThat(((Number) inherited.get("review_round")).longValue()).isEqualTo(1);
        assertThat(inherited.get("continuing")).isEqualTo(true);
        var unchanged = jdbc.queryForMap("SELECT reviewed_at,review_until FROM alarm_sessions WHERE id=?", session);
        assertThat(unchanged).isEqualTo(original);
        review(b, 0, "TEST", "again", "inherited-review").andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ALREADY_REVIEWED"));

        correct(b, 0, "COOKING", "corrected inherited", "inherited-correction").andExpect(status().isOk()).andExpect(jsonPath("$.conclusion").value("COOKING"));
        assertThat(jdbc.queryForObject("SELECT conclusion FROM alarms WHERE id=?", String.class, a)).isEqualTo("COOKING");
        assertThat(jdbc.queryForObject("SELECT continuing FROM alarms WHERE id=?", Boolean.class, b)).isTrue();
        assertThat(jdbc.queryForObject("SELECT continuing FROM alarms WHERE id=?", Boolean.class, a)).isFalse();
        var still = jdbc.queryForMap("SELECT reviewed_at,review_until FROM alarm_sessions WHERE id=?", session);
        assertThat(still).isEqualTo(original);

        jdbc.update("UPDATE alarm_sessions SET review_until=? WHERE id=?", time.now().minusSeconds(1), session);
        String c = fire("device-a");
        var renewed = jdbc.queryForMap("SELECT group_head,response_state,conclusion,review_round,continuing FROM alarms WHERE id=?", c);
        assertThat(renewed.get("group_head")).isEqualTo(true);
        assertThat(renewed.get("response_state")).isEqualTo("UNHANDLED");
        assertThat(renewed.get("conclusion")).isNull();
        assertThat(((Number) renewed.get("review_round")).longValue()).isEqualTo(2);
        assertThat(renewed.get("continuing")).isEqualTo(false);
        assertThat(jdbc.queryForObject("SELECT reviewed_at FROM alarm_sessions WHERE id=?", OffsetDateTime.class, session)).isNull();
        assertThat(jdbc.queryForObject("SELECT review_until FROM alarm_sessions WHERE id=?", OffsetDateTime.class, session)).isNull();
        assertThat(jdbc.queryForObject("SELECT conclusion FROM alarms WHERE id=?", String.class, a)).isEqualTo("COOKING");
        assertThat(jdbc.queryForObject("SELECT review_round FROM alarms WHERE id=?", Long.class, a)).isEqualTo(1);

        review(c, 0, "DUST", "new round", "round-2-review").andExpect(status().isOk()).andExpect(jsonPath("$.id").value(c)).andExpect(jsonPath("$.conclusion").value("DUST"));
        assertThat(jdbc.queryForObject("SELECT conclusion FROM alarms WHERE id=?", String.class, a)).isEqualTo("COOKING");
        assertThat(jdbc.queryForObject("SELECT conclusion FROM alarms WHERE id=?", String.class, b)).isEqualTo("COOKING");
        assertThat(jdbc.queryForObject("SELECT review_round FROM alarms WHERE id=?", Long.class, c)).isEqualTo(2);
        var next = jdbc.queryForMap("SELECT reviewed_at,review_until FROM alarm_sessions WHERE id=?", session);
        assertThat(next.get("reviewed_at")).isNotNull();
        assertThat(((OffsetDateTime) next.get("review_until"))).isEqualTo(((OffsetDateTime) next.get("reviewed_at")).plusSeconds(300));
        assertThat(((OffsetDateTime) next.get("reviewed_at"))).isAfter(originalReviewedAt);
    }

    @Test void historicalReplayCannotBeReviewedAloneOrInABatch() throws Exception {
        String replay = fire("device-a");
        jdbc.update("UPDATE alarms SET history_only=TRUE,reminder_due=FALSE WHERE id=?", replay);
        review(replay, 0, "TEST", "", "history-review").andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("HISTORY_ONLY"));
        batch("history-batch", List.of(target(replay, 0)), "TEST", "").andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("HISTORY_ONLY"));
        assertThat(jdbc.queryForObject("SELECT response_state FROM alarms WHERE id=?", String.class, replay)).isEqualTo("UNHANDLED");
    }

    @Test void batchReviewSyncsEachGroupIsAtomicAndNeedsItsOwnPermission() throws Exception {
        String a1 = fire("device-a");
        String a2 = fire("device-a");
        addDevice("device-a2", "Fixture A2");
        String b = fire("device-a2");
        var result = body(batch("batch-1", List.of(target(a1, 0), target(b, 0)), "TEST", "batch note").andExpect(status().isOk()));
        assertThat(result.get("items").size()).isEqualTo(2);
        assertThat(result.get("items").get(0).get("id").asText()).isEqualTo(a2);
        assertThat(result.get("items").get(1).get("id").asText()).isEqualTo(b);
        for (String id : List.of(a1, a2, b)) {
            var row = jdbc.queryForMap("SELECT response_state,conclusion,remark,revision FROM alarms WHERE id=?", id);
            assertThat(row.get("response_state")).isEqualTo("HANDLED");
            assertThat(row.get("conclusion")).isEqualTo("TEST");
            assertThat(row.get("remark")).isEqualTo("batch note");
            assertThat(((Number) row.get("revision")).longValue()).isEqualTo(1);
        }
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_trace_entries WHERE alarm_id IN (?,?,?) AND action='REVIEWED'", Long.class, a1, a2, b)).isEqualTo(3);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_review_records WHERE action='REVIEW'", Long.class)).isEqualTo(2);
        batch("batch-1", List.of(target(a1, 0), target(b, 0)), "TEST", "batch note").andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_review_records", Long.class)).isEqualTo(2);

        addDevice("device-a3", "Fixture A3");
        String d = fire("device-a3");
        batch("batch-conflict", List.of(target(d, 0), target(b, 0)), "TEST", "atomic").andExpect(status().isConflict());
        assertThat(jdbc.queryForObject("SELECT response_state FROM alarms WHERE id=?", String.class, d)).isEqualTo("UNHANDLED");
        assertThat(jdbc.queryForObject("SELECT revision FROM alarms WHERE id=?", Long.class, d)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_review_records", Long.class)).isEqualTo(2);
        batch("batch-duplicate-group", List.of(target(a1, 1), target(a2, 1)), "TEST", "dup").andExpect(status().isBadRequest());

        jdbc.update("DELETE FROM user_permissions WHERE user_id='bootstrap-admin' AND permission='alarm:batch-review'");
        batch("batch-denied", List.of(target(d, 0)), "TEST", "denied").andExpect(status().isForbidden());
        assertThat(jdbc.queryForObject("SELECT response_state FROM alarms WHERE id=?", String.class, d)).isEqualTo("UNHANDLED");
        jdbc.update("INSERT INTO user_permissions(user_id,permission) VALUES ('bootstrap-admin','alarm:batch-review')");
        jdbc.update("DELETE FROM user_permissions WHERE user_id='bootstrap-admin' AND permission='alarm:review'");
        review(d, 0, "TEST", "single", "single-without-review").andExpect(status().isForbidden());
        batch("batch-review-only", List.of(target(d, 0)), "TEST", "batch only").andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT response_state FROM alarms WHERE id=?", String.class, d)).isEqualTo("HANDLED");
    }

    @Test void settingsBoundariesDriveValidationAndCustomReasons() throws Exception {
        List<Map<String, Object>> items = new ArrayList<>();
        items.add(item("TRUE_FIRE", "火警", false, true, 10));
        items.add(item("TEST", "测试", false, true, 20));
        items.add(item("COOKING", "做饭", false, true, 30));
        items.add(item("DUST", "灰尘", false, false, 40));
        items.add(item("BURNING_PAPER", "烧纸", false, true, 50));
        items.add(item("OTHER", "其他", true, true, 60));
        items.add(item(null, "燃气泄漏", true, true, 70));
        var save = new LinkedHashMap<String, Object>();
        save.put("expected_revision", 0);
        save.put("items", items);
        var saved = body(f.call(HttpMethod.PUT, "/api/management/alarm-review-settings", root, null, "settings-boundary", save).andExpect(status().isOk()));
        String custom = saved.get("items").get(6).get("code").asText();
        assertThat(custom).matches("C_[0-9A-F]{10}");

        String id = fire("device-a");
        review(id, 0, "DUST", "disabled", "review-disabled").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REVIEW_REASON_DISABLED"));
        review(id, 0, "OTHER", " ", "review-remark").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REVIEW_REMARK_REQUIRED"));
        review(id, 0, "FALSE_ALARM", "legacy disabled", "review-legacy").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REVIEW_REASON_DISABLED"));
        review(id, 0, custom, "", "review-custom").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REVIEW_REMARK_REQUIRED"));
        review(id, 0, custom, "gas detected", "review-custom-ok").andExpect(status().isOk()).andExpect(jsonPath("$.conclusion").value(custom));
        assertThat(jdbc.queryForObject("SELECT conclusion FROM alarms WHERE id=?", String.class, id)).isEqualTo(custom);
    }

    @Test void fireCreatedTraceAllowsInheritedHandledConclusionInMigration() throws Exception {
        String unhandled = fire("device-a");
        String inherited = fire("device-a");
        String badConclusion = fire("device-a");
        String badState = fire("device-a");
        for (String id : List.of(unhandled, inherited, badConclusion, badState)) jdbc.update("DELETE FROM alarm_trace_entries WHERE alarm_id=?", id);
        String sql = "INSERT INTO alarm_trace_entries(id,tenant_id,alarm_id,action,revision_before,revision_after,before_physical_state,before_response_state,before_conclusion,after_physical_state,after_response_state,after_conclusion,occurred_at,recorded_at,actor_kind,actor_id,actor_name,remark,origin) "
            + "VALUES (?, 'tenant-a', ?, 'FIRE_CREATED', NULL, 0, NULL, NULL, NULL, 'FIRE', ?, ?, NULL, CURRENT_TIMESTAMP, 'SYSTEM', NULL, NULL, NULL, 'APPLICATION')";
        jdbc.update(sql, "fire-ok-unhandled", unhandled, "UNHANDLED", null);
        jdbc.update(sql, "fire-ok-inherited", inherited, "HANDLED", "TEST");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_trace_entries WHERE alarm_id IN (?,?)", Long.class, unhandled, inherited)).isEqualTo(2);
        assertThatThrownBy(() -> jdbc.update(sql, "fire-bad-unhandled", badConclusion, "UNHANDLED", "TEST")).isInstanceOf(DataAccessException.class);
        assertThatThrownBy(() -> jdbc.update(sql, "fire-bad-handled", badState, "HANDLED", null)).isInstanceOf(DataAccessException.class);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM alarm_trace_entries WHERE alarm_id IN (?,?)", Long.class, badConclusion, badState)).isZero();
        assertThatThrownBy(() -> jdbc.update("INSERT INTO alarm_trace_entries(id,tenant_id,alarm_id,action,revision_before,revision_after,before_physical_state,before_response_state,before_conclusion,after_physical_state,after_response_state,after_conclusion,occurred_at,recorded_at,actor_kind,actor_id,actor_name,remark,origin) "
            + "VALUES ('fire-bad-revision','tenant-a',?,'FIRE_CREATED',NULL,1,NULL,NULL,NULL,'FIRE','HANDLED','TEST',NULL,CURRENT_TIMESTAMP,'SYSTEM',NULL,NULL,NULL,'APPLICATION')", badConclusion))
            .isInstanceOf(DataAccessException.class);
    }

    @Test void customerCorrectionIsDeniedByDefaultThenAllowedAndHistoryStaysMasked() throws Exception {
        String id = fire("device-a");
        review(id, 0, "TEST", "platform note", "platform-review").andExpect(status().isOk());
        String customer = customerToken();
        f.call(HttpMethod.POST, "/api/customer/alarms/" + id + "/corrections", customer, null, "customer-correction-denied",
            Map.of("expected_revision", 1, "conclusion", "OTHER", "remark", "customer fix")).andExpect(status().isForbidden());
        String customerId = jdbc.queryForObject("SELECT id FROM app_users WHERE username='customer-a'", String.class);
        jdbc.update("INSERT INTO user_permissions(user_id,permission) VALUES (?,'alarm:correct')", customerId);
        f.call(HttpMethod.POST, "/api/customer/alarms/" + id + "/corrections", customer, null, "customer-correction",
            Map.of("expected_revision", 1, "conclusion", "OTHER", "remark", "customer fix")).andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT conclusion FROM alarms WHERE id=?", String.class, id)).isEqualTo("OTHER");
        var history = body(f.call(HttpMethod.GET, "/api/customer/alarms/" + id + "/review-history", customer, null, null, null).andExpect(status().isOk()));
        assertThat(history.get("items").size()).isEqualTo(2);
        assertThat(history.at("/items/0/actor_label").asText()).isEqualTo("平台人员");
        assertThat(history.at("/items/1/actor_label").asText()).isEqualTo("本人");
        assertThat(history.at("/items/1/after_remark").isNull()).isTrue();
        assertThat(history.at("/items/1/after_conclusion").asText()).isEqualTo("OTHER");
        for (JsonNode entry : history.get("items")) {
            assertThat(entry.has("actor_id")).isFalse();
            assertThat(entry.has("actor_name")).isFalse();
        }
        assertThat(history.toString()).doesNotContain(customerId).doesNotContain("customer-a").doesNotContain("bootstrap-admin");
    }
}
