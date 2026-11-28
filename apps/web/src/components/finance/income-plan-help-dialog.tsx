'use client';

export function IncomePlanHelpDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/40 p-4">
      <div className="mw-qft-modal w-full max-w-lg bg-white p-5 shadow-xl">
        <h2 className="mb-3 text-[15px] font-semibold text-[#191b2e]">功能说明</h2>
        <p className="text-[13px] leading-relaxed text-[#526077]">
          其他应收/应支是指除了房租水电费之外还要单独定时收取或支付的费用，如每年一次的宽带费、每月一次的物业费等。通常情况下能收到的款项信息到的时候才去支付，这样是很被动，使用此功能，可以让财务人员随时知晓每月需要准时缴纳的费用，也可以像账单统计每月要收支的费用，便于公司对每月的支出得出正确的资金规划。
        </p>
        <div className="mt-5 flex justify-end">
          <button type="button" className="mw-btn-secondary h-8 px-4 text-[12px]" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}