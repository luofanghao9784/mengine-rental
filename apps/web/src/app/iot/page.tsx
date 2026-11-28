'use client';

import React, { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/app-shell';
import { CollectorTab } from '@/components/iot/collector-tab';
import { IotTabStrip } from '@/components/iot/iot-toolbar';
import { LockTab } from '@/components/iot/lock-tab';
import { MeterTab } from '@/components/iot/meter-tab';
import { isMeterKind, type HardwareTabCode } from '@/components/iot/iot-shared';

function HardwareTabs({ initialTab, roomId }: { initialTab: HardwareTabCode; roomId?: string }) {
  const [tab, setTab] = useState(initialTab);
  const [filterRoom, setFilterRoom] = useState(roomId);
  return (
    <div className="mw-saas-sheet">
      <h1 className="sr-only">智能硬件</h1>
      <div className="mw-saas-sheet-toolbar">
        <IotTabStrip active={tab} onChange={setTab} />
      </div>
      {tab === 'SMART_LOCK' && <LockTab />}
      {isMeterKind(tab) && (
        <MeterTab key={`${tab}:${filterRoom ?? ''}`} kind={tab} roomId={filterRoom} onClearRoom={() => setFilterRoom(undefined)} />
      )}
      {tab === 'GATEWAY_COLLECTOR' && <CollectorTab />}
    </div>
  );
}

function HardwareRoute() {
  const params = useSearchParams();
  const roomId = params.get('roomId') ?? undefined;
  const tab = params.get('tab');
  const initialTab = isMeterKind(tab) ? tab : roomId ? 'ELECTRICITY_METER' : 'SMART_LOCK';
  return <HardwareTabs key={`${initialTab}:${roomId ?? ''}`} initialTab={initialTab} roomId={roomId} />;
}

export default function IotPage() {
  return (
    <AppShell>
      <Suspense>
        <HardwareRoute />
      </Suspense>
    </AppShell>
  );
}
