package com.fireplatform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.bootstrap.Bootstrap;
import com.fireplatform.product.JsonPointerParser;
import java.io.ByteArrayInputStream;
import java.time.*;
import java.util.*;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpMethod;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.*;
import org.springframework.test.web.servlet.MockMvc;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties={"app.roles=all","app.storage=h2-dev","app.data-transfer-key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","spring.datasource.url=jdbc:h2:mem:analysis08;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1","spring.datasource.hikari.connection-init-sql=SET TIME ZONE '-05:00'"})
@AutoConfigureMockMvc @ActiveProfiles("test")
class AnalysisIntegrationTest {
    @DynamicPropertySource static void environment(DynamicPropertyRegistry registry){IngestionIntegrationTest.environment(registry);}
    @Autowired MockMvc mvc; @Autowired ObjectMapper json; @Autowired JdbcTemplate jdbc; @Autowired Bootstrap bootstrap; @Autowired JsonPointerParser parser;
    private final IngestionIntegrationTest f=new IngestionIntegrationTest();
    private static final String API="/api/management/analysis", SCOPE="scope_selected=true&scope_tenant_ids=tenant-a", TOOL="/api/management/tool-access";
    private static final String RANGE="from=2026-06-01&to=2026-06-30", DOWNLOAD="/api/management/data-transfer/exports/";
    private static final OffsetDateTime START=OffsetDateTime.parse("2026-05-31T16:00:00Z");
    @BeforeEach void setup() throws Exception {
        for(String table:List.of("tool_read_log","tool_read_grants","data_transfer_exports","notification_delivery_receipts","notification_provider_attempts","maintenance_record_items"))jdbc.update("DELETE FROM "+table);
        f.mvc=mvc;f.jdbc=jdbc;f.bootstrap=bootstrap;f.json=json;f.parser=parser;f.reset();
    }
    JsonNode read(String url)throws Exception{return f.body(f.call(HttpMethod.GET,url,f.root,null,null,null).andExpect(status().isOk()));}
    void alert(String id,OffsetDateTime at,boolean known){
        jdbc.update("INSERT INTO alarms(id,tenant_id,device_id,device_name,address,event_type,occurred_at,physical_state,response_state,is_simulated,source_time_known,received_at,place_id,location_kind) VALUES(?,'tenant-a','device-a','Alarm','Site','FIRE',?,'FIRE','UNHANDLED',FALSE,?,?,?,'POINT')",id,known?at:at.plusDays(45),known,at,f.placeId);
    }
    @Test void receiptFallbackInclusiveStartExclusiveEndAndOverlappingTreeAgreeWithExport()throws Exception{
        alert("start",START,false);alert("before",START.minusSeconds(1),true);alert("end",START.plusDays(30),true);
        var list=read("/api/management/alarm-workbench?"+SCOPE+"&occurred_from="+START+"&occurred_to="+START.plusDays(30));
        assertThat(list.path("total").asInt()).isOne();assertThat(list.at("/items/0/id").asText()).isEqualTo("start");
        var request=Map.of("kind","ALARMS","format","CSV","reason","按时段核对","filters",Map.of("unit_ids","tenant-a","occurred_from",START.toString(),"occurred_to",START.plusDays(30).toString()));
        var exported=f.body(f.call(HttpMethod.POST,"/api/management/data-transfer/exports",f.root,null,"receipt-range",request).andExpect(status().isOk()));
        assertThat(exported.path("row_count").asInt()).isOne();
        jdbc.update("INSERT INTO places(id,tenant_id,parent_place_id,name,revision) VALUES ('child','tenant-a',?,'楼层',0)",f.placeId);
        jdbc.update("UPDATE alarms SET place_id='child' WHERE id='start'");
        var url=API+"?topic=ALARMS&"+RANGE+"&scope_selected=true&scope_place_ids="+f.placeId+",child";
        var summary=read(url);assertThat(summary.at("/tables/0/total").asInt()).isOne();assertThat(summary.at("/tables/1/total").asInt()).isEqualTo(2);
        String drill=url+"&table=0&chart=0&bar=0&snapshot="+summary.path("snapshot").asText();
        assertThat(read(drill).at("/items/0/0").asText()).isEqualTo("start");
        java.util.concurrent.CompletableFuture.runAsync(()->jdbc.update("UPDATE alarms SET response_state='HANDLED', conclusion='TEST' WHERE id='start'")).join();
        f.call(HttpMethod.GET,drill,f.root,null,null,null).andExpect(status().isConflict());
        assertThat(read(url).at("/tables/0/total").asInt()).isZero();
    }
    @Test void customerHistoryExportsUseTheAppliedMonthAndFaultOverlapMode()throws Exception{
        String initial=f.login("customer-a",IngestionIntegrationTest.INITIAL,"customer");
        f.call(HttpMethod.POST,"/api/auth/change-password",initial,null,null,Map.of("current_password",IngestionIntegrationTest.INITIAL,"new_password",IngestionIntegrationTest.PASSWORD)).andExpect(status().isNoContent());
        for(String permission:List.of("exports:read","exports:write"))
            jdbc.update("INSERT INTO user_permissions(user_id,permission) SELECT id,? FROM app_users WHERE username='customer-a'",permission);
        var customer=f.login("customer-a",IngestionIntegrationTest.PASSWORD,"customer");
        alert("june",START,false);alert("july",START.plusDays(30),true);
        jdbc.update("INSERT INTO legacy_ingest_events(id,tenant_id,device_id,kind,method,params_json,business_code,observed_at,created_at) VALUES ('may','tenant-a','device-a','FAULT','thing.event.faults','{\"deviceStateCode\":\"1002003\"}','1002003',?,?)",START.minusDays(1),START.minusDays(1));
        var from=START.toString();var to=START.plusDays(30).toString();
        var workbench=f.body(f.call(HttpMethod.GET,"/api/customer/alarm-workbench?occurred_from="+from+"&occurred_to="+to,customer,null,null,null).andExpect(status().isOk()));
        assertThat(workbench.at("/items/0/id").asText()).isEqualTo("june");
        for(String mode:List.of("ALARMS","EXISTS","NEW")){
            var filters=mode.equals("ALARMS")?Map.of("occurred_from",from,"occurred_to",to):Map.of("mode",mode,"from",from,"to",to);
            var input=Map.of("kind",mode.equals("ALARMS")?"ALARMS":"FAULTS","tenant_id","tenant-a","reason","六月核对","format","CSV","filters",filters);
            String path="/api/customer/data-transfer/exports";
            var file=f.body(f.call(HttpMethod.POST,path,customer,null,mode,input).andExpect(status().isOk()));
            assertThat(file.path("row_count").asInt()).isEqualTo(mode.equals("NEW")?0:1);
            var bytes=f.body(f.call(HttpMethod.GET,path+"/"+file.path("id").asText()+"/download",customer,null,null,null).andExpect(status().isOk())).path("content_base64").binaryValue();
            String csv=new String(bytes,java.nio.charset.StandardCharsets.UTF_8);
            assertThat(csv).doesNotContain("july","tenant-b");
            if(mode.equals("ALARMS"))assertThat(csv).contains("june");
            if(mode.equals("EXISTS"))assertThat(csv).contains("1002003");
        }
    }
    @Test void monthlyFilesMatchAndCannotBeDownloadedAfterLossOfDeviceScope()throws Exception{
        alert("june",START,true);
        for(int i=0;i<2;i++){
            jdbc.update("INSERT INTO field_maintenance_records(id,tenant_id,tenant_name,place_id,kind,device_id,serial,actual_at,occurred_at,note) VALUES(?,'tenant-a','园区',?,'MAINTENANCE','device-a','fixture-a',?,?,?)","work"+i,f.placeId,START.plusDays(i),START.plusMonths(2),"=1+1");
            jdbc.update("INSERT INTO maintenance_record_items(record_id,tenant_id,option_id,option_name) VALUES(?,'tenant-a','maintenance-clean','清洁'),(?,'tenant-a','maintenance-replace-battery','更换电池')","work"+i,"work"+i);
        }
        var base=API+"?"+SCOPE+"&"+RANGE;
        assertThat(read(base+"&topic=MAINTENANCE&options=maintenance-clean,maintenance-replace-battery").at("/tables/0/total").asInt()).isEqualTo(2);
        assertThat(read(base+"&topic=BATTERY&table=0").path("items").toString()).contains("24.0");
        var input=Map.of("from","2026-06-01","to","2026-06-30","format","BOTH","topic","DEVICES","comprehensive",true,"notifications",true);
        String path=API+"/reports?"+SCOPE;
        var files=f.body(f.call(HttpMethod.POST,path,f.root,null,"pair",input).andExpect(status().isOk())).path("items");
        assertThat(files.size()).isEqualTo(2);
        var replay=f.body(f.call(HttpMethod.POST,path,f.root,null,"pair",input).andExpect(status().isOk())).path("items");
        for(int i=0;i<2;i++)assertThat(replay.get(i).path("id")).isEqualTo(files.get(i).path("id"));
        String pdfUrl=DOWNLOAD+files.get(0).path("id").asText()+"/download";
        String pdfText;
        try(var pdf=org.apache.pdfbox.Loader.loadPDF(read(pdfUrl).path("content_base64").binaryValue())){pdfText=new org.apache.pdfbox.text.PDFTextStripper().getText(pdf);}
        try(var book=new XSSFWorkbook(new ByteArrayInputStream(read(DOWNLOAD+files.get(1).path("id").asText()+"/download").path("content_base64").binaryValue()))){
            // PDFBox can map shared CJK glyphs to compatibility radicals. Compare the actual cutoff timestamp.
            var cutoff=book.getSheetAt(0).getRow(3).getCell(0).getStringCellValue().split("  ·")[0].split("：")[1];
            assertThat(pdfText).contains("work0","work1","june",cutoff);
            var work=java.util.stream.IntStream.range(1,book.getNumberOfSheets()).mapToObj(book::getSheetAt).filter(s->s.getSheetName().contains("维护与更换")).findFirst().orElseThrow();
            assertThat(work.getLastRowNum()).isEqualTo(2);assertThat(work.getRow(1).getCell(11).getStringCellValue()).isEqualTo("=1+1");
        }
        jdbc.update("UPDATE user_device_scopes SET mode='DEVICE_SET' WHERE user_id='bootstrap-admin' AND tenant_id='tenant-a'");
        f.call(HttpMethod.GET,pdfUrl,f.root,null,null,null).andExpect(status().isNotFound());
    }
    @Test void groupRequiresConfirmedPickupAndNeverCountsSuppression()throws Exception{
        alert("fire",START,true);
        for(int i=1;i<=3;i++)jdbc.update("INSERT INTO notification_provider_attempts(id,tenant_id,alarm_id,source_id,device_id,contact_id,channel,attempt_no,status,created_at,place_id,location_kind) VALUES(?,'tenant-a','fire','fire','device-a','target','VOICE',?,?,?,?,'POINT')","try"+i,i,i==3?"SUPPRESSED":"SENT",START.plusHours(i),f.placeId);
        String url=API+"?topic=NOTIFICATIONS&"+SCOPE+"&"+RANGE;
        var before=read(url);assertThat(before.at("/tables/0/total").asInt()).isEqualTo(2);assertThat(before.toString()).contains("无法确认").doesNotContain("均未接听");
        for(int i=1;i<=2;i++)jdbc.update("INSERT INTO notification_delivery_receipts(attempt_id,tenant_id,channel,state,first_observed_at,last_observed_at,last_observation_id) VALUES(?,'tenant-a','VOICE',?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,?)","try"+i,i==1?"NOT_CONNECTED":"HEARD_FULL","obs"+i);
        assertThat(read(url).toString()).contains("后续接听","50.0").doesNotContain("均未接听");
    }
    @Test void independentToolReadsOnlyRequestedFieldsAndCanBeDisabledOrRevoked()throws Exception{
        var body=Map.of("tenant_id","tenant-a","topic","DEVICES","name","统计","fields",List.of("设备编号"),"expires_at",OffsetDateTime.now().plusHours(1).toString());
        var created=f.body(f.call(HttpMethod.POST,TOOL,f.root,null,"create",body).andExpect(status().isOk()));
        String id=created.path("id").asText(),token=created.path("credential").asText(),url="/api/tools/query?"+RANGE;
        assertThat(read(TOOL).toString()).doesNotContain(token);
        var invalid=new HashMap<String,Object>(body);invalid.put("fields",List.of("充值次数"));
        f.call(HttpMethod.POST,TOOL,f.root,null,"invalid",invalid).andExpect(status().isBadRequest());
        var result=f.body(mvc.perform(get(url).header("Authorization","Tool "+token)).andExpect(status().isOk()));
        assertThat(result.path("items").toString()).isEqualTo("[[\"fixture-a\"]]");assertThat(result.has("metrics")).isFalse();
        f.call(HttpMethod.GET,url,f.root,null,null,null).andExpect(status().isForbidden());
        int rev=0;
        for(String state:List.of("DISABLED","ACTIVE","REVOKED")){
            f.call(HttpMethod.PUT,TOOL+"/"+id,f.root,null,null,Map.of("expected_revision",rev++,"status",state)).andExpect(status().is2xxSuccessful());
            mvc.perform(get(url).header("Authorization","Tool "+token)).andExpect(state.equals("ACTIVE")?status().isOk():status().isForbidden());
        }
        assertThat(read(TOOL).path("logs").toString()).contains("DENIED","SUCCESS").doesNotContain(token,"fixture-a");
    }
    @Test void tenThousandCsvRowsAreCompleteAndNextRowIsRejected()throws Exception{
        jdbc.update("INSERT INTO alarms(id,tenant_id,device_id,device_name,address,event_type,occurred_at,physical_state,response_state,is_simulated) SELECT 'bulk-' || seq.num,'tenant-a','device-a','Alarm','Site','FIRE',CURRENT_TIMESTAMP,'FIRE','UNHANDLED',FALSE FROM SYSTEM_RANGE(1,10000) AS seq(num)");
        var input=Map.of("kind","ALARMS","format","CSV","reason","导出核对","filters",Map.of("unit_ids","tenant-a"));
        var files=f.body(f.call(HttpMethod.POST,"/api/management/data-transfer/exports",f.root,null,"ten-k",input).andExpect(status().isOk()));
        var response=f.call(HttpMethod.GET,DOWNLOAD+files.get("id").asText()+"/download",f.root,null,null,null)
            .andExpect(status().isOk()).andReturn().getResponse();
        // Parse as a download client, not with the server's smaller inbound request-string limit.
        var artifact=new ObjectMapper().readTree(response.getContentAsByteArray());
        var csv=new String(artifact.get("content_base64").binaryValue(),java.nio.charset.StandardCharsets.UTF_8);
        assertThat(csv.lines().count()).isEqualTo(10001);assertThat(csv).contains("bulk-10000");
        alert("overflow",START,true);
        f.call(HttpMethod.POST,"/api/management/data-transfer/exports",f.root,null,"over",input).andExpect(status().isBadRequest());
    }
}
