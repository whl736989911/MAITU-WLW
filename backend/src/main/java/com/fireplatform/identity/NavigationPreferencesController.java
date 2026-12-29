package com.fireplatform.identity;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fireplatform.shared.ApiError;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

/** Personal ordering hints only. A saved key never grants access to a page or a tenant. */
@RestController
@RequestMapping("/api/management/me/navigation")
public class NavigationPreferencesController {
    private static final String KEY = "[a-z][a-z0-9-]{0,63}";
    public record Layout(
        @NotEmpty @Size(max=64) List<@NotNull @Pattern(regexp=KEY) String> visible,
        @NotNull @Size(max=64) List<@NotNull @Pattern(regexp=KEY) String> more,
        @Pattern(regexp=KEY) String landing) {}
    public record Preferences(@NotNull @PositiveOrZero Long revision,
        @NotNull @Size(max=24) Map<@Pattern(regexp=KEY) String, @NotNull @Valid Layout> layouts) {}

    private final RequestSecurity security;
    private final AuthService auth;
    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;

    public NavigationPreferencesController(RequestSecurity security, AuthService auth, JdbcTemplate jdbc, ObjectMapper mapper) {
        this.security = security;
        this.auth = auth;
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    private Preferences read(String userId) throws JsonProcessingException {
        var rows = jdbc.queryForList("SELECT preferences_json FROM user_navigation_preferences WHERE user_id=?", String.class, userId);
        return rows.isEmpty() ? new Preferences(0L, Map.of()) : mapper.readValue(rows.getFirst(), Preferences.class);
    }

    @GetMapping
    public Preferences get(HttpServletRequest request) throws JsonProcessingException {
        return read(security.identity(request).user().id());
    }

    @PutMapping
    @Transactional
    public Preferences save(HttpServletRequest request, @Valid @RequestBody Preferences input) throws JsonProcessingException {
        for (var layout : input.layouts().values()) {
            var ids = new HashSet<>(layout.visible());
            ids.addAll(layout.more());
            if (ids.size() != layout.visible().size() + layout.more().size() || (layout.landing() != null && !ids.contains(layout.landing())))
                throw ApiError.bad("导航项目重复或默认页不属于该模块");
        }
        var actor = security.identity(request);
        auth.lockAndCheck(actor);
        var id = actor.user().id();
        var current = read(id);
        if (current.layouts().equals(input.layouts())) return current;
        if (!current.revision().equals(input.revision()))
            throw ApiError.conflict("REVISION_CONFLICT", "其他页面已修改界面偏好，请重新读取后再设置");
        var updated = new Preferences(current.revision() + 1, input.layouts());
        var json = mapper.writeValueAsString(updated);
        if (current.revision() == 0)
            jdbc.update("INSERT INTO user_navigation_preferences(user_id,preferences_json) VALUES (?,?)", id, json);
        else
            jdbc.update("UPDATE user_navigation_preferences SET preferences_json=? WHERE user_id=?", json, id);
        return updated;
    }
}
