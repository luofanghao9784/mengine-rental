'use client';

import React from 'react';
import Link from 'next/link';
import { isMeterKind } from './iot-shared';

export function IotRoomMeterLink({
  roomId, devices,
}: {
  roomId: string;
  devices: readonly { deviceType: string }[];
}) {
  const tab = devices.find(({ deviceType }) => isMeterKind(deviceType))?.deviceType ?? 'ELECTRICITY_METER';
  return (
    <Link
      href={{ pathname: '/iot', query: { roomId, tab } }}
      className="mw-btn-secondary px-3 py-1.5 text-[12px]"
    >
      前往水电充值/抄表
    </Link>
  );
}
