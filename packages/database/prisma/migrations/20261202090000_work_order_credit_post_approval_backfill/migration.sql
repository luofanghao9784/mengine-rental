-- 历史挂账申请回填：只更新 repair_work_orders.credit_post_approval_id，不新增列。
-- 该列已由 20261130120000_work_order_credit_post_approval_id 落地。
--
-- 旧版允许待批期间改价并再次提交。A 申请 100 元、改价后 B 申请 60 元且两张都待批时，
-- 不能按 submitted_at / created_at 选最早或最晚的实例；只能按申请快照核对当前工单。
-- 只有「核心快照字段齐全、全部已采字段与当前工单一致、且唯一」的实例才回填。
-- 没有候选、多个候选，或任一候选缺核心字段 / 金额不可解析时保持 NULL，
-- 由审批路径按「唯一可处理实例」规则整笔回滚。
BEGIN;

WITH candidate AS (
  SELECT
    a.id AS approval_id,
    a.company_id,
    a.biz_entity_id AS work_order_id,
    a.store_id AS approval_store_id,
    a.payload_snapshot AS snap,
    (
      a.payload_snapshot ? 'billAmount'
      AND a.payload_snapshot ? 'responsibility'
      AND a.payload_snapshot ? 'direction'
      AND a.payload_snapshot ? 'address'
    ) AS has_core_fields,
    CASE
      WHEN (a.payload_snapshot->>'billAmount') ~ '^[0-9]+(\.[0-9]{1,2})?$'
        THEN (a.payload_snapshot->>'billAmount')::numeric
      ELSE NULL
    END AS snapshot_bill_amount,
    CASE
      WHEN (a.payload_snapshot->>'collectCost') ~ '^[0-9]+(\.[0-9]{1,2})?$'
        THEN (a.payload_snapshot->>'collectCost')::numeric
      ELSE NULL
    END AS snapshot_collect_cost,
    CASE
      WHEN (a.payload_snapshot->>'partsCost') ~ '^[0-9]+(\.[0-9]{1,2})?$'
        THEN (a.payload_snapshot->>'partsCost')::numeric
      ELSE NULL
    END AS snapshot_parts_cost,
    a.payload_snapshot->>'address' AS snapshot_address,
    a.payload_snapshot->>'responsibility' AS snapshot_responsibility,
    a.payload_snapshot->>'direction' AS snapshot_direction,
    a.payload_snapshot->>'storeId' AS snapshot_store_id,
    a.payload_snapshot->>'roomId' AS snapshot_room_id,
    a.payload_snapshot->>'orderNo' AS snapshot_order_no,
    a.payload_snapshot->>'creditPostApprovalId' AS snapshot_approval_id,
    a.payload_snapshot ? 'collectCost' AS has_collect_cost,
    a.payload_snapshot ? 'partsCost' AS has_parts_cost,
    a.payload_snapshot ? 'storeId' AS has_store_id,
    a.payload_snapshot ? 'roomId' AS has_room_id,
    a.payload_snapshot ? 'orderNo' AS has_order_no,
    a.payload_snapshot ? 'creditPostApprovalId' AS has_approval_id
  FROM public.approval_instances a
  JOIN public.repair_work_orders w
    ON w.company_id = a.company_id AND w.id = a.biz_entity_id
  WHERE a.biz_scene = 'REPAIR_CREDIT_POST'
    AND a.biz_entity_type = 'RepairWorkOrder'
    AND a.audit_status IN ('PENDING', 'IN_REVIEW')
    AND a.store_id IS NOT NULL
    AND w.credit_post_status = 'PENDING_POST'
    AND w.credit_post_approval_id IS NULL
    AND w.finance_bill_id IS NULL
    AND w.deleted_at IS NULL
),
evaluated AS (
  SELECT
    c.*,
    w.store_id AS work_order_store_id,
    w.room_id AS work_order_room_id,
    w.order_no AS work_order_order_no,
    w.responsibility::text AS work_order_responsibility,
    CASE WHEN w.responsibility = 'TENANT' THEN 'RECEIVABLE' ELSE 'PAYABLE' END AS work_order_direction,
    CASE WHEN w.responsibility = 'TENANT'
      THEN (CASE WHEN w.collect_cost > 0 THEN w.collect_cost ELSE w.parts_cost END)
      ELSE (CASE WHEN w.parts_cost > 0 THEN w.parts_cost ELSE w.collect_cost END)
    END AS work_order_bill_amount,
    w.collect_cost AS work_order_collect_cost,
    w.parts_cost AS work_order_parts_cost,
    (pc.community_name || ' ' || h.door_number || ' ' || r.room_number) AS work_order_address,
    (
      c.has_core_fields
      AND c.snapshot_bill_amount IS NOT NULL
      AND (NOT c.has_collect_cost OR c.snapshot_collect_cost IS NOT NULL)
      AND (NOT c.has_parts_cost OR c.snapshot_parts_cost IS NOT NULL)
    ) AS is_verifiable,
    (
      c.approval_store_id = w.store_id
      AND c.snapshot_responsibility = w.responsibility::text
      AND c.snapshot_direction = CASE WHEN w.responsibility = 'TENANT' THEN 'RECEIVABLE' ELSE 'PAYABLE' END
      AND c.snapshot_bill_amount = CASE WHEN w.responsibility = 'TENANT'
        THEN (CASE WHEN w.collect_cost > 0 THEN w.collect_cost ELSE w.parts_cost END)
        ELSE (CASE WHEN w.parts_cost > 0 THEN w.parts_cost ELSE w.collect_cost END)
      END
      AND c.snapshot_address = (pc.community_name || ' ' || h.door_number || ' ' || r.room_number)
      AND (NOT c.has_store_id OR c.snapshot_store_id = w.store_id::text)
      AND (NOT c.has_room_id OR c.snapshot_room_id = w.room_id::text)
      AND (NOT c.has_order_no OR c.snapshot_order_no = w.order_no)
      AND (NOT c.has_collect_cost
        OR (c.snapshot_collect_cost IS NOT NULL AND c.snapshot_collect_cost = w.collect_cost))
      AND (NOT c.has_parts_cost
        OR (c.snapshot_parts_cost IS NOT NULL AND c.snapshot_parts_cost = w.parts_cost))
      AND (NOT c.has_approval_id OR c.snapshot_approval_id = c.approval_id::text)
    ) AS is_verified
  FROM candidate c
  JOIN public.repair_work_orders w
    ON w.company_id = c.company_id AND w.id = c.work_order_id
  JOIN public.rooms r
    ON r.company_id = w.company_id AND r.id = w.room_id
  JOIN public.housings h
    ON h.company_id = r.company_id AND h.id = r.housing_id
  JOIN public.property_communities pc
    ON pc.company_id = h.company_id AND pc.id = h.community_id
),
unverifiable AS (
  SELECT DISTINCT work_order_id
  FROM evaluated
  WHERE NOT is_verifiable
),
verified_unique AS (
  SELECT work_order_id, MIN(approval_id::text)::uuid AS approval_id
  FROM evaluated
  WHERE is_verified
    AND work_order_id NOT IN (SELECT work_order_id FROM unverifiable)
  GROUP BY work_order_id
  HAVING COUNT(*) = 1
)
UPDATE public.repair_work_orders w
SET credit_post_approval_id = m.approval_id
FROM verified_unique m
WHERE w.id = m.work_order_id
  AND w.credit_post_status = 'PENDING_POST'
  AND w.credit_post_approval_id IS NULL
  AND w.finance_bill_id IS NULL
  AND w.deleted_at IS NULL;

COMMIT;