'use client';

import React from 'react';

/** main 上没有批量通过。按钮保留原文，标待接入，不提交任何审批。 */
export function BatchApproveButton() {
  return (
    <button
      type="button"
      disabled
      aria-disabled="true"
      className="mw-btn-secondary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
    >
      批量审批（待接入）
    </button>
  );
}
