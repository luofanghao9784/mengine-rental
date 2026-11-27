'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { MengineLogo } from '../mengine-logo';

interface SubMenuItem {
  label: string;
  href: string;
  separated?: boolean;
  match: (pathname: string, search: URLSearchParams) => boolean;
}

export interface WorkspaceModule {
  key: string;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  defaultHref?: string;
  show: boolean;
  matchPath: (pathname: string) => boolean;
  subItems: SubMenuItem[];
}

export function WorkspaceNavigation({ modules, pathname, searchParams }: {
  modules: WorkspaceModule[];
  pathname: string;
  searchParams: URLSearchParams;
}) {
  const [flyout, setFlyout] = useState<{ key: string; top: number; focusFirst: boolean } | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const activeKey = modules.find((module) => module.matchPath(pathname))?.key;
  const openModule = modules.find((module) => module.key === flyout?.key);

  const cancelHide = () => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
  };

  const scheduleHide = () => {
    cancelHide();
    timeoutRef.current = setTimeout(() => {
      if (!menuRef.current?.contains(document.activeElement)) setFlyout(null);
    }, 160);
  };

  const show = (module: WorkspaceModule, trigger: HTMLButtonElement, focusFirst = false) => {
    cancelHide();
    triggerRef.current = trigger;
    setFlyout({ key: module.key, top: trigger.getBoundingClientRect().top, focusFirst });
  };

  useEffect(() => {
    if (flyout?.focusFirst) menuRef.current?.querySelector('a')?.focus();
  }, [flyout]);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  useEffect(() => {
    setFlyout(null);
  }, [pathname, searchParams]);

  const closeOnEscape = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape' && flyout) {
      event.preventDefault();
      triggerRef.current?.focus();
      setFlyout(null);
    }
  };

  return (
    <>
      <aside className="sticky top-0 z-40 flex h-dvh w-[60px] shrink-0 flex-col border-r border-[var(--mw-border)] bg-white/90">
        <Link
          href="/dashboard"
          aria-label="Mengine 租住 · 回到首页"
          className="flex h-[46px] shrink-0 items-center justify-center border-b border-[var(--mw-border)] hover:bg-[var(--mw-canvas)]"
        >
          <MengineLogo className="h-7 w-7" />
        </Link>
        <nav aria-label="一级导航" className="mw-no-scrollbar flex-1 space-y-0.5 overflow-y-auto p-1.5">
          {modules.map((module) => {
            const Icon = module.icon;
            const isOpen = flyout?.key === module.key;
            const className = `mx-auto flex h-11 w-[46px] flex-col items-center justify-center gap-0.5 rounded-[10px] text-[10.5px] font-medium transition ${
              activeKey === module.key
                ? 'bg-[var(--mw-selected-bg)] font-semibold text-[var(--mw-selected-ink)]'
                : 'text-[var(--mw-ink-2)] hover:bg-[var(--mw-surface-muted)]'
            }`;
            const content = <><Icon className="h-4 w-4" /><span>{module.shortLabel}</span></>;

            if (module.subItems.length) {
              return (
                <button
                  key={module.key}
                  type="button"
                  title={module.label}
                  aria-label={module.label}
                  className={className}
                  aria-expanded={isOpen}
                  aria-controls={isOpen ? menuId : undefined}
                  data-active={activeKey === module.key || undefined}
                  onMouseEnter={(event) => show(module, event.currentTarget)}
                  onMouseLeave={scheduleHide}
                  onClick={(event) => show(module, event.currentTarget, true)}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                      event.preventDefault();
                      show(module, event.currentTarget, true);
                    }
                    closeOnEscape(event);
                  }}
                >
                  {content}
                </button>
              );
            }

            return module.defaultHref ? (
              <Link
                key={module.key}
                href={module.defaultHref}
                title={module.label}
                aria-label={module.label}
                aria-current={activeKey === module.key ? 'page' : undefined}
                className={className}
                onMouseEnter={() => setFlyout(null)}
              >
                {content}
              </Link>
            ) : (
              <button key={module.key} type="button" disabled title={module.label} aria-label={module.label} className={`${className} opacity-50`}>
                {content}
              </button>
            );
          })}
        </nav>
      </aside>

      {openModule && flyout && (
        <div
          id={menuId}
          ref={menuRef}
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFlyout(null);
          }}
          onKeyDown={closeOnEscape}
          style={{ top: Math.min(flyout.top, Math.max(4, window.innerHeight - (openModule.subItems.length * 31 + 58))) }}
          className="fixed left-[60px] z-50 max-h-[calc(100dvh-8px)] overflow-y-auto pl-1.5"
        >
          <nav aria-label={openModule.label} className="mw-popover w-44 p-2 text-[12px]">
            <div className="mb-1.5 border-b border-[var(--mw-border)] px-2 pb-1.5 font-semibold">{openModule.label}</div>
            {openModule.subItems.map((sub) => {
              const active = sub.match(pathname, searchParams);
              return (
                <div key={sub.href} className={sub.separated ? 'mt-1.5 border-t border-[var(--mw-border)] pt-1.5' : undefined}>
                  <Link
                    href={sub.href}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setFlyout(null)}
                    className={`block rounded-[7px] px-2.5 py-1.5 ${
                      active
                        ? 'bg-[var(--mw-selected-bg)] font-semibold text-[var(--mw-selected-ink)]'
                        : 'text-[var(--mw-ink-2)] hover:bg-[var(--mw-surface-muted)]'
                    }`}
                  >
                    {sub.label}
                  </Link>
                </div>
              );
            })}
          </nav>
        </div>
      )}
    </>
  );
}
