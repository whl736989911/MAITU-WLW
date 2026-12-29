package com.fireplatform.ingestion;

import java.time.OffsetDateTime;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** 原文与预览归 ingestion 所有；保留清理只通过这里执行。 */
@Service
public class RawMessageRetention {
    // Preview, application, reparse and purge all hold the same tenant fence. Keep timestamp ties
    // rather than guessing which report was first or which heartbeat was the latest.
    private static final String HEARTBEAT="""
        capture_provenance='AUTHENTICATED_SOURCE' AND binding_state='BOUND'
        AND application_state='APPLIED' AND occurred_at<=received_at
        AND EXISTS (SELECT 1 FROM legacy_ingest_events e WHERE e.raw_message_id=%s.id
                    AND e.kind='HEARTBEAT' AND e.method='GENERIC_HEARTBEAT')
        """;
    private static final String ELIGIBLE="""
        m.tenant_id=? AND m.received_at<? AND m.payload_utf8 IS NOT NULL
        AND %s
        AND EXISTS (SELECT 1 FROM raw_messages prior WHERE prior.tenant_id=m.tenant_id
                    AND prior.device_id=m.device_id AND prior.received_at<m.received_at)
        AND EXISTS (SELECT 1 FROM raw_messages newer WHERE newer.tenant_id=m.tenant_id
                    AND newer.device_id=m.device_id AND newer.occurred_at>m.occurred_at AND %s)
        AND NOT EXISTS (SELECT 1 FROM processing_tasks t WHERE t.raw_message_id=m.id)
        AND NOT EXISTS (SELECT 1 FROM reparse_jobs j WHERE j.raw_message_id=m.id)
        AND NOT EXISTS (SELECT 1 FROM alarm_configuration_outcomes a WHERE a.raw_message_id=m.id)
        """.formatted(HEARTBEAT.formatted("m"),HEARTBEAT.formatted("newer"));

    public static final String CANDIDATES="SELECT m.id,m.revision FROM raw_messages m WHERE "+ELIGIBLE+" ORDER BY m.id";
    private final JdbcTemplate jdbc;
    public RawMessageRetention(JdbcTemplate jdbc) { this.jdbc=jdbc; }

    @Transactional(propagation=Propagation.MANDATORY,readOnly=true)
    public long countBefore(String tenant,OffsetDateTime cutoff) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM raw_messages WHERE tenant_id=? AND received_at<?",Long.class,tenant,cutoff);
    }

    @Transactional(propagation=Propagation.MANDATORY)
    public long purgeBefore(String tenant,OffsetDateTime cutoff) {
        jdbc.update("DELETE FROM message_previews WHERE raw_message_id IN (SELECT m.id FROM raw_messages m WHERE "+ELIGIBLE+")",tenant,cutoff);
        return jdbc.update("UPDATE raw_messages m SET payload_utf8=NULL,latest_preview_id=NULL,parse_status='NOT_PREVIEWED',revision=revision+1 WHERE "+ELIGIBLE,tenant,cutoff);
    }
}
