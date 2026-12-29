package com.fireplatform.governance;

import com.fireplatform.configuration.RuntimeConfig;
import java.io.IOException;
import java.lang.management.ManagementFactory;
import java.nio.file.*;
import java.time.*;
import java.util.List;
import org.springframework.core.env.Environment;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

@Service
public class SystemCapacity {
    public record Disk(long total,long used,long available) {}
    public record Reading(OffsetDateTime sampledAt,int cores,Double cpuPercent,Long memoryTotal,Long memoryAvailable,
                          Double memoryPercent,Long systemSeconds,Long databaseBytes,Disk data,Disk backup,boolean sharedVolume) {}
    public record Sample(OffsetDateTime sampledAt,Double cpuPercent,Double memoryPercent) {}
    public record Daily(LocalDate day,Long databaseBytes,Long dataUsedBytes,Long backupUsedBytes) {}
    public record Report(Reading current,List<Sample> samples,List<Daily> daily) {}
    private record Volume(FileStore store,Disk disk) {}
    private final JdbcTemplate jdbc;
    private final RuntimeConfig runtime;
    private final Clock clock;
    private final String node,dataDir,backupDir;
    private final boolean sampling;

    public SystemCapacity(JdbcTemplate jdbc, RuntimeConfig runtime, Clock clock, Environment env) {
        this.jdbc=jdbc; this.runtime=runtime; this.clock=clock;
        node=env.getProperty("APP_METRICS_NODE",host());
        dataDir=env.getProperty("APP_DATA_DIR");
        backupDir=env.getProperty("BACKUP_DIR","/var/backups/fire-platform");
        sampling=!env.matchesProfiles("test") && runtime.apiEnabled();
    }
    private static String host() {
        try { return Files.readString(Path.of("/proc/sys/kernel/hostname")).trim(); }
        catch (IOException e) { return System.getenv("COMPUTERNAME"); }
    }
    private static Volume volume(String directory) {
        if(directory==null||directory.isBlank()) return null;
        try {
            var path=Path.of(directory);
            if(!path.isAbsolute()||!Files.isDirectory(path)) return null;
            var store=Files.getFileStore(path);
            long total=store.getTotalSpace();
            return total>0 ? new Volume(store,new Disk(total,total-store.getUnallocatedSpace(),store.getUsableSpace())) : null;
        } catch(IOException|InvalidPathException e) { return null; }
    }
    private static Long uptime() {
        try { return (long)Double.parseDouble(Files.readString(Path.of("/proc/uptime")).split(" ")[0]); }
        catch(IOException|NumberFormatException e) { return null; }
    }
    private Reading read() {
        var now=clock.instant().atOffset(ZoneOffset.UTC);
        var os=ManagementFactory.getOperatingSystemMXBean();
        Double cpu=null, memory=null;
        Long total=null,available=null;
        if(os instanceof com.sun.management.OperatingSystemMXBean metrics) {
            double load=metrics.getCpuLoad();
            if(load>=0 && load<=1) cpu=load*100;
            long bytes=metrics.getTotalMemorySize(), free=metrics.getFreeMemorySize();
            if(bytes>0 && free>=0 && free<=bytes) { total=bytes; available=free; memory=(bytes-free)*100.0/bytes; }
        }
        Long database=null;
        String directory=dataDir;
        if("postgresql".equals(runtime.storage())) {
            database=jdbc.queryForObject("SELECT pg_database_size(current_database())",Long.class);
        } else {
            String base=jdbc.queryForObject("SELECT DATABASE_PATH()",String.class);
            if(base!=null) {
                var file=Path.of(base+".mv.db");
                directory=file.getParent().toString();
                try { database=Files.size(file); } catch(IOException ignored) { /* File may be inaccessible from this process. */ }
            }
        }
        var data=volume(directory); var backup=volume(backupDir);
        boolean shared=data!=null && backup!=null && data.store().equals(backup.store());
        return new Reading(now,os.getAvailableProcessors(),cpu,total,available,memory,uptime(),database,
            data==null?null:data.disk(),backup==null||shared?null:backup.disk(),shared);
    }
    @Scheduled(initialDelay=30000,fixedDelay=300000)
    public void collect() {
        if(sampling) save(read());
    }
    void save(Reading value) {
        var at=value.sampledAt();
        jdbc.update("DELETE FROM system_performance_samples WHERE sampled_at<?",at.minusDays(7));
        if(node==null||node.isBlank()) return;
        jdbc.update("INSERT INTO system_performance_samples(node_name,sampled_at,cpu_percent,memory_percent) VALUES(?,?,?,?)",
            node,at,value.cpuPercent(),value.memoryPercent());
        var day=at.withOffsetSameInstant(ZoneOffset.ofHours(8)).toLocalDate();
        Long used=value.data()==null?null:value.data().used();
        Long backup=value.backup()==null?null:value.backup().used();
        if(jdbc.update("UPDATE system_storage_daily SET sampled_at=?,database_bytes=?,data_used_bytes=?,backup_used_bytes=? WHERE node_name=? AND sample_day=? AND sampled_at<=?",
                at,value.databaseBytes(),used,backup,node,day,at)==0) {
            try {
                jdbc.update("INSERT INTO system_storage_daily(node_name,sample_day,sampled_at,database_bytes,data_used_bytes,backup_used_bytes) VALUES(?,?,?,?,?,?)",
                    node,day,at,value.databaseBytes(),used,backup);
            } catch(DuplicateKeyException concurrent) {
                jdbc.update("UPDATE system_storage_daily SET sampled_at=?,database_bytes=?,data_used_bytes=?,backup_used_bytes=? WHERE node_name=? AND sample_day=? AND sampled_at<?",
                    at,value.databaseBytes(),used,backup,node,day,at);
            }
        }
    }
    public Report report() {
        var current=read();
        var samples=jdbc.query("SELECT sampled_at,cpu_percent,memory_percent FROM system_performance_samples WHERE node_name=? AND sampled_at>=? AND sampled_at<=? ORDER BY sampled_at",
            (rs,n)->new Sample(rs.getObject(1,OffsetDateTime.class),rs.getObject(2,Double.class),rs.getObject(3,Double.class)),node,current.sampledAt().minusDays(7),current.sampledAt());
        var daily=jdbc.query("SELECT sample_day,database_bytes,data_used_bytes,backup_used_bytes FROM system_storage_daily WHERE node_name=? ORDER BY sample_day DESC LIMIT 366",
            (rs,n)->new Daily(rs.getObject(1,LocalDate.class),rs.getObject(2,Long.class),rs.getObject(3,Long.class),rs.getObject(4,Long.class)),node);
        return new Report(current,samples,daily);
    }
}
