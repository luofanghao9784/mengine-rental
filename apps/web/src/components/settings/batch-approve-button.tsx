'use client';

import React from 'react';

/** F4 批量审核隐藏层原文。未采到后续写库入口，本任务只读展示、不提交。 */
export const BATCH_APPROVE_CONFIRM_TEXT =
  '确定将当前页选中的所有未审核批量修改为已通过？ 此处批量审核，只能审核当前页，其他页的审核 要在对应页去点击批量审核。';

export function BatchApproveButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="mw-btn-primary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
    >
      批量审核
    </button>
  );
}
