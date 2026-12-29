package com.fireplatform.notification;

import com.fireplatform.configuration.DatabaseTime;
import com.fireplatform.identity.*;
import com.fireplatform.shared.*;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class NotificationResourceService {
    public record Account(String id,String ownerType,String ownerId,String ownerName,long smsTotal,long smsUsed,long smsRemaining,long voiceTotal,long voiceUsed,long voiceRemaining,boolean enabled,long revision,OffsetDateTime updatedAt) { }
    public record Ledger(String id,String accountId,String channel,String kind,long quantity,long balanceAfter,String source,String reference,String operator,OffsetDateTime createdAt,String settlementState,String rechargeSource) { }
    public record Order(String id,String token,String outTradeNo,String tenantId,String accountId,String channel,long quantity,long amountCents,String status,String paymentState,String codeUrl,String createdBy,OffsetDateTime createdAt,OffsetDateTime paidAt,OffsetDateTime expiresAt,String closeState,String queryState,int queryAttempts,int closeAttempts,String transactionIdMasked,String rechargeSource,String rechargeKind,String paymentEvidence,String targetType,String targetId,String targetName,String targetPath,String createdByUsername,String createdByName,String reference) { }
    public record DebitPolicy(boolean topDown,boolean fallback,long revision) { }
    public record DebitInput(Boolean topDown,Boolean fallback,Long expectedRevision) { }
    public record Policy(String mode,long revision,OffsetDateTime updatedAt) { }
    public record PolicyOverview(String tenantId,String tenantName,String mode,long revision,OffsetDateTime updatedAt) { }
    public record GrantOverview(String tenantId,String tenantName,String userId,String userName,String username,String ownerType,String ownerId,String ownerName,OffsetDateTime createdAt) { }
    public record Grant(String userId,String userName,String username,String ownerType,String ownerId,String ownerName,OffsetDateTime createdAt) { }
    public record Destination(String ownerType,String ownerId,String ownerName,String ownerPath) { }
    public record CustomerOptions(Policy policy,List<Destination> destinations,NotificationResourcePricing pricing) { }
    public record CustomerOrder(String id,String channel,long quantity,long amountCents,String status,String paymentState,String codeUrl,OffsetDateTime createdAt,OffsetDateTime paidAt,OffsetDateTime expiresAt,String rechargeSource,String rechargeKind,String paymentEvidence,String targetType,String targetId,String targetName,String targetPath,String createdBy,String createdByUsername,String createdByName) { }
    private final JdbcTemplate jdbc;
    private final ManagementGuard guard;
    private final IdempotencyStore idem;
    private final AuditService audit;
    private final PaymentConfigService paymentConfig;
    private final PaymentOrderService payments;
    private final ScopeFilter tree;
    private final DeviceAccessScope scope;
    private final DatabaseTime time;
    private final TransactionTemplate transactions;
    public NotificationResourceService(JdbcTemplate jdbc,ManagementGuard guard,IdempotencyStore idem,AuditService audit,PaymentConfigService paymentConfig,PaymentOrderService payments,ScopeFilter tree,DeviceAccessScope scope,DatabaseTime time,PlatformTransactionManager transactionManager) {
        this.jdbc=jdbc; this.guard=guard; this.idem=idem; this.audit=audit; this.paymentConfig=paymentConfig; this.payments=payments; this.tree=tree; this.scope=scope; this.time=time;
        this.transactions=new TransactionTemplate(transactionManager);
    }

    @Transactional(readOnly=true)
    public List<Account> accounts(String tenant) {
        return jdbc.query("SELECT * FROM notification_resource_accounts WHERE tenant_id=? ORDER BY owner_type,owner_name,id",(rs,n)->account(rs),tenant);
    }
    @Transactional(readOnly=true)
    public List<Map<String,Object>> accountOverview(String actor,String tenant,ScopeFilter.Selection selection) {
        var f=tree.units(actor,"a","tenant_id",tenant,selection);
        var args=new ArrayList<Object>(f.bindings());
        return jdbc.queryForList("SELECT a.id,a.tenant_id,t.name AS tenant_name,a.owner_type,a.owner_id,a.owner_name,a.sms_total,a.sms_used,a.sms_total-a.sms_used AS sms_remaining,a.voice_total,a.voice_used,a.voice_total-a.voice_used AS voice_remaining,a.enabled,a.revision,a.updated_at FROM notification_resource_accounts a JOIN tenants t ON t.id=a.tenant_id WHERE 1=1"+f.and()+" ORDER BY t.name,a.owner_type,a.owner_name,a.id",args.toArray());
    }

    @Transactional(readOnly=true)
    public Page<Ledger> ledger(String tenant,String accountId,int page,Integer size) {
        var p=Pagination.of(page,size,20);
        long total=jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_ledger WHERE tenant_id=? AND account_id=?",Long.class,tenant,accountId);
        var items=jdbc.query("""
            SELECT l.*,a.settlement_state,o.recharge_source FROM notification_resource_ledger l
            LEFT JOIN notification_provider_attempts a ON l.kind IN ('CONSUME','REFUND') AND a.id=l.reference
              AND a.resource_account_id=l.account_id AND a.tenant_id=l.tenant_id AND a.channel=l.channel
            LEFT JOIN notification_resource_orders o ON l.kind='RECHARGE' AND o.id=l.order_id AND o.tenant_id=l.tenant_id
            WHERE l.tenant_id=? AND l.account_id=? ORDER BY l.created_at DESC,l.id DESC LIMIT ? OFFSET ?
            """,(rs,n)->new Ledger(rs.getString("id"),rs.getString("account_id"),rs.getString("channel"),rs.getString("kind"),rs.getLong("quantity"),rs.getLong("balance_after"),rs.getString("source"),rs.getString("reference"),rs.getString("operator"),rs.getObject("created_at",OffsetDateTime.class),rs.getString("settlement_state"),rs.getString("recharge_source")),tenant,accountId,p.size(),p.offset());
        return new Page<>(items,total,p.page(),p.size());
    }

    @Transactional(readOnly=true)
    public NotificationResourcePricing pricing() {
        return jdbc.queryForObject("SELECT sms_price_cents,voice_price_cents,revision,updated_at FROM notification_resource_pricing WHERE id=1",(rs,n)->new NotificationResourcePricing(rs.getObject("sms_price_cents",Long.class),rs.getObject("voice_price_cents",Long.class),rs.getLong("revision"),rs.getObject("updated_at",OffsetDateTime.class)));
    }

    @Transactional
    public NotificationResourcePricing updatePricing(AuthService.Identity actor,String tenant,NotificationResourceInputs.Pricing input,String request) {
        guard.begin(actor,"notification-resources:write",tenant,"management");
        if(input.expectedRevision()==null) throw ApiError.bad("缺少单价版本");
        long sms=price(input.smsPriceCents(),"短信单价"),voice=price(input.voicePriceCents(),"语音单价");
        int changed=jdbc.update("UPDATE notification_resource_pricing SET sms_price_cents=?,voice_price_cents=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP,updated_by=? WHERE id=1 AND revision=?",sms,voice,actor.user().id(),input.expectedRevision());
        if(changed!=1) throw ApiError.conflict("REVISION_CONFLICT","单价已更新，请刷新");
        audit.record(actor.user().id(),tenant,"NOTIFICATION_RESOURCE_PRICING", "1","SUCCESS",request);
        return pricing();
    }

    @Transactional(readOnly=true)
    public NotificationResourcePricing unitPricing(String tenant) {
        return jdbc.queryForObject("SELECT sms_price_cents,voice_price_cents,notification_price_revision,notification_price_updated_at FROM tenants WHERE id=?",
            (rs,n)->new NotificationResourcePricing(rs.getObject(1,Long.class),rs.getObject(2,Long.class),rs.getLong(3),rs.getObject(4,OffsetDateTime.class)),tenant);
    }

    @Transactional
    public NotificationResourcePricing updateUnitPricing(AuthService.Identity actor,String tenant,NotificationResourceInputs.Pricing input,String request) {
        guard.begin(actor,"notification-resources:write",tenant,"management");
        if(input.expectedRevision()==null) throw ApiError.bad("缺少单位单价版本");
        if(input.smsPriceCents()!=null) price(input.smsPriceCents(),"短信单价");
        if(input.voicePriceCents()!=null) price(input.voicePriceCents(),"语音单价");
        int changed=jdbc.update("UPDATE tenants SET sms_price_cents=?,voice_price_cents=?,notification_price_revision=notification_price_revision+1,notification_price_updated_at=CURRENT_TIMESTAMP WHERE id=? AND notification_price_revision=?",
            input.smsPriceCents(),input.voicePriceCents(),tenant,input.expectedRevision());
        if(changed!=1) throw ApiError.conflict("REVISION_CONFLICT","单位单价已更新，请刷新");
        audit.record(actor.user().id(),tenant,"NOTIFICATION_UNIT_PRICING",tenant,"SUCCESS",request);
        return unitPricing(tenant);
    }

    private NotificationResourcePricing effectivePricing(String tenant) {
        return jdbc.queryForObject("""
            SELECT COALESCE(t.sms_price_cents,p.sms_price_cents),COALESCE(t.voice_price_cents,p.voice_price_cents),
                   t.notification_price_revision+p.revision,GREATEST(t.notification_price_updated_at,p.updated_at)
            FROM tenants t CROSS JOIN notification_resource_pricing p WHERE t.id=? AND p.id=1
            """,(rs,n)->new NotificationResourcePricing(rs.getObject(1,Long.class),rs.getObject(2,Long.class),rs.getLong(3),rs.getObject(4,OffsetDateTime.class)),tenant);
    }

    @Transactional
    public Account recharge(AuthService.Identity actor,String tenant,String key,NotificationResourceInputs.Recharge input,String request) {
        guard.begin(actor,"notification-resources:write",tenant,"management");
        idem.validateKey(key);
        String ownerType=NotificationPolicy.choice(input.ownerType(),List.of("ORGANIZATION","PLACE","POINT"));
        String channel=NotificationPolicy.choice(input.channel(),List.of("SMS","VOICE"));
        long quantity=NotificationPolicy.number(input.quantity(),1,1_000_000);
        String ownerId=input.ownerId()==null?"":input.ownerId().trim();
        String reference=input.reference()==null?null:NotificationPolicy.text(input.reference(),200);
        String hash=idem.fingerprint(Arrays.asList(tenant,ownerType,ownerId,channel,quantity,reference));
        var replay=idem.replay(actor.user().id(),"notification-resource-recharge",key,hash,Account.class);
        if(replay!=null) return replay;
        Target target=resolveTarget(tenant,ownerType,ownerId);
        var price=effectivePricing(tenant);
        Long unit=channel.equals("SMS")?price.smsPriceCents():price.voicePriceCents();
        long amount;
        if(unit==null) throw ApiError.conflict("PRICE_NOT_CONFIGURED","资源单价未配置，不能模拟充值");
        try { amount=Math.multiplyExact(unit,quantity); } catch(ArithmeticException e) { throw ApiError.bad("订单金额超出范围"); }
        String accountId=ensureAccount(tenant,target);
        jdbc.update("UPDATE notification_resource_accounts SET "+(channel.equals("SMS")?"sms_total=sms_total+?":"voice_total=voice_total+?")+",revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?",quantity,accountId,tenant);
        var updated=jdbc.queryForObject("SELECT * FROM notification_resource_accounts WHERE id=? AND tenant_id=?",(rs,n)->account(rs),accountId,tenant);
        long balance=channel.equals("SMS")?updated.smsTotal()-updated.smsUsed():updated.voiceTotal()-updated.voiceUsed();
        String orderId=UUID.randomUUID().toString(), token=UUID.randomUUID().toString().replace("-","");
        OffsetDateTime createdAt=time.now();
        jdbc.update("INSERT INTO notification_resource_orders(id,token,tenant_id,account_id,channel,quantity,amount_cents,status,created_by,created_at,paid_at,payment_state,recharge_source,recharge_kind,target_type,target_id,target_name,target_path,created_by_username,created_by_name,reference) VALUES (?,?,?,?,?,?,?,'PAID',?,?,?,'SIMULATED','PLATFORM','SIMULATED',?,?,?,?,?,?,?)",
            orderId,token,tenant,accountId,channel,quantity,amount,actor.user().id(),createdAt,createdAt,
            target.ownerType(),target.ownerId(),target.ownerName(),target.path(),actor.user().username(),actor.user().name(),reference);
        jdbc.update("INSERT INTO notification_resource_ledger(id,account_id,tenant_id,channel,kind,quantity,balance_after,source,reference,operator,created_at,order_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",UUID.randomUUID().toString(),accountId,tenant,channel,"RECHARGE",quantity,balance,"ADMIN",reference,actor.user().id(),createdAt,orderId);
        audit.record(actor.user().id(),tenant,"NOTIFICATION_RESOURCE_RECHARGE",orderId,"SUCCESS",request);
        idem.save(actor.user().id(),"notification-resource-recharge",key,hash,updated);
        return updated;
    }

    public Order createOrder(AuthService.Identity actor,String tenant,String key,NotificationResourceInputs.OrderCreate input,String clientIp,String request) {
        record Phase(String orderId,String description,String hash,Order replay) { }
        Phase phase=transactions.execute(status -> {
            guard.begin(actor,"notification-resources:write",tenant,"management");
            idem.validateKey(key);
            String ownerType=NotificationPolicy.choice(input.ownerType(),List.of("ORGANIZATION","PLACE","POINT"));
            String channel=NotificationPolicy.choice(input.channel(),List.of("SMS","VOICE"));
            long quantity=NotificationPolicy.number(input.quantity(),1,1_000_000);
            String ownerId=input.ownerId()==null?"":input.ownerId().trim();
            Target target=resolveTarget(tenant,ownerType,ownerId);
            var price=effectivePricing(tenant);
            Long unit=channel.equals("SMS")?price.smsPriceCents():price.voicePriceCents();
            if(unit==null) throw ApiError.conflict("PRICE_NOT_CONFIGURED","资源单价未配置，不能生成充值订单");
            long amount;
            try { amount=Math.multiplyExact(unit,quantity); } catch(ArithmeticException e) { throw ApiError.bad("订单金额超出范围"); }
            String accountId=ensureAccount(tenant,target);
            String hash=idem.fingerprint(List.of(tenant,ownerType,ownerId,channel,quantity,amount));
            var replay=idem.replay(actor.user().id(),"notification-resource-order",key,hash,Order.class);
            if(replay!=null) return new Phase(null,null,null,replay);
            String id=UUID.randomUUID().toString(),token=UUID.randomUUID().toString().replace("-","");
            String outTradeNo="NEW"+UUID.randomUUID().toString().replace("-","").substring(0,29);
            var merchant=paymentConfig.newOrderMerchant();
            Integer expiryMinutes=paymentConfig.orderExpiryMinutes();
            OffsetDateTime createdAt=time.now();
            OffsetDateTime expiresAt=expiryMinutes==null?null:createdAt.plusMinutes(expiryMinutes);
            jdbc.update("INSERT INTO notification_resource_orders(id,token,out_trade_no,tenant_id,account_id,channel,quantity,amount_cents,status,created_by,created_at,payment_provider,payment_state,expires_at,merchant_config_revision,merchant_mch_id,merchant_app_id,recharge_source,recharge_kind,target_type,target_id,target_name,target_path,created_by_username,created_by_name) VALUES (?,?,?,?,?,?,?,?,'PENDING',?,?,'WECHAT_NATIVE','CREATED',?,?,?,?,'PLATFORM','WECHAT',?,?,?,?,?,?)",
                id,token,outTradeNo,tenant,accountId,channel,quantity,amount,actor.user().id(),createdAt,expiresAt,
                merchant==null?null:merchant.configRevision(),merchant==null?null:merchant.credentials().mchId(),merchant==null?null:merchant.credentials().appId(),
                target.ownerType(),target.ownerId(),target.ownerName(),target.path(),actor.user().username(),actor.user().name());
            var created=order(tenant,id);
            audit.record(actor.user().id(),tenant,"NOTIFICATION_RESOURCE_ORDER_CREATE",id,"PENDING",request);
            idem.save(actor.user().id(),"notification-resource-order",key,hash,created);
            return new Phase(id,(channel.equals("SMS")?"短信":"语音")+"资源充值",hash,null);
        });
        if(phase.replay()!=null) return phase.replay();
        payments.initiate(tenant,phase.orderId(),clientIp,phase.description());
        transactions.executeWithoutResult(status -> {
            var latest=order(tenant,phase.orderId());
            jdbc.update("UPDATE idempotency_records SET response_json=? WHERE user_id=? AND operation=? AND idem_key=? AND request_hash=?",
                idem.json(latest),actor.user().id(),"notification-resource-order",key,phase.hash());
        });
        return order(tenant,phase.orderId());
    }

    @Transactional(readOnly=true)
    public Page<Order> orders(String tenant,int page,Integer size) {
        var p=Pagination.of(page,size,20);
        long total=jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_orders WHERE tenant_id=?",Long.class,tenant);
        var items=jdbc.query("SELECT * FROM notification_resource_orders WHERE tenant_id=? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",(rs,n)->order(rs),tenant,p.size(),p.offset());
        return new Page<>(items,total,p.page(),p.size());
    }
    @Transactional(readOnly=true)
    public Page<Order> orders(String actor,String tenant,ScopeFilter.Selection selection,int page,Integer size) {
        var p=Pagination.of(page,size,20);
        var filter=tree.units(actor,"o","tenant_id",tenant,selection);
        String from=" FROM notification_resource_orders o WHERE 1=1"+filter.and();
        var args=new ArrayList<Object>(filter.bindings());
        long total=jdbc.queryForObject("SELECT COUNT(*)"+from,Long.class,args.toArray());
        var queryArgs=new ArrayList<>(args);queryArgs.add(p.size());queryArgs.add(p.offset());
        var items=jdbc.query("SELECT o.*"+from+" ORDER BY o.created_at DESC,o.id DESC LIMIT ? OFFSET ?",(rs,n)->order(rs),queryArgs.toArray());
        return new Page<>(items,total,p.page(),p.size());
    }

    @Transactional
    public Order confirmOrder(AuthService.Identity actor,String tenant,String id,String reference,String request) {
        guard.begin(actor,"notification-resources:write",tenant,"management");
        var rows=jdbc.query("SELECT * FROM notification_resource_orders WHERE id=? AND tenant_id=? FOR UPDATE",(rs,n)->order(rs),id,tenant);
        if(rows.isEmpty()) throw ApiError.missing();
        var order=rows.getFirst();
        if(order.rechargeKind().equals("SIMULATED")) throw ApiError.conflict("SIMULATED_ORDER","模拟充值订单已到账，不需要微信支付确认");
        if(order.status().equals("PAID")) return order;
        if(!order.status().equals("PENDING")) throw ApiError.conflict("ORDER_NOT_PENDING","订单不是待支付状态");
        var accountRows=jdbc.query("SELECT * FROM notification_resource_accounts WHERE id=? AND tenant_id=? FOR UPDATE",(rs,n)->account(rs),order.accountId(),tenant);
        if(accountRows.isEmpty()) throw ApiError.conflict("ACCOUNT_MISSING","资源账户不存在");
        jdbc.update("UPDATE notification_resource_accounts SET "+(order.channel().equals("SMS")?"sms_total=sms_total+?":"voice_total=voice_total+?")+",revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?",order.quantity(),order.accountId(),tenant);
        var updated=jdbc.queryForObject("SELECT * FROM notification_resource_accounts WHERE id=? AND tenant_id=?",(rs,n)->account(rs),order.accountId(),tenant);
        long balance=order.channel().equals("SMS")?updated.smsTotal()-updated.smsUsed():updated.voiceTotal()-updated.voiceUsed();
        jdbc.update("INSERT INTO notification_resource_ledger(id,account_id,tenant_id,channel,kind,quantity,balance_after,source,reference,operator,created_at,order_id) VALUES (?,?,?,?,'RECHARGE',?,?,'QR',?,?,CURRENT_TIMESTAMP,?)",UUID.randomUUID().toString(),order.accountId(),tenant,order.channel(),order.quantity(),balance,reference,actor.user().id(),id);
        jdbc.update("UPDATE notification_resource_orders SET status='PAID',payment_state='MANUAL_CONFIRMED',paid_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?",id,tenant);
        audit.record(actor.user().id(),tenant,"NOTIFICATION_RESOURCE_ORDER_PAID",id,"MANUAL_CONFIRMED",request);
        return order(tenant,id);
    }

    public DebitPolicy debitPolicy(String tenant) {
        return jdbc.queryForObject("SELECT notification_top_down,notification_fallback,notification_debit_revision FROM tenants WHERE id=?",
            (rs,n)->new DebitPolicy(rs.getBoolean(1),rs.getBoolean(2),rs.getLong(3)),tenant);
    }

    @Transactional
    public DebitPolicy saveDebitPolicy(AuthService.Identity actor,String tenant,DebitInput input,String key,String request) {
        guard.begin(actor,"notification-resources:write",tenant,"management");
        idem.validateKey(key);
        if(input.topDown()==null || input.fallback()==null || input.expectedRevision()==null) throw ApiError.bad("请确认扣次方向、补扣设置和版本");
        String hash=idem.fingerprint(List.of(tenant,input.topDown(),input.fallback(),input.expectedRevision()));
        String operation="notification-debit-policy";
        var replay=idem.replay(actor.user().id(),operation,key,hash,DebitPolicy.class);
        if(replay!=null) return replay;
        if(jdbc.update("UPDATE tenants SET notification_top_down=?,notification_fallback=?,notification_debit_revision=notification_debit_revision+1 WHERE id=? AND notification_debit_revision=?",
                input.topDown(),input.fallback(),tenant,input.expectedRevision())!=1)
            throw ApiError.conflict("REVISION_CONFLICT","扣次设置已变化，请刷新后核对");
        var result=debitPolicy(tenant);
        idem.save(actor.user().id(),operation,key,hash,result);
        audit.record(actor.user().id(),tenant,"NOTIFICATION_DEBIT_POLICY",tenant,"SUCCESS",request);
        return result;
    }

    /** Lock in a stable order, regardless of the configured spending direction. */
    public List<Account> eligibleAccounts(String tenant,String place,String point,boolean lock) {
        DebitPolicy policy=debitPolicy(tenant);
        var path=new LinkedHashMap<String,Integer>();
        while(place!=null) {
            if(path.putIfAbsent(place,path.size())!=null) return List.of();
            var parents=jdbc.queryForList("SELECT parent_place_id FROM places WHERE tenant_id=? AND id=?",String.class,tenant,place);
            if(parents.isEmpty()) return List.of();
            place=parents.getFirst();
        }
        var args=new ArrayList<Object>();
        args.add(tenant);
        args.add(tenant);
        String filter="(owner_type='ORGANIZATION' AND owner_id=?)";
        if(point!=null) {
            filter+=" OR (owner_type='POINT' AND owner_id=?)";
            args.add(point);
        }
        if(!path.isEmpty()) {
            filter+=" OR (owner_type='PLACE' AND owner_id IN ("+String.join(",",Collections.nCopies(path.size(),"?"))+"))";
            args.addAll(path.keySet());
        }
        var rows=jdbc.query("SELECT * FROM notification_resource_accounts WHERE tenant_id=? AND enabled=TRUE AND ("+filter+") ORDER BY id"+(lock?" FOR UPDATE":""),
            (rs,n)->account(rs),args.toArray());
        Comparator<Account> order=Comparator.comparingInt(a->switch(a.ownerType()) {
            case "POINT" -> -1;
            case "PLACE" -> path.get(a.ownerId());
            default -> path.size();
        });
        rows.sort(policy.topDown()?order.reversed():order);
        return !policy.fallback() && rows.size()>1 ? List.of(rows.getFirst()) : rows;
    }

    @Transactional(propagation=Propagation.REQUIRES_NEW)
    public void reserveForAttempt(String tenant,String place,String point,String channel,String attempt) {
        boolean sms="SMS".equals(channel);
        if(!sms && !"VOICE".equals(channel)) throw ApiError.bad("该渠道不使用通知次数");
        var rows=eligibleAccounts(tenant,place,point,true);
        for(var account:rows) {
            long remaining=sms?account.smsRemaining():account.voiceRemaining();
            if(remaining<=0) continue;
            if(jdbc.update("UPDATE notification_provider_attempts SET resource_account_id=?,settlement_state='RESERVED' WHERE id=? AND tenant_id=? AND channel=? AND event_kind='FIRE' AND status='PENDING' AND settlement_state IS NULL",
                account.id(),attempt,tenant,channel)!=1) throw ApiError.conflict("NOTIFICATION_ATTEMPT_CONFLICT","发送尝试已预留或已结束");
            jdbc.update("UPDATE notification_resource_accounts SET "+(sms?"sms_used=sms_used+1":"voice_used=voice_used+1")+",revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?",account.id(),tenant);
            jdbc.update("INSERT INTO notification_resource_ledger(id,account_id,tenant_id,channel,kind,quantity,balance_after,source,reference,operator,created_at) VALUES (?,?,?,?,'CONSUME',1,?,'SYSTEM',?, 'provider',CURRENT_TIMESTAMP)",
                UUID.randomUUID().toString(),account.id(),tenant,channel,remaining-1,attempt);
            return;
        }
        throw ApiError.conflict("NOTIFICATION_RESOURCE_UNAVAILABLE",rows.isEmpty()?"没有可用的通知资源账户":"通知资源不足");
    }

    @Transactional(readOnly=true)
    public Policy policy(String tenant) {
        var rows=jdbc.query("SELECT mode,revision,updated_at FROM notification_recharge_policy WHERE tenant_id=?",(rs,n)->new Policy(rs.getString(1),rs.getLong(2),rs.getObject(3,OffsetDateTime.class)),tenant);
        return rows.isEmpty()?new Policy("ORGANIZATION",0,null):rows.getFirst();
    }
    @Transactional(readOnly=true)
    public Page<PolicyOverview> policyOverview(String actor,String tenant,ScopeFilter.Selection selection,int page,Integer size) {
        var p=Pagination.of(page,size,20);var filter=tree.units(actor,"t","id",tenant,selection);
        String from=" FROM tenants t LEFT JOIN notification_recharge_policy r ON r.tenant_id=t.id WHERE t.enabled=TRUE"+filter.and();
        var args=new ArrayList<Object>(filter.bindings());long total=jdbc.queryForObject("SELECT COUNT(*)"+from,Long.class,args.toArray());
        var queryArgs=new ArrayList<>(args);queryArgs.add(p.size());queryArgs.add(p.offset());
        var items=jdbc.query("SELECT t.id AS tenant_id,t.name AS tenant_name,COALESCE(r.mode,'ORGANIZATION') AS mode,COALESCE(r.revision,0) AS revision,r.updated_at"+from+" ORDER BY t.name,t.id LIMIT ? OFFSET ?",(rs,n)->new PolicyOverview(rs.getString("tenant_id"),rs.getString("tenant_name"),rs.getString("mode"),rs.getLong("revision"),rs.getObject("updated_at",OffsetDateTime.class)),queryArgs.toArray());
        return new Page<>(items,total,p.page(),p.size());
    }

    @Transactional
    public Policy updatePolicy(AuthService.Identity actor,String tenant,NotificationRechargeInputs.Policy input,String request) {
        guard.begin(actor,"notification-resources:write",tenant,"management");
        if(input.expectedRevision()==null) throw ApiError.bad("缺少充值策略版本");
        String mode=NotificationPolicy.choice(input.mode(),List.of("ORGANIZATION","GRANTS"));
        var current=policy(tenant);
        if(input.expectedRevision()!=current.revision()) throw ApiError.conflict("REVISION_CONFLICT","充值策略已更新，请刷新");
        if(current.revision()==0) jdbc.update("INSERT INTO notification_recharge_policy(tenant_id,mode,revision,updated_at,updated_by) VALUES (?,?,1,CURRENT_TIMESTAMP,?)",tenant,mode,actor.user().id());
        else if(jdbc.update("UPDATE notification_recharge_policy SET mode=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP,updated_by=? WHERE tenant_id=? AND revision=?",mode,actor.user().id(),tenant,input.expectedRevision())!=1) throw ApiError.conflict("REVISION_CONFLICT","充值策略已更新，请刷新");
        audit.record(actor.user().id(),tenant,"NOTIFICATION_RECHARGE_POLICY",tenant,"SUCCESS",request);
        return policy(tenant);
    }

    @Transactional(readOnly=true)
    public List<Grant> grants(String tenant) {
        return jdbc.query("SELECT g.user_id,g.owner_type,g.owner_id,g.created_at,u.display_name AS user_name,u.username,COALESCE(t.name,p.name,ip.address) AS owner_name FROM notification_recharge_grants g JOIN app_users u ON u.id=g.user_id AND u.tenant_id=g.tenant_id LEFT JOIN tenants t ON g.owner_type='ORGANIZATION' AND t.id=g.tenant_id LEFT JOIN places p ON g.owner_type='PLACE' AND p.id=g.owner_id AND p.tenant_id=g.tenant_id LEFT JOIN installation_points ip ON g.owner_type='POINT' AND ip.id=g.owner_id AND ip.tenant_id=g.tenant_id WHERE g.tenant_id=? ORDER BY u.display_name,g.owner_type,g.owner_id",(rs,n)->new Grant(rs.getString("user_id"),rs.getString("user_name"),rs.getString("username"),rs.getString("owner_type"),rs.getString("owner_id"),rs.getString("owner_name"),rs.getObject("created_at",OffsetDateTime.class)),tenant);
    }
    @Transactional(readOnly=true)
    public Page<GrantOverview> grantOverview(String actor,String tenant,ScopeFilter.Selection selection,int page,Integer size) {
        var p=Pagination.of(page,size,20);var filter=tree.units(actor,"g","tenant_id",tenant,selection);
        String from=" FROM notification_recharge_grants g JOIN app_users u ON u.id=g.user_id AND u.tenant_id=g.tenant_id JOIN tenants t ON t.id=g.tenant_id LEFT JOIN places pl ON g.owner_type='PLACE' AND pl.id=g.owner_id AND pl.tenant_id=g.tenant_id LEFT JOIN installation_points ip ON g.owner_type='POINT' AND ip.id=g.owner_id AND ip.tenant_id=g.tenant_id WHERE 1=1"+filter.and();
        var args=new ArrayList<Object>(filter.bindings());long total=jdbc.queryForObject("SELECT COUNT(*)"+from,Long.class,args.toArray());
        var queryArgs=new ArrayList<>(args);queryArgs.add(p.size());queryArgs.add(p.offset());
        var items=jdbc.query("SELECT g.tenant_id,t.name AS tenant_name,g.user_id,u.display_name AS user_name,u.username,g.owner_type,g.owner_id,CASE WHEN g.owner_type='ORGANIZATION' THEN t.name WHEN g.owner_type='POINT' THEN ip.address ELSE pl.name END AS owner_name,g.created_at"+from+" ORDER BY t.name,u.display_name,g.owner_type,g.owner_id LIMIT ? OFFSET ?",(rs,n)->new GrantOverview(rs.getString("tenant_id"),rs.getString("tenant_name"),rs.getString("user_id"),rs.getString("user_name"),rs.getString("username"),rs.getString("owner_type"),rs.getString("owner_id"),rs.getString("owner_name"),rs.getObject("created_at",OffsetDateTime.class)),queryArgs.toArray());
        return new Page<>(items,total,p.page(),p.size());
    }

    @Transactional
    public Grant addGrant(AuthService.Identity actor,String tenant,NotificationRechargeInputs.Grant input,String request) {
        guard.begin(actor,"notification-resources:write",tenant,"management");
        String ownerType=NotificationPolicy.choice(input.ownerType(),List.of("ORGANIZATION","PLACE","POINT"));
        String userId=input.userId()==null?"":input.userId().trim();
        var users=jdbc.queryForList("SELECT display_name FROM app_users WHERE id=? AND tenant_id=? AND user_type='CUSTOMER'",String.class,userId,tenant);
        if(users.isEmpty()) throw ApiError.bad("用户不存在或不是本单位客户");
        String ownerId=input.ownerId()==null?"":input.ownerId().trim();
        resolveTarget(tenant,ownerType,ownerId);
        try { jdbc.update("INSERT INTO notification_recharge_grants(tenant_id,user_id,owner_type,owner_id,created_at,created_by) VALUES (?,?,?,?,CURRENT_TIMESTAMP,?)",tenant,userId,ownerType,ownerId,actor.user().id()); }
        catch(org.springframework.dao.DuplicateKeyException duplicate) { throw ApiError.conflict("GRANT_EXISTS","该用户已拥有此充值账户"); }
        audit.record(actor.user().id(),tenant,"NOTIFICATION_RECHARGE_GRANT",userId+"/"+ownerType+"/"+ownerId,"SUCCESS",request);
        return grants(tenant).stream().filter(g -> g.userId().equals(userId) && g.ownerType().equals(ownerType) && g.ownerId().equals(ownerId)).findFirst().orElseThrow();
    }

    @Transactional
    public void revokeGrant(AuthService.Identity actor,String tenant,String userId,String ownerType,String ownerId,String request) {
        guard.begin(actor,"notification-resources:write",tenant,"management");
        int changed=jdbc.update("DELETE FROM notification_recharge_grants WHERE tenant_id=? AND user_id=? AND owner_type=? AND owner_id=?",tenant,userId,ownerType,ownerId);
        if(changed!=1) throw ApiError.missing();
        audit.record(actor.user().id(),tenant,"NOTIFICATION_RECHARGE_GRANT_REVOKE",userId+"/"+ownerType+"/"+ownerId,"SUCCESS",request);
    }

    @Transactional(readOnly=true)
    public CustomerOptions customerOptions(String tenant,String userId) {
        var policy=policy(tenant);
        var destinations=new ArrayList<Destination>();
        boolean full=scope.all(userId,tenant);
        // Keep the pre-cutover allowlist as a ceiling until old and new entitlements have been reconciled.
        if(policy.mode().equals("ORGANIZATION")) {
            if(full) {
                Target unit=resolveTarget(tenant,"ORGANIZATION",tenant);
                destinations.add(new Destination(unit.ownerType(),unit.ownerId(),unit.ownerName(),unit.path()));
            }
        } else {
            var rows=jdbc.query("""
                SELECT g.owner_type,g.owner_id,COALESCE(p.id,ip.place_id)
                FROM notification_recharge_grants g
                LEFT JOIN places p ON g.owner_type='PLACE' AND p.id=g.owner_id AND p.tenant_id=g.tenant_id
                LEFT JOIN installation_points ip ON g.owner_type='POINT' AND ip.id=g.owner_id AND ip.tenant_id=g.tenant_id AND ip.retired_at IS NULL
                WHERE g.tenant_id=? AND g.user_id=? AND ((g.owner_type='ORGANIZATION' AND g.owner_id=g.tenant_id) OR p.id IS NOT NULL OR ip.id IS NOT NULL)
                ORDER BY g.owner_type,g.owner_id
                """,(rs,n)->new String[]{rs.getString(1),rs.getString(2),rs.getString(3)},tenant,userId);
            for(var row:rows) {
                if(!full && !scope.coversPlace(userId,tenant,row[2])) continue;
                Target target=resolveTarget(tenant,row[0],row[1]);
                destinations.add(new Destination(target.ownerType(),target.ownerId(),target.ownerName(),target.path()));
            }
        }
        return new CustomerOptions(policy,destinations,effectivePricing(tenant));
    }

    public CustomerOrder createCustomerOrder(AuthService.Identity actor,String tenant,String key,NotificationRechargeInputs.CustomerOrder input,String clientIp,String request) {
        record Phase(String orderId,String description,String hash,CustomerOrder replay) { }
        Phase phase=transactions.execute(status -> {
            guard.begin(actor,"notification-recharge:write",tenant,"customer");
            idem.validateKey(key);
            String ownerType=NotificationPolicy.choice(input.ownerType(),List.of("ORGANIZATION","PLACE","POINT"));
            String ownerId=input.ownerId()==null?"":input.ownerId().trim();
            String channel=NotificationPolicy.choice(input.channel(),List.of("SMS","VOICE"));
            long quantity=NotificationPolicy.number(input.quantity(),1,1_000_000);
            var options=customerOptions(tenant,actor.user().id());
            var allowed=options.destinations().stream().anyMatch(d -> d.ownerType().equals(ownerType) && d.ownerId().equals(ownerId));
            if(!allowed) throw ApiError.forbidden("没有该充值账户的权限");
            var price=options.pricing();
            Long unit=channel.equals("SMS")?price.smsPriceCents():price.voicePriceCents();
            if(unit==null) throw ApiError.conflict("PRICE_NOT_CONFIGURED","资源单价未配置，不能生成充值订单");
            long amount; try { amount=Math.multiplyExact(unit,quantity); } catch(ArithmeticException e) { throw ApiError.bad("订单金额超出范围"); }
            Target target=resolveTarget(tenant,ownerType,ownerId);
            String accountId=ensureAccount(tenant,target);
            String hash=idem.fingerprint(List.of(tenant,ownerType,ownerId,channel,quantity,amount,"CUSTOMER"));
            var replay=idem.replay(actor.user().id(),"notification-recharge-order",key,hash,CustomerOrder.class);
            if(replay!=null) return new Phase(null,null,null,replay);
            String id=UUID.randomUUID().toString(),token=UUID.randomUUID().toString().replace("-","");
            String outTradeNo="NEW"+UUID.randomUUID().toString().replace("-","").substring(0,29);
            var merchant=paymentConfig.newOrderMerchant();
            Integer expiryMinutes=paymentConfig.orderExpiryMinutes();
            OffsetDateTime createdAt=time.now();
            OffsetDateTime expiresAt=expiryMinutes==null?null:createdAt.plusMinutes(expiryMinutes);
            jdbc.update("INSERT INTO notification_resource_orders(id,token,out_trade_no,tenant_id,account_id,channel,quantity,amount_cents,status,created_by,created_at,payment_provider,payment_state,expires_at,merchant_config_revision,merchant_mch_id,merchant_app_id,recharge_source,recharge_kind,target_type,target_id,target_name,target_path,created_by_username,created_by_name) VALUES (?,?,?,?,?,?,?,?,'PENDING',?,?,'WECHAT_NATIVE','CREATED',?,?,?,?,'CUSTOMER','WECHAT',?,?,?,?,?,?)",
                id,token,outTradeNo,tenant,accountId,channel,quantity,amount,actor.user().id(),createdAt,expiresAt,
                merchant==null?null:merchant.configRevision(),merchant==null?null:merchant.credentials().mchId(),merchant==null?null:merchant.credentials().appId(),
                target.ownerType(),target.ownerId(),target.ownerName(),target.path(),actor.user().username(),actor.user().name());
            var created=customerOrder(tenant,id,actor.user().id());
            audit.record(actor.user().id(),tenant,"NOTIFICATION_RECHARGE_ORDER_CREATE",id,"PENDING",request);
            idem.save(actor.user().id(),"notification-recharge-order",key,hash,created);
            return new Phase(id,(channel.equals("SMS")?"短信":"语音")+"资源充值",hash,null);
        });
        if(phase.replay()!=null) return phase.replay();
        payments.initiate(tenant,phase.orderId(),clientIp,phase.description());
        transactions.executeWithoutResult(status -> {
            var latest=customerOrder(tenant,phase.orderId(),actor.user().id());
            jdbc.update("UPDATE idempotency_records SET response_json=? WHERE user_id=? AND operation=? AND idem_key=? AND request_hash=?",
                idem.json(latest),actor.user().id(),"notification-recharge-order",key,phase.hash());
        });
        return customerOrder(tenant,phase.orderId(),actor.user().id());
    }

    @Transactional(readOnly=true)
    public Page<CustomerOrder> customerOrders(String tenant,String userId,int page,Integer size) {
        var p=Pagination.of(page,size,20);
        long total=jdbc.queryForObject("SELECT COUNT(*) FROM notification_resource_orders WHERE tenant_id=? AND created_by=?",Long.class,tenant,userId);
        var items=jdbc.query("SELECT * FROM notification_resource_orders WHERE tenant_id=? AND created_by=? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",(rs,n)->customerOrder(rs),tenant,userId,p.size(),p.offset());
        return new Page<>(items,total,p.page(),p.size());
    }

    @Transactional(readOnly=true)
    public CustomerOrder customerOrder(String tenant,String id,String userId) {
        var rows=jdbc.query("SELECT * FROM notification_resource_orders WHERE id=? AND tenant_id=? AND created_by=?",(rs,n)->customerOrder(rs),id,tenant,userId);
        if(rows.isEmpty()) throw ApiError.missing();
        return rows.getFirst();
    }


    private static CustomerOrder customerOrder(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new CustomerOrder(rs.getString("id"),rs.getString("channel"),rs.getLong("quantity"),rs.getLong("amount_cents"),rs.getString("status"),paymentState(rs),rs.getString("code_url"),rs.getObject("created_at",OffsetDateTime.class),rs.getObject("paid_at",OffsetDateTime.class),rs.getObject("expires_at",OffsetDateTime.class),rs.getString("recharge_source"),rs.getString("recharge_kind"),paymentEvidence(rs),rs.getString("target_type"),rs.getString("target_id"),rs.getString("target_name"),rs.getString("target_path"),rs.getString("created_by"),rs.getString("created_by_username"),rs.getString("created_by_name"));
    }

    private record Target(String ownerType,String ownerId,String ownerName,String path) { }

    private Target resolveTarget(String tenant,String ownerType,String ownerId) {
        if(ownerId==null || ownerId.isBlank()) throw ApiError.bad("请明确选择充值目标");
        var tenants=jdbc.queryForList("SELECT name FROM tenants WHERE id=?",String.class,tenant);
        if(tenants.isEmpty()) throw ApiError.bad("单位不存在");
        String tenantName=tenants.getFirst();
        if(ownerType.equals("ORGANIZATION")) {
            if(!tenant.equals(ownerId)) throw ApiError.bad("组织资源账户必须指向当前单位");
            return new Target("ORGANIZATION",tenant,tenantName,tenantName);
        }
        if(ownerType.equals("PLACE")) {
            var places=jdbc.query("SELECT name FROM places WHERE id=? AND tenant_id=?",(rs,n)->rs.getString(1),ownerId,tenant);
            if(places.isEmpty()) throw ApiError.bad("位置不存在或不属于当前单位");
            String chain=placeChain(tenant,ownerId);
            String path=chain.isBlank()?tenantName+" / "+places.getFirst():tenantName+" / "+chain;
            return new Target("PLACE",ownerId,places.getFirst(),truncate(path,1000));
        }
        if(ownerType.equals("POINT")) {
            var points=jdbc.query("SELECT place_id,address,retired_at FROM installation_points WHERE id=? AND tenant_id=?",
                (rs,n)->new Object[]{rs.getString(1),rs.getString(2),rs.getObject("retired_at")},ownerId,tenant);
            if(points.isEmpty()) throw ApiError.bad("安装点不存在或不属于当前单位");
            if(points.getFirst()[2]!=null) throw ApiError.conflict("INSTALLATION_POINT_RETIRED","安装点已撤销，不能作为充值目标");
            String placeId=(String)points.getFirst()[0];
            String rawAddress=(String)points.getFirst()[1];
            String address=rawAddress==null||rawAddress.isBlank()?ownerId:rawAddress.trim();
            String base=placeId==null?tenantName:tenantName+" / "+placeChain(tenant,placeId);
            String path=(base.isBlank()?tenantName+" / "+address:base+" / "+address);
            return new Target("POINT",ownerId,truncate(address,200),truncate(path,1000));
        }
        throw ApiError.bad("不支持的充值目标类型");
    }

    private String placeChain(String tenant,String placeId) {
        var names=new ArrayList<String>();
        var seen=new HashSet<String>();
        String current=placeId;
        while(current!=null && !current.isBlank() && seen.add(current) && names.size()<64) {
            var rows=jdbc.query("SELECT name,parent_place_id FROM places WHERE id=? AND tenant_id=?",
                (rs,n)->new String[]{rs.getString(1),rs.getString(2)},current,tenant);
            if(rows.isEmpty()) break;
            names.add(rows.getFirst()[0]);
            current=rows.getFirst()[1];
        }
        if(names.isEmpty()) return "";
        Collections.reverse(names);
        return String.join(" / ",names);
    }

    private String ensureAccount(String tenant,Target target) {
        var rows=jdbc.queryForList("SELECT id FROM notification_resource_accounts WHERE tenant_id=? AND owner_type=? AND owner_id=? FOR UPDATE",String.class,tenant,target.ownerType(),target.ownerId());
        if(!rows.isEmpty()) return rows.getFirst();
        String id=UUID.randomUUID().toString();
        jdbc.update("INSERT INTO notification_resource_accounts(id,tenant_id,owner_type,owner_id,owner_name,sms_total,sms_used,voice_total,voice_used,enabled,revision,updated_at) VALUES (?,?,?,?,?,0,0,0,0,TRUE,0,CURRENT_TIMESTAMP)",id,tenant,target.ownerType(),target.ownerId(),target.ownerName());
        return id;
    }

    private static String truncate(String value,int max) {
        if(value==null) return null;
        return value.length()<=max?value:value.substring(0,max);
    }

    private static long price(Long value,String label) {
        if(value==null || value<0 || value>1_000_000_00L) throw ApiError.bad(label+"未配置或超出范围");
        return value;
    }

    @Transactional(readOnly=true)
    public Order order(String tenant,String id) {
        var rows=jdbc.query("SELECT * FROM notification_resource_orders WHERE id=? AND tenant_id=?",(rs,n)->order(rs),id,tenant);
        if(rows.isEmpty()) throw ApiError.missing();
        return rows.getFirst();
    }

    private static Order order(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new Order(rs.getString("id"),rs.getString("token"),rs.getString("out_trade_no"),rs.getString("tenant_id"),rs.getString("account_id"),rs.getString("channel"),rs.getLong("quantity"),rs.getLong("amount_cents"),rs.getString("status"),paymentState(rs),rs.getString("code_url"),rs.getString("created_by"),rs.getObject("created_at",OffsetDateTime.class),rs.getObject("paid_at",OffsetDateTime.class),rs.getObject("expires_at",OffsetDateTime.class),rs.getString("close_state"),rs.getString("query_state"),rs.getInt("query_attempts"),rs.getInt("close_attempts"),maskTransaction(rs.getString("transaction_id")),rs.getString("recharge_source"),rs.getString("recharge_kind"),paymentEvidence(rs),rs.getString("target_type"),rs.getString("target_id"),rs.getString("target_name"),rs.getString("target_path"),rs.getString("created_by_username"),rs.getString("created_by_name"),rs.getString("reference"));
    }

    /** Distinguishes verified WeChat payments, simulated platform credit and legacy paid rows without proof. */
    private static String paymentEvidence(java.sql.ResultSet rs) throws java.sql.SQLException {
        String kind=rs.getString("recharge_kind"),status=rs.getString("status"),transaction=rs.getString("transaction_id");
        if("SIMULATED".equals(kind)) return "SIMULATED";
        if("PAID".equals(status)) return transaction==null||transaction.isBlank()?"HISTORICAL_UNVERIFIED":"WECHAT_PAID";
        return null;
    }

    /** Truthful payment state: an absent column is never upgraded to "ready" or "paid". */
    private static String paymentState(java.sql.ResultSet rs) throws java.sql.SQLException {
        String stored=rs.getString("payment_state");
        if(stored!=null && !stored.isBlank()) return stored;
        if("PAID".equals(rs.getString("status"))) return "PAID";
        return rs.getString("code_url")==null?"CREATED":"ACCEPTED";
    }

    private static String maskTransaction(String transactionId) {
        if(transactionId==null || transactionId.isBlank()) return null;
        return transactionId.length()<=4?"****":"****"+transactionId.substring(transactionId.length()-4);
    }

    private static Account account(java.sql.ResultSet rs) throws java.sql.SQLException {
        long smsTotal=rs.getLong("sms_total"),smsUsed=rs.getLong("sms_used"),voiceTotal=rs.getLong("voice_total"),voiceUsed=rs.getLong("voice_used");
        return new Account(rs.getString("id"),rs.getString("owner_type"),rs.getString("owner_id"),rs.getString("owner_name"),smsTotal,smsUsed,smsTotal-smsUsed,voiceTotal,voiceUsed,voiceTotal-voiceUsed,rs.getBoolean("enabled"),rs.getLong("revision"),rs.getObject("updated_at",OffsetDateTime.class));
    }
}
