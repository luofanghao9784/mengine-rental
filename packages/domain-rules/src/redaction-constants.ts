/**
 * 金额不可见时的唯一占位（client / server 共用，不依赖 Node API）。
 * field-redaction 从本文件 re-export，前端请从此路径导入以免拉起 crypto。
 */
export const REDACTED_MONEY = '***';