import {
  contactNameUpdateError,
  hasUnsupportedContactUpdateCharacters,
  isContactDisplayPlaceholder,
  phoneWriteError,
  UNSUPPORTED_PHONE_UPDATE_MESSAGE,
} from './masked-placeholder';
import {
  findForbiddenReserveCustomerStorageFields,
  normalizeReserveCustomerStorageCompareValue,
} from './reserve-customer-display';
import type { CreateReserveCustomerRequest, UpdateReserveCustomerRequest } from './schemas-reserve-customer';

const INTERNATIONAL_LANDLINE = /^\+\d{1,3} \d{1,4}-\d+$/;
const UNSUPPORTED_RESERVE_CUSTOMER_PHONE_CHARACTER = /[\p{Cc}\p{White_Space}]/u;

/** 与 schema 必填校验同一口径：去零宽字符并 trim 后为空即视为纯空白。 */
function isBlankReserveCustomerRequiredValue(value: string | null | undefined): boolean {
  return typeof value === 'string' && normalizeReserveCustomerStorageCompareValue(value) === '';
}

export function reserveCustomerSurnameCreateError(value: string): string | undefined {
  if (isBlankReserveCustomerRequiredValue(value)) return '客户姓名不能只包含空白字符';
  if (isContactDisplayPlaceholder(value)) return '客户姓名为脱敏占位，不能写回';
}

export function reserveCustomerSurnameUpdateError(value: string): string | undefined {
  return contactNameUpdateError(value, '客户姓名');
}

/**
 * 旧国际座机格式允许国家码后有一个普通空格。原串含首尾空格或会被去掉的格式字符时，
 * 服务层还需检查历史原号及防撞单，不能直接当作新号写入。
 */
export function reserveCustomerPhoneUpdateError(
  value: string,
  storageValue = normalizeReserveCustomerStorageCompareValue(value),
): string | undefined {
  const message = phoneWriteError(value);
  if (message) return message;
  const storageValueToCheck = INTERNATIONAL_LANDLINE.test(storageValue) ? storageValue.replace(' ', '') : storageValue;
  if (
    UNSUPPORTED_RESERVE_CUSTOMER_PHONE_CHARACTER.test(value.replaceAll(' ', '')) ||
    hasUnsupportedContactUpdateCharacters(storageValueToCheck)
  ) {
    return UNSUPPORTED_PHONE_UPDATE_MESSAGE;
  }
}

/** 与 crm.service 一致的录入字段占位校验（service 层单测入口，N21）。 */
export function reserveCustomerCreateHasForbiddenStorage(input: CreateReserveCustomerRequest): boolean {
  const qft = 'rentScope' in input || ('demandKind' in input && input.demandKind === 'BUY') ? input : null;
  const legacy = qft ? null : input;
  const qftBuy = qft && 'buyHouseType' in qft ? qft : null;
  /** 求购其他必填字段不得只有空白字符（schema 已拦截，服务层单元测试入口保持一致）。 */
  const blankBuyRequired =
    qftBuy != null &&
    [qftBuy.seekRentAddress, qftBuy.sourceChannelCode, qftBuy.buyHouseType].some(
      isBlankReserveCustomerRequiredValue,
    );
  return (
    reserveCustomerSurnameCreateError(input.clientSurname) !== undefined ||
    phoneWriteError(input.phone) !== undefined ||
    blankBuyRequired ||
    findForbiddenReserveCustomerStorageFields([
      { path: 'purposeCode', value: input.purposeCode },
      { path: 'sourceChannelCode', value: input.sourceChannelCode },
      { path: 'seekRentAddress', value: input.seekRentAddress },
      { path: 'layoutRooms', value: qft?.layoutRooms },
      { path: 'buyHouseType', value: qft && 'buyHouseType' in qft ? qft.buyHouseType : undefined },
      { path: 'paymentMethod', value: qft && 'paymentMethod' in qft ? qft.paymentMethod : undefined },
      { path: 'decorationDemand', value: qft?.decorationDemand },
      { path: 'demandTypeCode', value: legacy && 'demandTypeCode' in legacy ? legacy.demandTypeCode : undefined },
      { path: 'dataSource', value: qft && 'dataSource' in qft ? qft.dataSource : undefined },
    ]).length > 0
  );
}

/** 与 crm.service 一致的编辑字段占位校验（service 层单测入口，N21）。 */
export function reserveCustomerUpdateHasForbiddenStorage(input: UpdateReserveCustomerRequest): boolean {
  return (
    (input.phone !== undefined && reserveCustomerPhoneUpdateError(input.phone) !== undefined) ||
    (input.clientSurname !== undefined && reserveCustomerSurnameUpdateError(input.clientSurname) !== undefined) ||
    findForbiddenReserveCustomerStorageFields([
      { path: 'purposeCode', value: input.purposeCode },
      { path: 'sourceChannelCode', value: input.sourceChannelCode },
      { path: 'layoutRooms', value: input.layoutRooms ?? undefined },
      { path: 'buyHouseType', value: input.buyHouseType ?? undefined },
      { path: 'paymentMethod', value: input.paymentMethod ?? undefined },
      { path: 'decorationDemand', value: input.decorationDemand ?? undefined },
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
