import { ArgumentMetadata, HttpStatus, PipeTransform } from '@nestjs/common';
import { contactNameUpdateError, ERROR_CODES, isContactDisplayPlaceholder, phoneWriteError } from '@mengine/contracts';
import type { ZodSchema } from 'zod';
import { DomainHttpException } from './http-envelope';

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertOptionalUuid(value: unknown, fieldName: string): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 必须是有效的 UUID`,
    );
  }
  return value.trim();
}

export function assertRequiredUuid(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 必须是有效的 UUID`,
    );
  }
  return value.trim();
}

export class ParseOptionalUuidPipe implements PipeTransform<unknown, string | undefined> {
  constructor(private readonly fieldName?: string) {}

  transform(value: unknown, metadata: ArgumentMetadata): string | undefined {
    if (value === undefined) return undefined;
    const name = this.fieldName ?? metadata.data ?? 'id';
    if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `${name} 必须是有效的 UUID`,
      );
    }
    return value.trim();
  }
}

export function containsMaskMarkerDeep(val: unknown): boolean {
  if (typeof val === 'string' && val.includes('*')) return true;
  if (Array.isArray(val)) return val.some((item) => containsMaskMarkerDeep(item));
  if (val && typeof val === 'object') {
    for (const item of Object.values(val as Record<string, unknown>)) {
      if (containsMaskMarkerDeep(item)) return true;
    }
  }
  return false;
}

export function assertNoMaskedValue(value: unknown, fieldName: string, additionalMask?: (value: unknown) => boolean): void {
  if (containsMaskMarkerDeep(value) || additionalMask?.(value)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 包含脱敏掩码字符（*），无法提交脱敏占位符`,
    );
  }
  assertNoContactDisplayPlaceholder(value, fieldName);
}

export function assertNoContactDisplayPlaceholder(value: unknown, fieldName: string): void {
  if (isContactDisplayPlaceholder(value)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `${fieldName}为展示或脱敏占位，不能写回`,
    );
  }
}

export function assertWritablePhone(value: string | undefined, storageValue?: string): void {
  if (value === undefined) return;
  const message = phoneWriteError(value, storageValue);
  if (message) throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, message);
}

export function assertWritableContactName(value: string | null | undefined, fieldName: string): void {
  if (value == null) return;
  const message = contactNameUpdateError(value, fieldName);
  if (message) throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, message);
}

export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodSchema<T>) {}

  transform(value: unknown): T {
    const parsed = this.schema.safeParse(value);
    if (!parsed.success) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    return parsed.data;
  }
}
