package com.fireplatform.device;

import com.fireplatform.duty.AnomalyModels;
import java.time.OffsetDateTime;
import java.util.List;

/** Stable JSON view of one maintenance record shared by management list, field history and create results. */
public final class MaintenanceRecordModels {
    private MaintenanceRecordModels() { }

    public record Item(String id, String name, boolean requiresNote) { }

    public record Photo(String id, String name, String contentType, int size, OffsetDateTime createdAt) { }

    public record Entry(String id, OffsetDateTime occurredAt, OffsetDateTime actualAt, String username, String actorName,
                        String kind, String tenantName, String placeName, String serial, String nextSerial,
                        String deviceName, String note, String eventId, String pointId, String locationAddress,
                        String tenantId, String deviceId, String nextDeviceId, String operationId, String reasonId,
                        String reasonName, List<Item> items, List<Photo> photos,
                        List<AnomalyModels.LinkedAnomaly> anomalies) {
        public Entry {
            items = items == null ? List.of() : List.copyOf(items);
            photos = photos == null ? List.of() : List.copyOf(photos);
            anomalies = anomalies == null ? List.of() : List.copyOf(anomalies);
        }
    }

    public record PhotoContent(String id, String recordId, String tenantId, String deviceId, String filename,
                               String mimeType, int size, String sha256, byte[] content) { }
}
