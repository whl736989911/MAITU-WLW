package com.fireplatform.analytics;

import com.fireplatform.shared.ApiError;
import com.fireplatform.shared.ScopeFilter;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.*;

/** Graphs refer to rows of the same authorized snapshot, never to a second looser query. */
public interface AnalysisTopic {
    ZoneOffset BEIJING = ZoneOffset.ofHours(8);
    DateTimeFormatter TIMESTAMP = DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss");
    int MAX_DETAILS = 10_000;

    String key();
    String permission();
    List<Table> read(Query q);

    record Query(String userId, Collection<String> permissions, ScopeFilter.Selection scope, OffsetDateTime from,
                 OffsetDateTime to, OffsetDateTime asOf, boolean includeTests, String model,
                 String pointId, String deviceId, Set<String> options, boolean photos) {
        public boolean has(String permission) { return permissions.contains(permission); }
    }

    record Metric(String label, String value, String unit) {}
    record Bar(String label, double value, @com.fasterxml.jackson.annotation.JsonIgnore List<Integer> rows) {}
    record Chart(String title, String unit, List<Bar> bars) {}
    record Table(String title, String note, List<Metric> metrics, List<Chart> charts,
                 List<String> columns, @com.fasterxml.jackson.annotation.JsonIgnore List<List<String>> rows) {
        public Table {
            if (rows.size() > MAX_DETAILS) throw ApiError.bad(title + "超过10000条，请缩小分析范围");
            for (var row : rows) if (row.size() != columns.size()) throw new IllegalStateException(title + "列数不一致");
        }
        @com.fasterxml.jackson.annotation.JsonProperty("total") public int total() { return rows.size(); }
    }

    static String text(Object value) { return Objects.toString(value, ""); }
    static String time(OffsetDateTime value) { return value == null ? "" : TIMESTAMP.format(value.withOffsetSameInstant(BEIJING)); }
    static String month(OffsetDateTime value) { return value == null ? "未知" : java.time.YearMonth.from(value.withOffsetSameInstant(BEIJING)).toString(); }
    static Metric metric(String label, Object value, String unit) { return new Metric(label, Objects.toString(value, "未知"), unit); }
    static Bar bar(String label, double value, List<Integer> rows) { return new Bar(label, value, rows); }
    static Chart counts(String title, String unit, List<List<String>> rows, int column) {
        var buckets = new TreeMap<String,List<Integer>>();
        for (int i = 0; i < rows.size(); i++) {
            var label = rows.get(i).get(column);
            buckets.computeIfAbsent(label.isBlank() ? "未知" : label, ignored -> new ArrayList<>()).add(i);
        }
        return new Chart(title, unit, buckets.entrySet().stream().map(e -> bar(e.getKey(), e.getValue().size(), e.getValue())).toList());
    }
}
