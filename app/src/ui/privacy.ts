/**
 * Difese dell'interfaccia contro sguardi e catture indesiderate:
 *  - la tenda di privacy (vedi `curtainMode`);
 *  - il blocco automatico: dopo N minuti in secondo piano l'account standard si
 *    chiude e serve di nuovo la password. Un account ospite non si blocca (non
 *    avrebbe modo di rientrare senza il token), né il blocco vale se N = 0.
 *
 * LIMITE ONESTO: un'app web non può impedire gli screenshot del sistema (non
 * esiste FLAG_SECURE per le PWA). La tenda riduce l'esposizione nelle anteprime
 * e quando la finestra non è in primo piano; non è una protezione assoluta.
 */

import { autoLockMinutes, callInfo, curtainMode, curtainVisible, session, signOut } from './state';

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

/** Una chiamata in corso non si interrompe per il blocco automatico: si riprova a chiamata finita. */
function tryLock(): void {
  if (callInfo.value) {
    lockTimer = setTimeout(tryLock, 30_000);
    return;
  }
  void signOut();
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
  // I timer possono essere sospesi dal sistema mentre l'app è in secondo piano: ricontrolliamo con l'orologio.
  if (lockable() && away >= autoLockMinutes.value * 60_000 && !callInfo.value) {
    void signOut();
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
