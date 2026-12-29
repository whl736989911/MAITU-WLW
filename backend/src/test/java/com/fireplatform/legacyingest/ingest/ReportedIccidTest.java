package com.fireplatform.legacyingest.ingest;

import static org.assertj.core.api.Assertions.assertThat;

import com.fireplatform.legacyingest.LegacyNormalizedEvent;
import java.util.List;
import org.junit.jupiter.api.Test;

class ReportedIccidTest {
    private static final String CARD = "89860000000000000001";

    private static LegacyNormalizedEvent event(String platform, String vendorDeviceId, String... paramsJson) {
        var events = java.util.Arrays.stream(paramsJson)
            .map(json -> new LegacyNormalizedEvent.LegacyEvent("OTHER", "thing.event.other", json, null))
            .toList();
        return new LegacyNormalizedEvent("tenant", "device", vendorDeviceId, platform, "OTHER", null, null, false, events);
    }

    @Test void aepTrustedModelsReturnOnlyPlainValidIccidAndRejectUnknownOrP223() {
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"" + CARD + "\"}"), "323")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"" + CARD + "\"}"), "00000500")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"" + CARD + "\"}"), "476")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"" + CARD + "\"}"), "p323")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"" + CARD + "\"}"), "223")).isNull();
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"" + CARD + "\"}"), "999")).isNull();
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"" + CARD + "\"}"), null)).isNull();
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"88860000000000000001\"}"), "323")).isNull();
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"8986000000000000001\"}"), "323")).isEqualTo("8986000000000000001");
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\" " + CARD + " \"}"), "323")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"12345\"}"), "323")).isNull();
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"8986000000000000000X\"}"), "323")).isNull();
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":89860000000000000001}"), "323")).isNull();
    }

    @Test void aepEventContentIsSearchedOnlyForTrustedModel() {
        String nested = "{\"eventContent\":{\"ICCID\":\"" + CARD + "\"}}";
        String textual = "{\"eventContent\":\"{\\\"ICCID\\\":\\\"" + CARD + "\\\"}\"}";
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", nested), "323")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", textual), "323")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", nested), "223")).isNull();
    }

    @Test void conflictingReportedIccidsAreNotGuessed() {
        String other = "89860000000000000002";
        assertThat(ReportedIccid.extract(event("formttl", "d",
            "{\"ICCID\":\"" + CARD + "\"}", "{\"ICCID\":\"" + other + "\"}"), "589")).isNull();
        assertThat(ReportedIccid.extract(event("formttl", "d",
            "{\"ICCID\":\"" + CARD + "\"}", "{\"ICCID\":\"" + CARD + "\"}"), "589")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("aep_turbo", "d",
            "{\"ICCID\":\"" + CARD + "\",\"eventContent\":{\"ICCID\":\"" + other + "\"}}"), "323")).isNull();
    }

    @Test void tyy174RequiresD9WorkStateFrame() {
        assertThat(ReportedIccid.extract(event("tyy_turbo", "d",
            "{\"frame_type\":\"D9\",\"ICCID\":\"" + CARD + "\"}"), "174")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("tyy_turbo", "d",
            "{\"frame_type\":\"d9\",\"ICCID\":\"" + CARD + "\"}"), "174")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("tyy_turbo", "d",
            "{\"frame_type\":\"D2\",\"ICCID\":\"" + CARD + "\"}"), "174")).isNull();
        assertThat(ReportedIccid.extract(event("tyy_turbo", "d",
            "{\"ICCID\":\"" + CARD + "\"}"), "174")).isNull();
    }

    @Test void tyy119AndDocumentedModelsTrustValidCardButNotParamsFrames() {
        var heartbeat = new LegacyNormalizedEvent("t", "d", "d", "tyy_turbo", "HEARTBEAT", null, null, false, List.of(
            new LegacyNormalizedEvent.LegacyEvent("HEARTBEAT", "thing.event.heartbeat",
                "{\"ICCID\":\"" + CARD + "\"}", null)));
        assertThat(ReportedIccid.extract(heartbeat, "119")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(heartbeat, "172")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(heartbeat, "313")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(heartbeat, "174")).isNull();
        var params = new LegacyNormalizedEvent("t", "d", "d", "tyy_turbo", "PARAM", null, null, false, List.of(
            new LegacyNormalizedEvent.LegacyEvent("PARAM", "thing.event.params",
                "{\"ICCID\":\"" + CARD + "\"}", null)));
        assertThat(ReportedIccid.extract(params, "119")).isNull();
    }

    @Test void cat1OnlyTrustedModelKeepsObjectCard() {
        String params = "{\"ICCID\":\"" + CARD + "\",\"battery\":75}";
        assertThat(ReportedIccid.extract(event("formttl", "d", params), "589")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("formttl", "d", params), "0589")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("formttl", "d", params), "p589")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("formttl", "d", params), "588")).isNull();
        assertThat(ReportedIccid.extract(event("formttl", "d", params), "323")).isNull();
        assertThat(ReportedIccid.extract(event("formttl", "d", params), null)).isNull();
    }

    @Test void turmassGatewayCardNeverGoesToTerminal() {
        String gatewayFrame = "{\"gateway\":\"00000001\",\"ICCID\":\"" + CARD + "\"}";
        String terminalFrame = "{\"gateway\":\"00000001\",\"partsAddress\":\"00000002\",\"ICCID\":\"" + CARD + "\"}";
        assertThat(ReportedIccid.extract(event("turmass", "00000001", gatewayFrame), "509")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("turmass", "00000001", gatewayFrame), "524")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(event("turmass", "00000002", terminalFrame), "516")).isNull();
        assertThat(ReportedIccid.extract(event("turmass", "00000002", terminalFrame), "514")).isNull();
        assertThat(ReportedIccid.extract(event("turmass", "00000002", terminalFrame), "509")).isNull();
        assertThat(ReportedIccid.extract(event("turmass", "00000001", gatewayFrame), "516")).isNull();
        assertThat(ReportedIccid.extract(event("turmass", "00000002", gatewayFrame), "509")).isNull();
        assertThat(ReportedIccid.extract(event("turmass", "00000001",
            "{\"ICCID\":\"" + CARD + "\"}"), "509")).isNull();
        assertThat(ReportedIccid.extract(event("turmass", "00000001",
            "{\"gateway\":\"00000001\",\"partsAddress\":\"00000000\",\"ICCID\":\"" + CARD + "\"}"), "509")).isEqualTo(CARD);
    }

    @Test void lorawanMaituUnknownPlatformsAndEmptyCardYieldNoIccid() {
        String params = "{\"ICCID\":\"" + CARD + "\"}";
        for (String model : List.of("480", "334", "107")) {
            assertThat(ReportedIccid.extract(event("lorawan_turbo", "d", params), model)).isNull();
        }
        assertThat(ReportedIccid.extract(event("maitu_mqtt", "d", params), "500")).isNull();
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"\"}"), "323")).isNull();
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"ICCID\":\"00000000000000000000\"}"), "323")).isNull();
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", "{\"iccid\":\"" + CARD + "\"}"), "323")).isEqualTo(CARD);
        assertThat(ReportedIccid.extract(null, "323")).isNull();
        assertThat(ReportedIccid.extract(event("aep_turbo", "d", params), " ")).isNull();
    }
}
