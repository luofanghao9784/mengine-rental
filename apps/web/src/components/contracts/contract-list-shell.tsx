'use client';

import React from 'react';

/** 租客 / 房东共用的列表壳。 */
export function ContractListShell({
  rentType,
  children,
}: {
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
  children: React.ReactNode;
}) {
  return <div data-contract-list-shell={rentType}>{children}</div>;
}
