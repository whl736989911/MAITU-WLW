package com.fireplatform.deviceservice;

import com.fireplatform.identity.AuthService;
import com.fireplatform.shared.ApiError;
import org.springframework.stereotype.Service;

/** Orchestrates one confirmed Hikvision cloud add and local commission across independent transactions. */
@Service
public class HikvisionDeviceCreateService {
    private final DeviceRegistrationService registrations;
    private final HikvisionRegistrationConfigService configs;
    private final HikvisionDeviceRegistrationWorkflow workflow;

    public HikvisionDeviceCreateService(DeviceRegistrationService registrations,
                                        HikvisionRegistrationConfigService configs,
                                        HikvisionDeviceRegistrationWorkflow workflow) {
        this.registrations = registrations;
        this.configs = configs;
        this.workflow = workflow;
    }

    public DeviceServiceModels.RegistrationDetail create(AuthService.Identity actor, String tenant, String key,
            DeviceServiceInputs.CreateRegistration input, String requestId) {
        if (!"HIKVISION_FIRECLOUD".equals(input.driverKey()) || !"NEW_VENDOR".equals(input.mode()))
            throw ApiError.bad("仅支持海康云厂商新增登记");
        if (tenant == null || tenant.isBlank() || !tenant.equals(input.tenantId()))
            throw ApiError.bad("必须显式提供与X-Tenant-Id一致的单位");
        if (input.placeId() == null || input.placeId().isBlank())
            throw ApiError.bad("海康云新增必须明确选择本地位置");
        if (input.originalDeviceId() != null || input.intoMaintenance() != null
            || input.pointId() != null || input.pointRevision() != null || input.confirmAdd() != null)
            return workflow.submitManagement(actor, tenant, key, input, requestId);
        input = withDefaults(input);

        DeviceServiceModels.RegistrationDetail detail = registrations.create(actor, tenant, key, input, requestId);
        var registration = detail.registration();
        if ("DRAFT".equals(registration.status()) && "NOT_ATTEMPTED".equals(registration.cloudState())) {
            detail = registrations.resume(actor, registration.id(), requestId);
            registration = detail.registration();
        }
        if ("CLOUD_REGISTERED".equals(registration.status())) {
            return registrations.commission(actor, registration.id(), key,
                new DeviceServiceInputs.CommissionRegistration(tenant, input.placeId(), input.productVersionId(), null,
                    null, "用户确认：海康云新增并本地建档；不代表物理激活或现场验收", input.deviceName(), input.location(), null, null), requestId);
        }
        return detail;
    }

    /** Legacy management form prefill: unified cloud unit and verified default model may fill blanks only. */
    private DeviceServiceInputs.CreateRegistration withDefaults(DeviceServiceInputs.CreateRegistration input) {
        var config = configs.config();
        var list = configs.models();
        String unit = blank(input.vendorUnitId());
        if (unit == null) unit = blank(config.vendorUnitId());
        else if (blank(config.vendorUnitId()) != null && !unit.equals(config.vendorUnitId()))
            throw ApiError.bad("海康云目标单位必须使用统一配置");
        String model = blank(input.deviceModel());
        Integer type = input.deviceType(), communication = input.communicationType();
        Integer access = input.accessMode(), producer = input.producterId(), productModel = input.productModelId();
        HikvisionRegistrationConfigService.Model selected = null;
        if (model == null) {
            selected = list.items().stream().filter(item -> item.id().equals(config.defaultModelId()))
                .findFirst().orElse(null);
        } else {
            for (var item : list.items()) {
                if (!item.model().equals(model) || (type != null && item.deviceType() != type)
                    || (communication != null && item.communicationType() != communication)) continue;
                if (selected != null) {
                    // Ambiguous parameters cannot supply a default.
                    selected = null;
                    break;
                }
                selected = item;
            }
        }
        if (selected != null) {
            model = selected.model();
            if (type == null) type = selected.deviceType();
            if (communication == null) communication = selected.communicationType();
            if (access == null) access = selected.accessMode();
            if (producer == null) producer = selected.producterId();
            if (productModel == null) productModel = selected.productModelId();
        }
        return new DeviceServiceInputs.CreateRegistration(input.mode(), input.driverKey(), input.externalSerial(),
            input.deviceName(), model, type, communication, access, producer, productModel, unit,
            input.verificationCode(), input.location(), input.latitude(), input.longitude(), input.autoAddChannel(),
            input.externalDeviceId(), input.vendorPayload(), input.tenantId(), input.placeId(),
            input.productVersionId(), input.originalDeviceId(), input.expectedRevision(), input.intoMaintenance(),
            input.pointId(), input.pointRevision(), input.confirmAdd());
    }

    private static String blank(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }
}
