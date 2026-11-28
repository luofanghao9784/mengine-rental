# 回滚巡房计划日期与补发的巡房查看权限

这条迁移给 `patrol_rules` 加两列计划起止日期，并给升级前只有 `lease:housing:view` 的已有职位补 `lease:patrol:view`。没有新表，行级安全策略保持原样。

1. 先把应用退回到这条迁移发布前的版本。
2. 确认没有实例还依赖这两列之后，执行：

```sql
ALTER TABLE "patrol_rules"
  DROP COLUMN IF EXISTS "plan_end_date",
  DROP COLUMN IF EXISTS "plan_start_date";
```

回滚不会删掉补发的 `lease:patrol:view` 权限。它是升级时为了让已有职位不丢巡房入口才补的；删掉会让这些职位重新出现「菜单看得见、点进去 403」。确实要撤销时，按升级前的权限快照人工删除：

```sql
DELETE FROM "position_permissions" WHERE "auth_code" = 'lease:patrol:view';
```

删列会丢掉已经保存的计划起止日期。已生成的任务不受影响。

补发的 `lease:patrol:view` 权限目录行是全局表数据，回滚时保留；`platform_permission_catalog` 在基线里就是全局非 RLS 表。
