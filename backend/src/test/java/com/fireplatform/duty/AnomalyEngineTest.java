package com.fireplatform.duty;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class AnomalyEngineTest {
    private static final OffsetDateTime T = OffsetDateTime.parse("2026-05-24T16:00:00Z");

    private static AnomalyEngine.RawOccurrence fault(String id, String typeCode, OffsetDateTime observed,
            boolean recovered, OffsetDateTime recoveredAt, String sourceFaultId) {
        return new AnomalyEngine.RawOccurrence(id, id, "tenant-a", "device-a", "FAULT", "thing.event.faults",
            "{\"deviceStateCode\":\"" + typeCode + "\"}", typeCode, "formttl", observed, observed, observed, false,
            recovered, recoveredAt, sourceFaultId, "烟感A", "A区一层", "place-a", null, null, null, null);
    }

    private static AnomalyEngine.RawOccurrence offline(String id, OffsetDateTime observed,
            OffsetDateTime nextReport) {
        return new AnomalyEngine.RawOccurrence(id, id, "tenant-a", "device-a", "OFFLINE", "offline.scan", "{}", null, "RULE",
            observed, observed, observed, false, nextReport != null, nextReport, null, "烟感A", "A区一层", "place-a",
            null, null, null, null);
    }

    @Test void sameDeviceSameTypeUntilEvidenceRecoveryCountsOnceWithSeparateFirstAndLatest() {
        var runs = new AnomalyEngine().compute(List.of(
            fault("f1", "1002003", T, false, null, null),
            fault("f2", "1002003", T.plusMinutes(3), false, null, null),
            fault("f3", "1002023", T.plusMinutes(1), false, null, null)));
        assertThat(runs).hasSize(2);
        var tamper = runs.stream().filter(run -> run.anomaly().typeKey().equals("FAULT:1002003")).findFirst().orElseThrow();
        assertThat(tamper.anomaly().occurrenceCount()).isEqualTo(2);
        assertThat(tamper.anomaly().firstAt()).isEqualTo(T);
        assertThat(tamper.anomaly().latestAt()).isEqualTo(T.plusMinutes(3));
        assertThat(tamper.anomaly().recovered()).isFalse();
        assertThat(tamper.occurrences()).hasSize(2);
        var other = runs.stream().filter(run -> run.anomaly().typeKey().equals("FAULT:1002023")).findFirst().orElseThrow();
        assertThat(other.anomaly().firstAt()).isEqualTo(T.plusMinutes(1));
        assertThat(other.anomaly().occurrenceCount()).isEqualTo(1);
    }

    @Test void recoveryStartsNewEventOnlyForLaterReportsAndUnrecoveredTypesStayOpen() {
        var runs = new AnomalyEngine().compute(List.of(
            fault("a1", "300004", T, true, T.plusMinutes(5), "source-a"),
            fault("a2", "300004", T.plusMinutes(6), false, null, "source-b"),
            fault("b1", "1002003", T, false, null, null)));
        var type = runs.stream().filter(run -> run.anomaly().typeKey().equals("FAULT:300004")).toList();
        assertThat(type).hasSize(2);
        assertThat(type.get(0).anomaly().recovered()).isTrue();
        assertThat(type.get(0).anomaly().recoveredAt()).isEqualTo(T.plusMinutes(5));
        assertThat(type.get(0).anomaly().recoveryBasis()).isEqualTo(AnomalyModels.RECOVERY_SOURCE);
        assertThat(type.get(1).anomaly().recovered()).isFalse();
        assertThat(type.get(1).anomaly().firstAt()).isEqualTo(T.plusMinutes(6));
        assertThat(runs.stream().filter(run -> run.anomaly().typeKey().equals("FAULT:1002003")).findFirst().orElseThrow()
            .anomaly().recovered()).isFalse();
    }

    @Test void recoveredWithoutRecoveryTimeKeepsTimeUnknownInsteadOfInventingOne() {
        var runs = new AnomalyEngine().compute(List.of(
            fault("a1", "300004", T, true, null, "source-a")));
        var anomaly = runs.getFirst().anomaly();
        assertThat(anomaly.recovered()).isTrue();
        assertThat(anomaly.recoveredAt()).isNull();
        assertThat(anomaly.recoveryBasis()).isEqualTo(AnomalyModels.RECOVERY_SOURCE);
    }

    @Test void noReportAfterOfflineIsStillCurrentButValidReportEndsOfflineRuleOnce() {
        var runs = new AnomalyEngine().compute(List.of(
            offline("o1", T, T.plusHours(1)),
            offline("o2", T.plusMinutes(10), T.plusHours(1)),
            offline("o3", T.plusHours(2), null)));
        assertThat(runs).hasSize(2);
        assertThat(runs.getFirst().anomaly().typeKey()).isEqualTo("OFFLINE");
        assertThat(runs.getFirst().anomaly().origin()).isEqualTo("RULE");
        assertThat(runs.getFirst().anomaly().occurrenceCount()).isEqualTo(2);
        assertThat(runs.getFirst().anomaly().recovered()).isTrue();
        assertThat(runs.getFirst().anomaly().recoveredAt()).isEqualTo(T.plusHours(1));
        assertThat(runs.getFirst().anomaly().recoveryBasis()).isEqualTo("VALID_REPORT");
        assertThat(runs.get(1).anomaly().recovered()).isFalse();
    }

    @Test void ruleOfflineAndReportedOfflineFaultAreIndependentEvents() {
        var runs = new AnomalyEngine().compute(List.of(
            offline("o1", T, null),
            fault("r1", "300002", T.plusMinutes(1), false, null, null)));
        assertThat(runs).hasSize(2);
        assertThat(runs).extracting(run -> run.anomaly().origin()).containsExactlyInAnyOrder("RULE", "REPORTED");
        assertThat(runs).extracting(run -> run.anomaly().typeKey()).containsExactlyInAnyOrder("OFFLINE", "FAULT:300002");
    }

    @Test void pageInclusiveDatesUseExistsOverlapAndNewFirstOccurrenceWithHalfOpenBounds() {
        var runs = new AnomalyEngine().compute(List.of(
            fault("f1", "1002003", OffsetDateTime.parse("2026-05-24T16:00:00Z"), false, null, null),
            fault("f2", "1002003", OffsetDateTime.parse("2026-07-02T16:00:00Z"), false, null, null)));
        var anomaly = runs.getFirst().anomaly();
        var juneStart = OffsetDateTime.parse("2026-05-31T16:00:00Z"); // 2026-06-01 00:00 +08:00
        var julyStart = OffsetDateTime.parse("2026-06-30T16:00:00Z"); // 2026-07-01 00:00 +08:00
        assertThat(AnomalyEngine.matchesHistory(anomaly, juneStart, julyStart, "EXISTS")).isTrue();
        assertThat(AnomalyEngine.matchesHistory(anomaly, juneStart, julyStart, "NEW")).isFalse();
        assertThat(AnomalyEngine.matchesHistory(anomaly, OffsetDateTime.parse("2026-04-30T16:00:00Z"),
            OffsetDateTime.parse("2026-07-31T16:00:00Z"), "NEW")).isTrue();
        assertThat(AnomalyEngine.matchesHistory(anomaly, julyStart, julyStart.plusDays(1), "NEW")).isFalse();
        assertThat(AnomalyEngine.matchesHistory(anomaly, juneStart, OffsetDateTime.parse("2026-05-24T16:00:00Z"), "EXISTS")).isFalse();
        var julyRun = new AnomalyEngine().compute(List.of(
            fault("f3", "1002003", julyStart, false, null, null))).getFirst().anomaly();
        assertThat(AnomalyEngine.matchesHistory(julyRun, julyStart, julyStart.plusDays(1), "NEW")).isTrue();
        assertThat(AnomalyEngine.matchesHistory(julyRun, juneStart, julyStart, "NEW")).isFalse();
    }

    @Test void eventRecoveredExactlyAtQueryStartIsExcludedFromExists() {
        var runs = new AnomalyEngine().compute(List.of(
            fault("f1", "300004", T, true, T.plusDays(5), "source-a")));
        var anomaly = runs.getFirst().anomaly();
        assertThat(AnomalyEngine.matchesHistory(anomaly, T.plusDays(5), T.plusDays(10), "EXISTS")).isFalse();
        assertThat(AnomalyEngine.matchesHistory(anomaly, T.plusDays(4), T.plusDays(5), "EXISTS")).isTrue();
        assertThat(AnomalyEngine.matchesHistory(anomaly, null, null, "EXISTS")).isTrue();
    }

    @Test void unknownTimesStayUnknownAndDoNotMatchBoundedHistory() {
        var unknown = new AnomalyEngine.RawOccurrence("u1", "u1", "tenant-a", "device-a", "FAULT", "thing.event.faults",
            "{}", null, "formttl", null, null, T, false, false, null, null, "烟感A", "A区一层", "place-a",
            null, null, null, null);
        var anomaly = new AnomalyEngine().compute(List.of(unknown)).getFirst().anomaly();
        assertThat(anomaly.firstAt()).isNull();
        assertThat(anomaly.latestAt()).isNull();
        assertThat(anomaly.firstTimeBasis()).isEqualTo("UNKNOWN");
        assertThat(AnomalyEngine.matchesHistory(anomaly, T.minusDays(1), T.plusDays(1), "EXISTS")).isFalse();
        assertThat(AnomalyEngine.matchesHistory(anomaly, null, null, "EXISTS")).isTrue();
    }

    @Test void receivedTimeIsUsedWithExplicitBasisOnlyWhenSourceObservationMissing() {
        var receivedOnly = new AnomalyEngine.RawOccurrence("r1", "r1", "tenant-a", "device-a", "FAULT", "thing.event.faults",
            "{\"deviceStateCode\":\"1002003\"}", "1002003", "formttl", null, T.plusMinutes(2), T.plusMinutes(2), false,
            false, null, null, "烟感A", "A区一层", "place-a", null, null, null, null);
        var anomaly = new AnomalyEngine().compute(List.of(receivedOnly)).getFirst().anomaly();
        assertThat(anomaly.firstAt()).isEqualTo(T.plusMinutes(2));
        assertThat(anomaly.firstTimeBasis()).isEqualTo("RECEIVED");
    }

    @Test void repeatedOfflineEventsWithoutNewReportGroupButRepeatedAfterRecoveryStartNew() {
        var ordered = new ArrayList<AnomalyEngine.RawOccurrence>();
        ordered.add(offline("o1", T, T.plusHours(2)));
        ordered.add(offline("o2", T.plusMinutes(5), T.plusHours(2)));
        ordered.add(offline("o3", T.plusHours(3), T.plusHours(4)));
        var runs = new AnomalyEngine().compute(ordered);
        assertThat(runs).hasSize(2);
        assertThat(runs.get(0).anomaly().occurrenceCount()).isEqualTo(2);
        assertThat(runs.get(1).anomaly().occurrenceCount()).isEqualTo(1);
    }
}
