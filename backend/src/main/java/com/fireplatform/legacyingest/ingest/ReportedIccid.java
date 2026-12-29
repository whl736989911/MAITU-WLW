package com.fireplatform.legacyingest.ingest;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.legacyingest.LegacyNormalizedEvent;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Extracts a reported ICCID only from legacy models and frames whose evidence is known.
 * The gateway's own card is never attributed to a downstream terminal, and ambiguous
 * or malformed values yield {@code null} so callers keep the existing association.
 */
public final class ReportedIccid {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Pattern VALID = Pattern.compile("89\\d{17,18}");
    private static final Set<String> AEP_MODELS = Set.of("323", "476", "500");
    private static final Set<String> TYY_MODELS = Set.of("119", "172", "174", "313");
    private static final Set<String> CAT1_MODELS = Set.of("589");
    private static final Set<String> TURMASS_GATEWAY_MODELS = Set.of("509", "524");
    private static final List<String> NESTED_CARD_KEYS = List.of("eventContent", "payload");

    private ReportedIccid() { }

    public static String extract(LegacyNormalizedEvent event, String legacyProductId) {
        if (event == null || legacyProductId == null) return null;
        String platform = platform(event.platform());
        String model = productId(legacyProductId);
        if (platform == null || model == null || event.events() == null || event.events().isEmpty()) return null;
        boolean trusted = switch (platform) {
            case "aep_turbo" -> AEP_MODELS.contains(model);
            case "tyy_turbo" -> TYY_MODELS.contains(model);
            case "formttl" -> CAT1_MODELS.contains(model);
            case "turmass" -> TURMASS_GATEWAY_MODELS.contains(model);
            default -> false;
        };
        if (!trusted) return null;

        Set<String> found = new LinkedHashSet<>();
        for (LegacyNormalizedEvent.LegacyEvent legacyEvent : event.events()) {
            if (legacyEvent == null || legacyEvent.paramsJson() == null) continue;
            JsonNode params = object(legacyEvent.paramsJson());
            if (params == null || !trustedSubject(platform, model, event, legacyEvent, params)) continue;
            collect(params, found);
        }
        return found.size() == 1 ? found.iterator().next() : null;
    }

    private static boolean trustedSubject(String platform, String model, LegacyNormalizedEvent event,
            LegacyNormalizedEvent.LegacyEvent legacyEvent, JsonNode params) {
        if ("turmass".equals(platform)) return gatewaySubject(event, params);
        if ("tyy_turbo".equals(platform)) {
            // p174 only reports ICCID in the D9 work-state frame; other frames and empty values are not evidence.
            if ("174".equals(model)) return "D9".equalsIgnoreCase(text(params, "frame_type"));
            return legacyEvent.method() == null || !"thing.event.params".equalsIgnoreCase(legacyEvent.method());
        }
        return true;
    }

    private static boolean gatewaySubject(LegacyNormalizedEvent event, JsonNode params) {
        String gateway = text(params, "gateway");
        if (gateway == null || gateway.isBlank() || allZero(gateway)) return false;
        String terminal = text(params, "partsAddress");
        if (terminal != null && !terminal.isBlank() && !allZero(terminal)) return false;
        String vendor = event.vendorDeviceId();
        return vendor != null && !vendor.isBlank() && vendor.trim().equalsIgnoreCase(gateway.trim());
    }

    private static void collect(JsonNode params, Set<String> found) {
        direct(params, found);
        for (String key : NESTED_CARD_KEYS) {
            JsonNode nested = params.get(key);
            if (nested == null || nested.isNull()) continue;
            if (nested.isTextual()) nested = object(nested.textValue());
            if (nested != null && nested.isObject()) direct(nested, found);
        }
    }

    private static void direct(JsonNode node, Set<String> found) {
        var fields = node.fields();
        while (fields.hasNext()) {
            var entry = fields.next();
            if (!"ICCID".equalsIgnoreCase(entry.getKey())) continue;
            JsonNode value = entry.getValue();
            if (value == null || !value.isTextual()) continue;
            String candidate = value.asText().trim();
            if (VALID.matcher(candidate).matches()) found.add(candidate);
        }
    }

    private static String platform(String raw) {
        if (raw == null) return null;
        String value = raw.trim().toLowerCase(Locale.ROOT);
        if ("oceanconnect_turbo".equals(value)) return "tyy_turbo";
        return switch (value) {
            case "aep_turbo", "tyy_turbo", "formttl", "turmass" -> value;
            default -> null;
        };
    }

    private static String productId(String raw) {
        String value = raw.trim();
        if (value.length() > 1 && (value.charAt(0) == 'p' || value.charAt(0) == 'P')) value = value.substring(1).trim();
        if (value.isEmpty()) return null;
        boolean digits = true;
        for (int index = 0; index < value.length(); index++) {
            if (!Character.isDigit(value.charAt(index))) { digits = false; break; }
        }
        if (!digits) return value.toUpperCase(Locale.ROOT);
        int start = 0;
        while (start < value.length() - 1 && value.charAt(start) == '0') start++;
        return value.substring(start);
    }

    private static JsonNode object(String json) {
        try {
            JsonNode node = MAPPER.readTree(json);
            return node != null && node.isObject() ? node : null;
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String text(JsonNode node, String key) {
        JsonNode value = node == null ? null : node.get(key);
        return value == null || value.isNull() ? null : value.isTextual() ? value.textValue() : value.asText();
    }

    private static boolean allZero(String value) {
        for (int index = 0; index < value.length(); index++) {
            if (value.charAt(index) != '0') return false;
        }
        return true;
    }
}
