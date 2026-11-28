import { randomUUID } from 'node:crypto';
import { afterAll, describe, it } from 'vitest';
import { createMigratorPrismaClient, runInTenantTx } from '../../../packages/database/src/client.js';
import { CdpBrowser } from '../lib/cdp-browser.js';
import { DEMO_IDS, WEB_BASE_URL } from '../lib/env.js';

describe('巡房管理创建计划', () => {
  const tag = randomUUID().slice(0, 8);
  const communityName = `测试-勿用 巡房${tag}`;
  const doorNumber = `勿用${tag.slice(0, 4)}`;
  const houseCode = `0勿用${tag}`;
  let communityId = '';
  let housingId = '';
  let roomId = '';

  afterAll(async () => {
    if (!communityId) return;
    const prisma = createMigratorPrismaClient();
    try {
      await runInTenantTx(prisma, DEMO_IDS.companyAlpha, async (tx) => {
        const tasks = roomId ? await tx.patrolTask.findMany({ where: { roomId }, select: { id: true, ruleId: true } }) : [];
        const ruleIds = [...new Set(tasks.map((task) => task.ruleId).filter((id): id is string => Boolean(id)))];
        if (tasks.length > 0) await tx.patrolTask.deleteMany({ where: { id: { in: tasks.map((task) => task.id) } } });
        if (ruleIds.length > 0) await tx.patrolRule.deleteMany({ where: { id: { in: ruleIds } } });
        if (roomId) await tx.room.deleteMany({ where: { id: roomId } });
        if (housingId) await tx.housing.deleteMany({ where: { id: housingId } });
        await tx.propertyCommunity.deleteMany({ where: { id: communityId } });
      });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('按房源创建计划后任务出现在巡房任务，发现隐患完成一条后药丸计数变化', async () => {
    const prisma = createMigratorPrismaClient();
    try {
      const created = await runInTenantTx(prisma, DEMO_IDS.companyAlpha, async (tx) => {
        const community = await tx.propertyCommunity.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            cityId: DEMO_IDS.cityShanghai,
            communityName,
            address: '测试-勿用 地址',
          },
        });
        const housing = await tx.housing.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            storeId: DEMO_IDS.storePudong,
            communityId: community.id,
            businessType: 'CENTRALIZED',
            houseCode,
            doorNumber,
          },
        });
        const room = await tx.room.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            housingId: housing.id,
            storeId: DEMO_IDS.storePudong,
            businessType: 'CENTRALIZED',
            houseCode,
            roomNumber: 'E1',
            floorNumber: 2,
            pricingAmount: '1000.00',
            isFrozen: false,
          },
        });
        return { communityId: community.id, housingId: housing.id, roomId: room.id };
      });
      communityId = created.communityId;
      housingId = created.housingId;
      roomId = created.roomId;
    } finally {
      await prisma.$disconnect();
    }

    const browser = await CdpBrowser.launch();
    try {
      await browser.loginWebUi('admin@demo.local');
      await browser.goto(`${WEB_BASE_URL}/patrol`);
      await browser.waitForText('巡房任务');
      await browser.waitForSelector('[data-testid="patrol-task-panel"][data-ready="true"]');
      const beforePending = await readCount(browser, 'patrol-pill-pending');
      const beforeDone = await readCount(browser, 'patrol-pill-done');
      await browser.click('[data-testid="patrol-create-plan"]');
      await browser.waitForSelector('[data-testid="patrol-create-plan-dialog"]');
      await browser.fill('[data-testid="patrol-create-plan-dialog"] input[aria-label="门牌号"]', doorNumber);
      await browser.waitForSelector(`[data-testid="patrol-room-option"][data-room-id="${roomId}"]`);
      await browser.click(`[data-testid="patrol-room-option"][data-room-id="${roomId}"]`);
      await browser.fill('[data-testid="patrol-date-start"]', '2026-12-01');
      await browser.fill('[data-testid="patrol-date-end"]', '2026-12-01');
      await browser.evaluate(`(() => {
        const select = document.querySelector('[data-testid="patrol-inspector"]');
        if (!(select instanceof HTMLSelectElement)) throw new Error('没有巡房人下拉');
        const option = Array.from(select.options).find((item) => item.value);
        if (!option) throw new Error('没有可选巡房人');
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        setter?.call(select, option.value);
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return option.value;
      })()`);
      await browser.click('[data-testid="patrol-plan-confirm"]');
      await browser.waitForText('已创建巡房计划，生成 1 条任务', 20000);
      await browser.fill('input[aria-label="搜索"]', communityName);
      await browser.waitForText(communityName, 20000);
      await waitForCount(browser, 'patrol-pill-pending', beforePending + 1);
      await browser.evaluate(`(() => {
        const row = Array.from(document.querySelectorAll('tr')).find((tr) => (tr.textContent || '').includes(${JSON.stringify(communityName)}));
        const button = row?.querySelector('[data-testid="patrol-complete"]');
        if (!(button instanceof HTMLButtonElement)) throw new Error('没有完成按钮');
        button.click();
        return true;
      })()`);
      await browser.waitForSelector('[data-testid="patrol-complete-confirm"]');
      await browser.evaluate(`(() => {
        const select = document.querySelector('[aria-label="巡检结果"]');
        if (!(select instanceof HTMLSelectElement)) throw new Error('没有巡检结果下拉');
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        setter?.call(select, 'ISSUE_FOUND');
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return select.value;
      })()`);
      await browser.fill('textarea[aria-label="隐患汇总"]', '测试-勿用 门锁松动');
      await browser.click('[data-testid="patrol-complete-confirm"]');
      await waitForCount(browser, 'patrol-pill-pending', beforePending);
      await waitForCount(browser, 'patrol-pill-done', beforeDone + 1);
      const resultText = await browser.evaluate(`(() => {
        const row = Array.from(document.querySelectorAll('tr')).find((tr) => (tr.textContent || '').includes(${JSON.stringify(communityName)}));
        return row?.textContent || '';
      })()`);
      if (!resultText.includes('异常')) throw new Error('巡检结果列没有显示异常：' + resultText);
    } finally {
      await browser.close();
    }
  }, 120000);
});

async function readCount(browser: CdpBrowser, testId: string): Promise<number> {
  const raw = await browser.evaluate((id: string) => document.querySelector(`[data-testid="${id}"]`)?.getAttribute('data-count') ?? '', testId);
  return Number(raw);
}

async function waitForCount(browser: CdpBrowser, testId: string, expected: number): Promise<void> {
  const deadline = Date.now() + 20000;
  let last = '';
  while (Date.now() < deadline) {
    last = await browser.evaluate((id: string) => document.querySelector(`[data-testid="${id}"]`)?.getAttribute('data-count') ?? '', testId);
    if (Number(last) === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`药丸 ${testId} 仍是 ${last}，期望 ${expected}`);
}
