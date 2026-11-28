'use client';

import { useEffect, useState } from 'react';

/**
 * 延迟跟随一个值：输入停下 `delay` 毫秒后才更新返回值。
 * 列表用它做请求防抖——快速连续输入关键词时只发最后一次请求，
 * 但输入框本身仍然是即时反馈（受控于原始 state，不受防抖影响）。
 */
export function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
