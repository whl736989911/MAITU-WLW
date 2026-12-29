package com.fireplatform.legacyingest.facts;

import static org.assertj.core.api.Assertions.assertThat;
import com.fireplatform.legacyingest.facts.ConnectivityDeriver.State;
import java.time.OffsetDateTime;
import org.junit.jupiter.api.Test;

class ConnectivityDeriverTest {
    private final ConnectivityDeriver deriver=new ConnectivityDeriver();
    private final OffsetDateTime now=OffsetDateTime.parse("2026-12-25T00:00:00Z");

    @Test void exactThresholdBoundaryIsOnlineAndOneSecondOlderNeedsTimedHeartbeat() {
        var boundary=now.minusMinutes(4320);
        assertThat(deriver.derive(boundary,now.minusHours(70),4320,now)).isEqualTo(State.ONLINE);
        assertThat(deriver.derive(boundary.minusSeconds(1),now.minusHours(70),4320,now)).isEqualTo(State.OFFLINE);
        assertThat(deriver.derive(boundary.minusSeconds(1),null,4320,now)).isEqualTo(State.UNKNOWN);
        assertThat(deriver.derive(boundary.minusSeconds(1),now.plusSeconds(1),4320,now)).isEqualTo(State.UNKNOWN);
    }

    @Test void futureActivityDoesNotManufactureOnlineOrOffline() {
        assertThat(deriver.derive(now.plusMinutes(1),now.minusHours(80),4320,now)).isEqualTo(State.UNKNOWN);
        assertThat(deriver.derive(now,now,4320,now)).isEqualTo(State.ONLINE);
        assertThat(deriver.derive(null,null,4320,now)).isEqualTo(State.UNACTIVATED);
    }

    @Test void heartbeatEvidenceNeverReplacesTheActivityClock() {
        var cutoff=now.minusMinutes(60).withOffsetSameInstant(java.time.ZoneOffset.ofHours(-7));
        var beat=now.withOffsetSameInstant(java.time.ZoneOffset.ofHours(8));
        assertThat(deriver.derive(null,beat,60,now)).isEqualTo(State.UNACTIVATED);
        assertThat(deriver.derive(cutoff,null,60,now)).isEqualTo(State.ONLINE);
        assertThat(deriver.derive(cutoff.minusNanos(1),beat,60,now)).isEqualTo(State.OFFLINE);
        assertThat(deriver.derive(cutoff.minusNanos(1),beat.plusNanos(1),60,now)).isEqualTo(State.UNKNOWN);
        assertThat(deriver.derive(cutoff,beat.plusNanos(1),60,now)).isEqualTo(State.ONLINE);
    }

    @Test void fireAfterSeventyHoursRestartsTheIntervalFromThatReport() {
        var fire=now.minusHours(2);
        assertThat(deriver.derive(fire,now.minusHours(72),4320,now)).isEqualTo(State.ONLINE);
        assertThat(deriver.derive(fire,now.minusHours(72),4320,now.plusHours(71))).isEqualTo(State.OFFLINE);
    }
}
