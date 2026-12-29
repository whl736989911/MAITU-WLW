package com.fireplatform;

import com.fasterxml.jackson.databind.*;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.notification.NotificationRecipients;
import com.fireplatform.notification.NotificationConfigCommands;
import com.fireplatform.product.JsonPointerParser;
import java.util.*;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpMethod;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.*;
import org.springframework.test.web.servlet.*;
import static com.fireplatform.IngestionIntegrationTest.INITIAL;
import static com.fireplatform.IngestionIntegrationTest.PASSWORD;
import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties={"app.roles=all","app.generic-ingest-enabled=true","app.storage=h2-dev","app.notification-contact-key=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=","spring.datasource.url=jdbc:h2:mem:notification-rule-recipients;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class NotificationRuleRecipientsIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry r){IngestionIntegrationTest.environment(r);}
    @Autowired MockMvc mvc; @Autowired ObjectMapper json; @Autowired JdbcTemplate jdbc; @Autowired Bootstrap bootstrap; @Autowired JsonPointerParser parser; @Autowired NotificationRecipients recipients;
    IngestionIntegrationTest f;

    @BeforeEach void reset()throws Exception{
        NotificationIntegrationTest.clear(jdbc);
        f=new IngestionIntegrationTest();f.mvc=mvc;f.json=json;f.jdbc=jdbc;f.bootstrap=bootstrap;f.parser=parser;f.reset();
        jdbc.update("INSERT INTO notification_channel_policies(id,tenant_id,scope_type,scope_key,sms_enabled,voice_enabled,revision,changed_at) VALUES ('test-policy-a','tenant-a','UNIT','tenant-a',TRUE,TRUE,1,CURRENT_TIMESTAMP)");
        jdbc.update("INSERT INTO places(id,tenant_id,name,parent_place_id,revision) VALUES ('scope-root','tenant-a','根位置',NULL,0),('scope-child','tenant-a','子位置','scope-root',0),('scope-grand','tenant-a','孙位置','scope-child',0),('scope-other','tenant-a','其他位置',NULL,0),('scope-b','tenant-b','B位置',NULL,0)");
        jdbc.update("INSERT INTO installation_points(id,tenant_id,place_id,address,locked,revision,created_at) VALUES ('point-child','tenant-a','scope-child','子位置一层',FALSE,0,CURRENT_TIMESTAMP),('point-grand','tenant-a','scope-grand','孙位置一层',FALSE,0,CURRENT_TIMESTAMP),('point-other','tenant-a','scope-other','其他位置一层',FALSE,0,CURRENT_TIMESTAMP),('point-b','tenant-b','scope-b','B位置一层',FALSE,0,CURRENT_TIMESTAMP)");
    }
    ResultActions call(HttpMethod method,String path,String tenant,String key,Object body)throws Exception{return f.call(method,"/api/management"+path,f.root,tenant,key,body);}
    Map<String,Object> contactInput(String name,String phone){var out=new HashMap<String,Object>();out.put("name",name);out.put("contact_type","FIRE_RESPONSIBLE");out.put("phone",phone);out.put("enabled",true);out.put("reason","Rule recipient fixture");return out;}
    JsonNode contact(String name,String phone)throws Exception{return f.body(call(HttpMethod.POST,"/notification-contacts","tenant-a",UUID.randomUUID().toString(),contactInput(name,phone)).andExpect(status().isCreated()));}
    Map<String,Object> ruleInput(String name,String contactId){var out=new HashMap<String,Object>();out.put("name",name);out.put("enabled",true);out.put("event_scope","FIRE");out.put("receivers",List.<Map<String,Object>>of(Map.of("channel","SMS","contact_id",contactId,"level",1),Map.of("channel","VOICE","contact_id",contactId,"level",1)));out.put("sms_escalation_interval_minutes",0);out.put("voice_escalation_interval_minutes",0);out.put("reason","Rule scope fixture");return out;}
    JsonNode createRule(String name,JsonNode contact,Map<String,Object> extra)throws Exception{
        Map<String,Object> input=ruleInput(name,contact.get("id").asText());input.putAll(extra);
        return f.body(call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),input).andExpect(status().isCreated()));
    }
    Map<String,Object> unitRule(String name,JsonNode contact)throws Exception{
        var body=createRule(name,contact,Map.of());
        return Map.of("id",body.get("id").asText(),"name",name);
    }
    Map<String,Object> scopedRule(String name,JsonNode contact,String scopeType,String placeId,String pointId)throws Exception{
        Map<String,Object> extra=new HashMap<>();extra.put("scope_type",scopeType);if(placeId!=null)extra.put("place_id",placeId);if(pointId!=null)extra.put("point_id",pointId);
        var body=createRule(name,contact,extra);
        return Map.of("id",body.get("id").asText(),"name",name);
    }

    @Test void fireRecipientsMatchUnitPlaceSubtreeAndOriginalPointWithLegacyShape()throws Exception{
        var contact=contact("值班联系人","13800001234");
        var unit=unitRule("单位规则",contact);
        var root=scopedRule("根位置规则",contact,"PLACE","scope-root",null);
        var child=scopedRule("子位置规则",contact,"PLACE","scope-child",null);
        var grandPoint=scopedRule("孙点规则",contact,"POINT",null,"point-grand");
        jdbc.update("INSERT INTO notification_rule_receivers(tenant_id,rule_id,contact_id,level,channel) VALUES ('tenant-a',?,?,1,'WECHAT')",unit.get("id"),contact.get("id").asText());
        var disabled=jdbc.queryForMap("SELECT id FROM notification_rules WHERE id=?",root.get("id"));
        jdbc.update("UPDATE notification_rules SET enabled=FALSE WHERE id=?",disabled.get("id"));
        // Keep the root rule enabled for matching checks; the disabled copy is a separate fixture.
        var enabledRoot=scopedRule("根位置启用规则",contact,"PLACE","scope-root",null);
        var rows=recipients.forFire("tenant-a","scope-grand","point-grand");
        assertThat(ruleNames(rows)).containsExactlyInAnyOrder("单位规则","根位置启用规则","子位置规则","孙点规则");
        assertThat(ruleNames(recipients.forFire("tenant-a","scope-grand",null))).containsExactlyInAnyOrder("单位规则","根位置启用规则","子位置规则");
        assertThat(ruleNames(recipients.forFire("tenant-a","scope-grand","point-other"))).containsExactlyInAnyOrder("单位规则","根位置启用规则","子位置规则");
        assertThat(ruleNames(recipients.forFire("tenant-a","scope-child","point-child"))).containsExactlyInAnyOrder("单位规则","根位置启用规则","子位置规则");
        assertThat(ruleNames(recipients.forFire("tenant-a","scope-other","point-other"))).containsExactlyInAnyOrder("单位规则");
        assertThat(ruleNames(recipients.forFire("tenant-a",null,"point-grand"))).containsExactlyInAnyOrder("单位规则");
        assertThat(ruleNames(recipients.forFire("tenant-a","","point-grand"))).containsExactlyInAnyOrder("单位规则");
        assertThat(recipients.forFire("tenant-b",null,null)).isEmpty();
        assertThat(rows).anyMatch(row->"WECHAT".equals(row.get("channel")));
        var first=rows.getFirst();
        for(String column:List.of("contact_id","name","phone_cipher","phone_nonce","phone_masked","phone_mac","wechat_binding_id","channel","level","rule_id","rule_name","sms_escalation_interval_seconds","voice_escalation_interval_seconds","wechat_escalation_interval_seconds"))assertThat(first).containsKey(column);
        assertThat(first.get("phone_mac")).isNotNull();
        assertThat(rows).noneMatch(row->String.valueOf(row.get("rule_id")).equals(disabled.get("id")));
        assertThat(grandPoint).isNotNull();
    }

    @Test void batchRulePredicateUsesTheSameAncestorAndPointRulesWithoutGuessingEmptyPlace()throws Exception{
        var contact=contact("批量核对联系人","13800001235");
        scopedRule("根位置批量规则",contact,"PLACE","scope-root",null);
        scopedRule("孙点批量规则",contact,"POINT",null,"point-grand");
        String sql=NotificationRecipients.PLACE_ANCESTORS_CTE+" SELECT CASE WHEN "+NotificationRecipients.fireRuleExistsSql("'tenant-a'","'scope-grand'","'point-grand'")+" THEN 1 ELSE 0 END";
        assertThat(jdbc.queryForObject(sql,Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject(NotificationRecipients.PLACE_ANCESTORS_CTE+" SELECT CASE WHEN "+NotificationRecipients.fireRuleExistsSql("'tenant-a'","''","'point-grand'")+" THEN 1 ELSE 0 END",Integer.class)).isZero();
        assertThat(jdbc.queryForObject(NotificationRecipients.PLACE_ANCESTORS_CTE+" SELECT CASE WHEN "+NotificationRecipients.fireRuleExistsSql("'tenant-a'","'scope-other'","'point-other'")+" THEN 1 ELSE 0 END",Integer.class)).isZero();
        assertThat(jdbc.queryForObject(NotificationRecipients.PLACE_ANCESTORS_CTE+" SELECT CASE WHEN "+NotificationRecipients.fireRuleExistsSql("'tenant-a'","'scope-grand'","'point-other'")+" THEN 1 ELSE 0 END",Integer.class)).isEqualTo(1);
    }

    @Test void ruleWritesValidateFireScopeRejectFaultAndPreserveHistoricalRules()throws Exception{
        var contact=contact("规则写入联系人","13800001236");
        var unit=f.body(call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),ruleInput("旧客户端单位规则",contact.get("id").asText())).andExpect(status().isCreated()));
        assertThat(unit.get("scope_type").asText()).isEqualTo("UNIT");assertThat(unit.get("place_id").isNull()).isTrue();assertThat(unit.get("point_id").isNull()).isTrue();assertThat(unit.get("scope_name").asText()).isEqualTo("Ingestion test tenant A");
        var placeBody=ruleInput("位置规则",contact.get("id").asText());placeBody.put("scope_type","PLACE");placeBody.put("place_id","scope-child");
        var place=f.body(call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),placeBody).andExpect(status().isCreated()));
        assertThat(place.get("scope_type").asText()).isEqualTo("PLACE");assertThat(place.get("place_id").asText()).isEqualTo("scope-child");assertThat(place.get("scope_name").asText()).isEqualTo("子位置");
        var pointBody=ruleInput("安装点规则",contact.get("id").asText());pointBody.put("scope_type","POINT");pointBody.put("point_id","point-grand");
        var point=f.body(call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),pointBody).andExpect(status().isCreated()));
        assertThat(point.get("scope_type").asText()).isEqualTo("POINT");assertThat(point.get("place_id").asText()).isEqualTo("scope-grand");assertThat(point.get("point_id").asText()).isEqualTo("point-grand");assertThat(point.get("scope_name").asText()).isEqualTo("孙位置一层");
        var mismatch=ruleInput("点与位置不符",contact.get("id").asText());mismatch.put("scope_type","POINT");mismatch.put("place_id","scope-other");mismatch.put("point_id","point-grand");
        call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),mismatch).andExpect(status().isBadRequest());
        var missingPlace=ruleInput("缺少位置",contact.get("id").asText());missingPlace.put("scope_type","PLACE");
        call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),missingPlace).andExpect(status().isBadRequest());
        var unknownPlace=ruleInput("未知位置",contact.get("id").asText());unknownPlace.put("scope_type","PLACE");unknownPlace.put("place_id","scope-missing");
        call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),unknownPlace).andExpect(status().isNotFound());
        var unknownPoint=ruleInput("未知安装点",contact.get("id").asText());unknownPoint.put("scope_type","POINT");unknownPoint.put("point_id","point-missing");
        call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),unknownPoint).andExpect(status().isNotFound());
        var fault=ruleInput("故障规则",contact.get("id").asText());fault.put("event_scope","FAULT");
        call(HttpMethod.POST,"/notification-rules","tenant-a",UUID.randomUUID().toString(),fault).andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_rules WHERE name='故障规则'",Long.class)).isZero();
        // Historical fault rules stay readable but immutable; their receivers and enabled flag are preserved.
        String historical=UUID.randomUUID().toString();
        jdbc.update("INSERT INTO notification_rules(id,tenant_id,name,enabled,event_scope,escalation_interval_seconds,sms_escalation_interval_seconds,voice_escalation_interval_seconds,created_at) VALUES (?, 'tenant-a','历史故障规则',TRUE,'FAULT',NULL,0,0,CURRENT_TIMESTAMP)",historical);
        jdbc.update("INSERT INTO notification_rule_receivers(tenant_id,rule_id,contact_id,level,channel) VALUES ('tenant-a',?,?,1,'SMS')",historical,contact.get("id").asText());
        var historicalRead=f.body(call(HttpMethod.GET,"/notification-rules/"+historical,"tenant-a",null,null).andExpect(status().isOk()));
        assertThat(historicalRead.get("event_scope").asText()).isEqualTo("FAULT");
        Map<String,Object> historicalEdit=ruleInput("试图修改历史故障规则",contact.get("id").asText());historicalEdit.put("event_scope","FAULT");historicalEdit.put("enabled",false);historicalEdit.put("expected_revision",0);
        call(HttpMethod.PUT,"/notification-rules/"+historical,"tenant-a",UUID.randomUUID().toString(),historicalEdit).andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject("SELECT name FROM notification_rules WHERE id=?",String.class,historical)).isEqualTo("历史故障规则");
        assertThat(jdbc.queryForObject("SELECT enabled FROM notification_rules WHERE id=?",Boolean.class,historical)).isTrue();
        assertThat(f.body(call(HttpMethod.GET,"/notification-rules?page=1","tenant-a",null,null)).get("items").findValuesAsText("id")).contains(historical);
        // An older client editing without scope fields must keep the existing scope instead of widening it.
        Map<String,Object> keep=ruleInput("保留位置范围",contact.get("id").asText());keep.put("expected_revision",0);
        var kept=f.body(call(HttpMethod.PUT,"/notification-rules/"+place.get("id").asText(),"tenant-a",UUID.randomUUID().toString(),keep).andExpect(status().isOk()));
        assertThat(kept.get("scope_type").asText()).isEqualTo("PLACE");assertThat(kept.get("place_id").asText()).isEqualTo("scope-child");
        // Explicitly choosing unit scope is allowed and clears place/point.
        Map<String,Object> widen=ruleInput("改为单位范围",contact.get("id").asText());widen.put("expected_revision",1);widen.put("scope_type","UNIT");widen.put("place_id",null);widen.put("point_id",null);
        var widened=f.body(call(HttpMethod.PUT,"/notification-rules/"+place.get("id").asText(),"tenant-a",UUID.randomUUID().toString(),widen).andExpect(status().isOk()));
        assertThat(widened.get("scope_type").asText()).isEqualTo("UNIT");assertThat(widened.get("place_id").isNull()).isTrue();assertThat(widened.get("point_id").isNull()).isTrue();
        var targets=f.body(call(HttpMethod.GET,"/notification-rule-targets","tenant-a",null,null).andExpect(status().isOk()));
        assertThat(targets.get("tenant_id").asText()).isEqualTo("tenant-a");
        assertThat(targets.get("places").findValuesAsText("id")).contains("scope-root","scope-child","scope-grand","scope-other");
        assertThat(targets.get("points").findValuesAsText("id")).contains("point-child","point-grand","point-other");
    }

    @Test void customerRuleWritesUseTheSameFireScopeContractAndRejectFault()throws Exception{
        jdbc.update("INSERT INTO user_permissions(user_id,permission) SELECT id,'unit-notifications:read' FROM app_users WHERE username='customer-a'");
        jdbc.update("INSERT INTO user_permissions(user_id,permission) SELECT id,'unit-notifications:write' FROM app_users WHERE username='customer-a'");
        String customer=f.login("customer-a",INITIAL,"customer");
        f.call(HttpMethod.POST,"/api/auth/change-password",customer,null,null,Map.of("current_password",INITIAL,"new_password",PASSWORD)).andExpect(status().isNoContent());
        customer=f.login("customer-a",PASSWORD,"customer");
        var targets=f.body(f.call(HttpMethod.GET,"/api/customer/notification-settings/targets",customer,null,null,null).andExpect(status().isOk()));
        assertThat(targets.get("places").findValuesAsText("id")).contains("scope-child","scope-grand");
        assertThat(targets.get("points").findValuesAsText("id")).contains("point-grand");
        var contact=f.body(f.call(HttpMethod.POST,"/api/customer/notification-settings/contacts",customer,null,"customer-scope-contact",contactInput("客户联系人","13800001237")).andExpect(status().isCreated()));
        Map<String,Object> body=ruleInput("客户位置火警规则",contact.get("id").asText());body.put("event_scope","FIRE");body.put("scope_type","PLACE");body.put("place_id","scope-child");
        var created=f.body(f.call(HttpMethod.POST,"/api/customer/notification-settings/rules",customer,null,"customer-scope-rule",body).andExpect(status().isCreated()));
        assertThat(created.get("scope_type").asText()).isEqualTo("PLACE");assertThat(created.get("place_id").asText()).isEqualTo("scope-child");assertThat(created.get("event_scope").asText()).isEqualTo("FIRE");
        body.put("event_scope","FAULT");
        f.call(HttpMethod.POST,"/api/customer/notification-settings/rules",customer,null,"customer-fault-rule",body).andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notification_rules WHERE tenant_id='tenant-a' AND event_scope='FAULT'",Long.class)).isZero();
    }

    private static Set<String> ruleNames(List<Map<String,Object>> rows){var names=new LinkedHashSet<String>();for(var row:rows)names.add(String.valueOf(row.get("rule_name")));return names;}
}
