package com.fireplatform.duty;

import java.time.OffsetDateTime;
import java.util.List;

/** Read-only anomaly projections. Nothing in this package writes anomaly status or device physical state. */
public final class AnomalyModels {
    private AnomalyModels() { }

    public static final String ORIGIN_REPORTED = "REPORTED";
    public static final String ORIGIN_RULE = "RULE";
    public static final String BASIS_OBSERVED = "SOURCE_OBSERVED";
    public static final String BASIS_RECEIVED = "RECEIVED";
    public static final String BASIS_UNKNOWN = "UNKNOWN";
    public static final String RECOVERY_SOURCE = "SOURCE_RECOVERY";
    public static final String RECOVERY_VALID_REPORT = "VALID_REPORT";

    public record AnomalyEvent(
        String id, String tenantId, String deviceId, String deviceName, String deviceAddress,
        String placeId, String pointId, String locationKind, String locationAddress,
        String typeKey, String typeLabel, String origin, String sourceKind,
        String sourceCode, String sourceLabel,
        OffsetDateTime firstAt, OffsetDateTime latestAt,
        String firstTimeBasis, String latestTimeBasis,
        long occurrenceCount, boolean recovered, OffsetDateTime recoveredAt, String recoveryBasis
    ) { }

    public record AnomalyOccurrence(
        String id, String anomalyId, String sourceEventId, String sourceKind,
        String sourceCode, String sourceLabel, String method,
        OffsetDateTime observedAt, OffsetDateTime receivedAt, OffsetDateTime recordedAt,
        String timeBasis, boolean historyOnly,
        String deviceAddress, String placeId, String pointId, String locationKind, String locationAddress,
        String sourceFaultId, boolean recovered, OffsetDateTime recoveredAt, String recoveryBasis
    ) { }

    public record AnomalyDetail(AnomalyEvent anomaly, List<AnomalyOccurrence> occurrences) {
        public AnomalyDetail {
            occurrences = List.copyOf(occurrences);
        }
    }

    public record CurrentAnomalyDevice(
        String tenantId, String deviceId, String deviceName, String deviceAddress, String placeId,
        List<AnomalyEvent> anomalies
    ) {
        public CurrentAnomalyDevice {
            anomalies = List.copyOf(anomalies);
        }
    }

    public record LinkedAnomaly(
        String id, String typeKey, String typeLabel, String origin,
        OffsetDateTime firstAt, OffsetDateTime latestAt, boolean recovered, OffsetDateTime recoveredAt
    ) { }
}
