'use client';

import React, { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { PatrolPlanTab } from '@/components/patrol/patrol-plan-tab';
import { PatrolTaskTab } from '@/components/patrol/patrol-task-tab';

export default function PatrolPage() {
  const [tab, setTab] = useState<'tasks' | 'plans'>('tasks');
  return (
    <AppShell>
      <div className="mw-saas-sheet">
        <h1 className="sr-only">巡房管理</h1>
        <div className="mw-saas-sheet-toolbar">
          <button type="button" data-testid="patrol-tab-tasks" className={tab === 'tasks' ? 'mw-btn mw-btn-primary' : 'mw-btn mw-btn-outline'} onClick={() => setTab('tasks')}>
            巡房任务
          </button>
          <button type="button" data-testid="patrol-tab-plans" className={tab === 'plans' ? 'mw-btn mw-btn-primary' : 'mw-btn mw-btn-outline'} onClick={() => setTab('plans')}>
            巡房计划
          </button>
        </div>
        {tab === 'tasks' ? <PatrolTaskTab /> : <PatrolPlanTab />}
      </div>
    </AppShell>
  );
}
