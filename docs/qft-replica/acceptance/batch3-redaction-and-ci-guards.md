# 第 3 批 PR1 验收：共用脱敏函数与 CI 防放宽

本文件是第 3 批 PR1 的验收依据。代码和测试按这里的清单写。本 PR 不对应全房通页面，不新增接口，不迁移存量 `'***'` 调用点。

依据：

- `docs/qft-replica/plan.md` 第 3.9 节（脱敏与越权：更新接口拒绝把掩码写回；门店上下文不能削弱公司级 RLS）
- `docs/qft-replica/current-state.md` 第 5.4 节（电话、证件、银行卡 AES-256-GCM + 盲索引 + 掩码；更新接口拒绝掩码写回）
- `docs/qft-replica/README.md` 硬规则（假数据、不搬全房通视觉、未采到的规则不编造）
- 安全修复 #13 的审核主题：不许吞断言、不许放宽测试、不许空提交、不许改 work-context
- 现有实现（本 PR 只提炼，不改这些文件）：
  - `packages/domain-rules/src/data-scope.ts` 的 `evaluateFieldPermissions`（约 312 行）、`evaluateCoreFieldEffectiveAccess`（约 434 行）
  - `apps/api/src/modules/property/property.service.ts` 的 `canSeeContractPartyPrice` / `canSeeContractPartyDeposit` / `canSeeContractPartyPhone`（约 3341–3367 行）、`canSeeBillPayableAmount`（约 3426 行）、`canSeeBillReceivableAmount`（约 3450 行）

## 1. 对照验收表

本 PR 不对应全房通页面。对照验收表没有页面行可勾。规则依据见上，不把未采到的计算规则写成产品行为。

| # | 项 | 结论 | 依据 |
| --- | --- | --- | --- |
| 1 | 全房通页面布局、字段、按钮 | 不做。本 PR 是内部纯函数和 CI，没有页面 | 任务说明「本 PR 不对应全房通页面」 |
| 2 | 字段可见性公式 | 已实现到纯函数：超管，或（`view*` 为真且核心字段有效访问）。核心字段逻辑只调用 `evaluateCoreFieldEffectiveAccess`，不复制 | `data-scope.ts` 约 312、434 行；任务说明 A.3 |
| 3 | 带押金信号的应收账单 | 已实现：租金价与租客押金同时可见才可见 | `property.service.ts` `canSeeBillReceivableAmount` 约 3450–3489 行 |
| 4 | 首期房东应付账单 | 已实现：收购价与房东押金同时可见才可见 | `property.service.ts` `canSeeBillPayableAmount` 约 3426–3447 行 |
| 5 | 汇总金额 | 已实现：任一行不可见则整笔 `'***'`，禁止部分和 | 任务说明「汇总类金额」；金额核对见第 3 节 |
| 6 | 掩码写回 | 已实现判定函数 `isMaskedPlaceholder`。本 PR 不改更新接口 | `plan.md` 3.9；`current-state.md` 5.4 |
| 7 | 存量 `'***'` 迁移 | 不做。只加棘轮，禁止新增字面量 | 任务说明「本 PR 只新建模块并导出，不迁移存量调用点」 |
| 8 | 定金账单 `DEPOSIT_EARNEST` 的 sourceType 特判 | 不做进 `resolveBillAmountVisible`。调用方自行把「是否带押金信号」算好后传入。定金金额在旧代码里走租客押金权限 | `property.service.ts` `canSeeDepositEarnestBillAmount` 约 3246 行。函数签名没有 sourceType，不在本函数里猜 |
| 9 | 待采集的计算规则 | 无。见第 5 节 | 任务说明「待采集：无」 |

## 2. 双向权限验收清单

角色用「是否超管 + 字段开关 + 公司核心配置 + 职位核心权限 + 本人绕过」构造，不建账号。R7 / R8 / R9 的 403、404、RLS 不在纯函数层。

计划中的测试都在 `packages/domain-rules/test/field-redaction.spec.ts`。

| # | 场景 | 应看到（可见） | 不应看到（遮蔽） | 计划测试 |
| --- | --- | --- | --- | --- |
| 1 | R1 超管，任意业务类型（整租 / 合租 / 集中）、任意相对方、任意本人关系 | 租金、押金、电话、姓名、证件、银行账号全部按原值规则可见 | — | `清单1 R1超管在业务类型、相对方、字段、本人关系的组合下全可见` |
| 2 | R2 公司财务：金额类 `view*` 开，证件与房东银行账号开关关 | 租客租金 / 押金、房东收购价 / 押金可见 | 证件号、房东银行账号 | `清单2 R2公司财务可见租金押金与收购价，遮蔽证件号和房东银行账号` |
| 3 | R3 店长：开关开，公司把字段设为受保护，职位未授予，非本人 | — | 租金 / 押金 / 电话仍遮蔽 | `清单3 R3店长开关开但字段受保护且职位未授予、非本人时遮蔽` |
| 4 | R4 业务员：金额开关关 | — | 全部金额遮蔽，即使是自己名下数据 | `清单4 R4业务员金额开关关闭时，本人数据的金额仍遮蔽` |
| 5 | R4 业务员：开关开 + 受保护 + 本人是业务员 + 公司与职位绕过都开 | 本人名下数据可见 | 别人名下数据遮蔽；只开一侧绕过时遮蔽 | `清单5 R4业务员受保护字段在两侧业务员绕过都打开且本人是业务员时可见`、`清单5b R4只打开公司或职位一侧绕过时遮蔽`、`清单5c R4两侧绕过都开但不是本人业务员时遮蔽` |
| 6 | R5 管家：与清单 5 相同，绕过角色换成管家 | 本人管辖房间可见 | 非本人管辖遮蔽；只开一侧绕过时遮蔽 | `清单6 R5管家受保护字段在两侧管家绕过都打开且本人是管家时可见`、`清单6b R5非本人管辖或只开一侧绕过时遮蔽` |
| 7 | R6 只读无金额：`view*` 全关 | — | 全部金额遮蔽；`redactAggregate` 返回 `'***'` | `清单7 R6金额开关全关时字段全遮蔽`、`清单7b R6有不可见行时 redactAggregate 返回星号占位` |
| 8 | 租客侧价格可见且房东侧不可见，以及反向 | 只显示有权限的那一侧 | 另一侧遮蔽 | `清单8 仅租客侧价格可见`、`清单8b 仅房东侧价格可见` |
| 9 | 汇总里混有可见行与不可见行 | 全部可见时返回精确和 | 任一行不可见时整笔 `'***'`，不返回部分和 | `清单9 redactAggregate 全部可见时返回精确和`、`清单9b redactAggregate 任一行不可见时整笔为星号占位而不是部分和` |
| 10 | R7 无模块权限、R8 同公司他店、R9 他公司 | 纯函数层不表达模块权限码、门店范围和公司 RLS | 接口 403 / 详情 404 / 跨公司读不到留到后续模块 PR | `清单10 纯函数入参不含模块权限、门店和公司，多余字段不改变可见性` |

另外必须有、但不单独占清单行的测试：

- 开关开、公司未把字段标为受保护、职位未授予、非本人 → 可见（核心字段「未受保护则人人可见」）
- 开关开、受保护、职位已授予、非本人 → 可见（双门齐了才可见）
- 业务类型只在整租把字段标为受保护时，合租不受这条保护影响
- `isMaskedPlaceholder`：`'***'`、`'*'`、`'张*'`、`'138****0000'`、`'**** **** **** 1234'` 为真；`'0.00'`、`'张三'`、空串为假。空串口径：空串是「没填」，不是掩码，不拒绝写回
- 穷举：`evaluateFieldPermissions` 的每个 `view*` 要么在 `FIELD_REDACTION_RULES`，要么在 `FIELD_REDACTION_NOT_APPLICABLE`
- 纯函数不修改入参：冻结入参再调用，不抛错、值不变
- 与 `property.service.ts` 三处旧判断一致：租客合同租金、房东合同押金、电话

## 3. 金额核对

不涉及业务收付款流程。`redactAggregate` 的期望值是手算字面量，不用被测函数的输出当期望：

| 输入 | 期望 |
| --- | --- |
| `0.1` 与 `0.2`，两行都可见 | `'0.30'` |
| `'1000.10'`、`'2000.20'`、`'0.01'`，三行都可见 | `'3000.31'` |
| 一行可见 `'100.00'`，另一行不可见 `'50.00'` | `'***'`，不是 `'100.00'`，也不是 `'150.00'` |
| 空数组 | `'0.00'` |

金额不可见时函数返回字符串 `'***'`（`REDACTED_MONEY`），不是 `null`，不是 `0`。

## 4. CI 守卫验收

脚本是零依赖 Node ESM，入口 `node scripts/ci/run-guards.mjs`。自测在 `scripts/ci/__tests__/*.test.mjs`，用合成 diff 或临时 git 仓库，不依赖本仓库历史。

| 守卫 | 必须能放过的例子 | 必须能拦住的例子 |
| --- | --- | --- |
| `guard-test-integrity` | 只增加断言和用例的 diff；`retry: false` / `retry: 0`；新文件里的 `{ timeout: 15000 }` | 断言数或用例数净减少；测试文件删除；重命名后用例变少；新增 `.skip` / `.only` / `.todo` / `xit(` / `xdescribe(` / `it.skipIf` / `test.skipIf` / `describe.skipIf` / `runIf` / `describe.skip` / `test.fails`；空 `catch`、catch 体里没有 `throw` / `expect`；`.catch(() => {})`、`.catch(() => undefined)`、`.catch(() => null)`；`expect.soft`；`if (process.env.CI) return`；断言行上的 `\|\| true`；同一 hunk 里强断言换成弱断言；`timeout` 从 `15_000` 增到 `30_000`；行尾 `}, 180_000);` 增到 `}, 900_000);`；把已有超时改成无法解析的表达式；`retry` / `retries` / `repeat` 为正数或 `true`；`bail: false`；`for (let attempt`；测试脚本新增 `--passWithNoTests`、`--retry=3`，或把 `--testTimeout` 改大 |
| 期望值变更 | `toBe` / `toEqual` 字面量被改 | 不失败，写入 job 摘要「期望值变更清单」并打 `::warning` |
| `guard-protected-files` | 引导模式下新增 `scripts/ci/**` 与 `.github/workflows/ci.yml`；只增不减文件只加断言 | 改 work-context 四个文件；非引导模式改 `scripts/ci/**`、`ci.yml`、eslint、vitest 配置、`tests/support/vitest-global-setup.ts`、`tests/e2e/lib/cdp-browser.ts`；只增不减文件删除断言行。豁免只读 base 上的 `scripts/ci/allowlist.json` |
| `guard-empty-commits` | 每个非合并提交都有文件 | `git diff-tree --no-commit-id --name-only -r` 为空的提交 |
| `guard-pr-description` | 八个二级标题都在，且「双向权限验收清单」里没有未勾选的 `- [ ]`、小节非空 | 缺标题、清单小节为空、存在 `- [ ]`。仅 `pull_request` 且作者不是 dependabot |
| `guard-redaction-literals` | 与基线相同，或某文件数量下降（只警告，要求同步下调基线）。`'*'.repeat(n)` 这种长度不是字面量 3 的写法不算 | 某文件数量上升，或基线里没有的新文件出现 `'***'` / `"***"` / `'*'.repeat(3)` / `"*".repeat(3)` |
| 入口 | `push` 没有 before/after 时直接通过；有 before/after 时只查冻结文件和脱敏棘轮。比较范围一律是 merge-base。base 已有入口脚本时用 base 版本检查 head，`--bootstrap` 不能关掉冻结 | 比较基准上没有入口脚本时才是引导模式：不因本 PR 新增 `scripts/ci/**` 和 `ci.yml` 失败，其余规则照常。PR 落后于 base 尖端时，不把尖端上新增的测试文件当成被删除 |

`push` 事件没有 diff 可比时必须通过，避免 `main` 上的推送被这步打红。

## 5. 待采集

无。

## 6. 本 PR 明确不做

- 不改 `property.service.ts`、`property-registration.service.ts` 和其他业务代码里的存量 `'***'`
- 不改 `data-scope.ts`、`crypto.ts` 的现有函数签名和行为
- 不改 work-context 四个文件
- 不改已有测试的期望值来迁就实现
- 不接电子签、短信、代付、银行回单、智能硬件
