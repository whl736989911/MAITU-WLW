package com.fireplatform.duty;

import com.fireplatform.legacyingest.AnomalyCatalog;
import com.fireplatform.shared.ApiError;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * Pure anomaly grouping. The same device and anomaly type remains one event until evidence-backed recovery;
 * different types are independent. No device quiet period, maintenance record or manual disposition is recovery
 * evidence. All grouping is deterministic and reads only the supplied source facts (no writes).
 */
public final class AnomalyEngine {
    public static final String MODE_EXISTS = "EXISTS";
    public static final String MODE_NEW = "NEW";
    private static final Set<String> MODES = Set.of(MODE_EXISTS, MODE_NEW);

    public AnomalyEngine() { }

    /** One source report. Offline rule occurrences carry recovery evidence computed from the next valid active report. */
    public record RawOccurrence(
        String occurrenceId, String sourceEventId, String tenantId, String deviceId,
        String kind, String method, String paramsJson, String businessCode, String sourcePlatform,
        OffsetDateTime observedAt, OffsetDateTime receivedAt, OffsetDateTime recordedAt,
        boolean historyOnly, boolean recoveryEvidence, OffsetDateTime recoveredAt, String sourceFaultId,
        String deviceName, String deviceAddress, String devicePlaceId,
        String locationKind, String placeId, String pointId, String locationAddress
    ) { }

    private record Classified(String typeKey, String typeLabel, String origin, String sourceKind,
                              String sourceCode, String sourceLabel) { }

    private record Prepared(RawOccurrence raw, Classified classified, OffsetDateTime effectiveAt,
                            String timeBasis, boolean recovered, OffsetDateTime recoveredAt, String recoveryBasis) { }

    private static final Comparator<OffsetDateTime> NULLS_LAST = Comparator.nullsLast(Comparator.naturalOrder());
    private static final Comparator<Prepared> ORDER = Comparator
        .comparing((Prepared p) -> p.effectiveAt(), NULLS_LAST)
        .thenComparing(p -> p.raw().recordedAt(), NULLS_LAST)
        .thenComparing(p -> p.raw().occurrenceId() == null ? "" : p.raw().occurrenceId());

    public static String normalizeMode(String mode) {
        if (mode == null || mode.isBlank()) return MODE_EXISTS;
        String normalized = mode.trim().toUpperCase(java.util.Locale.ROOT);
        if (!MODES.contains(normalized)) throw ApiError.bad("异常时间筛选方式无效");
        return normalized;
    }

    public List<AnomalyModels.AnomalyDetail> compute(List<RawOccurrence> occurrences) {
        if (occurrences == null || occurrences.isEmpty()) return List.of();
        Map<String, List<Prepared>> partitions = new LinkedHashMap<>();
        for (RawOccurrence raw : occurrences) {
            Prepared prepared = prepare(raw);
            String key = raw.tenantId() + '\u0000' + raw.deviceId() + '\u0000' + prepared.classified().typeKey();
            partitions.computeIfAbsent(key, ignored -> new ArrayList<>()).add(prepared);
        }
        List<AnomalyModels.AnomalyDetail> result = new ArrayList<>();
        for (List<Prepared> partition : partitions.values()) {
            partition.sort(ORDER);
            List<Run> runs = new ArrayList<>();
            Run current = null;
            for (Prepared item : partition) {
                if (current == null) {
                    current = new Run(item);
                    runs.add(current);
                } else if (current.accepts(item)) {
                    current.add(item);
                } else {
                    current = new Run(item);
                    runs.add(current);
                }
            }
            for (Run run : runs) result.add(run.toDetail());
        }
        return result;
    }

    /** 073 time filters: NEW checks first occurrence only; EXISTS checks interval overlap with half-open bounds. */
    public static boolean matchesHistory(AnomalyModels.AnomalyEvent anomaly, OffsetDateTime from, OffsetDateTime to, String mode) {
        String normalized = normalizeMode(mode);
        if (from == null && to == null) return true;
        if (MODE_NEW.equals(normalized)) {
            if (anomaly.firstAt() == null) return false;
            return (from == null || !anomaly.firstAt().isBefore(from)) && (to == null || anomaly.firstAt().isBefore(to));
        }
        if (anomaly.firstAt() == null) return false;
        if (to != null && !anomaly.firstAt().isBefore(to)) return false;
        if (from != null && anomaly.recovered() && anomaly.recoveredAt() != null && !anomaly.recoveredAt().isAfter(from)) return false;
        return true;
    }

    private static Prepared prepare(RawOccurrence raw) {
        OffsetDateTime effective = raw.observedAt() != null ? raw.observedAt() : raw.receivedAt();
        String basis = raw.observedAt() != null ? AnomalyModels.BASIS_OBSERVED
            : raw.receivedAt() != null ? AnomalyModels.BASIS_RECEIVED : AnomalyModels.BASIS_UNKNOWN;
        boolean offline = "OFFLINE".equals(raw.kind());
        Classified classified = offline
            ? new Classified(AnomalyCatalog.TYPE_OFFLINE, AnomalyCatalog.LABEL_OFFLINE,
                AnomalyModels.ORIGIN_RULE, "OFFLINE", null, null)
            : classify(raw);
        boolean recovered = raw.recoveryEvidence();
        String recoveryBasis = recovered ? (offline ? AnomalyModels.RECOVERY_VALID_REPORT : AnomalyModels.RECOVERY_SOURCE) : null;
        return new Prepared(raw, classified, effective, basis, recovered, raw.recoveredAt(), recoveryBasis);
    }

    private static Classified classify(RawOccurrence raw) {
        var fault = AnomalyCatalog.classifyFault(raw.method(), raw.paramsJson(), raw.businessCode(), raw.sourcePlatform());
        return new Classified(fault.typeKey(), fault.typeLabel(), fault.origin(), fault.sourceKind(),
            fault.sourceCode(), fault.sourceLabel());
    }

    private static String effectiveAddress(RawOccurrence raw) {
        return raw.locationKind() == null ? raw.deviceAddress() : raw.locationAddress();
    }

    private static String effectivePlace(RawOccurrence raw) {
        return raw.locationKind() == null ? raw.devicePlaceId() : raw.placeId();
    }

    private final class Run {
        private final Classified classified;
        private final String tenantId;
        private final String deviceId;
        private final List<Prepared> items = new ArrayList<>();
        private final Set<String> sourceFaultIds = new TreeSet<>();
        private int recoveredCount;
        private int unknownRecoveryTime;
        private OffsetDateTime maxRecoveredAt;

        Run(Prepared first) {
            this.classified = first.classified();
            this.tenantId = first.raw().tenantId();
            this.deviceId = first.raw().deviceId();
            add(first);
        }

        boolean accepts(Prepared item) {
            if (!recovered()) return true;
            String faultId = item.raw().sourceFaultId();
            if (faultId != null && sourceFaultIds.contains(faultId)) return true;
            if (item.effectiveAt() == null) return true;
            OffsetDateTime recoveredAt = recoveredAt();
            if (recoveredAt != null) return !item.effectiveAt().isAfter(recoveredAt);
            // Recovery evidence without a trustworthy time: a different known report starts a new event.
            return false;
        }

        void add(Prepared item) {
            items.add(item);
            if (item.recovered()) {
                recoveredCount++;
                if (item.recoveredAt() == null) unknownRecoveryTime++;
                else if (maxRecoveredAt == null || item.recoveredAt().isAfter(maxRecoveredAt)) maxRecoveredAt = item.recoveredAt();
            }
            if (item.raw().sourceFaultId() != null) sourceFaultIds.add(item.raw().sourceFaultId());
        }

        boolean recovered() {
            return !items.isEmpty() && recoveredCount == items.size();
        }

        OffsetDateTime recoveredAt() {
            if (!recovered() || unknownRecoveryTime > 0) return null;
            return maxRecoveredAt;
        }

        AnomalyModels.AnomalyDetail toDetail() {
            items.sort(ORDER);
            Prepared anchor = items.getFirst();
            String id = anchor.raw().sourceEventId() != null ? anchor.raw().sourceEventId() : anchor.raw().occurrenceId();
            String deviceName = anchor.raw().deviceName();
            String deviceAddress = effectiveAddress(anchor.raw());
            String placeId = effectivePlace(anchor.raw());
            String pointId = anchor.raw().pointId();
            String locationKind = anchor.raw().locationKind();
            String locationAddress = anchor.raw().locationAddress();

            Prepared earliest = null, latest = null;
            for (Prepared item : items) {
                if (item.effectiveAt() == null) continue;
                if (earliest == null || item.effectiveAt().isBefore(earliest.effectiveAt())
                    || item.effectiveAt().isEqual(earliest.effectiveAt()) && basisRank(item) < basisRank(earliest)) earliest = item;
                if (latest == null || item.effectiveAt().isAfter(latest.effectiveAt())
                    || item.effectiveAt().isEqual(latest.effectiveAt()) && basisRank(item) < basisRank(latest)) latest = item;
            }
            String firstBasis = earliest == null ? AnomalyModels.BASIS_UNKNOWN : earliest.timeBasis();
            String latestBasis = latest == null ? AnomalyModels.BASIS_UNKNOWN : latest.timeBasis();
            // If all facts are time-unknown, earliest/latest keep the same unknown basis and null instants.
            boolean recovered = recovered();
            OffsetDateTime recoveredAt = recoveredAt();
            String recoveryBasis = recovered
                ? (AnomalyModels.ORIGIN_RULE.equals(classified.origin()) ? AnomalyModels.RECOVERY_VALID_REPORT : AnomalyModels.RECOVERY_SOURCE)
                : null;
            var anomaly = new AnomalyModels.AnomalyEvent(
                id, tenantId, deviceId, deviceName, deviceAddress, placeId, pointId, locationKind, locationAddress,
                classified.typeKey(), classified.typeLabel(), classified.origin(), classified.sourceKind(),
                classified.sourceCode(), classified.sourceLabel(),
                earliest == null ? null : earliest.effectiveAt(), latest == null ? null : latest.effectiveAt(),
                firstBasis, latestBasis, items.size(), recovered, recoveredAt, recoveryBasis);
            List<AnomalyModels.AnomalyOccurrence> views = new ArrayList<>(items.size());
            for (Prepared item : items) {
                RawOccurrence raw = item.raw();
                views.add(new AnomalyModels.AnomalyOccurrence(
                    raw.occurrenceId(), id, raw.sourceEventId(), item.classified().sourceKind(),
                    item.classified().sourceCode(), item.classified().sourceLabel(), raw.method(),
                    raw.observedAt(), raw.receivedAt(), raw.recordedAt(), item.timeBasis(), raw.historyOnly(),
                    effectiveAddress(raw), effectivePlace(raw), raw.pointId(), raw.locationKind(), raw.locationAddress(),
                    raw.sourceFaultId(), item.recovered(), item.recoveredAt(), item.recoveryBasis()));
            }
            return new AnomalyModels.AnomalyDetail(anomaly, views);
        }

        private int basisRank(Prepared p) {
            return AnomalyModels.BASIS_OBSERVED.equals(p.timeBasis()) ? 0 : 1;
        }
    }
}
