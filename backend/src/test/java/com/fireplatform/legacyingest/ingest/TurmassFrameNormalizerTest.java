package com.fireplatform.legacyingest.ingest;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

class TurmassFrameNormalizerTest {
    private final ObjectMapper mapper = new ObjectMapper();
    private final TurmassNormalizer normalizer = new TurmassNormalizer();

    private LegacyIngressNormalizer.Parsed parse(String terminal, String hex) throws Exception {
        return parse(terminal, hex, null);
    }

    private LegacyIngressNormalizer.Parsed parse(String terminal, String hex, String sourceTime) throws Exception {
        var body = mapper.createObjectNode().put("addr", terminal).put("data", hex);
        if (sourceTime != null) body.put("tmietmp", sourceTime);
        return normalizer.parse(body, "turmass", null);
    }

    @Test void decodes516Heartbeat() throws Exception {
        var parsed = parse("7030660B", "7E026AE866EC010D001B4CED6508708000487030660B140200000B01152401646902FFA56D010D");
        assertThat(parsed.vendorDeviceId()).isEqualTo("7030660B");
        assertThat(parsed.kind()).isEqualTo("HEARTBEAT");
        assertThat(parsed.fcnt()).isEqualTo("269");
        assertThat(parsed.observedAt().toString()).startsWith("2026-11-02T10:33:16");
        assertThat(parsed.battery().intValue()).isEqualTo(100);
        assertThat(parsed.events().getFirst().paramsJson())
                .contains("\"gateway\":\"70800048\"", "\"partsAddress\":\"7030660B\"",
                        "\"temperature\":21", "\"battery\":100", "\"rssi\":-91", "\"snr\":13");
        assertThat(parsed.pendingDecoder()).isFalse();
    }

    @Test void decodes516TamperFault() throws Exception {
        var parsed = parse("70306A6B", "7E026ADFB8960187001E835D65087090008370306A6B020103140200030B01172401646902FFB66D0111");
        assertThat(parsed.kind()).isEqualTo("FAULT");
        assertThat(parsed.events().getFirst().method()).isEqualTo("thing.event.faults");
        assertThat(parsed.events().getFirst().paramsJson()).contains("1002003", "防拆报警");
    }

    @Test void unknownFaultCodeIsNotReportedAsHeartbeatAndRemainsUnclassified() throws Exception {
        var parsed = parse("70306A6B", "7E026ADFB8960187001E733D65087090008370306A6B0201FF140200030B01172401646902FFB66D0111");
        var event = parsed.events().getFirst();
        assertThat(event.kind()).isEqualTo("OTHER");
        assertThat(event.method()).isEqualTo("thing.event.other");
        assertThat(event.paramsJson()).contains("\"deviceStateCode\":\"FF\"", "未知故障类型");
    }

    @Test void invalidFramesDoNotProduceEventsOrHealthMetadata() throws Exception {
        String valid = "7E026AE866EC010D001B4CED6508708000487030660B140200000B01152401646902FFA56D010D";
        assertRejected(valid.substring(0, 20) + "0000" + valid.substring(24));
        assertRejected(valid.substring(0, 24) + valid.substring(26));
        assertRejected(frame((byte) 0x02, "010401"));
        assertRejected("FFFE" + valid.substring(4));
        assertRejected(valid + "00");
        assertRejected(frame((byte) 0x01, "0102FF"));
    }

    @Test void masksTypeToLowNibbleAndDoesNotStripTrailing7E() throws Exception {
        String valid = "7E026AE866EC010D001B4CED6508708000487030660B140200000B01152401646902FFA56D010D";
        var marked = parse("7030660B", valid.substring(0, 2) + "F2" + valid.substring(4));
        assertThat(marked.kind()).isEqualTo("HEARTBEAT");
        assertThat(marked.events()).hasSize(1);
        var trailingValue = parse("7030660B", frame((byte) 0x02,
                "6508708000487030660B0B017E"));
        assertThat(trailingValue.kind()).isEqualTo("HEARTBEAT");
        assertThat(trailingValue.events().getFirst().paramsJson()).contains("\"temperature\":126");
    }
    @Test void parameterAndResponseTemperatureIsAlarmThresholdAndZeroEpochStaysUnknown() throws Exception {
        String identity = "6508708000487030660B0B0115";
        for (byte type : new byte[] {1, 5}) {
            var parsed = parse("7030660B", frame(type, identity));
            assertThat(parsed.events().getFirst().paramsJson())
                    .contains("\"temperature_alarm_up\":21")
                    .doesNotContain("\"temperature\":");
        }
        String zeroEpochFrame = frame((byte) 2, "6508708000487030660B", "00000000");
        var unknownTime = parse("7030660B", zeroEpochFrame);
        assertThat(unknownTime.observedAt()).isNull();
        assertThat(unknownTime.events().getFirst().paramsJson()).doesNotContain("\"time\":");
        var envelopeTime = parse("7030660B", zeroEpochFrame, "2026-11-16T12:00:00Z");
        assertThat(envelopeTime.observedAt().toString()).isEqualTo("2026-11-16T12:00Z");
    }


    private void assertRejected(String hex) throws Exception {
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> parse("7030660B", hex))
                .isInstanceOfSatisfying(com.fireplatform.shared.ApiError.class,
                        error -> assertThat(error.code).isEqualTo("TURMASS_FRAME_INVALID"))
                .hasMessageContaining("Turmass Java 7E帧无效");
    }

    private String frame(byte type, String payload) {
        return frame(type, payload, "6AE866EC");
    }

    private String frame(byte type, String payload, String epoch) {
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
