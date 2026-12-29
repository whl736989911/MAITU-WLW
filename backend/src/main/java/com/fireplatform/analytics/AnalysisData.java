package com.fireplatform.analytics;

import com.fireplatform.shared.*;
import java.time.OffsetDateTime;
import java.util.*;
import java.util.function.Function;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Component;
import static com.fireplatform.analytics.AnalysisTopic.*;

@Component
class AnalysisData {
    final JdbcTemplate jdbc;
    final ScopeFilter scope;
    final DeviceAccessScope access;
    AnalysisData(JdbcTemplate jdbc, ScopeFilter scope, DeviceAccessScope access) {
        this.jdbc=jdbc; this.scope=scope; this.access=access;
    }

    static class Where {
        String sql = " WHERE 1=1";
        final List<Object> args = new ArrayList<>();
        Where and(String clause, Object... values) {
            sql += " AND (" + clause + ")";
            Collections.addAll(args, values);
            return this;
        }
        Where filter(String column, Object value) { return value == null ? this : and(column+"=?",value); }
        Where period(String column, Query q) { return and(column+">=? AND "+column+"<?", q.from(), q.to()); }
        Where tree(ScopeFilter.Clause filter) { sql += filter.and(); args.addAll(filter.bindings()); return this; }
        Where visible(DeviceAccessScope.Filter filter) { sql += filter.and(); args.addAll(filter.bindings()); return this; }
    }

    Where history(Query q, String alias) {
        return new Where().tree(scope.units(q.userId(),alias,"tenant_id",null,ScopeFilter.Selection.all()))
            .visible(EventHistorySql.access(access,q.userId(),alias+".tenant_id",alias+".device_id",alias+".place_id",alias+".location_kind",false))
            .tree(scope.historyEvents(alias,q.scope())).filter(alias+".device_id",q.deviceId()).filter(alias+".point_id",q.pointId());
    }
    <T> List<T> rows(String select, Where w, String order, RowMapper<T> map) {
        var data=jdbc.query(select+w.sql+" ORDER BY "+order+" LIMIT 10001",map,w.args.toArray());
        if (data.size()>MAX_DETAILS) throw ApiError.bad("明细超过10000条，请缩小范围或时段");
        return data;
    }
    static String pct(long n,long total) { return total==0?"未知":String.format(Locale.ROOT,"%.1f",100d*n/total); }
    static String hours(OffsetDateTime start,OffsetDateTime end) {
        if (start==null || end==null || end.isBefore(start)) return "未知";
        return String.format(Locale.ROOT,"%.1f",java.time.Duration.between(start,end).toSeconds()/3600d);
    }
    static String day(OffsetDateTime t) {return t==null?"":t.withOffsetSameInstant(BEIJING).toLocalDate().toString();}
    static Chart group(String title,List<List<String>> rows,Function<List<String>,String> label) {
        var groups = new TreeMap<String,List<Integer>>();
        for(int i=0;i<rows.size();i++) {
            String name=label.apply(rows.get(i));
            if(name!=null&&!name.isBlank())groups.computeIfAbsent(name,k->new ArrayList<>()).add(i);
        }
        return new Chart(title,"次",groups.entrySet().stream().map(e->bar(e.getKey(),e.getValue().size(),e.getValue())).toList());
    }
    static Chart ranked(Chart chart) {
        return new Chart(chart.title(),chart.unit(),chart.bars().stream().sorted(Comparator.comparingDouble(Bar::value).reversed()).toList());
    }
    static String period(String t) {return t.length()<7?"":t.substring(0,7);}
    static boolean in(OffsetDateTime t,Query q){return t!=null&&!t.isBefore(q.from())&&t.isBefore(q.to());}
    static String channel(String type){return "SMS".equals(type)?"短信":"语音";}
}
