package com.fireplatform.legacyingest.facts;

import java.time.OffsetDateTime;
import java.time.temporal.ChronoUnit;
import org.springframework.stereotype.Component;

@Component
public class ConnectivityDeriver {
    public enum State { ONLINE, OFFLINE, UNKNOWN, UNACTIVATED }

    /** The last valid active report starts the interval; future evidence is abnormal, and only a valid timed heartbeat allows OFFLINE. */
    public State derive(OffsetDateTime lastMessageAt, OffsetDateTime lastHeartbeatAt, long offlineThresholdMinutes, OffsetDateTime now) {
        if(lastMessageAt==null)return State.UNACTIVATED;
        if(lastMessageAt.isAfter(now))return State.UNKNOWN;
        if(!lastMessageAt.plusMinutes(offlineThresholdMinutes).isBefore(now))return State.ONLINE;
        if(lastHeartbeatAt==null||lastHeartbeatAt.isAfter(now))return State.UNKNOWN;
        return State.OFFLINE;
    }
}
