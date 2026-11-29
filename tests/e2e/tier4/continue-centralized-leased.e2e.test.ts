import { describe, expect, it } from 'vitest';
import { createMigratorPrismaClient, runInTenantTx } from '../../../packages/database/src/client.js';
import { assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { CdpBrowser } from '../lib/cdp-browser.js';
import { DEMO_IDS, WEB_BASE_URL } from '../lib/env.js';
import { uniqueTag } from '../lib/fixtures.js';

const ACTIVE_FORM_DIALOG = 'dialog[open]';
const STRICT_CLICK = { strict: true as const };

async function strictClick(browser: CdpBrowser, selector: string): Promise<void> {
  await browser.click(selector, STRICT_CLICK);
}

async function waitForDialogButtonByText(browser: CdpBrowser, text: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await browser.evaluate((needle: string) => {
      const dlg = document.querySelector('dialog[open]');
      if (!dlg) return false;
      return Array.from(dlg.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes(needle));
    }, text);
    if (found) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  const snapshot = await browser.evaluate(() => {
    const dlg = document.querySelector('dialog[open]');
    const labels = Array.from(dlg?.querySelectorAll('button') ?? [])
      .map((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    return labels.join(' | ');
  });
  throw new Error(`超时未找到按钮「${text}」；当前 dialog 内按钮：${snapshot}`);
}

async function clickDialogButtonByText(browser: CdpBrowser, text: string): Promise<void> {
  const selector = await browser.evaluate((needle: string) => {
    const dlg = document.querySelector('dialog[open]');
    if (!dlg) throw new Error('无打开中的表单 dialog');
    const btn = Array.from(dlg.querySelectorAll('button')).find((b) => (b.textContent ?? '').includes(needle));
    if (!btn) throw new Error(`未找到按钮: ${needle}`);
    btn.setAttribute('data-e2e-target', needle.replace(/\s/g, '_'));
    return `dialog[open] button[data-e2e-target="${needle.replace(/\s/g, '_')}"]`;
  }, text);
  await strictClick(browser, selector);
}

async function selectCommunityByName(browser: CdpBrowser, communityName: string): Promise<void> {
  const comboboxSel = 'dialog[open] button[aria-label="所属小区"]';
  await strictClick(browser, comboboxSel);
  await browser.waitForText(communityName, 8000);
  const optionSel = await browser.evaluate((name) => {
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) =>
      (el.textContent ?? '').trim() === name,
    ) as HTMLElement | undefined;
    if (!option) return null;
    option.setAttribute('data-e2e-community-opt', '1');
    return '[data-e2e-community-opt]';
  }, communityName);
  expect(optionSel).toBeTruthy();
  await strictClick(browser, optionSel!);
}

async function openCentralizedRegisterProject(browser: CdpBrowser): Promise<void> {
  await browser.goto(`${WEB_BASE_URL}/renting/centralized-house`);
  await browser.waitForSelector('.mw-qft-table', 15000);
  await browser.waitForText('登记项目', 15000);
  const opened = await browser.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button.mw-btn-primary')) as HTMLElement[];
    const target = btns.find((b) => (b.textContent ?? '').includes('登记项目'));
    if (!target) return false;
    target.setAttribute('data-e2e-open-cent-reg', '1');
    return true;
  });
  expect(opened).toBe(true);
  await strictClick(browser, 'button[data-e2e-open-cent-reg]');
  await browser.waitForSelector(ACTIVE_FORM_DIALOG, 8000);
}

async function purgeHousingWithContracts(housingId: string): Promise<void> {
  const prisma = createMigratorPrismaClient();
  try {
    await runInTenantTx(prisma, DEMO_IDS.companyAlpha, async (tx) => {
      const contracts = await tx.contractTreaty.findMany({
        where: { housingId, deletedAt: null },
        select: { id: true },
      });
      const contractIds = contracts.map((c) => c.id);
      if (contractIds.length > 0) {
        const bills = await tx.financeBill.findMany({
          where: { contractId: { in: contractIds }, deletedAt: null },
          select: { id: true },
        });
        const billIds = bills.map((b) => b.id);
        if (billIds.length > 0) {
          await tx.financeBillItem.deleteMany({ where: { billId: { in: billIds } } });
          await tx.financeBill.deleteMany({ where: { id: { in: billIds } } });
        }
        await tx.contractRentStage.deleteMany({ where: { contractId: { in: contractIds } } });
        await tx.contractTreaty.deleteMany({ where: { id: { in: contractIds } } });
      }
      const roomIds = (
        await tx.room.findMany({
          where: { housingId },
          select: { id: true },
        })
      ).map((r) => r.id);
      if (roomIds.length > 0) {
        await tx.roomDeliveryAsset.deleteMany({ where: { roomId: { in: roomIds } } });
      }
      await tx.room.deleteMany({ where: { housingId } });
      const quotaTxs = await tx.tenantQuotaTransaction.findMany({
        where: { bizRefType: 'Housing', bizRefId: housingId },
        select: { ledgerId: true, delta: true },
      });
      const restoreByLedger = new Map<string, number>();
      for (const row of quotaTxs) {
        restoreByLedger.set(row.ledgerId, (restoreByLedger.get(row.ledgerId) ?? 0) + Math.abs(row.delta));
      }
      for (const [ledgerId, decCount] of restoreByLedger.entries()) {
        await tx.tenantQuotaLedger.update({
          where: { id: ledgerId },
          data: { usedAmount: { decrement: decCount } },
        });
      }
      await tx.tenantQuotaTransaction.deleteMany({ where: { bizRefType: 'Housing', bizRefId: housingId } });
      await tx.housing.delete({ where: { id: housingId } });
    });
  } finally {
    await prisma.$disconnect();
  }
}

async function waitForBillPreview(browser: CdpBrowser, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hasPreview = await browser.evaluate(() => document.body.innerText.includes('核对房东应付账单明细'));
    if (hasPreview) {
      const overlapVisible = await browser.evaluate(() =>
        Array.from(document.querySelectorAll('button')).some(
          (b) => (b.textContent ?? '').trim() === '继续核对账单',
        ),
      );
      expect(overlapVisible, '继续登记流程不应出现「继续核对账单」重叠确认').toBe(false);
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const snippet = await browser.evaluate(() => document.body.innerText.slice(0, 800));
  throw new Error(`在 ${timeoutMs}ms 内未进入账单预览。页面片段：${snippet}`);
}

async function resolveCentralizedHousingIdByHouseCode(
  client: { get: (path: string) => Promise<{ status: number; json: unknown }> },
  houseCode: string,
): Promise<string> {
  const listRes = assertApiSuccess(
    await client.get<Array<{ id: string; houseCode: string }>>(
      `/api/v1/housings?businessType=CENTRALIZED&pageSize=50&storeId=${DEMO_IDS.storePudong}`,
    ),
    200,
  );
  const housing = listRes.find((h) => h.houseCode === houseCode);
  expect(housing?.id, `应按编号 ${houseCode} 查到集中式项目`).toBeTruthy();
  return housing!.id;
}

async function waitForNoOpenDialog(browser: CdpBrowser, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await browser.evaluate(() => Boolean(document.querySelector('dialog[open]')));
    if (!open) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`登记 dialog 在 ${timeoutMs}ms 内未关闭`);
}

describe('集中式租赁项目继续登记', () => {
  it('登记→保存并结束→继续登记→核对账单并完成', async () => {
    const { client } = await clientFor('adminAlpha');
    const houseCode = uniqueTag('E2E-CONT');
    const joePrice = '2925.00';
    const depositMoney = '3450.00';
    const roomNo = `R${Date.now().toString().slice(-4)}`;
    let housingId: string | null = null;

    const browser = await CdpBrowser.launch();
    try {
      await browser.loginWebUi();

      await openCentralizedRegisterProject(browser);

      await browser.waitForSelector('dialog[open] input[name="landlordTrustType"]', 10000);
      const trustRadioSels = await browser.evaluate(() => {
        const dlg = document.querySelector('dialog[open]');
        const findRadio = (needle: string, attr: string): string | null => {
          const label = Array.from(dlg?.querySelectorAll('label') ?? []).find((l) =>
            (l.textContent ?? '').includes(needle),
          );
          const input = label?.querySelector('input[type="radio"]') as HTMLInputElement | null;
          if (!input) return null;
          input.setAttribute(attr, '1');
          return `dialog[open] input[${attr}]`;
        };
        return {
          self: findRadio('自持物业', 'data-e2e-self-owned-radio'),
          leased: findRadio('租赁他人物业', 'data-e2e-trust-leased-radio'),
        };
      });
      expect(trustRadioSels.self, '应存在「自持物业」选项').toBeTruthy();
      expect(trustRadioSels.leased, '应存在「租赁他人物业」选项').toBeTruthy();
      await strictClick(browser, trustRadioSels.self!);
      const afterSelf = await browser.evaluate(() => {
        const selfInput = document.querySelector(
          'dialog[open] input[data-e2e-self-owned-radio]',
        ) as HTMLInputElement | null;
        return Boolean(selfInput?.checked);
      });
      expect(afterSelf, '应先选中自持物业').toBe(true);
      await strictClick(browser, trustRadioSels.leased!);
      const trustSelection = await browser.evaluate(() => {
        const dlg = document.querySelector('dialog[open]');
        const labels = Array.from(dlg?.querySelectorAll('label') ?? []);
        const leasedInput = labels
          .find((l) => (l.textContent ?? '').includes('租赁他人物业'))
          ?.querySelector('input[type="radio"]') as HTMLInputElement | null;
        const selfInput = labels
          .find((l) => (l.textContent ?? '').includes('自持物业'))
          ?.querySelector('input[type="radio"]') as HTMLInputElement | null;
        return { leased: Boolean(leasedInput?.checked), selfOwned: Boolean(selfInput?.checked) };
      });
      expect(trustSelection.leased, '应选中租赁他人物业').toBe(true);
      expect(trustSelection.selfOwned, '不应选中自持物业').toBe(false);

      await selectCommunityByName(browser, '示例未来公寓');

      const houseCodeSel = await browser.evaluate(() => {
        const dlg = document.querySelector('dialog[open]');
        const container = Array.from(dlg?.querySelectorAll('div') ?? []).find((div) => {
          const label = div.querySelector('label');
          return Boolean(label && (label.textContent ?? '').includes('房源编号'));
        });
        const input = container?.querySelector('input:not([type="hidden"])') as HTMLInputElement | null;
        if (!input) return null;
        input.setAttribute('data-e2e-house-code', '1');
        return 'dialog[open] input[data-e2e-house-code]';
      });
      expect(houseCodeSel).toBeTruthy();
      await browser.fill(houseCodeSel!, houseCode);

      const fillMoney = async (labelText: string, value: string) => {
        const sel = await browser.evaluate((needle) => {
          const dlg = document.querySelector('dialog[open]');
          if (!dlg) return null;

          const findInputNear = (el: Element | null | undefined): HTMLInputElement | null => {
            if (!el) return null;
            const fromParent = el.parentElement?.querySelector(
              'input:not([type="hidden"])',
            ) as HTMLInputElement | null;
            if (fromParent) return fromParent;
            return el.parentElement?.parentElement?.querySelector(
              'input:not([type="hidden"])',
            ) as HTMLInputElement | null;
          };

          const label = Array.from(dlg.querySelectorAll('label')).find((l) =>
            (l.textContent ?? '').includes(needle),
          );
          let input = findInputNear(label);

          if (!input) {
            const span = Array.from(dlg.querySelectorAll('span')).find((s) =>
              (s.textContent ?? '').includes(needle),
            );
            input = findInputNear(span);
          }

          if (!input) return null;
          input.setAttribute('data-e2e-money', needle);
          return `dialog[open] input[data-e2e-money="${needle}"]`;
        }, labelText);
        expect(sel, labelText).toBeTruthy();
        await browser.fill(sel!, value);
      };

      await browser.fill('dialog[open] input[placeholder="请输入真实姓名"]', 'E2E租属房东');
      await browser.fill('dialog[open] input[placeholder="请输入手机号"]', '13800139091');

      await fillMoney('收房价格', joePrice);
      await fillMoney('房东押金', depositMoney);

      const startSel = await browser.evaluate(() => {
        const dlg = document.querySelector('dialog[open]');
        const inputs = Array.from(dlg?.querySelectorAll('input[type="date"]') ?? []) as HTMLInputElement[];
        if (inputs.length < 2) return null;
        inputs[0]!.setAttribute('data-e2e-host-start', '1');
        inputs[1]!.setAttribute('data-e2e-host-end', '1');
        return { start: 'dialog[open] input[data-e2e-host-start]', end: 'dialog[open] input[data-e2e-host-end]' };
      });
      expect(startSel).toBeTruthy();
      await browser.fill(startSel!.start, '2026-04-01');
      await browser.fill(startSel!.end, '2027-03-31');

      await clickDialogButtonByText(browser, '保存并结束');
      await browser.waitForText('已保存集中式项目', 25000);
      await waitForNoOpenDialog(browser, 25000);
      housingId = await resolveCentralizedHousingIdByHouseCode(client, houseCode);
      const draftTerms = assertApiSuccess(
        await client.get<{
          landlordContract?: { paymentMethod?: number } | null;
        }>(`/api/v1/housings/${housingId}/landlord-detail`),
        200,
      );
      const paymentMonths = draftTerms.landlordContract?.paymentMethod;
      expect(paymentMonths).toBeDefined();
      expect(paymentMonths).toBeGreaterThan(0);

      const projectTabSel = await browser.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('button')).find(
          (b) => (b.textContent ?? '').trim() === '项目信息',
        ) as HTMLButtonElement | undefined;
        if (!btn) return null;
        btn.setAttribute('data-e2e-cent-project-tab', '1');
        return 'button[data-e2e-cent-project-tab]';
      });
      expect(projectTabSel, '应存在项目信息子页签').toBeTruthy();
      await strictClick(browser, projectTabSel!);
      await browser.waitForSelector('.mw-qft-table', 15000);
      await browser.waitForText(houseCode, 30000);

      let continueSel: string | null = null;
      const continueDeadline = Date.now() + 30000;
      while (Date.now() < continueDeadline) {
        continueSel = await browser.evaluate((code) => {
          const rows = Array.from(document.querySelectorAll('tr, tbody tr'));
          const host = rows.find((r) => (r.textContent ?? '').includes(code));
          if (!host) return null;
          const btn = Array.from(host.querySelectorAll('button')).find((b) =>
            (b.textContent ?? '').trim() === '继续登记',
          ) as HTMLButtonElement | undefined;
          if (!btn) return null;
          btn.setAttribute('data-e2e-continue-reg', '1');
          return 'button[data-e2e-continue-reg]';
        }, houseCode);
        if (continueSel) break;
        await new Promise((r) => setTimeout(r, 300));
      }
      expect(continueSel, '列表应出现继续登记').toBeTruthy();
      await strictClick(browser, continueSel!);
      await browser.waitForSelector(ACTIVE_FORM_DIALOG, 8000);
      await browser.waitForText('第 2 步：集中式项目房型配置', 15000);

      const addRoomType = 'dialog[open] button[data-testid="cent-add-room-type"]:enabled';
      const roomNumInput = 'dialog[open] input[placeholder*="201"]';
      await browser.waitForSelector(addRoomType, 15000);
      const roomInputCount = await browser.evaluate((sel) => document.querySelectorAll(sel).length, roomNumInput);
      expect(roomInputCount, '保存并结束未配置房型，续登第 2 步应没有门牌输入框').toBe(0);
      await strictClick(browser, addRoomType);
      await browser.waitForSelector(roomNumInput, 15000);
      const roomNumReady = await browser.evaluate(
        (sel) => !!document.querySelector(sel),
        roomNumInput,
      );
      expect(roomNumReady, '房型配置步应出现门牌输入框').toBe(true);
      await browser.fill(roomNumInput, roomNo);
      const roomNumValue = await browser.evaluate(
        (sel) => document.querySelector<HTMLInputElement>(sel)?.value,
        roomNumInput,
      );
      expect(roomNumValue, '房型配置步门牌应已填写').toBe(roomNo);

      await clickDialogButtonByText(browser, '下一步：分配房间');
      await browser.waitForText('第 3 步：集中式项目房间分配预览', 15000);
      await waitForDialogButtonByText(browser, '核对账单后保存', 20000);

      await clickDialogButtonByText(browser, '核对账单后保存');
      await waitForBillPreview(browser, 90_000);

      const previewAmounts = await browser.evaluate(() => {
        const text = document.body.innerText;
        const deposit = text.match(/押金：¥([\d.*]+)/)?.[1] ?? null;
        const rentTotal = text.match(/租金总额：¥([\d.*]+)/)?.[1] ?? null;
        const payableTotal = text.match(/应付合计：¥([\d.*]+)/)?.[1] ?? null;
        const rows = Array.from(document.querySelectorAll('dialog[open] table tbody tr'));
        const allRows = rows.map((tr) => {
          const cells = tr.querySelectorAll('td');
          const term = (cells[0]?.textContent ?? '').trim();
          const amountText = cells[cells.length - 1]?.textContent ?? '';
          const stageAmount = amountText.replace(/[^\d.]/g, '').trim();
          return { term, stageAmount };
        });
        const depositRow = allRows.find((row) => row.term.includes('缴纳押金')) ?? null;
        const stages = allRows
          .filter((row) => /^第\s*\d+\s*期/.test(row.term))
          .map((row, index) => ({ payCount: index + 1, stageAmount: row.stageAmount }));
        return { deposit, rentTotal, payableTotal, depositRow, stages, allRows };
      });
      expect(previewAmounts.deposit).toBe(depositMoney);
      expect(previewAmounts.depositRow?.stageAmount).toBe(depositMoney);
      expect(previewAmounts.rentTotal).toBeTruthy();
      expect(previewAmounts.payableTotal).toBeTruthy();
      expect(previewAmounts.stages.length).toBeGreaterThan(0);
      const previewRowSum = previewAmounts.allRows.reduce((sum, s) => sum + Number(s.stageAmount), 0);
      expect(Number(previewAmounts.payableTotal)).toBeCloseTo(previewRowSum, 2);
      const periodRentGross = (Number(joePrice) * paymentMonths!).toFixed(2);
      for (const st of previewAmounts.stages) {
        expect(st.stageAmount).toBe(periodRentGross);
      }

      await clickDialogButtonByText(browser, '确认登记并生成账单');
      await browser.waitForText('已成功登记集中式项目', 45000);
      await waitForNoOpenDialog(browser, 30000);

      expect(housingId).toBeTruthy();

      const detail = assertApiSuccess(
        await client.get<{
          landlordContract: {
            id: string;
            depositMoney?: string;
            rentPrice?: string;
            rentStages: Array<{ payCount: number; stageAmount: string }>;
            bills: Array<{ billTerm: string; receivableAmount: string }>;
          } | null;
          roomCount?: number;
        }>(`/api/v1/housings/${housingId}/landlord-detail`),
        200,
      );
      expect(detail.landlordContract?.id).toBeTruthy();
      expect(detail.landlordContract?.depositMoney).toBe(depositMoney);
      expect(detail.landlordContract?.rentPrice).toBe(joePrice);

      const stages = detail.landlordContract?.rentStages ?? [];
      const bills = detail.landlordContract?.bills ?? [];
      expect(stages.length).toBeGreaterThan(0);
      expect(bills.length).toBe(stages.length + 1);
      expect(stages.length).toBe(previewAmounts.stages.length);
      const previewApi = assertApiSuccess(
        await client.post<{
          stages: Array<{ payCount: number; stageAmount: string; netPayableOrReceivable: string }>;
          depositBill?: {
            name: string;
            startDate: string;
            endDate: string;
            dueDate: string;
            amount: string;
          } | null;
        }>('/api/v1/housings/expend-bill-preview', {
          trustType: 'LEASED_FROM_LANDLORD',
          hostingStartTime: '2026-04-01',
          hostingEndTime: '2027-03-31',
          joePrice,
          depositMoney,
          paymentMethod: paymentMonths,
        }),
        200,
      );
      expect(previewApi.depositBill).toEqual({
        name: '缴纳押金',
        startDate: '2026-04-01',
        endDate: '2027-03-31',
        dueDate: '2026-04-01',
        amount: depositMoney,
      });
      const billedTotal = bills.reduce((sum, b) => sum + Number(b.receivableAmount), 0);
      expect(billedTotal).toBeCloseTo(Number(previewAmounts.payableTotal), 2);
      const persistedDeposits = bills.filter((b) => b.billTerm === '押金');
      expect(persistedDeposits).toHaveLength(1);
      expect(persistedDeposits[0]!.receivableAmount).toBe(depositMoney);
      for (const st of stages) {
        const previewStage = previewAmounts.stages.find((s) => s.payCount === st.payCount);
        expect(previewStage?.payCount).toBe(st.payCount);
        expect(previewStage!.stageAmount).toBe(periodRentGross);
        expect(st.stageAmount).toBe(periodRentGross);
        const apiStage = previewApi.stages.find((s) => s.payCount === st.payCount);
        expect(apiStage?.payCount).toBe(st.payCount);
        expect(apiStage!.stageAmount).toBe(periodRentGross);
        const bill = bills.find((b) => b.billTerm === `第${st.payCount}期`);
        expect(bill?.billTerm).toBe(`第${st.payCount}期`);
        expect(bill!.receivableAmount).toBe(apiStage!.netPayableOrReceivable);
      }
    } finally {
      await browser.close();
      if (housingId) {
        await purgeHousingWithContracts(housingId);
      }
    }
  }, 180_000);
});
