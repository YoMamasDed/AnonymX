import { autoLockMinutes, callInfo, curtainMode, curtainVisible, lockForInactivity, session } from './state';

let hiddenAt: number | null = null;
let lockTimer: ReturnType<typeof setTimeout> | null = null;

function lockable(): boolean {
  const s = session.value;
  return !!s && !s.isGuest && autoLockMinutes.value > 0;
}

function clearLock(): void {
  if (lockTimer) clearTimeout(lockTimer);
  lockTimer = null;
}

function cover(): void {
  if (curtainMode.value !== 'off') curtainVisible.value = true;
}

function uncover(): void {
  curtainVisible.value = false;
}

function tryLock(): void {
  if (callInfo.value) {
    lockTimer = setTimeout(tryLock, 30_000);
    return;
  }
  void lockForInactivity();
}

function onHidden(): void {
  cover();
  hiddenAt ??= Date.now();
  clearLock();
  if (lockable()) lockTimer = setTimeout(tryLock, autoLockMinutes.value * 60_000);
}

function onVisible(): void {
  clearLock();
  const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
  hiddenAt = null;
  if (lockable() && away >= autoLockMinutes.value * 60_000 && !callInfo.value) {
    void lockForInactivity();
    uncover();
    return;
  }
  if (curtainMode.value !== 'blur' || document.hasFocus()) uncover();
}

export function installPrivacyGuards(): () => void {
  const onVisibility = () => (document.visibilityState === 'hidden' ? onHidden() : onVisible());
  const onBlur = () => {
    if (curtainMode.value === 'blur') cover();
  };
  const onFocus = () => {
    if (document.visibilityState === 'visible') onVisible();
  };
  const onPageHide = () => onHidden();
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onFocus);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('pageshow', onFocus);
    clearLock();
  };
}
