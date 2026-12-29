package com.fireplatform.legacyingest.codec;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

class LegacyDecodeServiceTest {
    private final ObjectMapper mapper = new ObjectMapper();

    @Test void batteryAndCardAreCollectedAcrossEventsIncludingNumericText() {
        var registry = mock(LegacyCodecRegistry.class);
        var runner = mock(LegacyCodecRunner.class);
        when(registry.findLatest("589")).thenReturn(Optional.of(new LegacyCodecRegistry.Decoder("589", 1, "source")));
        when(runner.run(anyString(), eq("AA"), anyMap())).thenReturn(CodecResult.success(List.of(
            new CodecResult.DecodedEvent("thing.event.alarms", Map.of("ICCID", "89860000000000000001")),
            new CodecResult.DecodedEvent("thing.event.heartbeat", Map.of("battery_value", "77", "rssi", -73)))));
        var service = new LegacyDecodeService(registry, runner, mapper);
        var decoded = service.decode(new LegacyDecodeService.DeviceBinding("t", "d", "formttl", "589", Map.of()), "vendor", "AA");
        assertThat(decoded.battery().intValueExact()).isEqualTo(77);
        assertThat(decoded.kind()).isEqualTo("ALARM");
        assertThat(decoded.events()).hasSize(2);
        assertThat(decoded.events().get(0).paramsJson()).contains("ICCID", "89860000000000000001");
        assertThat(decoded.events().get(1).paramsJson()).contains("\"rssi\":-73", "\"battery_value\":\"77\"");
        assertThat(decoded.pendingDecoder()).isFalse();
    }
}
