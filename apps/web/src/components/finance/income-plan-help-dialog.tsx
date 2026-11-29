'use client';

import React from 'react';

const HELP_PARAGRAPHS = [
  '公寓运营中，除了常规的收支房租押金外，还有其他一些费用是需要按时收入或支付的，比如说“宽带费”“物业费”“暖气费”“装修款”等，这些费用都要财务人员按年或按月准时去交，一旦忘记，就有可能产生一定的损失和麻烦。我们把这个称之为“其他应收应支计划”。',
  '在本板块添加了你需要计划支出的费用后，会有以下好处：',
];

const HELP_BENEFITS = [
  '1. 系统会像应收应支账单一样自动生成统计报表，便于财务人员随时知道每个月要付哪些钱，付给谁。',
  '2. 领导能一眼就看到每个月要支出多少钱，收入多少钱，便于做好资金规划。',
  '3. 领导还能对员工做好的计划进行审核，未通过的计划不会出现在统计报表中。',
  '4. 直接统计报表中点击生成流水，做账便捷，而且不会有多付、漏付风险。',
];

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
      <div className="mw-qft-modal max-h-[85vh] w-full max-w-lg overflow-y-auto bg-white p-5 shadow-xl">
        <h2 className="mb-3 text-[15px] font-semibold text-[#191b2e]">功能说明</h2>
        {HELP_PARAGRAPHS.map((paragraph) => (
          <p key={paragraph} className="mt-2 text-[13px] leading-relaxed text-[#526077] first:mt-0">
            {paragraph}
          </p>
        ))}
        <div className="mt-2 space-y-1.5 text-[13px] leading-relaxed text-[#526077]">
          {HELP_BENEFITS.map((benefit) => (
            <p key={benefit}>{benefit}</p>
          ))}
        </div>
        <div className="mt-5 flex justify-end">
          <button type="button" className="mw-btn-secondary h-8 px-4 text-[12px]" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
