import { describe, expect, it, vi } from 'vitest';
import {
  CONTACT_DISPLAY_PLACEHOLDERS, PATROL_UNSET_BUTLER_INSPECTOR, CreateMemberRequestSchema,
  IssueCouponSchema, CreateHotelOrderSchema, RefundDepositRequestSchema,
  contactNameUpdateError, isContactDisplayPlaceholder, phoneWriteError,
} from '@mengine/contracts';
import { REDACTED_MONEY, REDACTED_PHONE, redactText } from '@mengine/domain-rules';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { ContractService } from '../src/modules/contract/contract.service';
import { CrmService } from '../src/modules/crm/crm.service';
import type { IamService } from '../src/modules/iam/iam.service';
import { RbacAdminService } from '../src/modules/iam/rbac-admin.service';
import { LeasingSubmenusService } from '../src/modules/operations/leasing-submenus.service';
import { assertRegistrationBodyHasNoMaskedPlaceholders } from '../src/modules/property/property-registration.service';

describe('界面占位统一拒绝写入明文字段', () => {
  it('清单包含产品约定、格式化函数的短值输出和没有星号的回显', () => {
    for (const value of [
      '已遮', '未填', '未绑定', '未设置', '已隐藏', '****', PATROL_UNSET_BUTLER_INSPECTOR,
      '暂无可用应收科目',
      REDACTED_PHONE, REDACTED_MONEY, redactText('王', false, 'name'), redactText('123', false, 'idCard'),
      redactText('1', false, 'bankAccount'), redactText('12', false, 'phone'),
    ]) {
      expect(CONTACT_DISPLAY_PLACEHOLDERS.has(value!)).toBe(true);
    }
    for (const value of CONTACT_DISPLAY_PLACEHOLDERS) {
      const input = `\u007f\u200b ${value}\u0085`;
      expect(isContactDisplayPlaceholder(input), value).toBe(true);
      expect(contactNameUpdateError(input, '姓名'), value).toContain('占位');
      expect(phoneWriteError(input), value).toContain('占位');
    }
    expect(isContactDisplayPlaceholder('')).toBe(false);
    expect(isContactDisplayPlaceholder('PENDING')).toBe(false);
    expect(isContactDisplayPlaceholder('正常')).toBe(false);
    expect(isContactDisplayPlaceholder('张三（无权查看明文）')).toBe(true);
  });

  it.each(['已遮', '\u200b 已遮 \u007f'])('已有记录的五类联系人提交 %j 得到 400，不执行更新', async (value) => {
    const update = vi.fn();
    const row = { findFirst: async () => ({ id: 'id', position: { isSuperManager: false } }), update };
    const tx = { reserveCustomer: row, reserveHousing: row, supplier: row, supplierWorker: row, companyMember: row };
    const prisma = {
      withTenant: (_company: string, run: (db: typeof tx) => unknown) => run(tx),
      runtime: { userAccount: { update } },
    } as unknown as TenantPrismaService;
    const tenant = { companyId: 'company' } as TenantContext;
    const crm = new CrmService(prisma);
    const suppliers = new LeasingSubmenusService(prisma);
    const employees = new RbacAdminService(prisma, {} as IamService);
    for (const save of [
      () => crm.updateReserveCustomer(tenant, 'id', { clientSurname: value }),
      () => crm.updateReserveCustomer(tenant, 'id', { phone: value }),
      () => crm.updateReserveHousing(tenant, 'id', { ownerSurname: value }),
      () => crm.updateReserveHousing(tenant, 'id', { ownerPhone: value }),
      () => suppliers.updateSupplier(tenant, 'id', { contactName: value }),
      () => suppliers.updateSupplier(tenant, 'id', { contactPhone: value }),
      () => suppliers.updateSupplier(tenant, 'id', { settlementAccount: value }),
      () => suppliers.updateSupplier(tenant, 'id', { settlementAccountName: value }),
      () => suppliers.updateSupplierWorker(tenant, 'supplier', 'id', { workerName: value }),
      () => suppliers.updateSupplierWorker(tenant, 'supplier', 'id', { workerPhone: value }),
      () => employees.updateEmployee(tenant, 'id', { realName: value }),
      () => employees.updateEmployee(tenant, 'id', { phone: value }),
      () => employees.updateEmployee(tenant, 'id', { idCardNumber: value }),
    ]) {
      await expect(save()).rejects.toMatchObject({ status: 400, errorCode: 'VALIDATION_ERROR', message: expect.stringContaining('占位') });
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('租客登记的两套字段名、同住人及退款账号在加密前拒绝回显', async () => {
    const withTenant = vi.fn();
    const contracts = new ContractService({ withTenant } as unknown as TenantPrismaService);
    const tenant = { companyId: 'company' } as TenantContext;
    const base = {
      housingId: '11111111-1111-4111-8111-111111111111', businessType: 'WHOLE',
      name: '王 小明', phone: '13912345678', rentPrice: '1200.00',
      contractStart: '2026-12-01', contractEnd: '2027-11-30',
    };
    for (const fields of [
      { name: '已遮' }, { counterpartyName: '已遮' }, { counterpartyPhone: ' 已遮 ' },
      { cohabitants: [{ name: '同住人甲', phone: '已遮' }] }, { refundBank: { accountNumber: '已遮' } },
    ]) {
      await expect(contracts.createContract(tenant, { ...base, ...fields })).rejects.toMatchObject({
        status: 400, errorCode: 'VALIDATION_ERROR', message: expect.stringContaining('占位'),
      });
      expect(withTenant).not.toHaveBeenCalled();
    }
  });

  it('其他明文写入口也使用共享判断，保持无关备注和可选账号的空值语义', () => {
    const value = '\u007f 已遮 \u200b';
    for (const schema of [
      CreateMemberRequestSchema.shape.phone, IssueCouponSchema.shape.recipientName,
      CreateHotelOrderSchema.shape.guestPhone, RefundDepositRequestSchema.shape.refundAccountNo,
    ]) {
      expect(schema.safeParse(value).success).toBe(false);
    }
    for (const payload of [
      { landlordName: value }, { enterpriseInfo: { legalPersonIdCard: value } },
      { ownershipInfo: { additionalOwners: [{ ownerPhone: value }] } },
      { payeeAccount: { accountNumber: value } },
      { ownershipInfo: { ownerIdCardEncrypted: value } },
      { ownershipInfo: { additionalOwners: [{ ownerPhoneEncrypted: value }] } },
    ]) {
      expect(() => assertRegistrationBodyHasNoMaskedPlaceholders(payload, '登记')).toThrow(/占位/);
    }
    expect(() => assertRegistrationBodyHasNoMaskedPlaceholders({ internalRemark: '无' }, '登记')).not.toThrow();
    expect(RefundDepositRequestSchema.shape.refundAccountNo.safeParse('').success).toBe(true);
  });
});
