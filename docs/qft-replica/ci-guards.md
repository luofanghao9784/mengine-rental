# CI 防放宽守卫

第 3 批 PR1 起，`Lint, typecheck, build` 在安装依赖之后跑两步：

1. `node --test scripts/ci/__tests__`：守卫脚本自己的测试。这个命令把目录当成入口模块，由 `scripts/ci/__tests__/index.js` 引入全部 `*.test.mjs`。
2. `node scripts/ci/run-guards.mjs`：用基准提交到当前提交的 diff 检查本 PR。

脚本是零依赖 Node ESM，不新增 npm 包。只检查 diff，不改业务代码。

## 什么时候跑

| 事件 | 行为 |
| --- | --- |
| `pull_request` | 检查 diff、空提交、PR 描述、脱敏字面量 |
| `push`（含推到 `main`） | 有 `before` / `after` 时，只查冻结文件和脱敏字面量。没有这两个提交（新建分支的 before 是全 0）时直接通过 |
| 本地没设 `GITHUB_EVENT_NAME` | 按 diff 检查。描述只在传入了 `PR_BODY` 时检查 |

`main` 上的推送在没有可比提交时不能被这步打红。仓库目前没有把这两个检查设成 `main` 的必需状态，那要负责人在仓库设置里开，脚本改不了。

## 用哪一版脚本

比较范围一律是 `git merge-base <BASE_SHA 或 origin/main> HEAD`。CI 传入的 `BASE_SHA` 是 base 分支尖端；PR 落后于 main 时，不能拿尖端做两点 diff，否则 main 上后加的文件会被看成被这个 PR 删掉。

入口再看 **这个 merge-base** 里有没有 `scripts/ci/run-guards.mjs`。

- 有：`git worktree add` 把这份基准检出到临时目录，用 **基准上的那份脚本** 检查 head。一次性 token 写在临时目录里，只有从那里启动的 `--inner` 才算内部调用。命令行参数和环境变量不能跳过这一步，也不能打开引导模式。
- 没有：引导模式。不拦截 `scripts/ci/**` 和 `.github/workflows/ci.yml` 的新增，其余冻结规则照常，包括 work-context。`--bootstrap` 这个参数不再生效。

## 环境变量

PR 正文用 `env:` 传入，不要写进 `run:` 脚本，避免正文被当成 shell。

| 变量 | 作用 |
| --- | --- |
| `PR_BODY` | PR 描述原文 |
| `BASE_SHA` | 比较起点 |
| `HEAD_SHA` | 比较终点。拉取请求要用 head SHA，不要用 Actions 检出的合并提交 |
| `GITHUB_EVENT_NAME` | `pull_request` 或 `push` |
| `PR_AUTHOR` | 作者登录名。`dependabot[bot]` 或以 `dependabot` 开头的作者不查描述 |
| `BASE_REF` | 没给 `BASE_SHA` 时用来找分支，再和 head 算 merge-base |
| `BEFORE_SHA` / `AFTER_SHA` | push 事件的前后提交。来自 `github.event.before` / `after` |
| `GUARD_REPO` | 要检查的仓库目录，默认当前目录。测试用 |

## 五条守卫

### 测试完整性

检查 diff 里的 `*.test.ts`、`*.test.tsx`、`*.test.mjs`、`*.spec.ts`、`tests/**`、`vitest*.config.*`。

会失败的情况：

- `expect(` / `expect.` / `assert(` / `assert.` 数量变少，或 `it(` / `test(` / `it.each` / `test.each` 变少。注释和字符串里的字样不算。
- 测试文件被删除。重命名后按旧文件和新文件比数量，变少也失败。复制（`C`）不按减少处理。
- 新增行出现 `.skip`、`.only`、`.todo`、`xit(`、`xdescribe(`、`it.skipIf` / `test.skipIf` / `describe.skipIf`、`it.runIf` / `test.runIf` / `describe.runIf`、`describe.skip`、`test.fails`。
- 新增的 `catch` 体里没有 `throw`、`expect` 或 `assert`。也包括 `.catch(() => {})`、`.catch(() => undefined)`、`.catch(() => null)`、`expect.soft`、`if (process.env.CI) return`，以及断言行上的 `|| true`。
- 同一处 diff 删了 `toBe(` / `toEqual(` / `toStrictEqual(` / `toMatchObject(` / `toHaveLength(` / `toThrow(`，又加上 `toBeTruthy()`、`toBeDefined()`、`toBeGreaterThan(0)`、`toContain(`、`expect.anything()`、`expect.any(`、`not.toThrow()`，或 `expect(true)`、`expect(1)` 这类字面量断言。新文件里只出现弱断言不失败，写入 job 摘要「弱断言提示」。
- `timeout` / `testTimeout` / `hookTimeout` 的数值变大，以及 `waitForTimeout(数值)` 变大。`waitFor` 和 `expect.poll` 选项里的 `timeout:` 走同一条规则。数值只取到 `}`、`,`、`)` 为止，能认 `15000`、`15_000`、`15 * 1000`。只和同一处被替换的旧值比；新写的超时不算放宽。旧值被改成认不出的表达式才失败。用例行尾的第三个参数（`}, 180_000);` 这种，且新值不少于 1000）变大也算。
- `retry` / `retries` / `repeat` 只有写成 `true` 或正数才算放宽，`false` 和 `0` 不算。另外还有 `bail: false`，以及手写 `for (let attempt` 重试循环。
- `package.json` 里名字像测试命令、或命令里带 vitest / jest / playwright / mocha / `node --test` 的脚本：新增 `--passWithNoTests`、把 `--retry` / `--retries` 设成会重复执行的值、把 `--testTimeout` 改大，都会失败。

`toBe('…')` / `toEqual(…)` 的期望字面量变了 **不失败**。结果打 `::warning`，并写入 job 摘要「期望值变更清单」，给评审逐条看。金额模块尤其要看这张清单。

### 冻结文件和只增不减文件

出现任何改动就失败：

- `apps/api/src/common/work-context.ts`
- `apps/api/test/work-context.spec.ts`
- `apps/api/test/work-context.unit.spec.ts`
- `tests/e2e/tier4/work-context.e2e.test.ts`
- `.github/workflows/ci.yml`
- `scripts/ci/**`
- `eslint.config.mjs`
- `**/vitest*.config.*`
- `tests/support/vitest-global-setup.ts`
- `tests/e2e/lib/cdp-browser.ts`

引导模式只放过 `scripts/ci/**` 和 `ci.yml`。work-context 在引导模式仍然冻结。

只增不减（删断言行失败，加行可以）：

- `packages/database/test/rls-isolation.spec.ts`
- `apps/api/test/security-guards.spec.ts`
- `apps/api/test/qft-security-fixes.spec.ts`
- `tests/e2e/tier2/**`
- `tests/e2e/tier5/adversarial-gaps.e2e.test.ts`

豁免只读 **base** 上的 `scripts/ci/allowlist.json`，不读 head。条目要有 `path`、`rule`、`reason`、`approvedBy`、`prNumber`、`expires`（`YYYY-MM-DD`）。`expires` 早于当天（UTC 日期）的条目无效。`rule` 只能是 `frozen-file` 或 `append-only-assertion-deleted`。

本 PR 的 allowlist 是空数组。合入之后 `scripts/ci/**` 被冻结，所以后续 PR 不能自己改 allowlist 或基线来放行自己。要豁免，必须 base 上已经有对应条目；加第一条豁免需要项目负责人在评论里写明批准，并走一次能改冻结文件的流程。本脚本不提供后门。

### 空提交

`git rev-list --no-merges <base>..HEAD` 里，任何一个提交的 `git diff-tree --no-commit-id --name-only -r` 为空，就失败。输出 SHA 和标题。禁止用空提交触发 CI。

### PR 描述

仅 `pull_request`，且作者不是 dependabot。描述必须有这些二级标题，标题文字要一致：

- `## 范围`
- `## 双向权限验收清单`
- `## 对照验收表`
- `## 金额核对`
- `## 自检`
- `## blast-radius`
- `## 待采集`
- `## 合并后点页步骤`

`## 双向权限验收清单` 到下一个 `## ` 之间不能是空的，也不能有未勾选的 `- [ ]`。只查结构，不判断内容真假。

### 脱敏字面量棘轮

扫描 head 上 `apps/api/src/**/*.ts` 里的 `'***'`、`"***"`，以及等价的 `'*'.repeat(3)`、`"*".repeat(3)`（引号和括号旁可以有空白）。不扫测试，不扫注释，不扫模板字符串正文；`${}` 里面的引号字符串仍然计数。`'*'.repeat(n)` 这种长度不是字面量 3 的写法不算。`packages/domain-rules/src/field-redaction.ts` 不在这个目录里，共用常量写在那里。

和 `scripts/ci/baselines/redaction-literals.json` 比：

- 某文件数量增加，或基线里没有的新文件出现该字面量：失败。
- 数量减少，或文件从基线里消失：不失败，打警告「请同步下调基线」。

非引导模式下，基线文件跟着脚本一起从 **base** 读取。PR 不能靠抬高基线藏住新字面量。引导模式（本 PR）用当前脚本旁边的基线，因为 base 上还没有这份文件。基线同样属于 `scripts/ci/**`，合入后受冻结保护，不能由后续 PR 单独改它来放宽。

本 PR 写入的现状是 4 个文件、共 80 处：`contract.service.ts` 20，`property-registration.service.ts` 3，`property.service.ts` 52，`qft-room-detail.helpers.ts` 5。注释里的字样（例如 GAP-02）没有计入。

模板字符串正文、`'*'.repeat(变量)`，或者干脆不脱敏，都数不到。新模块有没有调用共用函数，还要靠评审和接口测试。

## 自测

`scripts/ci/__tests__/*.test.mjs` 用合成 diff 或临时 git 仓库，不依赖本仓库历史。每条规则至少有一个通过例子和一个失败例子。

这些测试文件自己也会被「测试完整性」扫到。会触发规则的字样只放在 `scripts/ci/__tests__/tokens.mjs`。那个文件不是 `*.test.mjs`，也不在 `tests/**` 下，守卫不扫它。测试里写 `T.skipMark` 这种名字，不要把 `.skip` 直接写进测试源码。

临时仓库里的空提交只出现在自测中，不要在本仓库用 `git commit --allow-empty`。

## 本地怎么跑

在仓库根目录：

```bash
node --test scripts/ci/__tests__
GITHUB_EVENT_NAME=push node scripts/ci/run-guards.mjs
```

检查当前分支相对 `origin/main` 的 diff（引导模式，直到本 PR 合入）：

```bash
GITHUB_EVENT_NAME=pull_request \
BASE_SHA="$(git merge-base origin/main HEAD)" \
HEAD_SHA="$(git rev-parse HEAD)" \
PR_AUTHOR=someone \
PR_BODY="$(cat /path/to/pr-body.md)" \
node scripts/ci/run-guards.mjs
```

故意违规的例子只在本地临时仓库里做，不要推送。
