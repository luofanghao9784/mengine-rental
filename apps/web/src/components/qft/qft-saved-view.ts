import { hashKey } from '@tanstack/react-query';
import {
  mergeSavedColumnConfig,
  resolveQftFrozenVisibleColumnKeys,
  type QftRentColumnDef,
} from './qft-rent-columns';

export interface QftSavedViewFilterConfig {
  frozenColCount?: number;
  [key: string]: unknown;
}

export interface QftSavedViewLike {
  id: string;
  scope?: 'PERSONAL' | 'COMPANY';
  /** POST 响应区分本次插入与幂等命中。 */
  createdNow?: boolean;
  viewName?: string;
  isDefault?: boolean;
  rowHeight?: 'COMPACT' | 'DEFAULT' | 'RELAXED';
  filterConfig?: QftSavedViewFilterConfig;
  columnConfig?: QftRentColumnDef[];
  updatedAt?: string;
  /** 整数版本号；条件更新只比较它，避免 Date 毫秒与 TIMESTAMPTZ(6) 微秒不等。 */
  version?: number;
}

/**
 * 保存列设置只能命中当前用户的个人视图。
 * 列表接口按 `isDefault desc, sortOrder asc` 返回，首项可能是公司共享视图；
 * 绝不能拿 `savedViews[0]` 去 PUT，否则会把共享配置改成 PERSONAL。
 *
 * 多个个人视图并存时优先默认个人视图，和展示顺序保持一致；否则页面从视图 A
 * 生成草稿却把结果写进视图 B。
 */
export function resolvePersonalSavedView<T extends QftSavedViewLike>(
  views: ReadonlyArray<T> | undefined,
): T | undefined {
  const personalViews = views?.filter((view) => view.scope === 'PERSONAL') ?? [];
  return personalViews.find((view) => view.isDefault) ?? personalViews[0];
}

/**
 * 页面初始展示必须和保存目标一致：优先个人视图（个人默认优先），
 * 没有再退回公司默认或首项。
 *
 * 若把公司默认视图展示给用户、保存却写进个人视图，用户只调行高也会把
 * 个人视图原有的名称、筛选和个人列布局覆盖成公司视图的内容。
 */
export function resolveDefaultSavedView<T extends QftSavedViewLike>(
  views: ReadonlyArray<T> | undefined,
): T | undefined {
  return (
    resolvePersonalSavedView(views) ||
    views?.find((view) => view.isDefault) ||
    views?.[0]
  );
}

export interface QftPersonalColumnViewPayload {
  scope: 'PERSONAL';
  viewName: string;
  isDefault: boolean;
  rowHeight: 'COMPACT' | 'DEFAULT' | 'RELAXED';
  filterConfig: QftSavedViewFilterConfig;
  columnConfig: QftRentColumnDef[];
  /** 更新已有视图时带上读取到的整数版本；服务端据此拒绝过期载荷覆盖新配置。 */
  expectedVersion?: number;
}

/**
 * 只把已采列和用户仍启用的旧列写回，隐藏的未采旧列不再扩散到下次存档。
 *
 * 更新已有个人视图时必须保留它原有的名称、默认标记和筛选条件：
 * - 只改列设置不意味着把非默认个人视图改成默认、改名为「默认房态列」；
 * - `filterConfig` 在原有键上只覆写 `frozenColCount`，不得整份替换。
 */
export function buildPersonalColumnViewPayload(
  draft: {
    columns: QftRentColumnDef[];
    frozenColCount: number;
    rowDensity: 'COMPACT' | 'DEFAULT' | 'RELAXED';
  },
  existingView?: QftSavedViewLike,
): QftPersonalColumnViewPayload {
  const payload: QftPersonalColumnViewPayload = {
    scope: 'PERSONAL',
    viewName: existingView?.viewName?.trim() ? existingView.viewName : '默认房态列',
    isDefault: existingView?.isDefault ?? true,
    rowHeight: draft.rowDensity,
    filterConfig: {
      ...(existingView?.filterConfig ?? {}),
      frozenColCount: draft.frozenColCount,
    },
    columnConfig: draft.columns.filter(
      (column) => !column.pendingCollection || column.visible,
    ),
  };
  if (typeof existingView?.version === 'number') payload.expectedVersion = existingView.version;
  return payload;
}

/**
 * 当前视图列表是否已经成功读取。
 *
 * `undefined` 既可能是请求还没回来，也可能是读取失败；两种情况下都不能打开
 * 或保存列设置，否则会拿默认草稿 POST 出一个新的个人视图，覆盖用户原有配置。
 * 读取成功但没有个人视图时接口返回 `[]`，此时才允许保存并新建。
 */
export function canOpenQftColumnSettings(
  views: ReadonlyArray<QftSavedViewLike> | undefined,
): boolean {
  return views !== undefined;
}

/**
 * 临时个人视图身份必须按「企业 + 成员 + 视图类型」隔离。
 *
 * 仅凭 viewCode 清理会让企业 A 新建的个人视图 id 在企业 B 的同业态列表里
 * 继续生效；合并逻辑再把它追加进 B 的列表后，保存会把 PUT 发到 A 的记录上。
 */
export interface QftColumnViewIdentityScope {
  companyId?: string | null;
  memberId?: string | null;
  viewCode: string;
}

export function qftColumnViewIdentityKey(scope: QftColumnViewIdentityScope): string {
  return [scope.companyId ?? '', scope.memberId ?? '', scope.viewCode].join('::');
}

export type QftColumnViewSaveTarget =
  | { method: 'PUT'; viewId: string }
  | { method: 'POST' };

/**
 * 视图列表未就绪（undefined）时没有保存目标，调用方不得发请求。
 *
 * 只有接口成功返回空数组（`[]`）才允许 POST 新建个人视图。若列表里已有
 * 公司共享视图但没有个人视图，同样不发 POST/PUT：
 * - 不能把公司共享视图改写成个人视图（PUT 到公司视图 id）；
 * - 也不能在现有共享配置之上再叠一条个人视图，产品口径是「空数组才允许新建」。
 */
export function resolveQftColumnViewSaveTarget<T extends QftSavedViewLike>(
  views: ReadonlyArray<T> | undefined,
): QftColumnViewSaveTarget | null {
  if (views === undefined) return null;
  const personalView = resolvePersonalSavedView(views);
  if (personalView) return { method: 'PUT', viewId: personalView.id };
  // 只有空数组才允许新建；仅含公司共享视图时明确阻止请求。
  return views.length === 0 ? { method: 'POST' } : null;
}

/**
 * 列设置弹层打开时的保存目标快照：视图 ID 与当时版本必须一起绑定。
 *
 * 保存时不得用最新列表重新选目标：若期间另一处改了默认个人视图，旧草稿
 * 只能写回打开时那条视图；若同一视图已被更新，草稿携带的旧版本应得到 409，
 * 不能借用最新列表里的新版本绕过冲突。
 */
export interface QftColumnViewSaveBinding {
  target: QftColumnViewSaveTarget | null;
  /** 打开时读取到的个人视图快照（含名称、筛选和整数版本）。 */
  view?: QftSavedViewLike;
}

export function captureQftColumnViewSaveBinding<T extends QftSavedViewLike>(
  views: ReadonlyArray<T> | undefined,
  latestKnownView?: QftSavedViewLike,
): QftColumnViewSaveBinding {
  const target = resolveQftColumnViewSaveTarget(views);
  const personalView = resolvePersonalSavedView(views);
  const known =
    target?.method === 'PUT' &&
    personalView?.id === target.viewId &&
    latestKnownView?.id === target.viewId &&
    (latestKnownView.version ?? -1) > (personalView.version ?? -1)
      ? latestKnownView
      : undefined;
  return {
    target,
    view:
      target?.method === 'PUT' && personalView?.id === target.viewId
        ? known ?? personalView
        : undefined,
  };
}

/**
 * 当前身份应该展示的列布局。savedViews 为空 / 没有个人视图 / columnConfig
 * 为空时一律回到当前业态的默认列、默认行高和默认冻结数，不能沿用上一企业
 * 遗留的 `rowHeight` / `frozenColCount`，否则 B 首次保存会把 A 的偏好落库。
 */
export function resolveQftColumnViewLayout(
  savedViews: ReadonlyArray<QftSavedViewLike> | undefined,
  baseColumns: QftRentColumnDef[],
): {
  columns: QftRentColumnDef[];
  rowHeight: 'COMPACT' | 'DEFAULT' | 'RELAXED';
  frozenColCount: number;
} {
  const def = resolveDefaultSavedView(savedViews);
  const hasSavedColumns =
    Boolean(def) && Array.isArray(def?.columnConfig) && (def?.columnConfig?.length ?? 0) > 0;
  return {
    columns: hasSavedColumns
      ? mergeSavedColumnConfig(baseColumns, def?.columnConfig)
      : baseColumns,
    rowHeight: def?.rowHeight ?? 'COMPACT',
    frozenColCount:
      typeof def?.filterConfig?.frozenColCount === 'number' &&
      Number.isFinite(def.filterConfig.frozenColCount)
        ? Math.max(0, Math.min(5, Math.trunc(def.filterConfig.frozenColCount)))
        : 2,
  };
}

/**
 * 首次保存可能在请求返回前被取消：此时不能把草稿写回页面，但必须记住
 * 服务端新建记录的身份，否则下次保存会按缓存的 `[]` 再 POST 出第二条个人视图。
 * 把新建记录并入保存用的视图列表（仅在确实没有个人视图时）。
 */
export function resolveQftColumnViewsForSave(
  views: ReadonlyArray<QftSavedViewLike> | undefined,
  createdPersonalView: QftSavedViewLike | undefined,
): ReadonlyArray<QftSavedViewLike> | undefined {
  if (views === undefined) return undefined;
  if (!createdPersonalView) return views;
  if (resolvePersonalSavedView(views)) return views;
  // 临时个人视图 id 只用于衔接「首次创建后仍缓存的空数组」。
  // 非空列表（尤其只有公司共享视图时）不得追加临时 id，否则会向它发 PUT，
  // 绕过「仅有公司视图零写请求」的产品口径。
  if (views.length > 0) return views;
  return [createdPersonalView];
}

/** 带身份校验的新建记录引用；身份不匹配时视同没有临时记录。 */
export interface QftCreatedPersonalViewRef {
  identityKey: string;
  view: QftSavedViewLike;
}

/**
 * 只有临时新建记录与当前「企业 + 成员 + 视图类型」完全匹配才并入保存列表。
 * 切企业 / 切成员 / 切业态后，旧身份的个人视图 id 不得参与保存，
 * 否则仅有公司共享视图的企业 B 也会收到 PUT。
 */
export function resolveQftColumnViewsForIdentity(
  views: ReadonlyArray<QftSavedViewLike> | undefined,
  createdPersonalView: QftCreatedPersonalViewRef | undefined,
  identity: QftColumnViewIdentityScope,
): ReadonlyArray<QftSavedViewLike> | undefined {
  const identityKey = qftColumnViewIdentityKey(identity);
  return resolveQftColumnViewsForSave(
    views,
    createdPersonalView?.identityKey === identityKey
      ? createdPersonalView.view
      : undefined,
  );
}

/** 页面保存会话：记录当前身份下新建的个人视图 id，以及尚未返回的创建请求。 */
export interface QftPersonalViewSaveSession {
  /**
   * 会话代号：切换企业 / 成员 / viewCode 时清空会话并递增。
   * 在途响应和等待者都凭它失效，不能把旧身份的新建 id 写回已清空的会话。
   */
  epoch: number;
  created?: QftCreatedPersonalViewRef;
  pendingCreation?: {
    identityKey: string;
    promise: Promise<QftColumnViewSaveOutcome | null>;
  };
  /** 同身份保存排队：后到的保存不能早于先到的保存落库。 */
  saveTail?: {
    identityKey: string;
    promise: Promise<void>;
  };
  /** 最近一次成功保存后的视图记录，用于后续保存复用名称、筛选与版本号。 */
  lastSaved?: QftCreatedPersonalViewRef;
}

export function createQftPersonalViewSaveSession(): QftPersonalViewSaveSession {
  return { epoch: 0 };
}

export function clearQftPersonalViewSaveSession(session: QftPersonalViewSaveSession): void {
  // 先递增代号：晚到的成功回调与等待中的保存都会因此放弃写回 / 发送。
  session.epoch += 1;
  delete session.created;
  delete session.pendingCreation;
  delete session.saveTail;
  delete session.lastSaved;
}

/**
 * 视图列表刷新只同步服务端已知的个人视图引用，不递增 epoch、不清保存队列。
 *
 * 刷新后含个人视图并不代表身份切换；在途 PUT 的排队者仍在同一身份下，
 * 不能被误判为身份已变。真正清空会话只发生在企业 / 成员 / viewCode 变化
 * 或页面卸载时。
 */
export function synchronizeQftPersonalViewSaveSession(
  session: QftPersonalViewSaveSession,
  views: ReadonlyArray<QftSavedViewLike> | undefined,
  identity: QftColumnViewIdentityScope,
): void {
  if (!session.created || !views?.length) return;
  // 刷新只能作废旧引用。创建的来源和初始版本都只能来自本页的 POST 响应。
  if (session.created.identityKey !== qftColumnViewIdentityKey(identity) ||
      resolvePersonalSavedView(views)?.id !== session.created.view.id) {
    delete session.created;
  }
}

/** 等待期间身份已切换：本次保存必须放弃，不能带新凭据去写旧视图 id。 */
export class QftColumnViewIdentityChangedError extends Error {
  constructor() {
    super('身份已切换，已取消本次列设置保存');
    this.name = 'QftColumnViewIdentityChangedError';
  }
}

export interface QftPersonalViewSaveOptions {
  /**
   * 真正发送写请求前的身份复核。调用方传入「当前企业 + 成员 + viewCode」，
   * 与本次保存身份不一致时直接放弃，避免用切换后的凭据向旧视图发 PUT。
   */
  getCurrentIdentityKey?: () => string;
  /**
   * 登录会话代号复核。切企时令牌与身份在同一同步步骤里换新，但页面 profile
   * 要等下一次渲染才更新；只核对 profile 组成的 identityKey 会留下「A 身份 +
   * B 凭据」的窗口。会话代号在换令牌时立即递增，能挡住这段窗口。
   */
  getCurrentSessionEpoch?: () => number;
  /**
   * 等待队列期间读取最新的视图列表。入队时列表可能是 `[]`，等待期间刷新成
   * 仅含公司视图时，等待者必须按最新列表重新判断，不能拿旧空数组继续 POST。
   */
  getCurrentViews?: () => ReadonlyArray<QftSavedViewLike> | undefined;
  /**
   * 弹层打开时绑定的保存目标与视图版本。提供后不再按最新列表重选目标，
   * 旧草稿只能写回原视图、携带原版本，冲突由服务端 409 暴露。
   */
  binding?: QftColumnViewSaveBinding;
}

/**
 * 保存个人列设置，并按身份串行化首次创建与后续写入。
 *
 * 场景 1：首次 POST 尚未返回时用户取消、重开并再次保存。第二次保存必须等待
 * 同一个身份下正在进行的创建请求，拿到返回的 id 后改走 PUT，不能按缓存的
 * 空数组再发一次 POST。
 *
 * 场景 2：首次 POST 完成后多个等待者同时 PUT 同一 ID。服务端整份替换配置，
 * 先发后到的旧载荷会覆盖最新配置；这里按调用顺序排队，保证后发起的保存
 * 最后落库，并在每次保存后记住服务端返回的版本号供下一次带条件更新。
 */
export async function savePersonalColumnViewForIdentity(
  session: QftPersonalViewSaveSession,
  identity: QftColumnViewIdentityScope,
  views: ReadonlyArray<QftSavedViewLike> | undefined,
  draft: {
    columns: QftRentColumnDef[];
    frozenColCount: number;
    rowDensity: 'COMPACT' | 'DEFAULT' | 'RELAXED';
  },
  send: QftColumnViewSend,
  options?: QftPersonalViewSaveOptions,
): Promise<QftColumnViewSaveOutcome | null> {
  const identityKey = qftColumnViewIdentityKey(identity);
  const epoch = session.epoch;
  const sessionEpoch = options?.getCurrentSessionEpoch?.();
  const isCurrent = () =>
    session.epoch === epoch &&
    (options?.getCurrentIdentityKey
      ? options.getCurrentIdentityKey() === identityKey
      : true) &&
    (options?.getCurrentSessionEpoch
      ? options.getCurrentSessionEpoch() === sessionEpoch
      : true);

  if (!isCurrent()) throw new QftColumnViewIdentityChangedError();

  // 同身份保存串行：先记录本次排队，再等待前一笔保存完成。
  const previous = session.saveTail;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  session.saveTail = { identityKey, promise: gate };

  try {
    if (previous && previous.identityKey === identityKey) {
      try {
        await previous.promise;
      } catch {
        // 前一笔失败不影响后一笔继续尝试。
      }
    }
    if (!isCurrent()) throw new QftColumnViewIdentityChangedError();

    // 等待同身份在途创建。首次请求失败后，如果另一个等待者已经发起重试，
    // 继续等待那次重试，保证失败后的重试也走同一条串行链，不会各自 POST。
    while (isCurrent()) {
      const pending = session.pendingCreation;
      if (!pending || pending.identityKey !== identityKey) break;
      try {
        await pending.promise;
      } catch {
        // 失败由发起方处理；这里只负责继续排队。
      }
      if (!isCurrent()) throw new QftColumnViewIdentityChangedError();
      // 发起方在 finally 里清理 pendingCreation；若仍指向同一 promise，
      // 说明它已 settle 但没有新的在途请求，防御性跳出避免死循环。
      if (session.pendingCreation?.promise === pending.promise) break;
    }
    if (!isCurrent()) throw new QftColumnViewIdentityChangedError();

    const viewsForSave = resolveQftColumnViewsForIdentity(
      options?.getCurrentViews ? options.getCurrentViews() : views,
      session.created,
      identity,
    );
    const binding = options?.binding;
    let target: QftColumnViewSaveTarget | null;
    let baseView: QftSavedViewLike | undefined;
    if (binding && !binding.target) return null;
    if (binding?.target?.method === 'PUT') {
      // 弹层打开时已绑定视图 id + 版本：即使最新列表换了默认个人视图，
      // 也不改目标；同一视图的新版本也不会被借来绕过冲突。
      if (!binding.view || binding.view.id !== binding.target.viewId) return null;
      target = binding.target;
      baseView = binding.view;
    } else if (binding?.target?.method === 'POST') {
      if (viewsForSave === undefined) return null;
      const personalForSave = resolvePersonalSavedView(viewsForSave);
      const created =
        session.created?.identityKey === identityKey ? session.created.view : undefined;
      if (personalForSave) {
        // 编辑期间出现了新的个人视图：只有确实是本次会话创建的那条，
        // 才改 PUT；否则不重选目标，避免把旧草稿写进别人的视图。
        if (!created || created.id !== personalForSave.id) return null;
        target = { method: 'PUT', viewId: personalForSave.id };
        baseView = created;
      } else if (viewsForSave.length === 0) {
        target = { method: 'POST' };
      } else {
        // 刷新后只剩公司共享视图：不再按入队时的空数组续写。
        return null;
      }
    } else {
      target = resolveQftColumnViewSaveTarget(viewsForSave);
      if (!target) return null;
      // 上次成功保存返回的视图记录只在 id 与本次 PUT 目标一致时复用，
      // 既保留原名称 / 筛选，也带上最新版本号做条件更新。
      const personalForSave =
        target.method === 'PUT' ? resolvePersonalSavedView(viewsForSave) : undefined;
      const lastSaved = session.lastSaved;
      baseView =
        target.method === 'PUT' &&
        personalForSave &&
        lastSaved?.identityKey === identityKey &&
        lastSaved.view.id === personalForSave.id
          ? lastSaved.view
          : personalForSave;
    }
    if (!target) return null;

    // 真正调用 send 前再复核一次身份：等待期间可能已经切换企业，
    // 此时 apiRequest 会读取新凭据，绝不能拿它去写旧身份的视图 id。
    const guardedSend: QftColumnViewSend = (url, init) => {
      if (!isCurrent()) {
        return Promise.reject(new QftColumnViewIdentityChangedError());
      }
      return send(url, init);
    };
    const savePromise = savePersonalColumnView(
      viewsForSave,
      identity.viewCode,
      draft,
      guardedSend,
      baseView,
      target,
    );
    const tracked = savePromise.then((outcome) => {
      // 会话已清空（身份切换）时不得把晚到的 id 写回，否则新身份会拿它 PUT。
      if (outcome?.savedView && isCurrent()) {
        session.lastSaved = { identityKey, view: outcome.savedView };
        if (outcome.target.method === 'POST' && outcome.savedView.createdNow !== false) {
          session.created = { identityKey, view: outcome.savedView };
        }
      }
      return outcome;
    });
    if (target.method !== 'POST') return await tracked;

    session.pendingCreation = { identityKey, promise: tracked };
    try {
      return await tracked;
    } finally {
      if (session.pendingCreation?.promise === tracked) {
        delete session.pendingCreation;
      }
    }
  } finally {
    release();
    if (session.saveTail?.promise === gate) {
      delete session.saveTail;
    }
  }
}

export type QftColumnViewSend = (
  url: string,
  init: { method: 'PUT' | 'POST'; body: QftPersonalColumnViewPayload },
) => Promise<QftSavedViewLike | undefined>;

export interface QftColumnViewSaveOutcome {
  target: QftColumnViewSaveTarget;
  /** 服务端保存后的记录；POST 时是新建的个人视图，用于同步当前个人视图 id。 */
  savedView?: QftSavedViewLike;
}

/**
 * 读取完成后再决定 PUT 个人视图 / POST 新视图。
 * 未就绪或仅有公司共享视图时返回 null 且绝不调用 `send`，
 * 把「不得用默认草稿覆盖、不得改写公司视图」锁在数据层。
 */
export class QftViewCreateConflict extends Error {
  constructor() {
    super('已有个人视图与本次编辑不同，本次更改未保存。请关闭并重新打开列设置，核对已保存的配置。');
  }
}

export async function savePersonalColumnView(
  views: ReadonlyArray<QftSavedViewLike> | undefined,
  viewCode: string,
  draft: {
    columns: QftRentColumnDef[];
    frozenColCount: number;
    rowDensity: 'COMPACT' | 'DEFAULT' | 'RELAXED';
  },
  send: QftColumnViewSend,
  baseView?: QftSavedViewLike,
  targetOverride?: QftColumnViewSaveTarget | null,
): Promise<QftColumnViewSaveOutcome | null> {
  const target = targetOverride === undefined ? resolveQftColumnViewSaveTarget(views) : targetOverride;
  if (!target) return null;
  const personalView =
    target.method === 'PUT' ? resolvePersonalSavedView(views) : undefined;
  const body = buildPersonalColumnViewPayload(draft, baseView ?? personalView);
  const url =
    target.method === 'PUT'
      ? `/api/v1/views/${viewCode}/${target.viewId}`
      : `/api/v1/views/${viewCode}`;
  const savedView = await send(url, { method: target.method, body });
  if (target.method === 'POST' && savedView?.createdNow === false) {
    // JSONB 不保留对象键顺序，但列数组的顺序是布局的一部分。
    const config = (view: QftSavedViewLike | QftPersonalColumnViewPayload) =>
      hashKey([view.scope, view.viewName, view.isDefault, view.rowHeight, view.filterConfig, view.columnConfig]);
    if (config(savedView) !== config(body)) throw new QftViewCreateConflict();
  }
  return { target, savedView };
}

/**
 * 保存成功提示里的冻结列数必须和弹层「已冻结 N」同源：按表格实际的可见冻结集合
 * 计算，而不是草稿里可能偏大的 frozenColCount（例如只勾了 1 列却填 5）。
 */
export function buildPersonalColumnViewSavedNotice(draft: {
  columns: QftRentColumnDef[];
  frozenColCount: number;
}): string {
  const frozenCount = resolveQftFrozenVisibleColumnKeys(
    draft.columns,
    draft.frozenColCount,
  ).length;
  return `已保存列显示、前 ${frozenCount} 列冻结及行高配置`;
}

/**
 * 保存请求期间用户点了取消（或关闭遮罩）时，成功回调不得再把旧草稿写回页面。
 * 会话号每次打开 / 取消都会递增，只有发起保存时的会话仍然有效才应用结果。
 *
 * 身份 / 登录会话也必须复核：切企后旧请求晚到，即使弹层仍开着（会话号未变），
 * 也不能把 A 企业的列、冻结数和行高应用到 B 的页面并提示保存成功。
 */
export interface QftColumnViewApplyGuard {
  identityKey?: string;
  getCurrentIdentityKey?: () => string;
  sessionEpoch?: number;
  getCurrentSessionEpoch?: () => number;
}

export function isQftColumnViewIdentityCurrent(guard?: QftColumnViewApplyGuard): boolean {
  if (
    guard?.identityKey !== undefined &&
    guard.getCurrentIdentityKey &&
    guard.getCurrentIdentityKey() !== guard.identityKey
  ) {
    return false;
  }
  if (
    guard?.sessionEpoch !== undefined &&
    guard.getCurrentSessionEpoch &&
    guard.getCurrentSessionEpoch() !== guard.sessionEpoch
  ) {
    return false;
  }
  return true;
}

export function applyPersonalColumnViewIfCurrent(
  session: number,
  getCurrentSession: () => number,
  apply: () => void,
  guard?: QftColumnViewApplyGuard,
): boolean {
  if (session !== getCurrentSession()) return false;
  if (!isQftColumnViewIdentityCurrent(guard)) return false;
  apply();
  return true;
}