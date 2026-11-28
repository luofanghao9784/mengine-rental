import { findForbiddenReserveCustomerStorageFields } from './reserve-customer-display';
import type { CreateReserveCustomerRequest, UpdateReserveCustomerRequest } from './schemas-reserve-customer';

/** 与 crm.service 一致的录入字段占位校验（service 层单测入口，N21）。 */
export function reserveCustomerCreateHasForbiddenStorage(input: CreateReserveCustomerRequest): boolean {
  const qft = 'rentScope' in input ? input : null;
  const legacy = 'rentScope' in input ? null : input;
  return (
    findForbiddenReserveCustomerStorageFields([
      { path: 'purposeCode', value: input.purposeCode },
      { path: 'sourceChannelCode', value: input.sourceChannelCode },
      { path: 'seekRentAddress', value: input.seekRentAddress },
      { path: 'layoutRooms', value: qft?.layoutRooms },
      { path: 'demandTypeCode', value: legacy?.demandTypeCode },
      { path: 'dataSource', value: qft?.dataSource },
    ]).length > 0
  );
}

/** 与 crm.service 一致的编辑字段占位校验（service 层单测入口，N21）。 */
export function reserveCustomerUpdateHasForbiddenStorage(input: UpdateReserveCustomerRequest): boolean {
  return (
    findForbiddenReserveCustomerStorageFields([
      { path: 'purposeCode', value: input.purposeCode },
      { path: 'sourceChannelCode', value: input.sourceChannelCode },
      { path: 'layoutRooms', value: input.layoutRooms ?? undefined },
      { path: 'dataSource', value: input.dataSource },
      { path: 'seekRentAddress', value: input.seekRentAddress },
    ]).length > 0
  );
}

/** 与 crm.service 一致：非集中行不得改为集中（N21 / MF11）。 */
export function reserveCustomerUpdateForbidsCentralizedTransition(
  input: UpdateReserveCustomerRequest,
  existingBusinessType: string | null,
): boolean {
  const wantsCentralized =
    input.businessType === 'CENTRALIZED' || input.rentScope === 'CENTRALIZED';
  return wantsCentralized && existingBusinessType !== 'CENTRALIZED';
}
