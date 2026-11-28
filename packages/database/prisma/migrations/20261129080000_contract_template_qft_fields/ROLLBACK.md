# 合同模板全房通字段回滚

本迁移只给 `contract_templates` 增加四列和一个检查约束。没有新建表，没有改动行级安全策略，也没有更新 `business_rule_configs`。已有租户的审批开关不受影响。

1. 先把应用回退到不含这四列的版本，确认实例都已停用 `contract_kind`、`applicable_store_ids`、`stamp_person_only`、`stamp_config`。
2. 再执行下面的 SQL。删列会丢掉模板种类、适用店面和盖章配置，请先备份。

```sql
BEGIN;

ALTER TABLE "contract_templates" DROP CONSTRAINT IF EXISTS "contract_templates_contract_kind_check";
ALTER TABLE "contract_templates" DROP COLUMN IF EXISTS "stamp_config";
ALTER TABLE "contract_templates" DROP COLUMN IF EXISTS "stamp_person_only";
ALTER TABLE "contract_templates" DROP COLUMN IF EXISTS "applicable_store_ids";
ALTER TABLE "contract_templates" DROP COLUMN IF EXISTS "contract_kind";

COMMIT;
```
