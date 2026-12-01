import { vi } from 'vitest';

/** jsdom 缺少 Web Locks。多个标签页共用同一锁，持有者完成后才释放。 */
export function installTestWebLocks() {
  const owners = new Map<string, Promise<void>>();
  vi.stubGlobal('navigator', {
    locks: {
      async request<T>(
        name: string,
        options: { ifAvailable: boolean },
        action: (lock: { name: string } | null) => Promise<T>,
      ): Promise<T> {
        while (owners.has(name)) {
          if (options.ifAvailable) return action(null);
          await owners.get(name);
        }
        let release!: () => void;
        owners.set(name, new Promise<void>((resolve) => { release = resolve; }));
        try {
          return await action({ name });
        } finally {
          owners.delete(name);
          release();
        }
      },
    },
  });
}
