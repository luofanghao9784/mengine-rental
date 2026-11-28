'use client';

import React, { useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { CollectorTab } from '@/components/iot/collector-tab';
import { IotTabStrip } from '@/components/iot/iot-toolbar';
import { LockTab } from '@/components/iot/lock-tab';
import { MeterTab } from '@/components/iot/meter-tab';
import type { HardwareTabCode } from '@/components/iot/iot-shared';

export default function IotPage() {
  const [tab, setTab] = useState<HardwareTabCode>('SMART_LOCK');
  return (
    <AppShell>
      <div className="mw-saas-sheet">
        <h1 className="sr-only">智能硬件</h1>
        <div className="mw-saas-sheet-toolbar">
          <IotTabStrip active={tab} onChange={setTab} />
        </div>
        {tab === 'SMART_LOCK' ? <LockTab /> : null}
        {tab === 'ELECTRICITY_METER' ? <MeterTab kind="ELECTRICITY_METER" /> : null}
        {tab === 'COLD_WATER_METER' ? <MeterTab kind="COLD_WATER_METER" /> : null}
        {tab === 'HOT_WATER_METER' ? <MeterTab kind="HOT_WATER_METER" /> : null}
        {tab === 'GATEWAY_COLLECTOR' ? <CollectorTab /> : null}
      </div>
    </AppShell>
  );
}
