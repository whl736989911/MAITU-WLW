package com.fireplatform.legacyingest;

import java.util.Locale;
import java.util.Set;

/**
 * Unified anomaly classification for reported device faults. Low battery is only recognized from an explicit
 * device-reported fault or state; platform battery readings never create an anomaly (027). Platform offline
 * rules use their own rule origin (010/027/052).
 */
public final class AnomalyCatalog {
    public static final String TYPE_OFFLINE = "OFFLINE";
    public static final String TYPE_LOW_BATTERY = "LOW_BATTERY";
    public static final String LABEL_OFFLINE = "离线";
    public static final String LABEL_LOW_BATTERY = "低电量";
    public static final String LABEL_UNKNOWN = "未知故障";

    public static final String ORIGIN_REPORTED = "REPORTED";
    private static final Set<String> LOW_BATTERY_CODES = Set.of(
        "1002002", "1002009", "1002027", "1002045", "1002070", "1002082", "1001027",
        "300003", "300148", "300173", "300286", "300296", "300313"
    );
    private static final Set<String> UNKNOWN_LABELS = Set.of("故障类型未知", "未知故障类型", "未知故障");

    private AnomalyCatalog() { }

    public record FaultType(String typeKey, String typeLabel, String origin, String sourceKind,
                            String sourceCode, String sourceLabel) { }

    public static FaultType classifyFault(String method, String paramsJson, String businessCode, String sourcePlatform) {
        var description = FaultProjection.describe(method, paramsJson);
        String code = trimToNull(description.code());
        if (code == null) {
            String candidate = trimToNull(businessCode);
            if (candidate != null && !candidate.equals(method) && !"FAULT".equals(candidate) && !"OTHER".equals(candidate))
                code = candidate;
        }
        String rawLabel = trimToNull(description.label());
        if (rawLabel == null) rawLabel = "故障类型未知";
        String sourceKind = "HIKVISION_FAULT".equals(method) ? "HIKVISION_FAULT"
            : "GENERIC_FAULT".equals(method) ? "GENERIC_FAULT" : "LEGACY_FAULT";
        return new FaultType(
            unifiedKey(code, rawLabel, method),
            unifiedLabel(code, rawLabel),
            ORIGIN_REPORTED,
            sourceKind,
            code,
            rawLabel);
    }

    /** Display label shared by lists, filters, statistics and device status (031-11). */
    public static String displayLabel(String code, String rawLabel) {
        return unifiedLabel(trimToNull(code), rawLabel == null || rawLabel.isBlank() ? "故障类型未知" : rawLabel);
    }

    public static boolean lowBattery(String code, String label) {
        if (code != null) {
            String normalized = code.trim().toUpperCase(Locale.ROOT);
            if (LOW_BATTERY_CODES.contains(normalized)) return true;
            if (normalized.contains("LOW_BATT") || normalized.contains("LOWBATTERY") || normalized.contains("LOW_BATTERY"))
                return true;
        }
        if (label == null) return false;
        String text = label.toLowerCase(Locale.ROOT);
        return text.contains("低电") || text.contains("低电压") || text.contains("欠压") || text.contains("耗尽")
            || text.contains("low battery") || text.contains("battery low");
    }

    private static String unifiedKey(String code, String label, String method) {
        if (lowBattery(code, label)) return TYPE_LOW_BATTERY;
        if (code != null) return "FAULT:" + code;
        return "FAULT:UNKNOWN:" + (method == null || method.isBlank() ? "UNKNOWN" : method);
    }

    private static String unifiedLabel(String code, String rawLabel) {
        if (lowBattery(code, rawLabel)) return LABEL_LOW_BATTERY;
        String label = rawLabel == null ? "" : rawLabel.trim();
        if (label.isEmpty() || UNKNOWN_LABELS.contains(label) || label.startsWith("未知故障（")) return LABEL_UNKNOWN;
        return label;
    }

    private static String trimToNull(String value) {
        if (value == null) return null;
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }
}
