'use client';

import React, { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { getFormCloseAction } from './qft-list-interactions';

interface QftFormDialogProps {
  open: boolean;
  title: string;
  dirty: boolean;
  busy?: boolean;
  steps?: ReactNode;
  children: ReactNode;
  actions?: (requestClose: () => void) => ReactNode;
  onClose: () => void;
}

export function QftFormDialog(props: QftFormDialogProps) {
  if (!props.open) return null;
  return <QftFormDialogSession {...props} />;
}

function QftFormDialogSession({ title, dirty, busy = false, steps, children, actions, onClose }: QftFormDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const confirmTitleId = useId();
  const lastFocusRef = useRef<HTMLElement | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  useEffect(() => {
    if (confirming) {
      continueRef.current?.focus();
    } else {
      lastFocusRef.current?.focus();
      lastFocusRef.current = null;
    }
  }, [confirming]);

  const requestClose = () => {
    const action = getFormCloseAction(dirty, busy);
    if (action === 'close') onClose();
    if (action === 'confirm') {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && dialogRef.current?.contains(focused)) {
        lastFocusRef.current = focused;
      }
      setConfirming(true);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={confirming ? confirmTitleId : titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (confirming) setConfirming(false);
        else requestClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !confirming) requestClose();
      }}
      className="m-auto max-h-[92dvh] w-[calc(100%_-_2rem)] max-w-6xl overflow-hidden rounded-2xl border border-[var(--mw-border)] bg-white text-[var(--mw-ink)] shadow-2xl backdrop:bg-[#191b2e]/40"
    >
      <div className={`relative flex max-h-[calc(92dvh-2px)] flex-col ${confirming ? 'min-h-48' : ''}`}>
        <div inert={confirming} className="flex min-h-0 flex-col">
          <header className="flex items-center justify-between gap-3 border-b border-[var(--mw-border)] px-5 py-3">
            <h2 id={titleId} className="text-base font-semibold">{title}</h2>
            <button type="button" disabled={busy} aria-label="关闭表单" onClick={requestClose} className="rounded-lg p-1 hover:bg-[var(--mw-canvas)] disabled:opacity-40">
              <X className="h-4 w-4" />
            </button>
          </header>
          {steps && <div className="shrink-0 border-b border-[var(--mw-border)] px-5 py-3">{steps}</div>}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">{children}</div>
          {actions && <footer className="flex shrink-0 justify-end gap-2 border-t border-[var(--mw-border)] px-5 py-3">{actions(requestClose)}</footer>}
        </div>
        {confirming && (
          <div className="absolute inset-0 grid place-items-center bg-[#191b2e]/30 p-4">
            <div className="mw-card w-full max-w-md space-y-3 bg-white p-5">
              <h3 id={confirmTitleId} className="font-semibold">放弃未保存的更改？</h3>
              <p className="text-sm text-[var(--mw-ink-2)]">关闭后，本次填写的内容将丢失。</p>
              <div className="flex justify-end gap-2 text-sm">
                <button ref={continueRef} type="button" onClick={() => setConfirming(false)} className="mw-btn-secondary px-3 py-1.5">继续编辑</button>
                <button type="button" disabled={busy} onClick={onClose} className="mw-btn-primary px-3 py-1.5 disabled:opacity-40">放弃更改</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}

export function QftFormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-[var(--mw-border)] p-4">
      <h3 className="mb-3 text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}
