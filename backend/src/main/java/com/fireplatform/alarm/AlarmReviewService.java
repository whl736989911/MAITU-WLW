package com.fireplatform.alarm;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.identity.ActorSnapshots;
import com.fireplatform.identity.AuthService;
import com.fireplatform.identity.WriteAuthorization;
import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.AuditService;
import com.fireplatform.shared.DeviceAccessScope;
import com.fireplatform.shared.EventHistorySql;
import com.fireplatform.shared.IdempotencyStore;
import com.fireplatform.shared.Limits;
import com.fireplatform.shared.ReminderScheduling;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.nio.CharBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AlarmReviewService {
    public record ReviewRequest(@NotNull @Min(0) Long expectedRevision,
            @NotBlank @Pattern(regexp = "[A-Z][A-Z0-9_]{1,31}") String conclusion,
            @Size(max = Limits.MAX_ALARM_REMARK_LENGTH) String remark) { }
    public record BatchTarget(@NotBlank @Size(max = 64) String id, @NotNull @Min(0) Long expectedRevision) { }
    public record BatchReviewRequest(@NotEmpty @Size(max = 100) List<@Valid BatchTarget> items,
            @NotBlank @Pattern(regexp = "[A-Z][A-Z0-9_]{1,31}") String conclusion,
            @Size(max = Limits.MAX_ALARM_REMARK_LENGTH) String remark) { }
    public record BatchResult(List<AlarmQueryService.AlarmRow> items) { }
    private record Fingerprint(String tenantId, String alarmId, ReviewRequest body) { }
    private record BatchFingerprint(String tenantId, BatchReviewRequest body) { }
    private record TargetMeta(String id, String deviceId, String groupId) { }
    private record SessionLock(String id, int reviewSeconds) { }
    private record LockedAlarm(long revision, String id, String deviceId, String groupId, boolean groupHead,
            long reviewRound, boolean historyOnly, String physicalState, String responseState, String conclusion,
            String remark) { }
    private record Unit(LockedAlarm representative, List<LockedAlarm> members, SessionLock session, long reviewRound) { }
    private static final String LOCKED_COLUMNS =
        "alarms.id,alarms.device_id,alarms.group_id,alarms.group_head,alarms.review_round,alarms.history_only,"
            + "alarms.physical_state,alarms.response_state,alarms.conclusion,alarms.remark,alarms.revision";

    private final JdbcTemplate jdbc;
    private final WriteAuthorization auth;
    private final IdempotencyStore idem;
    private final AuditService audit;
    private final AlarmQueryService reads;
    private final AlarmTraceWriter traces;
    private final ActorSnapshots actors;
    private final DeviceAccessScope scopes;
    private final ReminderScheduling reminders;
    private final AlarmReviewSettingsService settings;
    private final DatabaseTime time;

    public AlarmReviewService(JdbcTemplate jdbc, WriteAuthorization auth, IdempotencyStore idem, AuditService audit,
            AlarmQueryService reads, AlarmTraceWriter traces, ActorSnapshots actors, DeviceAccessScope scopes,
            ReminderScheduling reminders, AlarmReviewSettingsService settings, DatabaseTime time) {
        this.jdbc = jdbc;
        this.auth = auth;
        this.idem = idem;
        this.audit = audit;
        this.reads = reads;
        this.traces = traces;
        this.actors = actors;
        this.scopes = scopes;
        this.reminders = reminders;
        this.settings = settings;
        this.time = time;
    }

    @Transactional
    public AlarmQueryService.AlarmRow review(AuthService.Identity identity, String tenant, String alarmId, String key,
            ReviewRequest body, String requestId) {
        return mutate(identity, tenant, alarmId, key, body, requestId, false);
    }

    @Transactional
    public AlarmQueryService.AlarmRow correct(AuthService.Identity identity, String tenant, String alarmId, String key,
            ReviewRequest body, String requestId) {
        return mutate(identity, tenant, alarmId, key, body, requestId, true);
    }

    @Transactional
    public BatchResult batchReview(AuthService.Identity identity, String tenant, String key, BatchReviewRequest body,
            String requestId) {
        String actorId = identity.user().id();
        boolean customer = !"management".equals(identity.audience());
        idem.validateKey(key);
        auth.lockAndAuthorize(identity, "alarm:batch-review", tenant, null);
        validateRemark(body.remark());
        if (body.items() == null || body.items().isEmpty() || body.items().size() > 100) throw ApiError.bad("批量复核对象无效");
        var seen = new HashSet<String>();
        for (var item : body.items()) {
            if (item == null || item.id() == null || item.id().isBlank() || item.expectedRevision() == null || item.expectedRevision() < 0) {
                throw ApiError.bad("批量复核对象无效");
            }
            if (!seen.add(item.id())) throw ApiError.bad("批量复核对象重复");
        }
        String hash = idem.fingerprint(new BatchFingerprint(tenant, body));
        List<TargetMeta> metas = new ArrayList<>();
        for (var item : body.items()) metas.add(targetMeta(actorId, tenant, item.id(), customer));
        var replay = idem.replay(actorId, "batch-review", key, hash, BatchResult.class);
        if (replay != null) return replay;
        settings.requireEnabled(body.conclusion(), body.remark());
        var actor = actors.current(actorId);

        // Lock order matches AlarmEventService: devices -> sessions -> alarms, each sorted by id.
        for (String deviceId : metas.stream().map(TargetMeta::deviceId).distinct().sorted().toList()) lockDevice(tenant, deviceId);
        List<String> sessionIds = metas.stream().map(TargetMeta::groupId).filter(Objects::nonNull).distinct().sorted().toList();
        Map<String, SessionLock> sessions = new LinkedHashMap<>();
        for (String sessionId : sessionIds) sessions.put(sessionId, lockSession(tenant, sessionId));
        Map<String, List<LockedAlarm>> groups = new LinkedHashMap<>();
        for (String sessionId : sessionIds) groups.put(sessionId, lockGroup(tenant, sessionId));
        Map<String, LockedAlarm> standalone = new LinkedHashMap<>();
        List<String> standaloneIds = metas.stream().filter(meta -> meta.groupId() == null)
            .map(TargetMeta::id).distinct().sorted().toList();
        for (String id : standaloneIds) {
            var row = lockAlarm(tenant, id);
            if (row.groupId() != null) throw ApiError.conflict("GROUP_CHANGED", "报警分组已变化，请刷新后重试");
            standalone.put(id, row);
        }
        List<Unit> units = new ArrayList<>();
        Set<String> representatives = new HashSet<>();
        for (int i = 0; i < metas.size(); i++) {
            TargetMeta meta = metas.get(i);
            Unit unit;
            if (meta.groupId() != null) {
                var rows = groups.get(meta.groupId());
                if (rows == null || rows.isEmpty() || rows.stream().noneMatch(row -> row.id().equals(meta.id()))) {
                    throw ApiError.conflict("GROUP_CHANGED", "报警分组已变化，请刷新后重试");
                }
                unit = resolveUnit(rows, sessions.get(meta.groupId()), meta.id());
            } else {
                LockedAlarm row = standalone.get(meta.id());
                if (row == null) throw ApiError.conflict("GROUP_CHANGED", "报警分组已变化，请刷新后重试");
                unit = new Unit(row, List.of(row), null, row.reviewRound());
            }
            if (!meta.deviceId().equals(unit.representative().deviceId())) {
                throw ApiError.conflict("GROUP_CHANGED", "报警分组已变化，请刷新后重试");
            }
            if (!representatives.add(unit.representative().id())) throw ApiError.bad("批量复核对象包含同组重复记录");
            units.add(unit);
        }
        for (int i = 0; i < units.size(); i++) {
            Unit unit = units.get(i);
            requireScope(actorId, tenant, customer, unit.members());
            if (unit.representative().revision() != body.items().get(i).expectedRevision()) {
                throw ApiError.conflict("REVISION_CONFLICT", "报警已更新，请刷新后复核");
            }
            requireReviewable(unit, false);
            requireMembersPending(unit);
        }
        List<AlarmQueryService.AlarmRow> results = new ArrayList<>();
        for (int i = 0; i < units.size(); i++) {
            Unit unit = units.get(i);
            applyReview(actorId, tenant, customer, actor, unit, body.conclusion(), body.remark(), false, requestId);
            results.add(reads.alarm(actorId, tenant, unit.representative().id(), customer));
            audit.record(actorId, tenant, "REVIEW_ALARM", body.items().get(i).id(), "SUCCESS", requestId);
        }
        var result = new BatchResult(results);
        idem.save(actorId, "batch-review", key, hash, result);
        return result;
    }

    private AlarmQueryService.AlarmRow mutate(AuthService.Identity identity, String tenant, String alarmId, String key,
            ReviewRequest body, String requestId, boolean correction) {
        String actorId = identity.user().id();
        boolean customer = !"management".equals(identity.audience());
        String permission = correction ? "alarm:correct" : "alarm:review";
        String operation = correction ? "review-correction" : "review";
        idem.validateKey(key);
        auth.lockAndAuthorize(identity, permission, tenant, null);
        validateRemark(body.remark());
        String hash = idem.fingerprint(new Fingerprint(tenant, alarmId, body));
        TargetMeta meta = targetMeta(actorId, tenant, alarmId, customer);
        var replay = idem.replay(actorId, operation, key, hash, AlarmQueryService.AlarmRow.class);
        if (replay != null) return replay;
        settings.requireEnabled(body.conclusion(), body.remark());
        var actor = actors.current(actorId);

        // Lock order matches AlarmEventService: device -> session -> alarm members.
        lockDevice(tenant, meta.deviceId());
        SessionLock session = meta.groupId() == null ? null : lockSession(tenant, meta.groupId());
        List<LockedAlarm> rows;
        if (meta.groupId() != null) {
            rows = lockGroup(tenant, meta.groupId());
            if (rows.stream().noneMatch(row -> row.id().equals(alarmId))) {
                throw ApiError.conflict("GROUP_CHANGED", "报警分组已变化，请刷新后重试");
            }
        } else {
            LockedAlarm row = lockAlarm(tenant, alarmId);
            if (row.groupId() != null) throw ApiError.conflict("GROUP_CHANGED", "报警分组已变化，请刷新后重试");
            rows = List.of(row);
        }
        Unit unit = meta.groupId() == null
            ? new Unit(rows.getFirst(), rows, null, rows.getFirst().reviewRound())
            : resolveUnit(rows, session, alarmId);
        requireScope(actorId, tenant, customer, unit.members());
        if (!unit.representative().deviceId().equals(meta.deviceId())) {
            throw ApiError.conflict("GROUP_CHANGED", "报警分组已变化，请刷新后重试");
        }
        if (unit.representative().revision() != body.expectedRevision()) {
            throw ApiError.conflict("REVISION_CONFLICT", correction ? "报警已更新，请刷新后更正" : "报警已更新，请刷新后复核");
        }
        requireReviewable(unit, correction);
        if (correction) requireMembersHandled(unit); else requireMembersPending(unit);
        applyReview(actorId, tenant, customer, actor, unit, body.conclusion(), body.remark(), correction, requestId);
        audit.record(actorId, tenant, correction ? "CORRECT_ALARM_REVIEW" : "REVIEW_ALARM", alarmId, "SUCCESS", requestId);
        var result = reads.alarm(actorId, tenant, unit.representative().id(), customer);
        idem.save(actorId, operation, key, hash, result);
        return result;
    }

    private void requireReviewable(Unit unit, boolean correction) {
        if (unit.representative().historyOnly()) throw ApiError.conflict("HISTORY_ONLY", "历史补传只供查阅，不参与实时复核");
        String response = unit.representative().responseState();
        if (correction) {
            if (!"HANDLED".equals(response)) throw ApiError.conflict("NOT_REVIEWED", "尚未完成复核，不能更正");
        } else {
            if ("HANDLED".equals(response)) {
                throw ApiError.conflict("ALREADY_REVIEWED", "本轮报警已完成复核；如需修改结论请使用复核更正");
            }
            if (!"UNHANDLED".equals(response)) throw ApiError.conflict("REVIEW_STATE_INVALID", "报警复核状态异常，请刷新后重试");
        }
    }

    private void requireMembersPending(Unit unit) {
        for (LockedAlarm member : unit.members()) {
            if (!"UNHANDLED".equals(member.responseState())) {
                throw ApiError.conflict("ALREADY_REVIEWED", "本轮报警已完成复核；如需修改结论请使用复核更正");
            }
        }
    }

    private void requireMembersHandled(Unit unit) {
        for (LockedAlarm member : unit.members()) {
            if (!"HANDLED".equals(member.responseState())) {
                throw ApiError.conflict("NOT_REVIEWED", "组内同轮记录尚未全部复核，不能更正");
            }
        }
    }

    private void applyReview(String actorId, String tenant, boolean customer, ActorSnapshots.Actor actor, Unit unit,
            String conclusion, String remark, boolean correction, String requestId) {
        LockedAlarm head = unit.representative();
        String action = correction ? "CORRECTED" : "REVIEWED";
        for (LockedAlarm member : unit.members()) {
            var scope = EventHistorySql.access(scopes, actorId, "alarms.tenant_id", "alarms.device_id", "alarms.place_id", "alarms.location_kind", customer);
            var args = new ArrayList<Object>();
            args.add(conclusion);
            args.add(remark);
            args.add(member.id());
            args.add(tenant);
            args.add(member.revision());
            String extra = "";
            if (member.groupId() != null) {
                extra = " AND alarms.group_id=? AND alarms.review_round=?";
                args.add(member.groupId());
                args.add(member.reviewRound());
            }
            args.addAll(scope.bindings());
            int changed = jdbc.update("UPDATE alarms SET response_state='HANDLED',conclusion=?,remark=?,revision=revision+1 "
                    + "WHERE alarms.id=? AND alarms.tenant_id=? AND alarms.revision=?" + extra + scope.and(),
                args.toArray());
            if (changed != 1) throw ApiError.conflict("REVISION_CONFLICT", "报警已更新，请刷新后重试");
            var before = new AlarmTraceModels.State(member.physicalState(), member.responseState(), member.conclusion());
            var after = new AlarmTraceModels.State(member.physicalState(), "HANDLED", conclusion);
            traces.append(tenant, member.id(), action, member.revision(), member.revision() + 1, before, after, null, actor, remark);
            reminders.cancelForHandled(tenant, member.id());
        }
        OffsetDateTime completedAt = time.now();
        if (unit.session() != null && !correction) {
            OffsetDateTime reviewUntil = completedAt.plusSeconds(unit.session().reviewSeconds());
            int changed = jdbc.update("UPDATE alarm_sessions SET reviewed_at=?,review_until=?,revision=revision+1,updated_at=? "
                    + "WHERE tenant_id=? AND id=?",
                completedAt, reviewUntil, completedAt, tenant, unit.session().id());
            if (changed != 1) throw ApiError.conflict("REVISION_CONFLICT", "报警组已更新，请刷新后重试");
        }
        String actorName = actor.name() == null ? actor.id() : actor.name();
        jdbc.update("INSERT INTO alarm_review_records(id,tenant_id,alarm_id,group_id,review_round,action,before_conclusion,"
                + "before_remark,after_conclusion,after_remark,revision_before,revision_after,actor_id,actor_kind,actor_name,"
                + "recorded_at,request_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            UUID.randomUUID().toString(), tenant, head.id(), head.groupId(), unit.reviewRound(), correction ? "CORRECT" : "REVIEW",
            head.conclusion(), head.remark(), conclusion, remark, head.revision(), head.revision() + 1, actorId,
            actor.kind(), actorName, completedAt, requestId);
    }

    private Unit resolveUnit(List<LockedAlarm> rows, SessionLock session, String targetId) {
        List<LockedAlarm> heads = rows.stream().filter(LockedAlarm::groupHead).toList();
        if (heads.size() != 1) throw ApiError.conflict("GROUP_STATE_INVALID", "报警组代表记录异常，请刷新后重试");
        LockedAlarm head = heads.getFirst();
        long round = head.reviewRound();
        LockedAlarm target = rows.stream().filter(row -> row.id().equals(targetId)).findFirst()
            .orElseThrow(() -> ApiError.conflict("GROUP_CHANGED", "报警分组已变化，请刷新后重试"));
        if (target.reviewRound() != round) {
            throw ApiError.conflict("REVISION_CONFLICT", "该报警已进入新一轮复核，过时成员请求不会覆盖后续轮次，请刷新后重试");
        }
        List<LockedAlarm> members = rows.stream().filter(row -> row.reviewRound() == round).toList();
        if (members.isEmpty()) throw ApiError.conflict("GROUP_STATE_INVALID", "报警组同轮成员异常，请刷新后重试");
        return new Unit(head, members, session, round);
    }

    private TargetMeta targetMeta(String actorId, String tenant, String alarmId, boolean customer) {
        var scope = access(actorId, customer);
        var args = new ArrayList<Object>();
        args.add(tenant);
        args.add(alarmId);
        args.addAll(scope.bindings());
        var rows = jdbc.query("SELECT alarms.id,alarms.device_id,alarms.group_id FROM alarms "
                + "WHERE alarms.tenant_id=? AND alarms.id=?" + scope.and(),
            (rs, n) -> new TargetMeta(rs.getString("id"), rs.getString("device_id"), rs.getString("group_id")), args.toArray());
        if (rows.isEmpty()) throw ApiError.missing();
        return rows.getFirst();
    }

    private DeviceAccessScope.Filter access(String actorId, boolean customer) {
        return EventHistorySql.access(scopes, actorId, "alarms.tenant_id", "alarms.device_id", "alarms.place_id", "alarms.location_kind", customer);
    }

    private void requireScope(String actorId, String tenant, boolean customer, List<LockedAlarm> members) {
        var scope = access(actorId, customer);
        var args = new ArrayList<Object>();
        args.add(tenant);
        for (LockedAlarm member : members) args.add(member.id());
        args.addAll(scope.bindings());
        String placeholders = String.join(",", Collections.nCopies(members.size(), "?"));
        Long count = jdbc.queryForObject("SELECT COUNT(*) FROM alarms WHERE alarms.tenant_id=? AND alarms.id IN ("
                + placeholders + ")" + scope.and(), Long.class, args.toArray());
        if (count == null || count != members.size()) {
            throw ApiError.forbidden("同组包含当前账户无权处理的历史位置报警");
        }
    }

    private void lockDevice(String tenant, String deviceId) {
        var rows = jdbc.queryForList("SELECT id FROM devices WHERE tenant_id=? AND id=? FOR UPDATE", String.class, tenant, deviceId);
        if (rows.isEmpty()) throw ApiError.missing();
    }

    private SessionLock lockSession(String tenant, String sessionId) {
        var rows = jdbc.query("SELECT id,review_seconds FROM alarm_sessions WHERE tenant_id=? AND id=? FOR UPDATE",
            (rs, n) -> new SessionLock(rs.getString("id"), rs.getInt("review_seconds")), tenant, sessionId);
        if (rows.isEmpty()) throw ApiError.conflict("GROUP_CHANGED", "报警分组已变化，请刷新后重试");
        return rows.getFirst();
    }

    private List<LockedAlarm> lockGroup(String tenant, String groupId) {
        return jdbc.query("SELECT " + LOCKED_COLUMNS + " FROM alarms WHERE tenant_id=? AND group_id=? ORDER BY id FOR UPDATE",
            (rs, n) -> locked(rs), tenant, groupId);
    }

    private LockedAlarm lockAlarm(String tenant, String alarmId) {
        var rows = jdbc.query("SELECT " + LOCKED_COLUMNS + " FROM alarms WHERE tenant_id=? AND id=? FOR UPDATE",
            (rs, n) -> locked(rs), tenant, alarmId);
        if (rows.isEmpty()) throw ApiError.missing();
        return rows.getFirst();
    }

    private static LockedAlarm locked(ResultSet rs) throws SQLException {
        return new LockedAlarm(rs.getLong("revision"), rs.getString("id"), rs.getString("device_id"), rs.getString("group_id"),
            rs.getBoolean("group_head"), rs.getLong("review_round"), rs.getBoolean("history_only"),
            rs.getString("physical_state"), rs.getString("response_state"), rs.getString("conclusion"), rs.getString("remark"));
    }

    /** Readable immutable review/correction log for the alarm's group; entries obey each alarm's occurrence place scope. */
    @Transactional(readOnly = true)
    public List<Map<String, Object>> history(String viewer, String tenant, String alarmId, boolean customer, boolean remarksVisible) {
        TargetMeta meta = targetMeta(viewer, tenant, alarmId, customer);
        var scope = EventHistorySql.access(scopes, viewer, "a.tenant_id", "a.device_id", "a.place_id", "a.location_kind", customer);
        var args = new ArrayList<Object>();
        args.add(tenant);
        String where;
        if (meta.groupId() != null) {
            where = "e.tenant_id=? AND e.group_id=?";
            args.add(meta.groupId());
        } else {
            where = "e.tenant_id=? AND e.group_id IS NULL AND e.alarm_id=?";
            args.add(alarmId);
        }
        args.addAll(scope.bindings());
        return jdbc.query("SELECT e.* FROM alarm_review_records e JOIN alarms a ON a.tenant_id=e.tenant_id AND a.id=e.alarm_id "
                + "WHERE " + where + scope.and() + " ORDER BY e.recorded_at ASC,e.id ASC",
            (rs, n) -> historyRow(rs, viewer, !customer, remarksVisible), args.toArray());
    }

    private static Map<String, Object> historyRow(ResultSet rs, String viewer, boolean management, boolean remarksVisible) throws SQLException {
        var row = new LinkedHashMap<String, Object>();
        String actorId = rs.getString("actor_id");
        String actorName = rs.getString("actor_name");
        String actorKind = rs.getString("actor_kind");
        String generic = switch (actorKind) {
            case "PLATFORM" -> "平台人员";
            case "CUSTOMER" -> "单位人员";
            default -> "历史未知";
        };
        boolean self = actorId != null && actorId.equals(viewer);
        String label = management ? (actorName != null ? actorName : generic) : self ? "本人" : generic;
        row.put("id", rs.getString("id"));
        row.put("alarm_id", rs.getString("alarm_id"));
        row.put("group_id", rs.getString("group_id"));
        row.put("review_round", rs.getLong("review_round"));
        row.put("action", rs.getString("action"));
        row.put("before_conclusion", rs.getString("before_conclusion"));
        row.put("before_remark", remarksVisible ? rs.getString("before_remark") : null);
        row.put("after_conclusion", rs.getString("after_conclusion"));
        row.put("after_remark", remarksVisible ? rs.getString("after_remark") : null);
        row.put("revision_before", rs.getLong("revision_before"));
        row.put("revision_after", rs.getLong("revision_after"));
        row.put("actor_label", label);
        if (management) {
            row.put("actor_id", actorId);
            row.put("actor_name", actorName);
        }
        row.put("recorded_at", rs.getObject("recorded_at", OffsetDateTime.class));
        return Collections.unmodifiableMap(row);
    }

    private void validateRemark(String value) {
        if (value == null) return;
        if (value.length() > Limits.MAX_ALARM_REMARK_LENGTH || value.indexOf(0) >= 0) throw ApiError.bad("备注无效");
        try {
            StandardCharsets.UTF_8.newEncoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).encode(CharBuffer.wrap(value));
        } catch (CharacterCodingException e) {
            throw ApiError.bad("文本编码无效");
        }
    }

}
