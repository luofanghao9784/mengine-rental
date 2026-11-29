'use client';

import React from 'react';
import { legacyPendingConfirmNotice, type LegacyPendingFlow } from '@/lib/legacy-pending-confirm';

/**
 * 已采集表单缺失时的确认按钮：只提示待采集，不是 submit，也不发起任何办理请求。
 */
export function PendingCollectionConfirmButton({
  flow,
  onBlocked,
  className,
  children,
}: {
  flow: LegacyPendingFlow;
  onBlocked: (notice: string) => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={`pending-collection-confirm-${flow}`}
      onClick={() => onBlocked(legacyPendingConfirmNotice(flow))}
      className={className}
    >
      {children}
    </button>
  );
}