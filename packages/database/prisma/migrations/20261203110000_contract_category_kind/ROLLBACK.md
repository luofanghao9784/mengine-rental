# 合同分类回退与同库恢复

**首选只回退应用。** 停新版，启旧版。旧版不会读写这两个可空列，保留分类和枚举；以后直接升级应用即可。首次上线应先迁库再启新版，加列需短时表锁。

以下仅用于确需删除物理列的情况。先在一次性库演练；实际操作前停写（包括后台任务），备好并验证整库备份。使用能绕过 FORCE RLS 且有权修改该表的迁移角色，以 `psql -v ON_ERROR_STOP=1` 执行；下文的全表查询都包含软删行。PR 只贴聚合计数。不要使用 `CASCADE`，若有依赖则中止。

### 备份并物理删列

在同一事务内备份**任一分类非空**行（含单项为空），用文本存值，避免依赖即将删除的枚举。备份放在新的私有 schema，不复用或覆盖以前的备份；同时保留一份经核对的离库备份。

```sql
BEGIN;
SET LOCAL row_security = off;
LOCK TABLE public.contract_treaties IN ACCESS EXCLUSIVE MODE;
CREATE SCHEMA sku201_rollback;
REVOKE ALL ON SCHEMA sku201_rollback FROM PUBLIC;
CREATE TABLE sku201_rollback.classifications (
  company_id uuid NOT NULL, id uuid NOT NULL,
  contract_category text, contract_kind text,
  PRIMARY KEY (company_id, id)
);
INSERT INTO sku201_rollback.classifications
SELECT company_id, id, contract_category::text, contract_kind::text
FROM public.contract_treaties
WHERE contract_category IS NOT NULL OR contract_kind IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM sku201_rollback.classifications b
    FULL JOIN (
      SELECT * FROM public.contract_treaties WHERE contract_category IS NOT NULL OR contract_kind IS NOT NULL
    ) c USING (company_id, id)
    WHERE b.id IS NULL OR c.id IS NULL
       OR (b.contract_category, b.contract_kind) IS DISTINCT FROM (c.contract_category::text, c.contract_kind::text)
  ) THEN RAISE EXCEPTION '备份键集或分类与原表不符'; END IF;
END $$;

ALTER TABLE public.contract_treaties DROP COLUMN IF EXISTS contract_category, DROP COLUMN IF EXISTS contract_kind;
DROP TYPE IF EXISTS public."ContractTreatyCategory", public."ContractTreatyKind";
COMMIT;
```

提交后启动旧版，验证读取和合法编辑旧合同。此阶段的合法写入必须保留。若备份事务中断，先核对提交状态：未提交则整笔重试；已成功则保留已有备份，勿重新取样。

### 再升级：快照并重放迁移

再次停写，直到核对通过才恢复服务。`_prisma_migrations` 仍记此版本成功，`prisma migrate deploy` 会跳过；不要删改迁移历史。在**原库同一个 psql 会话**中，先记录此时（旧版运行结束）的全部旧列，再用 `\i` 直接重放此版本已核验的 `migration.sql`，而不是恢复旧备份覆盖合法写入。

```sql
SET row_security = off;
CREATE TEMP TABLE before_restore AS SELECT * FROM public.contract_treaties;
SELECT count(*) AS before_restore_rows FROM before_restore;
```

若直接重放失败，不启新版。重放成功后执行下一段；若恢复事务失败，回滚后保持停写，在同一会话保留快照并排查。

### 同库恢复分类

旧版若硬删了备份中的键，应中止并核实，而不能把分类加到另一行。只更新这两列，不经 Prisma；基线的 `BEFORE UPDATE` 触发器会改 `updated_at`，所以事务内只临时禁用这个触发器。`O/D/R/A` 分别对应普通启用、禁用、复制时启用、总是启用。

```sql
BEGIN;
SET LOCAL row_security = off;
LOCK TABLE public.contract_treaties IN ACCESS EXCLUSIVE MODE;
LOCK TABLE sku201_rollback.classifications IN SHARE MODE;
DO $$
DECLARE
  original_state "char";
  restored_state "char";
BEGIN
  SELECT tgenabled INTO STRICT original_state FROM pg_trigger
  WHERE tgrelid = 'public.contract_treaties'::regclass AND tgname = 'trg_contract_treaties_updated_at'
    AND NOT tgisinternal AND tgtype = 19 AND tgfoid = 'public.set_updated_at()'::regprocedure;
  ALTER TABLE public.contract_treaties DISABLE TRIGGER trg_contract_treaties_updated_at;

  UPDATE public.contract_treaties c
  SET contract_category = b.contract_category::public."ContractTreatyCategory",
      contract_kind = b.contract_kind::public."ContractTreatyKind"
  FROM sku201_rollback.classifications b
  WHERE c.company_id = b.company_id AND c.id = b.id;

  CASE original_state
    WHEN 'O' THEN ALTER TABLE public.contract_treaties ENABLE TRIGGER trg_contract_treaties_updated_at;
    WHEN 'R' THEN ALTER TABLE public.contract_treaties ENABLE REPLICA TRIGGER trg_contract_treaties_updated_at;
    WHEN 'A' THEN ALTER TABLE public.contract_treaties ENABLE ALWAYS TRIGGER trg_contract_treaties_updated_at;
    WHEN 'D' THEN ALTER TABLE public.contract_treaties DISABLE TRIGGER trg_contract_treaties_updated_at;
    ELSE RAISE EXCEPTION '未知触发器状态';
  END CASE;
  SELECT tgenabled INTO STRICT restored_state FROM pg_trigger
  WHERE tgrelid = 'public.contract_treaties'::regclass AND tgname = 'trg_contract_treaties_updated_at';
  IF restored_state IS DISTINCT FROM original_state THEN RAISE EXCEPTION '触发器状态未还原'; END IF;

  IF EXISTS (
    SELECT FROM public.contract_treaties c FULL JOIN sku201_rollback.classifications b USING (company_id, id)
    WHERE c.id IS NULL
       OR (c.contract_category::text, c.contract_kind::text) IS DISTINCT FROM (b.contract_category, b.contract_kind)
  ) THEN RAISE EXCEPTION '分类与备份不符'; END IF;

  IF (SELECT count(*) FROM pg_temp.before_restore) <> (SELECT count(*) FROM public.contract_treaties)
    OR EXISTS (
      SELECT FROM pg_temp.before_restore old FULL JOIN public.contract_treaties c USING (company_id, id)
      WHERE old.id IS NULL OR c.id IS NULL OR
        to_jsonb(old) IS DISTINCT FROM (to_jsonb(c) - 'contract_category' - 'contract_kind')
    ) THEN RAISE EXCEPTION '恢复改变了行数、主键或旧列'; END IF;
END $$;
COMMIT;
```

以上差异在 PostgreSQL 中比较，保留 `updated_at` 的微秒精度。确认新版按主键可读两项且旧版修改仍在后，启新版、解除停写。留存备份至验收完成。只有能证明不会丢失备份后的合法写入，才可选用匹配旧版的整库备份（含 Prisma 历史）恢复。

### 隔离演练验收

`packages/database/test/contract-category-kind-migration.spec.ts` 在随机一次性数据库从 `2304946` 的迁移集升级，实际执行本文备份及恢复 SQL。先核对两家公司所有预置主键（含软删）；加列前后行数相等、所有旧列差异 0，迁移后类别和种类的 NULL 数分别等于存量行数，四个非空值各 0。再验证合法值、单项 NULL、非法值、非空样本重放不变。删列后使用从基线库生成的独立旧 Prisma Client 读取合同、修改备注，在旧版写入结束时取快照；同库重放并恢复后，逐键核对分类与备份不符行数 0、全部旧列差异行数 0、总行数相等、触发器状态还原，并用新版 Prisma Client 读取。共享测试环境只部署合并后的主线。
