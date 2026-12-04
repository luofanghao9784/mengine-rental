import { randomInt } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect } from 'vitest';
import { ApiClient, type ApiResponse } from '../e2e/lib/api-client.js';
import { loginRole } from '../e2e/lib/auth.js';
import { DEMO_IDS } from '../e2e/lib/env.js';
import { generateChineseIdCard, uniqueTag } from '../e2e/lib/fixtures.js';
import { signThroughAfterAudit } from '../e2e/lib/contract-activation.js';

export const NOV_END = '2026-11-30';
export const NOV_MID = '2026-11-15';

export interface Rental {
  label: string;
  houseCode: string;
  housingId: string;
  roomId: string;
  contractId: string;
  contractNo: string;
  rent: Bill;
}

interface Bill {
  id: string;
  billCode: string;
  billTerm: string;
  sourceType: string;
  debtAmount: string;
  version: number;
}

export interface Subject {
  id: string;
  subjectName: string;
  tradeDirection: 'RECEIVABLE' | 'PAYABLE' | null;
  isActive: boolean;
}

export function apiData<T>(step: string, response: ApiResponse<T>): T {
  expect(response.ok && response.error === null, `${step}：期望 HTTP 2xx，实际 HTTP ${response.status}`).toBe(true);
  return response.data;
}

export async function fixtureApi(): Promise<ApiClient> {
  const session = await loginRole('adminAlpha').catch(() => {
    throw new Error('准备夹具：演示超管 API 登录失败');
  });
  const client = new ApiClient({ token: session.accessToken });
  apiData('准备夹具：切到浦东门店模式', await client.put('/api/v1/auth/work-context', {
    mode: 'STORE',
    storeId: DEMO_IDS.storePudong,
  }));
  return client;
}

export function shiftDay(day: string, offset: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export async function settle(client: ApiClient, bill: Bill, amount: string, date: string) {
  apiData(`核销账单 ${bill.id} ${amount}`, await client.post(`/api/v1/finance/bills/${bill.id}/settle`, {
    paymentMethodCode: 'cash',
    tradeAmount: amount,
    transactionAt: `${date}T12:00:00.000Z`,
    evidencePictureUrls: [],
    version: bill.version,
  }, { headers: { 'Idempotency-Key': uniqueTag('post-deploy-settle') } }));
}

const fixturePhone = () => `138${randomInt(10_000_000, 100_000_000)}`;

export async function createVacantHousing(
  client: ApiClient,
  name: string,
  options: { start: string; end: string; roomNumberSuffix?: string },
) {
  const stateFile = process.env.POST_DEPLOY_STATE;
  if (!stateFile) throw new Error('请通过 scripts/post-deploy/run-ui-check.sh 创建可清理夹具');
  const state = JSON.parse(readFileSync(stateFile, 'utf8')) as { prefix: string; housingIds: string[] };
  const label = `${state.prefix}${name}`;
  const storeId = DEMO_IDS.storePudong;
  const { id: housingId } = apiData(`${name} 登记房源`, await client.post<{ id: string }>('/api/v1/housings/register', {
    storeId,
    communityId: DEMO_IDS.communityAlpha1,
    businessType: 'WHOLE',
    trustType: 'LEASED_FROM_LANDLORD',
    houseCode: label,
    doorNumber: label,
    ...(options.roomNumberSuffix ? { rooms: [{ roomNumber: label + options.roomNumberSuffix }] } : {}),
    roomCount: 1,
    defaultPricingAmount: '100.00',
    landlordNature: 'PERSONAL',
    landlordName: `${label}房东`,
    landlordPhone: fixturePhone(),
    hostingStartTime: options.start,
    hostingEndTime: shiftDay(options.end, 365),
    joePrice: '100.00',
    depositMoney: '0.00',
    paymentMethod: 1,
  }));
  state.housingIds.push(housingId);
  writeFileSync(stateFile, JSON.stringify(state));
  const { houseCode, rooms } = apiData(`${name} 查找房间`, await client.get<{
    houseCode: string; rooms: { id: string }[];
  }>(`/api/v1/housings/${housingId}`));
  expect(rooms, `${name} 房间数`).toHaveLength(1);
  const roomId = rooms[0].id;
  return { label, housingId, houseCode, roomId };
}

export async function createRental(
  client: ApiClient,
  name: string,
  options: { start: string; end: string; coupon?: boolean },
): Promise<Rental> {
  const { label, housingId, houseCode, roomId } = await createVacantHousing(client, name, options);
  const { id: contractId, contractNo } = apiData(`${name} 登记租客合同`, await client.post<{
    id: string; contractNo: string;
  }>('/api/v1/contracts/register-tenant', {
    housingId,
    roomId,
    businessType: 'WHOLE',
    contractType: 'PAPER_ARCHIVE',
    registrationType: 'NEW_SIGN',
    tenantNature: 'PERSONAL',
    name: `${label}租客`,
    phone: fixturePhone(),
    identityType: 'ID_CARD',
    idCard: generateChineseIdCard(randomInt(18, 65), 'M', new Date(`${shiftDay(options.start, -randomInt(0, 365))}T00:00:00Z`)),
    leaseStarttime: options.start,
    leaseEndtime: options.end,
    limitYear: 0,
    limitMonth: 1,
    limitDay: 0,
    leasePrice: '100.00',
    depositMoney: options.coupon ? '100.00' : '0.00',
    paymentMethod: 1,
    beforePostpone: 'ADVANCE',
    advanceDay: 15,
    generateAllStageBills: false,
  }));
  await signThroughAfterAudit(client, contractId, {
    signMode: 'PAPER_UPLOAD',
    paperFileUrls: ['https://example.invalid/post-deploy-contract.pdf'],
  }).catch(() => {
    throw new Error(`${name} 签约失败：期望合同 ${contractId} 生效`);
  });
  const bills = apiData(`${name} 查找周期账单`, await client.get<Bill[]>('/api/v1/finance/bills', {
    query: { keyword: houseCode, sourceType: 'CONTRACT_CYCLE', tradeDirection: 'RECEIVABLE' },
  }));
  const rent = bills.find((bill) => !bill.billTerm.includes('押金'));
  expect(rent?.debtAmount, `${name} 租金欠额`).toBe('100.00');
  if (!rent) throw new Error(`${name} 缺少租金账单`);
  if (options.coupon) {
    const deposit = bills.find((bill) => bill.billTerm.includes('押金'));
    if (!deposit) throw new Error(`${name} 缺少押金账单`);
    await settle(client, deposit, '100.00', NOV_END);
    const { approvalId } = apiData(`${name} 申请十元券`, await client.post<{ approvalId: string }>(`/api/v1/rooms/${roomId}/coupons`, {
      billId: rent.id, couponName: `${label}十元券`, couponType: 'CASH', amount: '10.00',
    }));
    apiData(`${name} 批准十元券`, await client.post(`/api/v1/approvals/${approvalId}/decision`, {
      version: 1, decision: 'APPROVE',
    }));
    Object.assign(rent, apiData(`${name} 查抵券后租金`, await client.get<Bill>(`/api/v1/finance/bills/${rent.id}`)));
    expect(rent.debtAmount, `${name} 抵券后欠租`).toBe('90.00');
  }
  return { label, houseCode, housingId, roomId, contractId, contractNo, rent };
}

export function feeSubjects(client: ApiClient) {
  return client.get<Subject[]>('/api/v1/finance/fee-subjects').then((response) => apiData('查询启用科目', response));
}

export function addFixtureArrears(client: ApiClient, rental: Rental, date: string, subject: Subject) {
  return client.post('/api/v1/finance/bills/room-arrears', {
    storeId: DEMO_IDS.storePudong,
    housingId: rental.housingId,
    roomId: rental.roomId,
    tradeDate: date,
    items: [{
      feeSubjectId: subject.id, itemTradeDate: date, amount: '31.00',
      costBearingParty: 'TENANT', remark: `${rental.label}追加欠费`,
    }],
  }).then((response) => apiData(`${rental.label} 追加欠费`, response));
}
