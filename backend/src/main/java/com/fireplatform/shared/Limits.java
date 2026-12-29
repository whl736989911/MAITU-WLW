package com.fireplatform.shared;

import java.time.Duration;
import java.util.List;
import java.util.Map;

/** Central policy: only the explicitly listed business settings are user-editable. */
public final class Limits {
    private Limits() { }
    public static final int MIN_PASSWORD_LENGTH = 6;
    public static final int MAX_PASSWORD_LENGTH = 128;
    public static final String PASSWORD_REQUIREMENTS = "密码须为 " + MIN_PASSWORD_LENGTH + "–" + MAX_PASSWORD_LENGTH
        + " 个字符，数字、字母、符号至少使用两类（空格不计为符号）";
    public static final int MAX_PAGE_SIZE = 100;
    public static final int MAX_PAGE = 1_000_000;
    public static final int MAX_KEYWORD_LENGTH = 100;
    public static final int MAX_IDEMPOTENCY_LENGTH = 128;
    public static final int MAX_CHANGE_REASON_LENGTH = 1000;
    public static final int MAX_ALARM_REMARK_LENGTH = 2000;
    public static final int DEVICE_GROUP_NAME_MAX=200, DEVICE_GROUP_DESCRIPTION_MAX=1000;
    public static final int SIM_CARD_ICCID_MAX=64, SIM_CARD_CARRIER_MAX=200, SIM_CARD_SOURCE_NOTE_MAX=1000;
    public static final int NOTIFICATION_NAME_MAX=200, NOTIFICATION_PHONE_MAX=32, NOTIFICATION_BODY_MAX=2000, NOTIFICATION_REASON_MAX=1000;
    public static final int NOTIFICATION_MAX_RECEIVERS=50, NOTIFICATION_MAX_LEVEL=5, NOTIFICATION_MAX_ATTEMPTS=20;
    public static final int NOTIFICATION_RETRY_MAX_SECONDS=86400, NOTIFICATION_ESCALATION_MAX_SECONDS=604800;
    public static final int MAX_PERMISSION_ENTRIES = 128;
    public static final int MAX_ROLE_ASSIGNMENTS = 64;
    public static final int MAX_SCOPE_DEVICES = 1000;
    public static final int MAX_SCOPE_PLACES = 200;
    public static final int MAX_DELEGATED_GRANTS = 1000;
    public static final int JSON_MAX_DEPTH = 32, JSON_MAX_STRING = 131072, JSON_MAX_NUMBER_LENGTH = 64, MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
    public static final Duration SESSION_TTL = Duration.ofHours(8);
    public static final List<String> CUSTOMER_PERMISSIONS = List.of("summary:read", "device:read", "alarm:read", "alarm:review", "inbox:read", "inbox:handle", "notification-recharge:read", "notification-recharge:write");
    public static final List<String> PLATFORM_PERMISSIONS = List.of(
        "summary:read","device:read","alarm:read","alarm:review","alarm:correct","alarm:batch-review","tenants:read","settings:read","settings:write",
        "units:read","units:write","users:read","users:write","users:reset-password","platform-users:read","platform-users:write","platform-users:reset-password",
        "products:read","products:write","products:publish","device:write","device:migrate","faults:handle","sources:read","sources:write","sources:bind","sources:credentials","integrations:read","integrations:write",
        "installation:lock","installation:unlock","installation:maintenance","installation:archive",
        "messages:read","messages:raw","messages:preview","messages:apply","messages:reparse","suppressions:read","suppressions:write","profiles:read","profiles:write",
        "imports:read","imports:write","exports:read","exports:write","inbox:read","inbox:handle","inbox:publish","retention:read","retention:write","tasks:read","parameters:read","parameters:write","alarm:history",
        "notification-config:read","notification-config:write","notification-resources:read","notification-resources:write","notifications:read","notification-recharge:read","notification-recharge:write",
        "unit-parameters:read","unit-parameters:write","unit-notifications:read","unit-notifications:write",
        "audit:read","sim-cards:read","sim-cards:write","sim-cards:bind","sim-embedded:read","sim-embedded:write","sim-inventory:read","sim-inventory:write","sim-expiry:read","sim-expiry:handle","sim-expiry:write",
        "roles:read","roles:write","users:assign-roles","users:assign-scope","platform-users:assign-roles","platform-users:assign-scope","legacy-ingest:read","legacy-ingest:write","alarm-base:read","alarm-base:write","resource-linkage:read","resource-linkage:write",
        "device-services:read","device-services:query","device-services:execute","device-services:engineering",
        "device-registrations:read-global","device-registrations:write-global",
        "device-registrations:write",
        "platform-ops:read","tool-access:write",
        "applications:read","applications:write","applications:forward-raw",
        "topology:read","topology:write","video:read","video:write","video:play","controller:read","controller:write",
        "rules:read","rules:write","rules:publish",
        "maintenance:read","maintenance:write","maintenance:assign","maintenance:review","fire-archives:read","fire-archives:write",
        "payments:read","payments:write","notification-delivery:reconcile","ownership-exceptions:read");
    public record SettingDefinition(String key, long initial, String unit, long min, long max, String description) { }
    public static final Map<String, SettingDefinition> SETTINGS = Map.of(
        "offline_threshold_minutes", new SettingDefinition("offline_threshold_minutes", 2880, "分钟", 1, 525600,
            "仅供设备列表/summary按最近消息时间读时推导连接状态；默认适配24小时心跳。不包含离线扫描、通知或厂商接入。"),
        "default_page_size", new SettingDefinition("default_page_size", 20, "条", 5, MAX_PAGE_SIZE,
            "设备及报警列表未指定size时的默认条数。单次请求硬上限由服务端策略控制。")
    );
    public static boolean validPassword(String password) {
        if (password == null || password.length() > MAX_PASSWORD_LENGTH
            || password.codePointCount(0, password.length()) < MIN_PASSWORD_LENGTH) return false;
        boolean letter = false, digit = false, symbol = false;
        for (int offset = 0; offset < password.length();) {
            int character = password.codePointAt(offset);
            offset += Character.charCount(character);
            if (Character.isLetter(character)) letter = true;
            else if (Character.isDigit(character)) digit = true;
            else if (switch (Character.getType(character)) {
                case Character.CONNECTOR_PUNCTUATION, Character.DASH_PUNCTUATION, Character.START_PUNCTUATION,
                    Character.END_PUNCTUATION, Character.INITIAL_QUOTE_PUNCTUATION, Character.FINAL_QUOTE_PUNCTUATION,
                    Character.OTHER_PUNCTUATION, Character.MATH_SYMBOL, Character.CURRENCY_SYMBOL,
                    Character.MODIFIER_SYMBOL, Character.OTHER_SYMBOL -> true;
                default -> false;
            }) symbol = true;
            if (letter && digit || letter && symbol || digit && symbol) return true;
        }
        return false;
    }
}
