package com.fireplatform.governance;

import static org.assertj.core.api.Assertions.assertThat;

import com.fireplatform.configuration.RuntimeConfig;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.annotation.Transactional;

@SpringBootTest(properties={"app.roles=api","fire.hikvision.enabled=false","spring.datasource.url=jdbc:h2:mem:capacity09;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
@ActiveProfiles("test") @Transactional
class SystemCapacityTest {
    @Autowired JdbcTemplate jdbc;
    @Autowired RuntimeConfig config;
    private final OffsetDateTime now=OffsetDateTime.parse("2026-11-30T16:10:00Z");

    private SystemCapacity node(String name) {
        return new SystemCapacity(jdbc,config,Clock.fixed(now.toInstant(),ZoneOffset.UTC),
            new MockEnvironment().withProperty("APP_METRICS_NODE",name));
    }
    private SystemCapacity.Reading sample(OffsetDateTime at,long bytes) {
        return new SystemCapacity.Reading(at,2,null,100L,100L,0.0,null,bytes,null,null,false);
    }
    @Test void sevenDayRetentionDoesNotDiscardDailyEvidenceOrMixNodes() {
        var first=node("first"); var second=node("second");
        first.save(sample(now.minusDays(8),10));
        first.save(sample(now.minusDays(7),20));
        first.save(sample(now.minusMinutes(11),30));
        first.save(sample(now,50));
        first.save(sample(now.minusMinutes(5),40));
        second.save(sample(now,60));
        var report=first.report();
        assertThat(report.samples()).hasSize(4).allSatisfy(row->{
            assertThat(row.cpuPercent()).isNull(); assertThat(row.memoryPercent()).isZero();
        });
        assertThat(report.daily()).extracting(SystemCapacity.Daily::databaseBytes).containsExactly(50L,30L,20L,10L);
        assertThat(second.report().daily()).extracting(SystemCapacity.Daily::databaseBytes).containsExactly(60L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM system_performance_samples",Integer.class)).isEqualTo(5);
    }
}
