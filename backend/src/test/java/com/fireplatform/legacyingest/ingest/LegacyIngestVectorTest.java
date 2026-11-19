package com.fireplatform.legacyingest.ingest;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import org.mockito.ArgumentCaptor;
import com.fasterxml.jackson.databind.*;
import com.fireplatform.legacyingest.*;
import com.fireplatform.legacyingest.codec.LegacyDecodeService;
import java.nio.file.*;
import java.sql.ResultSet;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.*;

class LegacyIngestVectorTest {
    private final ObjectMapper mapper=new ObjectMapper();
    private JsonNode vector(String name)throws Exception{String configured=System.getenv("LEGACY_APPENDIX");Path root=configured==null||configured.isBlank()?null:Path.of(configured);if(root==null||!Files.exists(root))for(Path candidate:new Path[]{Path.of("/mnt/d/烟感/_incoming/omp-docs/appendix"),Path.of("D:/烟感/_incoming/omp-docs/appendix")})if(Files.exists(candidate)){root=candidate;break;}assertNotNull(root,"真实归档 vectors 未找到");return mapper.readTree(root.resolve("test-vectors").resolve(name+".json").toFile()).path("payload");}
    @Test void lorawanVectorIsPendingWithPreservedRadioMetadata()throws Exception{var parsed=new LorawanTurboNormalizer(mapper).parse(vector("lorawan_uplink"),"lorawan_turbo",null);assertTrue(parsed.pendingDecoder());assertEquals("OTHER",parsed.kind());assertEquals(1,parsed.events().size());assertEquals("2026-10-30T07:07:22Z",parsed.observedAt().toString());assertEquals("100",parsed.battery().toPlainString());assertTrue(parsed.events().getFirst().paramsJson().contains("B2B000130000E1"));assertTrue(parsed.events().getFirst().paramsJson().contains("rssi"));}
    @Test void aepVectorNormalizesPayloadFields()throws Exception{JsonNode body=vector("aep_uplink");var parsed=new AepTurboNormalizer(mapper).parse(body,"aep_turbo",null);assertTrue(parsed.pendingDecoder());assertEquals("274c5391a56d4c1bbee0cbfb87a4f5cb",parsed.vendorDeviceId());assertNotEquals("866055062021354",parsed.vendorDeviceId());assertEquals("OTHER",parsed.kind());assertEquals(1,parsed.events().size());assertNull(parsed.observedAt());assertEquals("100",parsed.battery().toPlainString());assertTrue(parsed.events().getFirst().paramsJson().contains("battery_value"));}
    @Test void turmassVectorDecodesHeartbeatWithTelemetry()throws Exception{var parsed=new TurmassNormalizer().parse(vector("turmass_uplink"),"turmass",null);assertFalse(parsed.pendingDecoder());assertEquals("703066EC",parsed.vendorDeviceId());assertEquals("HEARTBEAT",parsed.kind());assertEquals("2026-10-30T06:45:05Z",parsed.observedAt().toString());assertEquals("100",parsed.battery().toPlainString());var telemetry=mapper.readTree(parsed.events().getFirst().paramsJson());assertEquals(7,telemetry.path("smoke_value").asInt());assertEquals(22,telemetry.path("temperature").asInt());assertEquals(-96,telemetry.path("rssi").asInt());assertEquals(13,telemetry.path("snr").asInt());}
    @Test void tyyVectorExtractsHexPayloadAndCompactUtcTime()throws Exception{String raw="{\"notifyType\":\"deviceDataChanged\",\"service\":{\"serviceType\":\"ServiceAPI\",\"data\":{\"payload\":\"7e016ae7ac2807fa004001006508\"},\"eventTime\":\"20261101T211632Z\",\"serviceId\":\"ServiceAPI\"},\"deviceId\":\"aep-device\"}";var parsed=new TyyTurboNormalizer(mapper).parse(mapper.readTree(raw),"tyy_turbo",null);assertTrue(parsed.pendingDecoder());assertEquals("2026-11-01T21:16:32Z",parsed.observedAt().toString());assertTrue(parsed.events().getFirst().paramsJson().contains("7e016ae7ac28"));}
    @Test void ttlVectorUsesHeartbeatAndUtcPlusEightTime()throws Exception{var parsed=new FormTtlNormalizer(mapper).parse(vector("ttl_to_tsf"),"formttl","telemetry");assertFalse(parsed.pendingDecoder());assertEquals("HEARTBEAT",parsed.kind());assertEquals(1,parsed.events().size());assertEquals("2026-10-30T06:44:16Z",parsed.observedAt().toString());assertEquals("100",parsed.battery().toPlainString());}
    @Test void formTtlFaultWithoutSourceTimeRemainsFaultWithUnknownObservationTime() throws Exception {
        var parsed = new FormTtlNormalizer(mapper).parse(
            mapper.readTree("{\"deviceId\":\"sample\",\"parseMsg\":[{\"method\":\"thing.event.faults\",\"params\":[{\"deviceStateCode\":\"X-17\"}]}]}"),
            "formttl", null);
        assertEquals("FAULT", parsed.events().getFirst().kind());
        assertNull(parsed.events().getFirst().observedAt());
        assertNull(parsed.observedAt());
    }
    private record Fixture(LegacyIngestService service,JdbcTemplate jdbc,LegacyDecodeService decoder,LegacyEventSink sink) { }
    private Fixture fixture(String legacyProductId,boolean decode)throws Exception{
        JdbcTemplate jdbc=mock(JdbcTemplate.class);LegacyDecodeService decoder=mock(LegacyDecodeService.class);LegacyEventSink sink=mock(LegacyEventSink.class);
        doAnswer(invocation->{String sql=invocation.getArgument(0);if(!sql.startsWith("SELECT DISTINCT d.tenant_id"))return List.of();@SuppressWarnings("unchecked") RowMapper<Object> row=(RowMapper<Object>)invocation.getArgument(1);ResultSet rs=mock(ResultSet.class);when(rs.getString(1)).thenReturn("tenant");when(rs.getString(2)).thenReturn("device");when(rs.getString(3)).thenReturn(legacyProductId);return List.of(row.mapRow(rs,0));}).when(jdbc).query(anyString(),any(RowMapper.class),any(Object[].class));
        when(jdbc.queryForObject(startsWith("SELECT EXISTS"),eq(Boolean.class),any(Object[].class))).thenReturn(true);when(jdbc.update(anyString(),any(Object[].class))).thenReturn(1);
        if(decode)when(decoder.decode(any(LegacyDecodeService.DeviceBinding.class),anyString(),anyString())).thenReturn(new LegacyNormalizedEvent("tenant","device","70B3D53AF001A24D","lorawan_turbo","HEARTBEAT",null,null,false,List.of(new LegacyNormalizedEvent.LegacyEvent("HEARTBEAT","thing.event.heartbeat","{}",null))));
        var service=new LegacyIngestService(jdbc,mapper,sink,decoder,List.of(new LorawanTurboNormalizer(mapper),new AepTurboNormalizer(mapper),new TyyTurboNormalizer(mapper),new TurmassNormalizer(),new MaituMqttNormalizer(mapper),new FormTtlNormalizer(mapper)),mock(com.fireplatform.identity.CoordinationFence.class));return new Fixture(service,jdbc,decoder,sink);
    }
    @Test void boundDecoderNormalizesLorawanVector()throws Exception{var f=fixture("334",true);String raw=mapper.writeValueAsString(vector("lorawan_uplink"));var result=f.service().ingest("HTTP_NOTIFY","lorawan_turbo",null,raw);assertEquals("NORMALIZED",result.state());assertTrue(result.events()>=1);verify(f.decoder()).decode(argThat(binding->binding.legacyProductId().equals("334")),eq("70B3D53AF001A24D"),eq("B2B000130000E1"));verify(f.jdbc()).update(startsWith("UPDATE legacy_ingest_messages SET state=?"),eq("NORMALIZED"),anyString());}
    @Test void unboundProductLeavesLorawanPending()throws Exception{var f=fixture(null,false);var result=f.service().ingest("HTTP_NOTIFY","lorawan_turbo",null,mapper.writeValueAsString(vector("lorawan_uplink")));assertEquals("PENDING_DECODER",result.state());assertTrue(result.events()>=1);ArgumentCaptor<LegacyNormalizedEvent> normalized=ArgumentCaptor.forClass(LegacyNormalizedEvent.class);verify(f.sink()).accept(anyString(),normalized.capture());assertEquals("OTHER",normalized.getValue().events().getFirst().kind());verify(f.decoder(),never()).decode(any(),anyString(),anyString());}
    @Test void decoderFailureKeepsRawMessageAndPendingState()throws Exception{var f=fixture("missing-product",false);when(f.decoder().decode(any(LegacyDecodeService.DeviceBinding.class),anyString(),anyString())).thenThrow(new IllegalStateException("decoder failed"));String raw=mapper.writeValueAsString(vector("lorawan_uplink"));var result=f.service().ingest("HTTP_NOTIFY","lorawan_turbo",null,raw);assertEquals("PENDING_DECODER",result.state());assertTrue(result.events()>=1);ArgumentCaptor<Object[]> values=ArgumentCaptor.forClass(Object[].class);verify(f.jdbc()).update(startsWith("INSERT INTO legacy_ingest_messages"),values.capture());assertEquals(raw,values.getValue()[7]);}
    @Test void maituMqttPayloadIsStoredPendingWithoutDecoderBinding()throws Exception{var f=fixture(null,false);String raw="{\"deviceId\":\"70B3D53AF001A24D\",\"data\":\"B2B000130000E1\",\"ts\":1793342705}";var result=f.service().ingest("MQTT_IOT_UPLINK","maitu_mqtt",null,raw);assertEquals("PENDING_DECODER",result.state());ArgumentCaptor<Object[]> values=ArgumentCaptor.forClass(Object[].class);verify(f.jdbc()).update(startsWith("INSERT INTO legacy_ingest_messages"),values.capture());assertEquals(raw,values.getValue()[7]);}
}
