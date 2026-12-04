import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, priceWindow } from '../../scripts/post-deploy/cleanup-fixtures.mjs';

const companyId = '11111111-1111-4111-8111-111111111111';
const storeId = '11111111-0002-4000-8000-000000000001';
const prefix = '测试-勿用-0123456789abcdef-';
const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const labels = { [a]: `${prefix}266-A`, [b]: `${prefix}266-B`, [other]: '测试-勿用-其他批次' };
const ledger = {
  id: '测试-勿用-房间台账', companyId, quotaType: 'ROOM_COUNT', usedAmount: 76,
  totalPurchased: 500, reservedAmount: 7, expiresAt: '2027-01-01', version: 10,
};

function entry(bizRefId, delta, overrides = {}) {
  return { companyId, ledgerId: ledger.id, quotaType: 'ROOM_COUNT', bizRefType: 'Housing', bizRefId, delta, ...overrides };
}

function fixture(ids, transactions, usedAmount = ledger.usedAmount) {
  const houses = ids.map((id) => ({ id, storeId, doorNumber: labels[id], houseCode: labels[id] }));
  let snapshot = { ...ledger, usedAmount };
  const empty = { findMany: () => [], count: () => 0, deleteMany: () => ({ count: 0 }) };
  const tx = Object.fromEntries([
    'room', 'contractTreaty', 'financeBill', 'financeFlowRecord', 'checkoutSubleaseRequest',
    'approvalInstance', 'financialAuditLog', 'domainOutboxEvent', 'financeFlowAllocation',
    'contractRentStage', 'financeBillItem', 'auditTodoAlert',
  ].map((name) => [name, empty]));
  tx.housing = {
    findMany: ({ where }) => houses.filter((house) => where.OR.some((filter) =>
      filter.id?.in.includes(house.id) || (filter.doorNumber && house.doorNumber.startsWith(filter.doorNumber.startsWith)) ||
      (filter.houseCode && house.houseCode.startsWith(filter.houseCode.startsWith)))),
    deleteMany: ({ where }) => {
      for (const id of where.id.in) {
        const index = houses.findIndex((house) => house.id === id);
        if (index !== -1) houses.splice(index, 1);
      }
    },
    count: ({ where }) => houses.filter((house) => where.id.in.includes(house.id)).length,
  };
  tx.tenantQuotaLedger = {
    findUnique: ({ where }) => {
      assert.deepEqual(where.companyId_quotaType, { companyId, quotaType: 'ROOM_COUNT' });
      return { ...snapshot };
    },
    update: ({ where, data }) => {
      assert.equal(where.id, ledger.id);
      assert.equal(where.version, snapshot.version);
      snapshot = { ...snapshot, ...data, version: snapshot.version + data.version.increment };
      return { ...snapshot };
    },
  };
  tx.tenantQuotaTransaction = {
    groupBy: ({ by, where, _sum }) => {
      assert.deepEqual(by, ['bizRefId']);
      assert.deepEqual(_sum, { delta: true });
      const sums = new Map();
      for (const row of transactions) {
        if (row.companyId === where.companyId && row.quotaType === where.quotaType &&
          row.bizRefType === where.bizRefType && where.bizRefId.in.includes(row.bizRefId)) {
          sums.set(row.bizRefId, (sums.get(row.bizRefId) ?? 0) + row.delta);
        }
      }
      return Array.from(sums, ([bizRefId, delta]) => ({ bizRefId, _sum: { delta } }));
    },
    create: ({ data }) => transactions.push({ ...data }),
  };
  function net(id) {
    return transactions.filter((row) => row.bizRefId === id && row.companyId === companyId &&
      row.bizRefType === 'Housing' && row.quotaType === 'ROOM_COUNT').reduce((sum, row) => sum + row.delta, 0);
  }
  return { tx, houses, transactions, net, snapshot: () => snapshot };
}

test('成功清理：只释放本轮房源的未还部分，保留其他占用和台账字段', async () => {
  const existing = [
    entry(a, -3), entry(a, 1), entry(b, -1), entry(b, 1), entry(other, -8),
    entry(a, -5, { quotaType: 'SMS_COUNT' }), entry(a, -6, { bizRefType: 'Room' }),
    entry(a, -7, { companyId: '测试-勿用-另一企业' }),
  ];
  const db = fixture([a, b, other], [...existing]);
  const result = await cleanup(db.tx, { prefix, housingIds: [a, b] });
  assert.deepEqual([db.net(a), db.net(b), db.net(other)], [0, 0, -8]);
  assert.deepEqual(db.houses.map(({ id }) => id), [other]);
  assert.deepEqual(db.snapshot(), { ...ledger, usedAmount: 74, version: 11 });
  assert.deepEqual(db.transactions.slice(0, existing.length), existing);
  assert.equal(db.transactions.length, existing.length + 1);
  const release = db.transactions.at(-1);
  assert.equal(release.bizRefId, a);
  assert.equal(release.ledgerId, ledger.id);
  assert.equal(release.delta, 2);
  assert.equal(release.balanceAfter, 419);
  assert.match(release.remark, /释放 2 间配额/);
  assert.equal(result.released, 2);
});

test('只清本轮公司本单的改价待办，审计行保留', async () => {
  const db = fixture([a], []);
  const row = { companyId, entityType: 'FinanceBill', entityId: b, alertType: 'BILL_AMOUNT_MODIFIED' };
  const keep = [{ ...row, companyId: other }, { ...row, entityId: other }, { ...row, entityType: 'Room' }, { ...row, alertType: 'OTHER' }];
  let alerts = [row, ...keep];
  const matches = (w, r) => r.companyId === w.companyId && r.entityType === w.entityType &&
    w.entityId.in.includes(r.entityId) && r.alertType === w.alertType;
  db.tx.financeBill = { ...db.tx.financeBill, findMany: () => [{ id: b }] };
  db.tx.auditTodoAlert = {
    deleteMany: ({ where }) => { alerts = alerts.filter(r => !matches(where, r)); },
    count: ({ where }) => alerts.filter(r => matches(where, r)).length,
  };
  db.tx.financialAuditLog = { count: () => 1 };
  const result = await cleanup(db.tx, { prefix, housingIds: [a] });
  assert.deepEqual(alerts, keep);
  assert.equal(result.audits, 1);
});

for (const scenario of ['默认禁止', '新键放行', '有遗留', '打开前变更', '打开后变更']) {
  test(`远端策略：${scenario}`, async () => {
    const scope = { companyId, scopeType: 'COMPANY', scopeId: companyId, ruleDomain: 'FINANCE_POLICY' };
    const original = { ...scope, id: a, ruleKey: 'finance_controls', rulePayload: { forbidModifyReceivable: true } };
    const override = { ...scope, id: other, ruleKey: '测试-勿用-已有覆盖', rulePayload: { noUpdateMoney: false } };
    const key = `${prefix}320-price-window`;
    let rows = [original];
    if (scenario === '新键放行') rows.unshift(override);
    if (scenario === '有遗留') rows.unshift({ ...override, ruleKey: '测试-勿用-aaaaaaaaaaaaaaaa-320-price-window' });
    let writes = 0;
    const run = work => work({ businessRuleConfig: {
      findMany: ({ where, orderBy }) => {
        assert.deepEqual(where, scope);
        assert.deepEqual(orderBy, { updatedAt: 'desc' });
        return structuredClone(rows);
      },
      create: ({ data }) => {
        assert.deepEqual(data, { ...scope, ruleKey: key, id: b, rulePayload: { noUpdateMoney: false } });
        writes++;
        rows.unshift(data);
      },
      deleteMany: ({ where }) => {
        assert.deepEqual(where, { ...scope, ruleKey: key, id: b });
        writes++;
        rows = rows.filter(row => row.id !== b);
      },
    } });
    if (scenario === '有遗留') {
      await assert.rejects(priceWindow(run, 'policy-snapshot', {}), /PreviousWindowNotRestored/);
      assert.equal(writes, 0);
      return;
    }
    const initial = structuredClone(rows);
    const snapshot = await priceWindow(run, 'policy-snapshot', {});
    assert.equal(snapshot.blocked, scenario !== '新键放行');
    const state = { ...snapshot, prefix, ruleKey: key, policyId: b, until: Date.now() + 60000 };
    if (scenario === '打开前变更') {
      original.rulePayload.otherSetting = true;
      await assert.rejects(priceWindow(run, 'policy-open', state), /OriginalPolicyChanged/);
      assert.equal(writes, 0);
      return;
    }
    await priceWindow(run, 'policy-open', state);
    if (scenario === '打开后变更') {
      original.rulePayload.otherSetting = true;
      await assert.rejects(priceWindow(run, 'policy-restore', state), /OriginalPolicyChanged/);
      assert.deepEqual(rows, [original]); // 恢复核验失败，仍须撤销本轮临时行。
      return;
    }
    await priceWindow(run, 'policy-restore', state);
    assert.deepEqual(await priceWindow(run, 'policy-snapshot', {}), snapshot);
    assert.deepEqual(rows, initial);
    assert.equal(writes, scenario === '新键放行' ? 0 : 2);
  });
}

// 跑真实 shell 入口，只替换跨机 Prisma 通道及浏览器进程；所有模式均在本地临时目录内记账。
for (const scenario of ['成功', '点检失败', '跳过', '只完成320', '只完成347', '清理失败', '恢复失败', '未授权', '锁已占用']) {
  test(`改价窗口：${scenario}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'price-window-'));
    try {
      const config = join(dir, '.config/mengine-rental');
      mkdirSync(config, { recursive: true });
      if (scenario !== '未授权') writeFileSync(join(config, 'bill-price-window.json'), JSON.stringify({
        host: 'mengine-test', companyId, exclusive: true, sha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        start: new Date(Date.now() - 60000), end: new Date(Date.now() + 60000),
      }), { mode: 0o600 });
      writeFileSync(join(dir, 'calls'), '');
      writeFileSync(join(dir, 'ssh'), `#!/bin/bash
        [[ "\${*: -1}" =~ CHECK_MODE=([a-z-]+) ]] || exit 2
        mode=\${BASH_REMATCH[1]}
        echo "$mode" >> "$HOME/calls"
        case "$mode" in
          preflight) [[ "$SCENARIO" != 锁已占用 ]];;
          policy-snapshot) echo '{"blocked":true,"fingerprint":"test"}';;
          policy-open) touch "$HOME/temporary";;
          clean) [[ "$SCENARIO" != 清理失败 ]];;
          policy-restore) [[ "$SCENARIO" != 恢复失败 ]] && rm "$HOME/temporary";;
        esac
      `, { mode: 0o700 });
      writeFileSync(join(dir, 'pnpm'), `#!/bin/bash
        if [[ "$*" = *--exclude* ]]; then echo ordinary >> "$HOME/calls"; test ! -e "$HOME/temporary"
        elif [[ "$*" = *bill-price-decrease.ui-check.ts* ]]; then
          echo money >> "$HOME/calls"
          echo "$POST_DEPLOY_STATE" > "$HOME/manifest-path"
          test -e "$HOME/temporary" || exit 3
          [[ "$SCENARIO" != 点检失败 ]] || exit 4
          if [[ "$SCENARIO" != 跳过 && "$SCENARIO" != 只完成347 ]]; then touch "$POST_DEPLOY_STATE.verified"; fi
          if [[ "$SCENARIO" != 跳过 && "$SCENARIO" != 只完成320 ]]; then touch "$POST_DEPLOY_STATE.347-verified"; fi
        else echo baseline >> "$HOME/calls"; fi
      `, { mode: 0o700 });
      const result = spawnSync('bash', ['scripts/post-deploy/run-ui-check.sh'], {
        env: { ...process.env, HOME: dir, TMPDIR: dir, PATH: `${dir}:${process.env.PATH}`, E2E_CHROME_PATH: '/bin/true',
          POST_DEPLOY_SSH_HOST: 'mengine-test', E2E_SEED_PASSWORD: prefix, SCENARIO: scenario,
          E2E_WEB_BASE_URL: 'http://mengine-test.tail368a7a.ts.net:8080', E2E_API_BASE_URL: 'http://mengine-test.tail368a7a.ts.net:8080' },
      });
      const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
      assert.equal(result.status === 0, scenario === '成功');
      if (scenario === '未授权') {
        assert.equal(calls.includes('policy-open'), false);
        assert.equal(calls.includes('money'), false);
      } else if (scenario === '锁已占用') {
        assert.deepEqual(calls, ['preflight', 'release']);
      } else {
        assert.deepEqual(calls.slice(0, 5), ['preflight', 'ordinary', 'policy-snapshot', 'policy-open', 'money']);
        assert.deepEqual(calls.slice(5), ['policy-restore', 'clean', 'release']);
        assert.equal(existsSync(join(dir, 'temporary')), scenario === '恢复失败');
        const manifest = readFileSync(join(dir, 'manifest-path'), 'utf8').trim();
        assert.equal(existsSync(manifest), scenario === '清理失败' || scenario === '恢复失败');
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test('中途失败：登记后未写入口 ID，仍按本轮前缀找回并归还已登记的一间', async () => {
  const db = fixture([a, other], [entry(a, -1), entry(other, -8)]);
  const result = await cleanup(db.tx, { prefix, housingIds: [] });
  assert.equal(db.net(a), 0);
  assert.equal(db.net(other), -8);
  assert.deepEqual(db.houses.map(({ id }) => id), [other]);
  assert.deepEqual(db.snapshot(), { ...ledger, usedAmount: 75, version: 11 });
  assert.equal(result.released, 1);
});

test('清理后逐房复核：流水未归零必须拒绝通过并报出房源 ID', async () => {
  const db = fixture([a], [entry(a, -1)]);
  db.tx.tenantQuotaTransaction.create = () => {}; // 模拟释放流水未入账
  await assert.rejects(cleanup(db.tx, { prefix, housingIds: [a] }), new RegExp(a));
});

test('按产品释放口径：台账 usedAmount 最低为零，正向流水仍按房源净占用记账', async () => {
  const db = fixture([a], [entry(a, -2)], 1);
  await cleanup(db.tx, { prefix, housingIds: [a] });
  assert.equal(db.net(a), 0);
  assert.equal(db.snapshot().usedAmount, 0);
  assert.equal(db.transactions.at(-1).delta, 2);
  assert.equal(db.transactions.at(-1).balanceAfter, 493);
});
