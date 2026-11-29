'use client';

import React, { useState } from 'react';
import { PATROL_DEFAULT_CHECK_ITEMS, PATROL_ITEM_CATEGORIES, PATROL_ROOM_ITEM_PRESET, type PatrolItemCategory } from './patrol-types';

interface EditableCheckItem {
  id: number;
  itemName: string;
  category: PatrolItemCategory;
}

function initialItems(): EditableCheckItem[] {
  return PATROL_DEFAULT_CHECK_ITEMS.map((item, index) => ({ id: index + 1, ...item }));
}

/**
 * 巡房事项配置。字段、默认检查内容与分类按全房通 9.3 采集原文铺出。
 * 采集时未保存，这里确认只关闭弹窗，不伪造保存成功结果。
 */
export function PatrolItemsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [itemName, setItemName] = useState(PATROL_ROOM_ITEM_PRESET);
  const [photoRequired, setPhotoRequired] = useState(false);
  const [videoRequired, setVideoRequired] = useState(false);
  const [situationRequired, setSituationRequired] = useState(false);
  const [items, setItems] = useState<EditableCheckItem[]>(initialItems);
  const [nextId, setNextId] = useState(PATROL_DEFAULT_CHECK_ITEMS.length + 1);

  if (!open) return null;

  const addItem = () => {
    setItems((current) => [...current, { id: nextId, itemName: '', category: '维修类' }]);
    setNextId((current) => current + 1);
  };

  const removeItem = (id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  };

  const moveItem = (index: number, offset: -1 | 1) => {
    setItems((current) => {
      const target = index + offset;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  return (
    <dialog open className="mw-qft-dialog" data-testid="patrol-items-dialog">
      <form
        className="flex max-h-[86vh] w-[760px] max-w-[96vw] flex-col gap-3 overflow-auto p-5"
        onSubmit={(event) => {
          event.preventDefault();
          onClose();
        }}
      >
        <h2 className="text-[15px] font-semibold text-[#191b2e]">巡房事项</h2>
        <div className="flex items-center justify-between gap-3">
          <label className="flex flex-1 flex-col gap-1 text-[12px] text-[#526077]">
            事项名称
            <input
              className="mw-input"
              data-testid="patrol-items-name"
              aria-label="事项名称"
              placeholder="请输入"
              value={itemName}
              onChange={(event) => setItemName(event.target.value)}
            />
          </label>
          <button type="button" className="mw-btn mw-btn-outline" onClick={addItem}>
            添加巡房事项
          </button>
        </div>

        <div className="flex flex-wrap gap-4 text-[12px] text-[#526077]">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              role="switch"
              data-testid="patrol-items-photo-required"
              aria-label="巡检照片必填"
              checked={photoRequired}
              onChange={(event) => setPhotoRequired(event.target.checked)}
            />
            巡检照片必填
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              role="switch"
              data-testid="patrol-items-video-required"
              aria-label="需上传视频"
              checked={videoRequired}
              onChange={(event) => setVideoRequired(event.target.checked)}
            />
            需上传视频
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              role="switch"
              data-testid="patrol-items-situation-required"
              aria-label="巡检情况必填"
              checked={situationRequired}
              onChange={(event) => setSituationRequired(event.target.checked)}
            />
            巡检情况必填
          </label>
        </div>

        <table className="mw-qft-table">
          <thead>
            <tr>
              <th>检查内容</th>
              <th>分类</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, index) => (
              <tr key={item.id} data-testid="patrol-items-row">
                <td>
                  <input
                    className="mw-input"
                    aria-label={`检查内容${index + 1}`}
                    placeholder="请输入内容"
                    maxLength={20}
                    value={item.itemName}
                    onChange={(event) =>
                      setItems((current) => current.map((row) => (row.id === item.id ? { ...row, itemName: event.target.value } : row)))
                    }
                  />
                </td>
                <td>
                  <select
                    className="mw-input"
                    aria-label={`分类${index + 1}`}
                    value={item.category}
                    onChange={(event) =>
                      setItems((current) =>
                        current.map((row) => (row.id === item.id ? { ...row, category: event.target.value as PatrolItemCategory } : row)),
                      )
                    }
                  >
                    {PATROL_ITEM_CATEGORIES.map((category) => (
                      <option key={category} value={category}>
                        {category}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="whitespace-nowrap">
                  <button type="button" className="mw-qft-btn-more" aria-label={`添加第${index + 1}行`} onClick={addItem}>
                    ⊕
                  </button>
                  <button type="button" className="mw-qft-btn-more" aria-label={`删除第${index + 1}行`} onClick={() => removeItem(item.id)}>
                    ⊖
                  </button>
                  <button type="button" className="mw-qft-btn-more" aria-label={`上移第${index + 1}行`} onClick={() => moveItem(index, -1)}>
                    上移
                  </button>
                  <button type="button" className="mw-qft-btn-more" aria-label={`下移第${index + 1}行`} onClick={() => moveItem(index, 1)}>
                    下移
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <button type="button" className="self-start text-[12px] text-[#526077]">
          展开
        </button>

        <div className="flex justify-end gap-2">
          <button type="button" className="mw-btn mw-btn-outline" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="mw-btn mw-btn-primary">
            确认
          </button>
        </div>
      </form>
    </dialog>
  );
}
