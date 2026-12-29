package com.fireplatform.duty;

import com.fireplatform.shared.*;
import java.time.OffsetDateTime;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Legacy fault disposition is retained read-only. Anomaly status is derived from device facts and recovery
 * evidence (010/066); manual closing no longer changes anomaly state or writes maintenance records.
 */
@Service
public class FaultHandlingService {
    public record Handling(String tenantId, String eventId, boolean handled, String note, long revision,
                           String updatedBy, OffsetDateTime updatedAt) { }

    private final JdbcTemplate jdbc;
    private final DutyQueries reads;

    public FaultHandlingService(JdbcTemplate jdbc, DutyQueries reads) {
        this.jdbc = jdbc;
        this.reads = reads;
    }

    @Transactional(readOnly = true)
    public List<Handling> history(String actor, String tenant, String event) {
        return history(actor, tenant, event, false);
    }

    @Transactional(readOnly = true)
    public List<Handling> history(String actor, String tenant, String event, boolean customer) {
        reads.fault(actor, tenant, ScopeFilter.Selection.all(), event, customer);
        return jdbc.query("SELECT tenant_id,event_id,handled,note,revision,actor_id,created_at FROM duty_fault_handling_history WHERE tenant_id=? AND event_id=? ORDER BY revision DESC",
            (rs, n) -> new Handling(rs.getString(1), rs.getString(2), rs.getBoolean(3), rs.getString(4), rs.getLong(5), rs.getString(6), rs.getObject(7, OffsetDateTime.class)),
            tenant, event);
    }
}
