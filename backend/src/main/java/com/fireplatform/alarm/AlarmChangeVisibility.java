package com.fireplatform.alarm;

import com.fireplatform.shared.DeviceAccessScope;
import com.fireplatform.shared.EventHistorySql;
import java.util.ArrayList;
import java.util.List;

/** HTTP cursor ranks and websocket heads must count exactly the same publications. */
final class AlarmChangeVisibility {
    private AlarmChangeVisibility() { }

    static DeviceAccessScope.Filter filter(DeviceAccessScope scopes,String actor,String alias,boolean customer) {
        var event=EventHistorySql.access(scopes,actor,"a.tenant_id","a.device_id","a.place_id","a.location_kind",customer);
        var legacy=scopes.predicate(actor,alias+".tenant_id",alias+".device_id");
        String trace="t.id="+alias+".id AND t.tenant_id="+alias+".tenant_id";
        // Only publications with no trace can use the pre-snapshot device filter.
        String sql="(EXISTS (SELECT 1 FROM alarm_trace_entries t JOIN alarms a ON a.tenant_id=t.tenant_id AND a.id=t.alarm_id WHERE "
            +trace+" AND a.is_simulated=FALSE AND a.history_only=FALSE"+event.and()+") OR (NOT EXISTS (SELECT 1 FROM alarm_trace_entries t WHERE "
            +trace+")"+legacy.and()+"))";
        var bindings=new ArrayList<>(event.bindings());
        bindings.addAll(legacy.bindings());
        return new DeviceAccessScope.Filter(sql,List.copyOf(bindings));
    }
}
