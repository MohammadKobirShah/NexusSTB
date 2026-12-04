// Global WebAudio + HTMLMediaElement Unlocker so Live TV always autoplays with sound enabled
// across PC browsers, Mobile touchscreens (iOS Safari / Android Chrome), and Smart TV WebViews.

let sharedAudioCtx: AudioContext | null = null;
let audioUnlockedOnce = false;
let activeVideoEl: HTMLVideoElement | null = null;
let desiredVolume = 1;
let explicitlyMutedByUser = false;
let onUnmutedCallback: (() => void) | null = null;
let listenersInstalled = false;

export function syncAudioPreferences(volume: number, userMuted: boolean): void {
  desiredVolume = volume > 0 ? Math.min(1, volume) : 1;
  explicitlyMutedByUser = userMuted;
}

export function primeVideoForUnmutedAutoplay(
  video: HTMLVideoElement,
  volume: number,
  userMuted: boolean
): void {
  syncAudioPreferences(volume, userMuted);
  if (userMuted) {
    video.muted = true;
    return;
  }
  video.defaultMuted = false;
  video.removeAttribute('muted');
  video.muted = false;
  video.volume = desiredVolume;
}

function resumeWebAudioContext(): void {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new Ctx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    if (!audioUnlockedOnce && sharedAudioCtx.state === 'running') {
      const buffer = sharedAudioCtx.createBuffer(1, 1, 22050);
      const source = sharedAudioCtx.createBufferSource();
      source.buffer = buffer;
      source.connect(sharedAudioCtx.destination);
      source.start(0);
      audioUnlockedOnce = true;
    }
  } catch {
    // ignore WebAudio restrictions
  }
}

export function triggerImmediateAudioUnlock(): void {
  resumeWebAudioContext();

  if (activeVideoEl && !explicitlyMutedByUser) {
    try {
      activeVideoEl.defaultMuted = false;
      activeVideoEl.removeAttribute('muted');
      const wasMuted = activeVideoEl.muted;
      activeVideoEl.muted = false;
      activeVideoEl.volume = desiredVolume;
      if (wasMuted) {
        onUnmutedCallback?.();
      }
      if (activeVideoEl.paused && (wasMuted || (!activeVideoEl.src && !activeVideoEl.currentSrc))) {
        activeVideoEl.play().catch(() => {});
      }
    } catch {
      // ignore
    }
  }
}

export function registerActiveVideoElement(
  video: HTMLVideoElement | null,
  onUnmuted?: () => void
): void {
  activeVideoEl = video;
  onUnmutedCallback = onUnmuted || null;
}

export function hasBrowserUserActivation(): boolean {
  try {
    const ua = (navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } })
      .userActivation;
    return Boolean(ua?.hasBeenActive || audioUnlockedOnce);
  } catch {
    return audioUnlockedOnce;
  }
}

export function installGlobalAudioUnlocker(): void {
  if (listenersInstalled || typeof window === 'undefined') return;
  listenersInstalled = true;

  const onUserGesture = () => {
    triggerImmediateAudioUnlock();
  };

  // Capture-phase listeners catch the very first click, touch, or remote key press anywhere in the app
  window.addEventListener('pointerdown', onUserGesture, { capture: true, passive: true });
  window.addEventListener('touchstart', onUserGesture, { capture: true, passive: true });
  window.addEventListener('mousedown', onUserGesture, { capture: true, passive: true });
  window.addEventListener('click', onUserGesture, { capture: true, passive: true });
  window.addEventListener('keydown', onUserGesture, { capture: true, passive: true });
}
