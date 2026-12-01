import { describe, expect, it, vi } from 'vitest';
import {
  CreateReserveCustomerRequestSchema,
  UpdateReserveHousingRequestSchema,
  contactNameUpdateError,
  formatReserveCustomerRentTypeLabel,
  formatReserveCustomerSourceLabel,
  isContactDisplayPlaceholder,
  phoneWriteError,
  reserveCustomerCreateHasForbiddenStorage,
} from '@mengine/contracts';
import { maskBankAccount, maskPersonName, maskPhone } from '@mengine/domain-rules';
import type { TenantContext } from '../src/common/tenant.context';
import type { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { CrmService } from '../src/modules/crm/crm.service';
import type { IamService } from '../src/modules/iam/iam.service';
import { RbacAdminService } from '../src/modules/iam/rbac-admin.service';
import { LeasingSubmenusService } from '../src/modules/operations/leasing-submenus.service';

describe('联系资料使用归一化后的整字段识别展示占位', () => {
  it.each([
    '—', '-', '--', '无', '暂无', '暂无数据', ' — ', '暂\u200b\u007f\u0085无', '\u200b',
    '脱敏姓名（无权查看明文）', '无权查看或修改银行卡号', '无权查看，保持原报价', '无权查看，保持原押金', '未命名',
    formatReserveCustomerSourceLabel(null), formatReserveCustomerRentTypeLabel(null),
    maskPhone(''), maskBankAccount('1234'), maskPersonName('王'), maskBankAccount('6222000000001234'),
    '****  **** **** 1234', '************1234', '王* *', '13 ****0000', '+86138****0000', '138***0000',
    '王＊明', '王﹡明', '王•明', '王●明',
  ])('前端判断、姓名与电话写入均拒绝 %j', (value) => {
    expect(isContactDisplayPlaceholder(value)).toBe(true);
    expect(contactNameUpdateError(value, '客户姓名')).toBeDefined();
    expect(phoneWriteError(value)).toBeDefined();
  });

  it.each(['王 小明', '阿依古丽·买买提', '张无忌'])('完整姓名 %j 可写入', (value) => {
    expect(isContactDisplayPlaceholder(value)).toBe(false);
    expect(contactNameUpdateError(value, '姓名')).toBeUndefined();
  });

  it.each([' 王明', '王明 ', '王\u00a0明', '王\u007f明', '王\u200b明'])('姓名仍拒绝非法空白和不可见字符 %j', (value) => {
    expect(contactNameUpdateError(value, '姓名')).toBeDefined();
  });

  it.each(['', undefined, null])('可选字段留空 %j 交由调用方处理', (value) => {
    expect(isContactDisplayPlaceholder(value)).toBe(false);
  });

  it('校验待存的号码，同一横线在真实座机号中可保留', () => {
    expect(phoneWriteError('010-12345678', ' — ')).toContain('占位');
    expect(phoneWriteError('010-12345678', '010-12345678')).toBeUndefined();
  });

  it('客源创建合约和录入守卫同样拒绝占位姓氏', () => {
    const input = { clientSurname: ' 暂\u200b无 ', phone: '13912340000', publicOrPrivate: 1 as const };
    expect(CreateReserveCustomerRequestSchema.safeParse({ ...input, clientSurname: '王 小明' }).success).toBe(true);
    expect(CreateReserveCustomerRequestSchema.safeParse(input).success).toBe(false);
    expect(reserveCustomerCreateHasForbiddenStorage(input)).toBe(true);
  });
});

describe('储备房源报价与托管押金的展示占位不能写回', () => {
  const tenant = { companyId: 'company-id' } as TenantContext;
  const variants = (label: string) => [label, ` ${label} `, `${label}\u200b`, `${label}\u2060`];

  it.each(variants('无权查看，保持原报价'))('业主报价 %j 在进入数据库前被拒绝', async (expectedPrice) => {
    const prisma = { withTenant: vi.fn() } as unknown as TenantPrismaService;
    const crm = new CrmService(prisma);
    await expect(crm.updateReserveHousing(tenant, 'record-id', { expectedPrice })).rejects.toMatchObject({
      status: 400,
      errorCode: 'VALIDATION_ERROR',
      message: expect.stringContaining('业主底价'),
    });
    expect(prisma.withTenant).not.toHaveBeenCalled();
  });

  it.each(variants('无权查看，保持原押金'))('托管押金 %j 在进入数据库前被拒绝', async (deposit) => {
    const prisma = { withTenant: vi.fn() } as unknown as TenantPrismaService;
    const crm = new CrmService(prisma);
    await expect(
      crm.updateReserveHousing(tenant, 'record-id', { trusteeshipInfo: { deposit } }),
    ).rejects.toMatchObject({
      status: 400,
      errorCode: 'VALIDATION_ERROR',
      message: expect.stringContaining('托管押金'),
    });
    expect(prisma.withTenant).not.toHaveBeenCalled();
  });

  it('共享清单与编辑 DTO 对两句占位的判定一致', () => {
    for (const expectedPrice of variants('无权查看，保持原报价')) {
      expect(isContactDisplayPlaceholder(expectedPrice)).toBe(true);
      expect(UpdateReserveHousingRequestSchema.safeParse({ expectedPrice }).success).toBe(false);
    }
    for (const deposit of variants('无权查看，保持原押金')) {
      expect(isContactDisplayPlaceholder(deposit)).toBe(true);
    }
  });
});

describe('供应商创建与编辑服务在写库前拒绝展示占位', () => {
  it.each(['—', ' — ', '暂\u2060无', '\u200b'])('收款账号 %j 不进入写操作', async (settlementAccount) => {
    const supplier = { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() };
    const tx = { supplier };
    const prisma = { withTenant: (_id: string, run: (db: typeof tx) => unknown) => run(tx) };
    const service = new LeasingSubmenusService(prisma as unknown as TenantPrismaService);
    const tenant = { companyId: 'company-id' } as TenantContext;
    const invalid = { status: 400, errorCode: 'VALIDATION_ERROR', message: expect.stringContaining('收款账号') };

    supplier.findFirst.mockResolvedValueOnce(null);
    await expect(service.createSupplier(tenant, {
      supplierName: '测试-勿用', supplierType: 'REPAIR', contactName: '王 小明', contactPhone: '13812340000',
      isEnabled: true, settlementAccount,
    })).rejects.toMatchObject(invalid);
    expect(supplier.create).not.toHaveBeenCalled();

    supplier.findFirst.mockResolvedValueOnce({ id: 'supplier-id' });
    await expect(service.updateSupplier(tenant, 'supplier-id', { settlementAccount })).rejects.toMatchObject(invalid);
    expect(supplier.update).not.toHaveBeenCalled();
  });
});

describe('五类联系资料的编辑服务', () => {
  it.each(['—', ' 暂\u200b无 '])('姓名或电话提交 %j 返回 400，未执行数据库更新', async (value) => {
    const update = vi.fn();
    const existing = { id: 'record-id', position: { isSuperManager: false } };
    const row = { findFirst: vi.fn().mockResolvedValue(existing), update };
    const tx = { supplier: row, supplierWorker: row, companyMember: row, reserveCustomer: row, reserveHousing: row };
    const prisma = {
      withTenant: (_id: string, run: (db: typeof tx) => unknown) => run(tx),
      runtime: { userAccount: { update } },
    } as unknown as TenantPrismaService;
    const tenant = { companyId: 'company-id' } as TenantContext;
    const crm = new CrmService(prisma);
    const suppliers = new LeasingSubmenusService(prisma);
    const employees = new RbacAdminService(prisma, {} as IamService);
    const id = existing.id;
    for (const save of [
      () => crm.updateReserveCustomer(tenant, id, { clientSurname: value }),
      () => crm.updateReserveCustomer(tenant, id, { phone: value }),
      () => crm.updateReserveHousing(tenant, id, { ownerSurname: value }),
      () => crm.updateReserveHousing(tenant, id, { ownerPhone: value }),
      () => suppliers.updateSupplier(tenant, id, { contactName: value }),
      () => suppliers.updateSupplier(tenant, id, { contactPhone: value }),
      () => suppliers.updateSupplierWorker(tenant, 'supplier-id', id, { workerName: value }),
      () => suppliers.updateSupplierWorker(tenant, 'supplier-id', id, { workerPhone: value }),
      () => employees.updateEmployee(tenant, id, { realName: value }),
      () => employees.updateEmployee(tenant, id, { phone: value }),
    ]) {
      await expect(save()).rejects.toMatchObject({ status: 400, errorCode: 'VALIDATION_ERROR', message: expect.stringContaining('占位') });
      expect(update).not.toHaveBeenCalled();
    }
  });
});
