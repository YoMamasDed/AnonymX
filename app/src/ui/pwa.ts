import { signal } from '@preact/signals';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const installPrompt = signal<BeforeInstallPromptEvent | null>(null);
export const installed = signal(isStandalone());
export const updateWaiting = signal<ServiceWorker | null>(null);

function isStandalone(): boolean {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: minimal-ui)').matches;
  } catch {
    return false;
  }
}

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = installPrompt.value;
  if (!event) return 'unavailable';
 installPrompt.value = null;
  await event.prompt();
  const choice = await event.userChoice;
  return choice.outcome;
}

export function applyUpdate(): void {
  const waiting = updateWaiting.value;
  if (!waiting) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
  waiting.postMessage({ type: 'SKIP_WAITING' });
}

export function askServiceWorkerToPurge(): void {
  navigator.serviceWorker?.controller?.postMessage({ type: 'PURGE_EXPIRED' });
}

interface PeriodicSyncManager {
  register(tag: string, options: { minInterval: number }): Promise<void>;
  getTags(): Promise<string[]>;
}

async function registerPeriodicExpiryCheck(reg: ServiceWorkerRegistration): Promise<void> {
  const periodic = (reg as unknown as { periodicSync?: PeriodicSyncManager }).periodicSync;
  if (!periodic) return;
  try {
    const tags = await periodic.getTags();
    if (!tags.includes('ax-expiry')) await periodic.register('ax-expiry', { minInterval: 12 * 3600_000 });
  } catch {
  }
}

export function setupPwa(onUpdate?: () => void): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt.value = e as BeforeInstallPromptEvent;
  });
  window.addEventListener('appinstalled', () => {
    installPrompt.value = null;
    installed.value = true;
  });

  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;

  const track = (reg: ServiceWorkerRegistration) => {
    const waiting = () => {
      if (reg.waiting && navigator.serviceWorker.controller) {
        updateWaiting.value = reg.waiting;
        onUpdate?.();
      }
    };
    waiting();
    reg.addEventListener('updatefound', () => {
      const incoming = reg.installing;
      incoming?.addEventListener('statechange', () => {
        if (incoming.state === 'installed') waiting();
      });
    });
  };

  navigator.serviceWorker
    .register('./sw.js', { scope: './', updateViaCache: 'none' })
    .then((reg) => {
      track(reg);
      void registerPeriodicExpiryCheck(reg);
      setInterval(() => void reg.update().catch(() => undefined), 6 * 3600_000);
    })
    .catch(() => undefined);
}
