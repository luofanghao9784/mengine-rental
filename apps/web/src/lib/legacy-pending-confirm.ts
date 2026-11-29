export type LegacyPendingFlow = '延期' | '转租' | '原条件换房';

/** 旧内部实现不能继续提交时，统一只提示待采集并关闭。 */
export function legacyPendingConfirmNotice(flow: LegacyPendingFlow): string {
  if (flow === '延期') {
    return '全房通「延期」办理表单待采集，本次未提交；合同到期日、租金与门锁均未变更。';
  }
  if (flow === '转租') {
    return '全房通「转租」办理表单待采集，本次未提交；房间、合同与转租状态均未变更。';
  }
  return '全房通「原条件换房」差异表单待采集，本次未提交；未发起换房、未迁移房间或门锁权限。';
}