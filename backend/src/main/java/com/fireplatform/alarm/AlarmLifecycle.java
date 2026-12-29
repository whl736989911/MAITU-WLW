package com.fireplatform.alarm;

import java.time.OffsetDateTime;

/** Public inbound device-event port. Joins the existing transaction; it never commits separately. */
public interface AlarmLifecycle {
    default String fire(String tenant,String deviceId,String deviceName,String address,OffsetDateTime occurredAt) {
        return fire(tenant,deviceId,deviceName,address,occurredAt,null);
    }
    default String fire(String tenant,String deviceId,String deviceName,String address,OffsetDateTime occurredAt,OffsetDateTime receivedAt) {
        return fire(tenant,deviceId,deviceName,address,occurredAt,receivedAt,false);
    }
    String fire(String tenant,String deviceId,String deviceName,String address,OffsetDateTime occurredAt,OffsetDateTime receivedAt,boolean historyOnly);
    boolean recoverAlarm(String tenant,String deviceId,String alarmId,OffsetDateTime occurredAt);
    void recoverDevice(String tenant,String deviceId);
    boolean hasActiveFire(String tenant,String deviceId);
}
