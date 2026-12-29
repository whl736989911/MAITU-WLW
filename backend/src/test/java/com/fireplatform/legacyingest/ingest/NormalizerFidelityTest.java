package com.fireplatform.legacyingest.ingest;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.OffsetDateTime;
import org.junit.jupiter.api.Test;

class NormalizerFidelityTest {
    private static final String CARD = "89860000000000000001";
    private final ObjectMapper json = new ObjectMapper();

    @Test void aepEventReportKeepsEventContentBatteryAndCard() throws Exception {
        var body = json.readTree("""
            {"deviceId":"stable","messageType":"eventReport","timestamp":1793567822819,
             "eventContent":{"battery_value":81,"smoke_value":209,"ICCID":"89860000000000000001"}}""");
        var parsed = new AepTurboNormalizer(json).parse(body, "aep_turbo", null);
        assertThat(parsed.battery().intValueExact()).isEqualTo(81);
        assertThat(parsed.observedAt()).isEqualTo(OffsetDateTime.parse("2026-11-01T21:17:02.819Z"));
        assertThat(parsed.events().getFirst().paramsJson())
            .contains("\"eventContent\"", CARD, "\"battery_value\":81");
    }

    @Test void aepEventReportReadsPayloadEventContentWhenBodyOmitsIt() throws Exception {
        var body = json.readTree("""
            {"deviceId":"stable","messageType":"eventReport",
             "payload":{"eventContent":{"battery":42}}}""");
        var parsed = new AepTurboNormalizer(json).parse(body, "aep_turbo", null);
        assertThat(parsed.battery().intValueExact()).isEqualTo(42);
        assertThat(parsed.events().getFirst().paramsJson()).contains("\"battery\":42");
    }

    @Test void cat1NestedParamsKeepCardBatterySignalAndPlatformTime() throws Exception {
        String encoded = json.writeValueAsString(json.writeValueAsString(java.util.Map.of(
            "ICCID", CARD, "battery", 75, "rssi", -73, "lsnr", -5.3, "smoke_concentration", 9,
            "deviceStateCode", "1001001")));
        var body = json.readTree("{\"platformMsg\":{\"deviceId\":\"cat1\",\"time\":1793342705},\"params\":" + encoded + "}");
        var parsed = new FormTtlNormalizer(json).parse(body, "formttl", "Alarm");
        assertThat(parsed.observedAt()).isEqualTo(OffsetDateTime.parse("2026-10-30T06:45:05Z"));
        assertThat(parsed.events().getFirst().observedAt()).isEqualTo(OffsetDateTime.parse("2026-10-30T06:45:05Z"));
        assertThat(parsed.battery().intValueExact()).isEqualTo(75);
        assertThat(parsed.events().getFirst().paramsJson())
            .contains(CARD, "\"battery\":75", "\"rssi\":-73", "\"lsnr\":-5.3");
    }

    @Test void cat1BatteryValueFallbackAndParseMsgBatteryValueFallback() throws Exception {
        var cat1 = new FormTtlNormalizer(json).parse(json.readTree(
            "{\"deviceId\":\"cat1\",\"params\":{\"battery_value\":66}}"), "formttl", null);
        assertThat(cat1.battery().intValueExact()).isEqualTo(66);
        var parseMsg = new FormTtlNormalizer(json).parse(json.readTree(
            "{\"deviceId\":\"ttl\",\"parseMsg\":[{\"method\":\"thing.event.heartbeat\","
                + "\"params\":[{\"battery_value\":88,\"ICCID\":\"" + CARD + "\"}]}]}"), "formttl", null);
        assertThat(parseMsg.battery().intValueExact()).isEqualTo(88);
        assertThat(parseMsg.events().getFirst().paramsJson()).contains(CARD, "\"battery_value\":88");
    }

    @Test void maituNumericMillisecondAndSecondTimestampsPreserveSourceTime() throws Exception {
        var normalizer = new MaituMqttNormalizer(json);
        var expected = OffsetDateTime.parse("2026-11-01T20:31:45Z");
        var millis = normalizer.parse(json.readTree("""
            {"deviceId":"m","data":"B2B000130000E1","ts":1793565105000,
             "rssi":-73,"lsnr":-5.3,"rsrp":-84.0,"battery":75}"""), "maitu_mqtt", null);
        assertThat(millis.observedAt()).isEqualTo(expected);
        assertThat(millis.events().getFirst().observedAt()).isEqualTo(expected);
        assertThat(millis.battery().intValueExact()).isEqualTo(75);
        assertThat(millis.events().getFirst().paramsJson())
            .contains("\"rssi\":-73", "\"lsnr\":-5.3", "\"rsrp\":-84.0", "\"battery\":75");
        var seconds = normalizer.parse(json.readTree(
            "{\"deviceId\":\"m\",\"data\":\"B2B000130000E1\",\"ts\":1793565105}"), "maitu_mqtt", null);
        assertThat(seconds.observedAt()).isEqualTo(expected);
    }

    @Test void lorawanKeepsRadioGatewayMetadataAndTimeButDropsSentinelBattery() throws Exception {
        var body = json.readTree("""
            {"deveui":"0000000000000001","data":"B2B000130000E1","fcnt":327,"port":1,
             "datetime":"2026-10-30T07:07:22Z","datr":"SF12BW125","freq":473.3,"codr":"4/5",
             "mac":"0200000000000001","devaddr":"00000001","best_gw":"0200000000000001",
             "lsnr":-10.5,"rssi":-145,"battery":255}""");
        var parsed = new LorawanTurboNormalizer(json).parse(body, "lorawan_turbo", null);
        assertThat(parsed.battery()).isNull();
        assertThat(parsed.observedAt()).isEqualTo(OffsetDateTime.parse("2026-10-30T07:07:22Z"));
        assertThat(parsed.events().getFirst().paramsJson())
            .contains("\"lsnr\":-10.5", "\"rssi\":-145", "\"devaddr\":\"00000001\"",
                "\"codr\":\"4/5\"", "\"mac\":\"0200000000000001\"", "\"best_gw\":\"0200000000000001\"")
            .doesNotContain("\"battery\"");
    }

    @Test void turmassGatewayAndTerminalFramesKeepSubjectSignalBatteryAndCardEvidence() throws Exception {
        String cardHex = "89860000000000000001";
        String gatewayFrame = frame((byte) 2, "65080000000100000000"
            + "700A" + cardHex + "2401646902FFA56D010D6C02FFB3");
        var gateway = new TurmassNormalizer().parse(json.readTree(
            "{\"addr\":\"00000001\",\"data\":\"" + gatewayFrame + "\"}"), "turmass", null);
        assertThat(gateway.vendorDeviceId()).isEqualTo("00000001");
        assertThat(gateway.battery().intValueExact()).isEqualTo(100);
        assertThat(gateway.events().getFirst().paramsJson())
            .contains("\"gateway\":\"00000001\"", "\"ICCID\":\"" + cardHex + "\"",
                "\"battery\":100", "\"rssi\":-91", "\"snr\":13", "\"rsrp\":-77")
            .doesNotContain("\"partsAddress\"");

        String terminalFrame = frame((byte) 2, "65080000000100000002"
            + "700A" + cardHex + "2401646902FFA5");
        var terminal = new TurmassNormalizer().parse(json.readTree(
            "{\"addr\":\"00000001\",\"data\":\"" + terminalFrame + "\"}"), "turmass", null);
        assertThat(terminal.vendorDeviceId()).isEqualTo("00000002");
        assertThat(terminal.events().getFirst().paramsJson())
            .contains("\"gateway\":\"00000001\"", "\"partsAddress\":\"00000002\"",
                "\"ICCID\":\"" + cardHex + "\"", "\"battery\":100", "\"rssi\":-91");
    }

    private static String frame(byte type, String payload) {
        return frame(type, payload, "6AE866EC");
    }

    private static String frame(byte type, String payload, String epoch) {
        int crc = 0xFFFF;
        byte[] bytes = java.util.HexFormat.of().parseHex(payload);
        for (byte value : bytes) {
            crc ^= value & 0xFF;
            for (int bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) == 0 ? 0 : 0xA001);
        }
        return String.format("7E%02X%s010D%04X%02X%02X%s", type & 0xFF, epoch, bytes.length,
                crc & 0xFF, (crc >>> 8) & 0xFF, payload);
    }
}
