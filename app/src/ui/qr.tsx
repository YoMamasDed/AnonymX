import { useEffect, useMemo, useRef, useState } from 'preact/hooks';

import { inviteLink } from '../core/invite';
import { qrMatrix, qrPath } from '../core/qr';
import { Modal } from './components';
import { Icon } from './icons';

export function appInviteLink(userId: string): string {
  return inviteLink(`${window.location.origin}${window.location.pathname}`, userId);
}

export function QrCode({ text, size = 200, label }: { text: string; size?: number; label: string }) {
  const matrix = useMemo(() => qrMatrix(text, 'M'), [text]);
  const d = useMemo(() => qrPath(matrix, 4), [matrix]);
  const side = matrix.length + 8;
  return (
    <svg class="qr-svg" viewBox={`0 0 ${side} ${side}`} width={size} height={size} role="img" aria-label={label} focusable="false">
      <rect width={side} height={side} fill="#ffffff" />
      <path d={d} fill="#000000" />
    </svg>
  );
}

interface DetectedBarcode {
  rawValue: string;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

function detectorCtor(): BarcodeDetectorCtor | null {
  const ctor = (globalThis as unknown as { BarcodeDetector?: unknown }).BarcodeDetector;
  return typeof ctor === 'function' ? (ctor as BarcodeDetectorCtor) : null;
}

type ScanState = 'starting' | 'scanning' | 'unsupported' | 'denied' | 'nocamera' | 'error';

export function QrScanner({
  title,
  onClose,
  onDetected,
  fallback = "Puoi comunque incollare il link o l'ID nell'apposito campo.",
}: {
  title: string;
  onClose: () => void;
  onDetected: (raw: string) => boolean;
  fallback?: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<ScanState>('starting');
  const [hint, setHint] = useState<string | null>(null);
  const cb = useRef(onDetected);
  cb.current = onDetected;

  useEffect(() => {
    const videoEl = videoRef.current;
    const Ctor = detectorCtor();
    if (!Ctor || !videoEl || !navigator.mediaDevices?.getUserMedia) {
      setState('unsupported');
      return;
    }
    let detector: BarcodeDetectorLike | null = null;
    try {
      detector = new Ctor({ formats: ['qr_code'] });
    } catch {
      try {
        detector = new Ctor();
      } catch {
        detector = null;
      }
    }
    if (!detector) {
      setState('unsupported');
      return;
    }
    const active = detector;
    let stopped = false;
    let timer: number | undefined;
    let stream: MediaStream | null = null;
    const stop = () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      if (stream) stream.getTracks().forEach((t) => t.stop());
      stream = null;
      videoEl.srcObject = null;
    };
    const tick = async () => {
      if (stopped) return;
      if (videoEl.readyState >= 2) {
        let found: DetectedBarcode[] = [];
        try {
          found = await active.detect(videoEl);
        } catch {
          found = [];
        }
        if (stopped) return;
        let rejected = false;
        for (const code of found) {
          const raw = (code.rawValue ?? '').trim();
          if (raw === '') continue;
          if (cb.current(raw)) {
            stop();
            return;
          }
          rejected = true;
        }
        setHint(rejected ? 'Questo codice non è un invito AnonymX valido. Prova con un altro.' : null);
      }
      timer = window.setTimeout(() => void tick(), 250);
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        videoEl.srcObject = stream;
        await videoEl.play().catch(() => undefined);
        if (stopped) return;
        setState('scanning');
        void tick();
      } catch (e) {
        if (stopped) return;
        const name = e instanceof Error ? e.name : '';
        setState(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'nocamera' : 'error');
      }
    })();
    return stop;
  }, []);

  const manual = (
    <div class="callout callout-warn">
      <Icon name="camera" size={18} />
      <div>{fallback}</div>
    </div>
  );

  return (
    <Modal title={title} onClose={onClose}>
      <div class="qr-scanner">
        {state === 'starting' || state === 'scanning' ? (
          <video ref={videoRef} class="qr-scanner-video" playsInline muted autoplay aria-label="Anteprima della fotocamera" />
        ) : null}
        {state === 'starting' ? (
          <p class="small muted" role="status">
            Apro la fotocamera…
          </p>
        ) : null}
        {state === 'scanning' ? (
          <p class="small muted" role="status" aria-live="polite">
            {hint ?? 'Inquadra il codice QR: viene letto da solo.'}
          </p>
        ) : null}
        {state === 'unsupported' ? (
          <>
            <div class="callout">
              <Icon name="info" size={18} />
              <div>Questo browser non sa leggere i codici QR dalla fotocamera. Puoi usare Chrome, Edge o Chrome su Android, oppure procedere a mano.</div>
            </div>
            {manual}
          </>
        ) : null}
        {state === 'denied' ? (
          <>
            <div class="callout callout-warn">
              <Icon name="alert" size={18} />
              <div>Permesso fotocamera negato. Consentilo dalle impostazioni del browser e riprova.</div>
            </div>
            {manual}
          </>
        ) : null}
        {state === 'nocamera' ? (
          <>
            <div class="callout callout-warn">
              <Icon name="alert" size={18} />
              <div>Nessuna fotocamera trovata su questo dispositivo.</div>
            </div>
            {manual}
          </>
        ) : null}
        {state === 'error' ? (
          <>
            <div class="callout callout-warn">
              <Icon name="alert" size={18} />
              <div>Non riesco ad aprire la fotocamera.</div>
            </div>
            {manual}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
