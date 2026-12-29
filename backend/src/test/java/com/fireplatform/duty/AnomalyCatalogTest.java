package com.fireplatform.duty;

import static org.assertj.core.api.Assertions.assertThat;

import com.fireplatform.legacyingest.AnomalyCatalog;
import org.junit.jupiter.api.Test;

class AnomalyCatalogTest {
    @Test void lowBatteryNamesUnifyAcrossLegacyAndHikvisionWithoutMergingOtherFaults() {
        var legacy = AnomalyCatalog.classifyFault("thing.event.faults",
            "{\"deviceStateCode\":\"1002027\"}", "1002027", "formttl");
        var hikvision = AnomalyCatalog.classifyFault("HIKVISION_FAULT",
            "{\"source\":\"HIKVISION_FIRECLOUD\",\"code\":\"300003\",\"fault_label\":\"电池低电故障\"}", "300003", "hikvision_firecloud");
        assertThat(legacy.typeKey()).isEqualTo("LOW_BATTERY");
        assertThat(legacy.typeLabel()).isEqualTo("低电量");
        assertThat(hikvision.typeKey()).isEqualTo("LOW_BATTERY");
        assertThat(hikvision.typeLabel()).isEqualTo("低电量");
        assertThat(legacy.sourceCode()).isEqualTo("1002027");
        assertThat(legacy.sourceLabel()).isEqualTo("烟感低电量");
        assertThat(hikvision.sourceLabel()).isEqualTo("电池低电故障");
        assertThat(AnomalyCatalog.displayLabel("1002027", "烟感低电量")).isEqualTo("低电量");
        assertThat(AnomalyCatalog.displayLabel("300003", "电池低电故障")).isEqualTo("低电量");
    }

    @Test void unknownFaultKeepsRawCodeButDoesNotPretendToBeAKnownType() {
        var unknown = AnomalyCatalog.classifyFault("thing.event.faults",
            "{\"deviceStateCode\":\"X-17\"}", "X-17", "formttl");
        assertThat(unknown.typeKey()).isEqualTo("FAULT:X-17");
        assertThat(unknown.typeLabel()).isEqualTo("未知故障");
        assertThat(unknown.sourceCode()).isEqualTo("X-17");
        assertThat(unknown.sourceLabel()).isEqualTo("未知故障类型");
        var missing = AnomalyCatalog.classifyFault("thing.event.faults", "{}", "thing.event.faults", "formttl");
        assertThat(missing.typeKey()).isEqualTo("FAULT:UNKNOWN:thing.event.faults");
        assertThat(missing.typeLabel()).isEqualTo("未知故障");
        assertThat(missing.sourceCode()).isNull();
    }

    @Test void deviceReportedOfflineFaultIsReportedAndNotTheRuleOfflineAnomaly() {
        var reported = AnomalyCatalog.classifyFault("HIKVISION_FAULT",
            "{\"source\":\"HIKVISION_FIRECLOUD\",\"code\":\"300002\",\"fault_label\":\"离线故障\"}", "300002", "hikvision_firecloud");
        assertThat(reported.origin()).isEqualTo("REPORTED");
        assertThat(reported.typeKey()).isEqualTo("FAULT:300002");
        assertThat(reported.typeLabel()).isEqualTo("离线故障");
        assertThat(reported.origin()).isNotEqualTo(AnomalyModels.ORIGIN_RULE);
    }

    @Test void plainBatteryReadingOrUnrelatedFaultDoesNotCreateLowBattery() {
        var overheat = AnomalyCatalog.classifyFault("GENERIC_FAULT",
            "{\"source\":\"GENERIC_PRODUCT\",\"code\":\"FAULT_OVERHEAT\"}", "FAULT_OVERHEAT", "generic");
        assertThat(overheat.typeKey()).isEqualTo("FAULT:FAULT_OVERHEAT");
        assertThat(overheat.typeLabel()).isEqualTo("未知故障");
        assertThat(AnomalyCatalog.lowBattery("1002003", "防拆报警")).isFalse();
        assertThat(AnomalyCatalog.lowBattery(null, "剩余电量 15%")).isFalse();
    }
}
