import { randomUUID } from 'node:crypto';
import { ApiClient, assertApiSuccess } from './api-client.js';
import { loginAs, type AuthSession } from './auth.js';
import { DEMO_IDS, SEED_PASSWORD } from './env.js';

export function uniqueTag(prefix = 'e2e'): string {
  const ts = Date.now().toString(36);
  const rand = randomUUID().replace(/-/g, '').slice(0, 8);
  return `${prefix}-${ts}-${rand}`;
}

/**
 * Generates a syntactically valid 18-digit Chinese Resident Identity Card number
 * with an accurate ISO 7064 MOD 11-2 checksum digit and exact age on referenceDate.
 */
export function generateChineseIdCard(
  ageYears: number,
  gender: 'M' | 'F' = 'M',
  referenceDate: Date = new Date(),
): string {
  const refYear = referenceDate.getUTCFullYear();
  const refMonth = referenceDate.getUTCMonth() + 1;
  const refDay = referenceDate.getUTCDate();

  const birthYear = refYear - Math.floor(ageYears);
  const birthMonth = refMonth;
  let birthDay = refDay;

  // Handle Feb 29 on non-leap birth years safely
  if (birthMonth === 2 && birthDay === 29) {
    const isLeap = (birthYear % 4 === 0 && birthYear % 100 !== 0) || birthYear % 400 === 0;
    if (!isLeap) {
      birthDay = 28;
    }
  }

  const areaCode = '310115';
  const yyyy = String(birthYear).padStart(4, '0');
  const mm = String(birthMonth).padStart(2, '0');
  const dd = String(birthDay).padStart(2, '0');
  const seq = gender === 'M' ? '001' : '002';
  const body17 = `${areaCode}${yyyy}${mm}${dd}${seq}`;

  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const checkDigits = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];

  let sum = 0;
  for (let i = 0; i < 17; i++) {
    sum += Number(body17[i]) * weights[i]!;
  }
  const checkDigit = checkDigits[sum % 11]!;
  return `${body17}${checkDigit}`;
}

export interface RuleSnapshot {
  scopeType: 'COMPANY' | 'STORE' | 'COMMUNITY' | 'ROOM';
  scopeId: string;
  ruleDomain: 'RENTAL_DEFAULT' | 'AUDIT_GATE' | 'FINANCE_POLICY' | 'REALNAME_VERIFY' | string;
  businessType?: string | null;
  ruleKey: string;
  rulePayload: Record<string, unknown>;
}

interface CleanupEntry {
  label: string;
  run: () => Promise<void>;
}

export class ResourceTracker {
  private readonly entries: CleanupEntry[] = [];
  private readonly defaultClient?: ApiClient;

  constructor(defaultClient?: ApiClient) {
    this.defaultClient = defaultClient;
  }

  private resolveClient(client?: ApiClient): ApiClient {
    const resolved = client ?? this.defaultClient;
    if (!resolved) {
      throw new Error('ResourceTracker: an ApiClient must be provided either in constructor or track*() call.');
    }
    return resolved;
  }

  trackCustom(label: string, run: () => Promise<void>): void {
    this.entries.push({ label, run });
  }

  trackRuleSnapshot(snapshot: RuleSnapshot, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `ruleSnapshot:${snapshot.scopeType}:${snapshot.scopeId}:${snapshot.ruleDomain}:${snapshot.ruleKey}`,
      run: async () => {
        const res = await c.put(`/api/v1/rules/${snapshot.scopeType}/${snapshot.scopeId}`, {
          ruleDomain: snapshot.ruleDomain,
          businessType: snapshot.businessType ?? null,
          ruleKey: snapshot.ruleKey,
          rulePayload: snapshot.rulePayload,
        });
        if (!res.ok && res.status !== 404) {
          throw new Error(`HTTP ${res.status}: ${res.rawText}`);
        }
      },
    });
  }

  trackContract(contractId: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `contract:${contractId}`,
      run: async () => {
        const detail = await c.get<{ status?: string; version?: number }>(`/api/v1/contracts/${contractId}`);
        if (detail.status === 404) return;
        const term = await c.post(`/api/v1/contracts/${contractId}/terminate`, {});
        if (!term.ok && term.status !== 404 && term.status !== 409) {
          throw new Error(`terminate failed HTTP ${term.status}: ${term.rawText}`);
        }
      },
    });
  }

  trackRoom(roomId: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `room:${roomId}`,
      run: async () => {
        const sd = await c.post(`/api/v1/rooms/${roomId}/soft-delete`, {});
        if (sd.status === 404) return;
        const purge = await c.delete(`/api/v1/recycle-bin/rooms/${roomId}`);
        if (!purge.ok && purge.status !== 404) {
          throw new Error(`purge room failed HTTP ${purge.status}: ${purge.rawText}`);
        }
      },
    });
  }

  trackHousing(housingId: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `housing:${housingId}`,
      run: async () => {
        const sd = await c.post(`/api/v1/housings/${housingId}/soft-delete`, {});
        if (sd.status === 404) return;
        const purge = await c.delete(`/api/v1/recycle-bin/housings/${housingId}`);
        if (!purge.ok && purge.status !== 404) {
          throw new Error(`purge housing failed HTTP ${purge.status}: ${purge.rawText}`);
        }
      },
    });
  }

  trackReserveCustomer(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `reserveCustomer:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/crm/reserve-customers/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackReserveHousing(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `reserveHousing:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/crm/reserve-housings/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackPatrolTask(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `patrolTask:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/patrol/tasks/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackPatrolRule(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `patrolRule:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/patrol/rules/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackWorkOrder(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `workOrder:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/work-orders/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackIotDevice(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `iotDevice:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/iot/devices/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackVerifyRecord(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `verifyRecord:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/property-verify/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackHotelOrder(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `hotelOrder:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/hotel-orders/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackSupplier(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `supplier:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/suppliers/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackAsset(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `asset:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/assets/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackDecorateReport(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `decorateReport:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/decorate-reports/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackGoodsWorkOrder(id: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `goodsWorkOrder:${id}`,
      run: async () => {
        const res = await c.delete(`/api/v1/goods-work-orders/${id}`);
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      },
    });
  }

  trackPosition(positionId: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `position:${positionId}`,
      run: async () => {
        const res = await c.delete(`/api/v1/rbac/positions/${positionId}`);
        if (!res.ok && res.status !== 404) {
          throw new Error(`HTTP ${res.status}: ${res.rawText}`);
        }
      },
    });
  }

  trackMember(memberId: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `member:${memberId}`,
      run: async () => {
        const del = await c.delete(`/api/v1/rbac/employees/${memberId}`);
        if (del.ok || del.status === 404) return;
        const disable = await c.patch(`/api/v1/rbac/employees/${memberId}/status`, { isDisabled: true });
        if (!disable.ok && disable.status !== 404) {
          throw new Error(`disable/delete member failed HTTP ${del.status}/${disable.status}`);
        }
      },
    });
  }

  trackStore(storeId: string, client?: ApiClient): void {
    const c = this.resolveClient(client);
    this.entries.push({
      label: `store:${storeId}`,
      run: async () => {
        const res = await c.delete(`/api/v1/org/stores/${storeId}`);
        if (!res.ok && res.status !== 404) {
          throw new Error(`HTTP ${res.status}: ${res.rawText}`);
        }
      },
    });
  }

  async cleanupAll(): Promise<void> {
    const toRun = this.entries.splice(0, this.entries.length).reverse();
    for (const entry of toRun) {
      try {
        await entry.run();
      } catch (err) {
        console.warn(`[ResourceTracker] Cleanup warning for ${entry.label}:`, (err as Error).message);
      }
    }
  }
}

export interface TempHousingOverrides {
  storeId?: string;
  communityId?: string;
  businessType?: 'WHOLE' | 'JOINT' | 'CENTRALIZED';
  houseCode?: string;
  doorNumber?: string;
  huxing?: string;
  ownerFloorPrice?: string | null;
  roomCount?: number;
  defaultPricingAmount?: string;
  [key: string]: unknown;
}

export async function createTempHousingAndRoom(
  client: ApiClient,
  tracker: ResourceTracker,
  overrides: TempHousingOverrides = {},
): Promise<{
  housing: Record<string, any>;
  rooms: Array<Record<string, any>>;
  primaryRoom: Record<string, any>;
}> {
  const payload: Record<string, unknown> = {
    storeId: overrides.storeId ?? DEMO_IDS.storePudong,
    communityId: overrides.communityId ?? DEMO_IDS.communityAlpha1,
    businessType: overrides.businessType ?? 'WHOLE',
    houseCode: overrides.houseCode ?? uniqueTag('E2E-FY'),
    doorNumber: overrides.doorNumber ?? uniqueTag('E2E-DR'),
    huxing: overrides.huxing ?? '2室1厅1卫',
    ownerFloorPrice: overrides.ownerFloorPrice === undefined ? '2200.00' : overrides.ownerFloorPrice,
    roomCount: overrides.roomCount ?? 1,
    defaultPricingAmount: overrides.defaultPricingAmount ?? '2800.00',
    ...overrides,
  };

  const createRes = await client.post<Record<string, any>>('/api/v1/housings', payload);
  const created = assertApiSuccess(createRes, [200, 201]);
  tracker.trackHousing(created.id, client);

  const detailRes = await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`);
  const detail = assertApiSuccess(detailRes, 200);
  const rooms = Array.isArray(detail.rooms) ? detail.rooms : [];
  if (rooms.length === 0) {
    throw new Error(`createTempHousingAndRoom: housing ${created.id} returned 0 rooms`);
  }

  return {
    housing: detail,
    rooms,
    primaryRoom: rooms[0]!,
  };
}

/**
 * Creates a temporary restricted PositionRole (viewTenantsHelperName: false, assistantName protected)
 * and a temporary member bound to that position, tracked in LIFO order (member deleted before position),
 * and logs in as that member.
 */
export async function createRestrictedHelperMaskedMember(
  adminClient: ApiClient,
  tracker: ResourceTracker,
  storeId: string = DEMO_IDS.storePudong,
): Promise<{
  position: Record<string, any>;
  member: Record<string, any>;
  session: AuthSession;
  client: ApiClient;
  phone: string;
}> {
  const coreSlice = {
    landlordFields: { purchasePrice: false },
    tenantFields: { assistantName: false, tenantPhone: false },
    creatorSelfBypass: false,
    salesmanSelfBypass: false,
    butlerSelfBypass: false,
  };

  const posRes = await adminClient.post<Record<string, any>>('/api/v1/rbac/positions', {
    roleCode: uniqueTag('HMASK').slice(0, 32).toUpperCase(),
    roleName: uniqueTag('协办脱敏测试岗'),
    description: 'E2E 临时测试岗位：禁用 viewTenantsHelperName 查看权限',
    dataRange: 'STORE',
    viewHousingDataMode: 1,
    authCodes: [
      'home_page_manage',
      'lease',
      'lease:housing:view',
      'whole_look__housing_info',
      'whole_look_tenant_info',
      'contract:treaty:view',
    ],
    fieldMaskingConfig: {
      viewTenantsHelperName: false,
      viewTenantsPhone: false,
      viewHouseJoePrice: false,
    },
    corePermissions: {
      WHOLE: coreSlice,
      JOINT: coreSlice,
      CENTRALIZED: coreSlice,
    },
    visibleRangePolicy: {
      viewRefineDataMode: 1,
      primaryScopeMode: 'ALL',
      canSeeCityIds: [],
      canSeeStoreIds: [storeId],
      canSeeStoreGroupIds: [],
      canSeeOtherDepositStatus: false,
      canSeeOtherTreatCheckOut: false,
      canSeeOtherTreatBarter: false,
      canSeeOtherTreatSublease: false,
      canSeeRoomIsFreeze: false,
      otherStoreCityIds: [],
      otherStoreIds: [],
      otherStoreGroupIds: [],
      otherStoreNotRented: false,
      otherStoreOneselfDepositStatus: false,
      otherStoreOneselfAlreadyRented: false,
      otherStoreOneselfAlreadyRecv: false,
      otherStoreOtherTreatCheckOut: false,
      otherStoreOtherTreatBarter: false,
      otherStoreOtherTreatSublease: false,
      otherStoreRoomIsFreeze: false,
    },
  });
  const position = assertApiSuccess(posRes, [200, 201]);
  tracker.trackPosition(position.id, adminClient);

  const phone = `136${String(Math.floor(10000000 + Math.random() * 89999999))}`;
  const empRes = await adminClient.post<Record<string, any>>('/api/v1/rbac/employees', {
    realName: uniqueTag('脱敏测试员'),
    phone,
    positionId: position.id,
    storeId,
    groupId: null,
    password: SEED_PASSWORD,
    appLoginEnabled: true,
    autoLockDays: 0,
  });
  const member = assertApiSuccess(empRes, [200, 201]);
  tracker.trackMember(member.id, adminClient);

  const session = await loginAs(phone, DEMO_IDS.companyAlpha, SEED_PASSWORD);
  return {
    position,
    member,
    session,
    client: new ApiClient({ token: session.accessToken }),
    phone,
  };
}

/**
 * Configures an explicit STORE-scoped RENTAL_DEFAULT houseCodePrefix rule for target stores
 * used in F5 store-transfer success tests (and tracks restoration on cleanup), leaving F5-B1's
 * unconfigured store cleanly without a STORE prefix rule.
 */
export async function configureStoreHouseCodePrefix(
  client: ApiClient,
  tracker: ResourceTracker,
  storeId: string,
  businessTypes: Array<'WHOLE' | 'JOINT' | 'CENTRALIZED'> = ['WHOLE'],
  prefix = 'E2E-',
): Promise<void> {
  const prefList = assertApiSuccess(
    await client.get<Array<Record<string, any>>>('/api/v1/rules/effective', {
      query: { ruleDomain: 'RENTAL_DEFAULT', storeId },
    }),
    200,
  );
  const existingPref = prefList.find((r) => r.ruleKey === 'qft_lease_preferences');
  const origPrefPayload =
    existingPref?.sourceScope === 'STORE'
      ? ((existingPref.effectiveValue ?? {}) as Record<string, unknown>)
      : {};
  tracker.trackRuleSnapshot(
    {
      scopeType: 'STORE',
      scopeId: storeId,
      ruleDomain: 'RENTAL_DEFAULT',
      businessType: null,
      ruleKey: 'qft_lease_preferences',
      rulePayload: origPrefPayload,
    },
    client,
  );
  assertApiSuccess(
    await client.put(`/api/v1/rules/STORE/${storeId}`, {
      ruleDomain: 'RENTAL_DEFAULT',
      businessType: null,
      ruleKey: 'qft_lease_preferences',
      rulePayload: { ...origPrefPayload, houseCodePrefix: prefix },
    }),
    200,
  );

  for (const bt of businessTypes) {
    const ruleKey = `rental_defaults:${bt}`;
    const btRules = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/rules/effective', {
        query: { ruleDomain: 'RENTAL_DEFAULT', businessType: bt, storeId },
      }),
      200,
    );
    const existingBt = btRules.find((r) => r.ruleKey === ruleKey);
    const origBtPayload =
      existingBt?.sourceScope === 'STORE'
        ? ((existingBt.effectiveValue ?? {}) as Record<string, unknown>)
        : {};
    tracker.trackRuleSnapshot(
      {
        scopeType: 'STORE',
        scopeId: storeId,
        ruleDomain: 'RENTAL_DEFAULT',
        businessType: bt,
        ruleKey,
        rulePayload: origBtPayload,
      },
      client,
    );
    assertApiSuccess(
      await client.put(`/api/v1/rules/STORE/${storeId}`, {
        ruleDomain: 'RENTAL_DEFAULT',
        businessType: bt,
        ruleKey,
        rulePayload: { ...origBtPayload, houseCodePrefix: prefix },
      }),
      200,
    );
  }
}
