// ==UserScript==
// @name         [tm] Global Video Controls Lite
// @namespace    https://github.com/codexophile/tm-video-controls
// @version      0.1.0
// @description  Lightweight, site-wide playback controls for the most relevant media element.
// @match        *://*/*
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @run-at       document-idle
// ==/UserScript==

'use strict';

/**
 * @typedef {object} LiteSettings
 * @property {number} fastRate Playback rate toggled by the rate button and Z.
 * @property {number} smallSeekSeconds Small seek amount.
 * @property {number} largeSeekSeconds Large seek amount.
 * @property {boolean} autoHide Whether the panel collapses when not hovered.
 * @property {boolean} shortcutsEnabled Whether page keyboard shortcuts are active.
 * @property {boolean} autoPauseOnBlur Whether to pause while the page is hidden.
 * @property {boolean} attached Whether to attach the panel to an element.
 * @property {string} attachSelector CSS selector for the attachment target.
 * @property {{left: number, top: number}} position Floating panel coordinates.
 */

/**
 * @typedef {object} UserscriptManagerAPI
 * @property {(key: string) => Promise<unknown>} [getValue] Reads a userscript value.
 * @property {(key: string, value: unknown) => Promise<void>} [setValue] Stores a userscript value.
 * @property {(text: string) => Promise<void> | void} [setClipboard] Copies text to the clipboard.
 */

/**
 * @typedef {typeof globalThis & {
 *   GM?: UserscriptManagerAPI,
 *   GM_getValue?: (key: string) => unknown,
 *   GM_setValue?: (key: string, value: unknown) => void,
 *   GM_setClipboard?: (text: string) => void
 * }} UserscriptGlobal
 */

/** @type {UserscriptGlobal} */
const userscriptGlobal = globalThis;

/**
 * @typedef {HTMLVideoElement & {
 *   requestVideoFrameCallback?: (
 *     callback: (now: number, metadata: {mediaTime: number}) => void
 *   ) => number,
 *   webkitVideoDecodedByteCount?: number
 * }} ExtendedVideoElement
 */

/**
 * @typedef {object} PlaybackTelemetrySample
 * @property {number} duration Eligible playback duration represented by the sample.
 * @property {number | null} frameRate Frames per second, if available.
 * @property {number | null} bitrate Bits per second, if available.
 */

/**
 * @typedef {object} MediaTelemetryState
 * @property {PlaybackTelemetrySample[]} samples Recent eligible playback samples.
 * @property {string} frameRateText Cached average FPS label.
 * @property {string} bitrateText Cached average bitrate label.
 * @property {number} sampleAt Time of the last eligible counter baseline.
 * @property {number | null} frameCount Frame counter baseline.
 * @property {number | null} decodedBytes Decoded-byte counter baseline.
 */

/** @type {boolean} */
let panelUpdatePending = false;
/** @type {number | undefined} */
let noticeTimeoutId;
/** @type {HTMLElement | null} */
let panelHost = null;

const SETTINGS_KEY_PREFIX = 'tmVideoControlsLite:';
const SETTINGS_DEFAULTS = Object.freeze({
  fastRate: 3,
  smallSeekSeconds: 5,
  largeSeekSeconds: 60,
  autoHide: false,
  shortcutsEnabled: true,
  autoPauseOnBlur: false,
  attached: false,
  attachSelector: '',
  position: { left: 12, top: 100 },
});
const MEDIA_SELECTOR = 'video, audio, [data-video-controls-media]';
const MIN_VIDEO_DIMENSION = 64;
const TELEMETRY_THRESHOLDS = Object.freeze({
  frameRate: Object.freeze({ low: 22, high: 60 }),
  bitrateKbps: Object.freeze({ low: 1000, high: 5000 }),
  videoAreaPixels: 2073600,
});
const MEDIA_EVENTS = [
  'play',
  'playing',
  'pause',
  'ended',
  'timeupdate',
  'durationchange',
  'loadedmetadata',
  'loadeddata',
  'progress',
  'stalled',
  'suspend',
  'emptied',
  'abort',
  'waiting',
  'canplay',
  'canplaythrough',
  'seeking',
  'seeked',
  'volumechange',
  'ratechange',
  'error',
  'resize',
];

/** @type {Set<HTMLMediaElement>} */
const discoveredMedia = new Set();
/** @type {WeakSet<HTMLMediaElement>} */
const observedMedia = new WeakSet();
/** @type {WeakSet<Element>} */
const pendingCustomElements = new WeakSet();
/** @type {WeakMap<Element, HTMLMediaElement>} */
const customMediaReferences = new WeakMap();
/** @type {WeakMap<HTMLMediaElement, number>} */
const mediaRotations = new WeakMap();
/** @type {WeakMap<HTMLMediaElement, MediaTelemetryState>} */
const mediaTelemetry = new WeakMap();

/** @type {HTMLMediaElement | null} */
let activeMedia = null;
/** @type {HTMLElement | null} */
let controlPanel = null;
/** @type {LiteSettings} */
let settings = {
  ...SETTINGS_DEFAULTS,
  position: { ...SETTINGS_DEFAULTS.position },
};
/** @type {number | null} */
let repeatStart = null;
/** @type {number | null} */
let repeatEnd = null;
/** @type {HTMLMediaElement | null} */
let pausedForBlur = null;
/** @type {number | null} */
let updateFrameRequest = null;
/** @type {number | null} */
let attachmentRefreshRequest = null;
/** @type {number} */
let panelDragPointerId = -1;
/** @type {{x: number, y: number, left: number, top: number} | null} */
let panelDragOrigin = null;
/** @type {number} */
let frameSamplingToken = 0;
/** @type {number} */
let estimatedFrameRate = 30;
/** @type {number} */
let estimatedFrameDuration = 1 / 30;
/** @type {number | null} */
let previousVideoFrameTime = null;
/** @type {number} */
let videoFrameCallbackCount = 0;
/**
 * Loads and normalizes this hostname's saved preferences.
 * @returns {Promise<void>}
 * @example
 * await loadSettings();
 */
async function loadSettings() {
  const storageKey = `${SETTINGS_KEY_PREFIX}${location.hostname.toLowerCase()}`;
  let storedValue;

  try {
    if (typeof userscriptGlobal.GM?.getValue === 'function') {
      storedValue = await userscriptGlobal.GM.getValue(storageKey);
    } else if (typeof userscriptGlobal.GM_getValue === 'function') {
      storedValue = userscriptGlobal.GM_getValue(storageKey);
    } else {
      const localValue = localStorage.getItem(storageKey);
      storedValue = localValue ? JSON.parse(localValue) : undefined;
    }
  } catch (error) {
    console.error(
      '[Video Controls Lite] Could not read saved settings.',
      error,
    );
  }

  settings = normalizeSettings(storedValue);
}

/**
 * Checks whether an unknown value is a non-null, non-array object.
 * @param {unknown} value Value to inspect.
 * @returns {value is Record<string, unknown>} Whether the value is a plain object shape.
 * @example
 * if (isRecord(value)) console.log(value['setting']);
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates persisted settings and applies safe defaults to invalid fields.
 * @param {unknown} value Untrusted stored settings.
 * @returns {LiteSettings} A complete settings object.
 * @example
 * const preferences = normalizeSettings({ fastRate: 2.5 });
 */
function normalizeSettings(value) {
  const saved = isRecord(value) ? value : {};
  const savedPosition = isRecord(saved.position) ? saved.position : {};
  const numberInRange = (input, fallback, min, max) => {
    const parsed = Number(input);
    return Number.isFinite(parsed)
      ? Math.min(Math.max(parsed, min), max)
      : fallback;
  };

  return {
    fastRate: numberInRange(
      saved.fastRate,
      SETTINGS_DEFAULTS.fastRate,
      0.1,
      16,
    ),
    smallSeekSeconds: numberInRange(
      saved.smallSeekSeconds,
      SETTINGS_DEFAULTS.smallSeekSeconds,
      0.1,
      3600,
    ),
    largeSeekSeconds: numberInRange(
      saved.largeSeekSeconds,
      SETTINGS_DEFAULTS.largeSeekSeconds,
      0.1,
      86400,
    ),
    autoHide: typeof saved.autoHide === 'boolean' ? saved.autoHide : false,
    shortcutsEnabled:
      typeof saved.shortcutsEnabled === 'boolean'
        ? saved.shortcutsEnabled
        : true,
    autoPauseOnBlur:
      typeof saved.autoPauseOnBlur === 'boolean'
        ? saved.autoPauseOnBlur
        : false,
    attached: typeof saved.attached === 'boolean' ? saved.attached : false,
    attachSelector:
      typeof saved.attachSelector === 'string' ? saved.attachSelector : '',
    position: {
      left: numberInRange(savedPosition.left, 12, 0, 100000),
      top: numberInRange(savedPosition.top, 100, 0, 100000),
    },
  };
}

/**
 * Saves the current hostname's preferences through the available userscript storage API.
 * @returns {Promise<void>}
 * @example
 * settings.autoHide = true;
 * await saveSettings();
 */
async function saveSettings() {
  const storageKey = `${SETTINGS_KEY_PREFIX}${location.hostname.toLowerCase()}`;
  const value = JSON.stringify(settings);

  try {
    if (typeof userscriptGlobal.GM?.setValue === 'function') {
      await userscriptGlobal.GM.setValue(storageKey, settings);
    } else if (typeof userscriptGlobal.GM_setValue === 'function') {
      userscriptGlobal.GM_setValue(storageKey, settings);
    } else {
      localStorage.setItem(storageKey, value);
    }
  } catch (error) {
    console.error('[Video Controls Lite] Could not save settings.', error);
    showNotice('Could not save site settings.');
  }
}

/**
 * Finds a media element exposed by a native media node or opted-in custom element.
 * @param {Element} element Candidate DOM element.
 * @returns {HTMLMediaElement | null} A controllable native media element, if present.
 * @example
 * const media = resolveMediaElement(document.querySelector('video'));
 */
function resolveMediaElement(element) {
  if (element instanceof HTMLMediaElement) return element;
  if (!element.matches('[data-video-controls-media]')) return null;

  const customElement = /** @type {HTMLElement & {
    mediaElement?: unknown;
    video?: unknown;
    audio?: unknown;
  }} */ (element);
  for (const candidate of [
    customElement.mediaElement,
    customElement.video,
    customElement.audio,
  ]) {
    if (candidate instanceof HTMLMediaElement) return candidate;
  }
  return null;
}

/**
 * Adds media descendants of a changed DOM subtree to the live candidate set.
 * @param {Node} root Changed node or subtree.
 * @returns {boolean} Whether the subtree includes a recognized media element.
 * @example
 * discoverMedia(document.body);
 */
function discoverMedia(root) {
  if (
    !(
      root instanceof Element ||
      root instanceof Document ||
      root instanceof DocumentFragment
    )
  ) {
    return false;
  }

  let containsMedia = false;
  if (root instanceof Element && root.matches(MEDIA_SELECTOR)) {
    containsMedia = considerMediaElement(root) || containsMedia;
  }
  root.querySelectorAll(MEDIA_SELECTOR).forEach(element => {
    containsMedia = considerMediaElement(element) || containsMedia;
  });
  return containsMedia;
}

/**
 * Registers a native/custom media element or retries after its custom-element definition loads.
 * @param {Element} element Media candidate node.
 * @returns {boolean} Whether the candidate currently resolves to media.
 * @example
 * considerMediaElement(document.querySelector('[data-video-controls-media]'));
 */
function considerMediaElement(element) {
  const media = resolveMediaElement(element);
  if (media) {
    if (element.matches('[data-video-controls-media]')) {
      customMediaReferences.set(element, media);
    }
    registerMedia(media);
    return true;
  }
  if (
    !element.matches('[data-video-controls-media]') ||
    !element.localName.includes('-') ||
    typeof customElements === 'undefined' ||
    pendingCustomElements.has(element)
  ) {
    return false;
  }

  pendingCustomElements.add(element);
  void customElements
    .whenDefined(element.localName)
    .then(() => {
      const resolvedMedia = resolveMediaElement(element);
      if (resolvedMedia) registerMedia(resolvedMedia);
    })
    .catch(error => {
      console.error(
        '[Video Controls Lite] Could not resolve a custom media element.',
        error,
      );
    });
  return false;
}

/**
 * Registers a media element once and observes state changes without polling the page.
 * @param {HTMLMediaElement} media Media element to observe.
 * @returns {void}
 * @example
 * registerMedia(document.querySelector('video'));
 */
function registerMedia(media) {
  discoveredMedia.add(media);
  if (observedMedia.has(media)) return;
  observedMedia.add(media);

  for (const eventName of MEDIA_EVENTS) {
    media.addEventListener(eventName, () => {
      if (eventName === 'play' || eventName === 'playing') pausedForBlur = null;
      if (
        media === activeMedia &&
        [
          'play',
          'playing',
          'pause',
          'ended',
          'ratechange',
          'seeking',
          'seeked',
          'waiting',
          'stalled',
          'emptied',
          'abort',
          'error',
        ].includes(eventName)
      ) {
        resetPlaybackTelemetryBaseline(media);
      }
      if (
        eventName === 'playing' &&
        media === activeMedia &&
        media instanceof HTMLVideoElement
      ) {
        startVideoFrameSampling(media);
      }
      if (
        eventName === 'play' ||
        eventName === 'playing' ||
        eventName === 'pause' ||
        eventName === 'ended' ||
        eventName === 'loadedmetadata' ||
        eventName === 'loadeddata' ||
        eventName === 'durationchange' ||
        eventName === 'canplay' ||
        eventName === 'resize' ||
        eventName === 'emptied' ||
        eventName === 'abort' ||
        eventName === 'error'
      ) {
        scheduleSelection();
      } else {
        schedulePanelUpdate();
      }
    });
  }
  scheduleSelection();
}

/**
 * Checks that a media element has usable metadata and is not known to be unplayable.
 * @param {HTMLMediaElement} media Media element to validate.
 * @returns {boolean} Whether the media can be considered for active selection.
 * @example
 * if (isEligibleMedia(video)) selectActiveMedia();
 */
function isEligibleMedia(media) {
  if (
    !media.isConnected ||
    media.error ||
    media.networkState === HTMLMediaElement.NETWORK_NO_SOURCE ||
    media.readyState < HTMLMediaElement.HAVE_METADATA ||
    !(media.duration > 0)
  ) {
    return false;
  }

  return (
    !(media instanceof HTMLVideoElement) ||
    (media.videoWidth >= MIN_VIDEO_DIMENSION &&
      media.videoHeight >= MIN_VIDEO_DIMENSION)
  );
}

/**
 * Determines whether an element intersects the visible viewport and is renderable.
 * @param {HTMLElement} element Element being ranked.
 * @returns {boolean} True when the element is visible.
 * @example
 * if (isVisibleMedia(video)) video.scrollIntoView();
 */
function isVisibleMedia(element) {
  if (!element.isConnected) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (
    rect.bottom <= 0 ||
    rect.right <= 0 ||
    rect.top >= window.innerHeight ||
    rect.left >= window.innerWidth
  ) {
    return false;
  }

  const style = getComputedStyle(element);
  return (
    style.display !== 'none' &&
    style.visibility !== 'hidden' &&
    style.opacity !== '0'
  );
}

/**
 * Scores a candidate using playback, viewport visibility, paint order, and area.
 * @param {HTMLMediaElement} media Media element to rank.
 * @returns {number[]} Sortable priority tuple, highest priority first.
 * @example
 * const ranked = [...discoveredMedia].sort((a, b) =>
 *   comparePriority(rankMedia(b), rankMedia(a)));
 */
function rankMedia(media) {
  const visible = isVisibleMedia(media);
  const rect = media.getBoundingClientRect();
  const centerX = Math.min(
    Math.max(rect.left + rect.width / 2, 0),
    window.innerWidth - 1,
  );
  const centerY = Math.min(
    Math.max(rect.top + rect.height / 2, 0),
    window.innerHeight - 1,
  );
  const stack = visible ? document.elementsFromPoint(centerX, centerY) : [];
  const paintIndex = stack.findIndex(
    element => element === media || media.contains(element),
  );
  const zIndex = Number.parseInt(getComputedStyle(media).zIndex, 10);
  const visibleArea = visible
    ? Math.max(
        0,
        Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0),
      ) *
      Math.max(
        0,
        Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0),
      )
    : 0;

  return [
    Number(!media.paused && !media.ended),
    Number(visible),
    paintIndex < 0 ? 0 : -paintIndex,
    Number.isFinite(zIndex) ? zIndex : 0,
    visibleArea,
  ];
}

/**
 * Compares two priority tuples lexicographically.
 * @param {number[]} first First tuple.
 * @param {number[]} second Second tuple.
 * @returns {number} Positive when the first tuple ranks higher.
 * @example
 * candidates.sort((a, b) => comparePriority(rankMedia(b), rankMedia(a)));
 */
function comparePriority(first, second) {
  for (
    let index = 0;
    index < Math.max(first.length, second.length);
    index += 1
  ) {
    const difference = (first[index] ?? 0) - (second[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * Selects exactly one best candidate and refreshes the panel when focus changes.
 * @returns {void}
 * @example
 * selectActiveMedia();
 */
function selectActiveMedia() {
  for (const media of discoveredMedia) {
    if (!media.isConnected) discoveredMedia.delete(media);
  }
  const eligibleMedia = [...discoveredMedia].filter(isEligibleMedia);
  if (panelHost) panelHost.hidden = eligibleMedia.length === 0;
  const ranked = eligibleMedia.sort((first, second) =>
    comparePriority(rankMedia(second), rankMedia(first)),
  );
  const nextMedia = ranked[0] ?? null;
  if (nextMedia === activeMedia) {
    schedulePanelUpdate();
    return;
  }

  activeMedia = nextMedia;
  repeatStart = null;
  repeatEnd = null;
  estimatedFrameRate = 30;
  estimatedFrameDuration = 1 / 30;
  previousVideoFrameTime = null;
  videoFrameCallbackCount = 0;
  if (nextMedia) {
    const telemetry = getMediaTelemetryState(nextMedia);
    resetPlaybackTelemetryBaseline(nextMedia);
    renderTelemetryReadouts(telemetry);
  }
  if (document.hidden && settings.autoPauseOnBlur) pauseForBlur();
  if (nextMedia instanceof HTMLVideoElement) startVideoFrameSampling(nextMedia);
  schedulePanelUpdate();
}

/**
 * Uses adjacent presented-frame timestamps for accurate frame stepping when supported.
 * @param {HTMLVideoElement} video Active video element.
 * @returns {void}
 * @example
 * startVideoFrameSampling(activeVideo);
 */
function startVideoFrameSampling(video) {
  const extendedVideo = /** @type {ExtendedVideoElement} */ (video);
  if (typeof extendedVideo.requestVideoFrameCallback !== 'function') return;
  const token = ++frameSamplingToken;
  previousVideoFrameTime = null;
  const sampleFrame = (_now, metadata) => {
    if (token !== frameSamplingToken || video !== activeMedia || video.paused)
      return;
    videoFrameCallbackCount += 1;
    const mediaTime = Number(metadata.mediaTime);
    if (previousVideoFrameTime !== null && mediaTime > previousVideoFrameTime) {
      const frameDuration = mediaTime - previousVideoFrameTime;
      if (frameDuration > 0.001 && frameDuration < 1) {
        estimatedFrameDuration = frameDuration;
        estimatedFrameRate = 1 / frameDuration;
      }
    }
    previousVideoFrameTime = mediaTime;
    extendedVideo.requestVideoFrameCallback(sampleFrame);
  };
  extendedVideo.requestVideoFrameCallback(sampleFrame);
}

/**
 * Coalesces DOM and media events into one selection pass per animation frame.
 * @returns {void}
 * @example
 * window.addEventListener('scroll', scheduleSelection, { passive: true });
 */
function scheduleSelection() {
  if (updateFrameRequest !== null) return;
  updateFrameRequest = requestAnimationFrame(() => {
    updateFrameRequest = null;
    selectActiveMedia();
  });
}

/**
 * Inserts the lightweight panel and wires its controls once the page is ready.
 * @returns {Promise<void>}
 * @example
 * await initializePanel();
 */
async function initializePanel() {
  panelHost = document.createElement('div');
  panelHost.hidden = true;
  const panelShadowRoot = panelHost.attachShadow({ mode: 'open' });
  const stylesheet = document.createElement('style');
  stylesheet.textContent = PANEL_STYLES;
  panelShadowRoot.append(stylesheet);

  const template = document.createElement('template');
  template.innerHTML = PANEL_MARKUP_POLICY
    ? PANEL_MARKUP_POLICY.createHTML(PANEL_MARKUP)
    : PANEL_MARKUP;
  controlPanel = /** @type {HTMLElement} */ (
    template.content.firstElementChild
  );
  panelShadowRoot.append(controlPanel);
  document.documentElement.append(panelHost);

  wirePanelControls();
  applyPanelPreferences();
  installDragHandling();
  schedulePanelUpdate();
}

/**
 * Wires playback, preference, clipboard, and media-export controls.
 * @returns {void}
 * @example
 * wirePanelControls();
 */
function wirePanelControls() {
  if (!controlPanel) return;
  const query = selector => controlPanel.querySelector(selector);
  const onClick = (selector, callback) =>
    query(selector).addEventListener('click', callback);

  onClick('[data-action="play"]', togglePlayPause);
  onClick('[data-action="restart"]', () => seekTo(0));
  onClick('[data-action="seek-back"]', () =>
    seekBy(-settings.smallSeekSeconds),
  );
  onClick('[data-action="seek-forward"]', () =>
    seekBy(settings.smallSeekSeconds),
  );
  onClick('[data-action="seek-back-large"]', () =>
    seekBy(-settings.largeSeekSeconds),
  );
  onClick('[data-action="seek-forward-large"]', () =>
    seekBy(settings.largeSeekSeconds),
  );
  onClick('[data-action="frame-back"]', () => stepFrame(-1));
  onClick('[data-action="frame-forward"]', () => stepFrame(1));
  onClick('[data-action="rate"]', togglePlaybackRate);
  onClick('[data-action="set-a"]', setRepeatStart);
  onClick('[data-action="set-b"]', setRepeatEnd);
  onClick('[data-action="reset-ab"]', resetABRepeat);
  onClick('[data-action="scroll"]', () =>
    activeMedia?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
  );
  onClick('[data-action="rotate-left"]', () => rotateMedia(-90));
  onClick('[data-action="rotate-right"]', () => rotateMedia(90));
  onClick('[data-action="fullscreen"]', requestFullscreen);
  onClick('[data-action="pip"]', requestPictureInPicture);
  onClick('[data-action="mute"]', toggleMute);
  onClick('[data-action="copy-page"]', () =>
    copyText(location.href, 'Page URL copied.'),
  );
  onClick('[data-action="copy-source"]', () => {
    if (activeMedia?.currentSrc)
      void copyText(activeMedia.currentSrc, 'Media URL copied.');
    else showNotice('The active media has no source URL.');
  });
  onClick('[data-action="download-frame"]', downloadCurrentFrame);
  onClick('[data-action="copy-frame"]', copyCurrentFrame);
  onClick('[data-action="time-details"]', toggleTimeDetails);
  onClick('[data-action="attach"]', toggleAttachment);

  query('[data-setting="auto-hide"]').addEventListener('change', event => {
    settings.autoHide = event.currentTarget.checked;
    applyPanelPreferences();
    void saveSettings();
  });
  query('[data-setting="shortcuts"]').addEventListener('change', event => {
    settings.shortcutsEnabled = event.currentTarget.checked;
    void saveSettings();
  });
  query('[data-setting="auto-pause"]').addEventListener('change', event => {
    settings.autoPauseOnBlur = event.currentTarget.checked;
    if (settings.autoPauseOnBlur && document.hidden) pauseForBlur();
    void saveSettings();
  });
  query('[data-setting="fast-rate"]').addEventListener('change', event => {
    const nextRate = Number(event.currentTarget.value);
    if (!Number.isFinite(nextRate) || nextRate <= 0 || nextRate > 16) {
      event.currentTarget.value = String(settings.fastRate);
      showNotice('Fast playback rate must be between 0 and 16.');
      return;
    }
    settings.fastRate = nextRate;
    if (activeMedia && Math.abs(activeMedia.playbackRate - 1) > 0.01) {
      activeMedia.playbackRate = nextRate;
    }
    void saveSettings();
    schedulePanelUpdate();
  });
  query('[data-setting="small-step"]').addEventListener('change', event => {
    updateSeekSetting(event.currentTarget, 'smallSeekSeconds');
  });
  query('[data-setting="large-step"]').addEventListener('change', event => {
    updateSeekSetting(event.currentTarget, 'largeSeekSeconds');
  });
  query('[data-setting="attach-selector"]').addEventListener(
    'change',
    event => {
      settings.attachSelector = event.currentTarget.value.trim();
      void saveSettings();
      if (settings.attached) applyPanelAttachment();
    },
  );
  query('[data-control="progress"]').addEventListener('input', event => {
    const media = activeMedia;
    if (!media || !Number.isFinite(media.duration) || media.duration <= 0)
      return;
    seekTo((Number(event.currentTarget.value) / 100) * media.duration);
  });
  for (const slider of controlPanel.querySelectorAll('[data-volume-slider]')) {
    slider.addEventListener('input', event => {
      if (!activeMedia) return;
      activeMedia.volume = Number(event.currentTarget.value);
      if (activeMedia.volume > 0) activeMedia.muted = false;
      updateVolumeControls();
    });
  }
  query('[data-control="loop"]').addEventListener('change', event => {
    if (activeMedia) activeMedia.loop = event.currentTarget.checked;
  });
  controlPanel.addEventListener('click', event => {
    const target = event.target;
    if (target instanceof HTMLButtonElement && target.disabled) {
      event.preventDefault();
    }
  });
}

/**
 * Updates one of the configured seek intervals and persists the validated value.
 * @param {HTMLInputElement} input Setting field.
 * @param {'smallSeekSeconds' | 'largeSeekSeconds'} key Preference key.
 * @returns {void}
 * @example
 * updateSeekSetting(stepInput, 'smallSeekSeconds');
 */
function updateSeekSetting(input, key) {
  const value = Number(input.value);
  if (!Number.isFinite(value) || value <= 0 || value > 86400) {
    input.value = String(settings[key]);
    showNotice('Seek interval must be a positive number of seconds.');
    return;
  }
  settings[key] = value;
  void saveSettings();
}

/**
 * Applies hostname-specific visibility, attachment, and position preferences.
 * @returns {void}
 * @example
 * applyPanelPreferences();
 */
function applyPanelPreferences() {
  if (!controlPanel) return;
  controlPanel.classList.toggle('auto-hide', settings.autoHide);
  controlPanel.querySelector('[data-setting="auto-hide"]').checked =
    settings.autoHide;
  controlPanel.querySelector('[data-setting="shortcuts"]').checked =
    settings.shortcutsEnabled;
  controlPanel.querySelector('[data-setting="auto-pause"]').checked =
    settings.autoPauseOnBlur;
  controlPanel.querySelector('[data-setting="fast-rate"]').value = String(
    settings.fastRate,
  );
  controlPanel.querySelector('[data-setting="small-step"]').value = String(
    settings.smallSeekSeconds,
  );
  controlPanel.querySelector('[data-setting="large-step"]').value = String(
    settings.largeSeekSeconds,
  );
  controlPanel.querySelector('[data-setting="attach-selector"]').value =
    settings.attachSelector;
  applyPanelAttachment();
}

/**
 * Attaches the panel to a matching page node, falling back to its saved floating position.
 * @returns {void}
 * @example
 * settings.attached = true;
 * applyPanelAttachment();
 */
function applyPanelAttachment() {
  if (!controlPanel || !panelHost) return;
  if (settings.attached && settings.attachSelector) {
    try {
      const target = document.querySelector(settings.attachSelector);
      if (target && (target === panelHost || panelHost.contains(target))) {
        console.error(
          '[Video Controls Lite] Attachment target cannot be inside the control panel.',
        );
        showNotice('Choose a page element outside the control panel.');
        settings.attached = false;
        void saveSettings();
      } else if (target) {
        if (panelHost.parentElement !== target) target.append(panelHost);
        panelHost.classList.add('attached');
        controlPanel.classList.add('attached');
        controlPanel.style.position = 'relative';
        controlPanel.style.inset = 'auto';
        controlPanel.style.left = 'auto';
        controlPanel.style.top = 'auto';
        controlPanel
          .querySelector('[data-action="attach"]')
          .setAttribute('aria-pressed', 'true');
        return;
      }
      if (!target)
        showNotice(
          'Attachment target not found; it will attach when available.',
        );
    } catch (error) {
      console.error(
        '[Video Controls Lite] Invalid panel attachment selector.',
        error,
      );
      showNotice('Invalid attachment selector; panel remains floating.');
      settings.attached = false;
      void saveSettings();
    }
  } else if (settings.attached) {
    showNotice('Enter a CSS selector before attaching the panel.');
    settings.attached = false;
    void saveSettings();
  }

  panelHost.classList.remove('attached');
  controlPanel.classList.remove('attached');
  controlPanel.style.position = 'fixed';
  controlPanel.style.inset = 'auto';
  if (panelHost.parentElement !== document.documentElement) {
    document.documentElement.append(panelHost);
  }
  const visiblePosition = clampPanelPosition(
    settings.position.left,
    settings.position.top,
  );
  if (
    visiblePosition.left !== settings.position.left ||
    visiblePosition.top !== settings.position.top
  ) {
    settings.position = visiblePosition;
    void saveSettings();
  }
  controlPanel.style.left = `${visiblePosition.left}px`;
  controlPanel.style.top = `${visiblePosition.top}px`;
  controlPanel
    .querySelector('[data-action="attach"]')
    .setAttribute('aria-pressed', String(settings.attached));
}

/**
 * Keeps the floating panel's saved position within the current viewport.
 * @param {number} left Requested horizontal position in CSS pixels.
 * @param {number} top Requested vertical position in CSS pixels.
 * @returns {{left: number, top: number}} A position that leaves the panel header reachable.
 * @example
 * const position = clampPanelPosition(savedLeft, savedTop);
 */
function clampPanelPosition(left, top) {
  return {
    left: Math.min(
      Math.max(0, left),
      Math.max(0, window.innerWidth - controlPanel.offsetWidth),
    ),
    top: Math.min(Math.max(0, top), Math.max(0, window.innerHeight - 32)),
  };
}

/**
 * Repositions an off-screen floating panel after the viewport changes size.
 * @returns {void}
 * @example
 * window.addEventListener('resize', handlePanelViewportResize);
 */
function handlePanelViewportResize() {
  if (!controlPanel || settings.attached) return;
  const visiblePosition = clampPanelPosition(
    settings.position.left,
    settings.position.top,
  );
  if (
    visiblePosition.left === settings.position.left &&
    visiblePosition.top === settings.position.top
  )
    return;
  settings.position = visiblePosition;
  controlPanel.style.left = `${visiblePosition.left}px`;
  controlPanel.style.top = `${visiblePosition.top}px`;
  void saveSettings();
}

/**
 * Retries a saved attachment after page structure changes without polling.
 * @returns {void}
 * @example
 * scheduleAttachmentRefresh();
 */
function scheduleAttachmentRefresh() {
  if (attachmentRefreshRequest !== null) return;
  attachmentRefreshRequest = requestAnimationFrame(() => {
    attachmentRefreshRequest = null;
    if (!settings.attached || !controlPanel || !panelHost) return;
    if (!panelHost.isConnected) {
      panelHost.classList.remove('attached');
      controlPanel.classList.remove('attached');
      controlPanel.style.position = 'fixed';
      document.documentElement.append(panelHost);
    }
    applyPanelAttachment();
  });
}

/**
 * Toggles attachment mode and stores the setting for the current hostname.
 * @returns {void}
 * @example
 * toggleAttachment();
 */
function toggleAttachment() {
  settings.attached = !settings.attached;
  if (settings.attached && !settings.attachSelector) {
    settings.attached = false;
    controlPanel.querySelector('[data-setting="attach-selector"]').focus();
    showNotice('Enter a CSS selector, then press Attach.');
    return;
  }
  applyPanelAttachment();
  void saveSettings();
}

/**
 * Adds pointer-based dragging for the floating panel without blocking control clicks.
 * @returns {void}
 * @example
 * installDragHandling();
 */
function installDragHandling() {
  if (!controlPanel) return;
  const header = controlPanel.querySelector('[data-role="header"]');
  header.addEventListener('pointerdown', event => {
    if (controlPanel.classList.contains('attached') || event.button !== 0)
      return;
    if (event.target.closest('button, input, label, a')) return;
    const rect = controlPanel.getBoundingClientRect();
    panelDragPointerId = event.pointerId;
    panelDragOrigin = {
      x: event.clientX,
      y: event.clientY,
      left: rect.left,
      top: rect.top,
    };
    header.setPointerCapture(event.pointerId);
  });
  header.addEventListener('pointermove', event => {
    if (
      event.pointerId !== panelDragPointerId ||
      !panelDragOrigin ||
      !controlPanel
    )
      return;
    const left = Math.min(
      Math.max(0, panelDragOrigin.left + event.clientX - panelDragOrigin.x),
      Math.max(0, window.innerWidth - controlPanel.offsetWidth),
    );
    const top = Math.min(
      Math.max(0, panelDragOrigin.top + event.clientY - panelDragOrigin.y),
      Math.max(0, window.innerHeight - 32),
    );
    controlPanel.style.left = `${left}px`;
    controlPanel.style.top = `${top}px`;
  });
  const stopDragging = event => {
    if (event.pointerId !== panelDragPointerId || !controlPanel) return;
    panelDragPointerId = -1;
    panelDragOrigin = null;
    const rect = controlPanel.getBoundingClientRect();
    settings.position = { left: rect.left, top: rect.top };
    void saveSettings();
  };
  header.addEventListener('pointerup', stopDragging);
  header.addEventListener('pointercancel', stopDragging);
}

/**
 * Updates the selected media state, progress, time summary, and telemetry indicators.
 * @returns {void}
 * @example
 * renderPanel();
 */
function renderPanel() {
  if (!controlPanel) return;
  const media = activeMedia;
  const query = selector => controlPanel.querySelector(selector);

  setBadge(
    query('[data-state="active"]'),
    media ? (media.paused ? '❚❚' : '▶') : 'No media',
    Boolean(media && !media.paused && !media.ended),
  );
  setBadge(
    query('[data-state="ready"]'),
    media ? `R${media.readyState}` : 'R—',
    Boolean(media && media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA),
  );
  query('[data-state="ready"]').classList.toggle(
    'bad',
    Boolean(media && media.readyState === HTMLMediaElement.HAVE_NOTHING),
  );
  setBadge(
    query('[data-state="network"]'),
    media ? `N${media.networkState}` : 'N—',
    Boolean(media && media.networkState === HTMLMediaElement.NETWORK_IDLE),
  );
  query('[data-state="network"]').classList.toggle(
    'bad',
    Boolean(media && media.networkState === HTMLMediaElement.NETWORK_NO_SOURCE),
  );
  const errorCode = media?.error?.code ?? 0;
  setBadge(
    query('[data-state="error"]'),
    errorCode ? `E${errorCode}` : 'OK',
    !errorCode,
  );
  query('[data-state="ready"]').title = readyStateDescription(
    media?.readyState ?? -1,
  );
  query('[data-state="network"]').title = networkStateDescription(
    media?.networkState ?? -1,
  );
  query('[data-state="error"]').title = errorDescription(errorCode);

  const hasDuration = Boolean(
    media && Number.isFinite(media.duration) && media.duration > 0,
  );
  const progress =
    media && hasDuration ? (media.currentTime / media.duration) * 100 : 0;
  query('[data-control="progress"]').value = String(
    Math.min(Math.max(progress, 0), 100),
  );
  query('[data-readout="progress"]').textContent = `${progress.toFixed(1)}%`;
  query('[data-readout="elapsed"]').textContent = formatTime(
    media?.currentTime,
  );
  query('[data-readout="remaining"]').textContent =
    media && hasDuration
      ? `-${formatTime(media.duration - media.currentTime)}`
      : '—';
  query('[data-readout="adjusted-remaining"]').textContent =
    media && hasDuration && media.playbackRate > 0
      ? `@${media.playbackRate.toFixed(2)}× ${formatTime((media.duration - media.currentTime) / media.playbackRate)}`
      : '';
  query('[data-action="play"]').textContent =
    media && !media.paused ? '⏸' : '▶';
  const rateButton = query('[data-action="rate"]');
  const isNormalRate = media && Math.abs(media.playbackRate - 1) < 0.01;
  const currentRateText = media ? `${media.playbackRate.toFixed(2)}×` : '';
  const toggleTargetRate = isNormalRate ? `${settings.fastRate}×` : '1×';
  const activeRateIcon =
    !media || isNormalRate
      ? 'normal'
      : media.playbackRate < 1
        ? 'slow'
        : 'fast';
  rateButton.dataset.rateState = activeRateIcon;
  rateButton.setAttribute(
    'aria-label',
    media
      ? `${isNormalRate ? 'Normal' : media.playbackRate < 1 ? 'Slow' : 'Fast'} playback rate, ${currentRateText}. Toggle to ${toggleTargetRate}.`
      : 'Playback rate unavailable',
  );
  rateButton.title = media
    ? `Current playback rate: ${currentRateText}. Click to toggle to ${toggleTargetRate} (Z).`
    : 'Toggle 1× / fast rate (Z)';
  query('[data-control="loop"]').checked = Boolean(media?.loop);
  query('[data-control="progress"]').disabled = !hasDuration;
  for (const button of controlPanel.querySelectorAll('[data-requires-media]')) {
    button.disabled = !media;
  }

  const video = media instanceof HTMLVideoElement ? media : null;
  const frameAvailable = Boolean(video?.videoWidth && video.videoHeight);
  for (const selector of [
    '[data-action="frame-back"]',
    '[data-action="frame-forward"]',
    '[data-action="download-frame"]',
    '[data-action="copy-frame"]',
  ]) {
    query(selector).disabled = !frameAvailable;
  }
  query('[data-action="rotate-left"]').disabled = !video;
  query('[data-action="rotate-right"]').disabled = !video;
  query('[data-action="fullscreen"]').disabled = !video;
  query('[data-action="pip"]').disabled =
    !video || typeof video.requestPictureInPicture !== 'function';
  const dimensionsReadout = query('[data-readout="dimensions"]');
  const dimensionsText =
    video?.videoWidth && video.videoHeight
      ? `${video.videoWidth}×${video.videoHeight}`
      : '—';
  let dimensionsTone = '';
  if (video?.videoWidth && video.videoHeight) {
    dimensionsTone =
      video.videoWidth * video.videoHeight <
      TELEMETRY_THRESHOLDS.videoAreaPixels
        ? 'metric-low'
        : 'metric-high';
  }
  updateHeaderReadout(dimensionsReadout, dimensionsText, dimensionsTone);
  const areaReadout = query('[data-readout="area"]');
  const areaText = video ? formatVideoArea(video) : '—';
  const areaPercentage = Number.parseFloat(areaText);
  updateHeaderReadout(
    areaReadout,
    areaText,
    Number.isFinite(areaPercentage)
      ? areaPercentage <= 100
        ? 'good'
        : 'bad'
      : '',
  );
  const textTrackCount = media?.textTracks?.length ?? 0;
  query('[data-track="text"]').textContent = `T ${textTrackCount}`;
  const mediaWithTracks = media
    ? /** @type {HTMLMediaElement & {
        audioTracks?: {length: number},
        videoTracks?: {length: number}
      }} */ (media)
    : null;
  const audioTrackCount = mediaWithTracks?.audioTracks?.length ?? null;
  const videoTrackCount = video
    ? (mediaWithTracks?.videoTracks?.length ?? null)
    : null;
  query('[data-track="audio"]').textContent = `A ${audioTrackCount ?? '—'}`;
  query('[data-track="video"]').textContent = `V ${videoTrackCount ?? '—'}`;
  query('[data-track="text"]').hidden = textTrackCount === 0;
  query('[data-track="audio"]').hidden =
    audioTrackCount === null || audioTrackCount <= 1;
  query('[data-track="video"]').hidden =
    videoTrackCount === null || videoTrackCount <= 1;
  query('[data-state="tracks"]').hidden =
    textTrackCount === 0 &&
    (audioTrackCount === null || audioTrackCount <= 1) &&
    (videoTrackCount === null || videoTrackCount <= 1);
  query('[data-state="tracks"]').title =
    'Text, audio, and video tracks reported by the browser (some browsers omit audioTracks/videoTracks).';

  if (media) {
    query('[data-control="volume-low"]').value = String(
      Math.min(media.volume, Number(query('[data-control="volume-low"]').max)),
    );
    query('[data-control="volume-high"]').value = String(
      Math.max(media.volume, Number(query('[data-control="volume-high"]').min)),
    );
    query('[data-readout="duration"]').textContent = formatTime(media.duration);
    query('[data-readout="rate-details"]').textContent =
      `${media.playbackRate.toFixed(2)}×`;
    query('[data-readout="source"]').textContent =
      media.currentSrc || 'No source URL';
  } else {
    query('[data-readout="duration"]').textContent = '—';
    query('[data-readout="rate-details"]').textContent = '—';
    query('[data-readout="source"]').textContent = '—';
  }
  const muteButton = query('[data-action="mute"]');
  const isMuted = Boolean(media?.muted);
  muteButton.dataset.muteState = isMuted ? 'muted' : 'unmuted';
  muteButton.setAttribute('aria-label', isMuted ? 'Unmute' : 'Mute');
}

/**
 * Schedules a panel refresh on the next animation frame.
 * @returns {void}
 * @example
 * schedulePanelUpdate();
 */
function schedulePanelUpdate() {
  if (!controlPanel || panelUpdatePending) return;
  panelUpdatePending = true;
  requestAnimationFrame(() => {
    panelUpdatePending = false;
    renderPanel();
  });
}

/**
 * Updates an indicator badge with a concise state and visual tone.
 * @param {HTMLElement} badge Badge to update.
 * @param {string} text Text to display.
 * @param {boolean} [good=false] Whether the state is healthy.
 * @returns {void}
 * @example
 * setBadge(readyBadge, 'R4', true);
 */
function setBadge(badge, text, good = false) {
  badge.textContent = text;
  badge.classList.toggle('good', good);
  badge.classList.toggle('bad', text.startsWith('E') && text !== 'OK');
}

/**
 * Updates a header readout's tone and pulses it when its displayed value changes.
 * @param {HTMLElement} readout Header metric to update.
 * @param {string} text Value to display.
 * @param {'' | 'metric-low' | 'metric-regular' | 'metric-high' | 'good' | 'bad'} toneClass Tone class to apply, if any.
 * @returns {void}
 * @example
 * updateHeaderReadout(fpsReadout, '30.0', 'metric-regular');
 */
function updateHeaderReadout(readout, text, toneClass) {
  const valueChanged = readout.textContent !== text;
  if (valueChanged) {
    readout.textContent = text;
    readout.classList.remove('value-changed');
    void readout.offsetWidth;
    readout.classList.add('value-changed');
  }

  for (const className of [
    'metric-low',
    'metric-regular',
    'metric-high',
    'good',
    'bad',
  ]) {
    readout.classList.toggle(className, className === toneClass);
  }
}

/**
 * Maps a numeric metric to a low, regular, or high color category.
 * @param {number} value Metric value to categorize.
 * @param {{low: number, high: number}} thresholds Exclusive lower and upper category boundaries.
 * @returns {'' | 'metric-low' | 'metric-regular' | 'metric-high'} Metric category class, or empty for invalid values.
 * @example
 * const tone = getMetricTone(30, TELEMETRY_THRESHOLDS.frameRate);
 */
function getMetricTone(value, thresholds) {
  if (!Number.isFinite(value)) return '';
  if (value < thresholds.low) return 'metric-low';
  if (value < thresholds.high) return 'metric-regular';
  return 'metric-high';
}

/**
 * Formats seconds as a compact hours/minutes/seconds value.
 * @param {number | undefined} value Seconds to format.
 * @returns {string} Formatted playback time.
 * @example
 * const label = formatTime(90); // "1:30"
 */
function formatTime(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    return '—';
  const totalSeconds = Math.floor(value);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Calculates displayed video pixel area relative to its source pixel area.
 * @param {HTMLVideoElement} video Video whose displayed and source dimensions are measured.
 * @returns {string} Displayed/source area percentage.
 * @example
 * const percentage = formatVideoArea(videoElement);
 */
function formatVideoArea(video) {
  if (!video.videoWidth || !video.videoHeight) return '—';
  const displayedArea = video.clientWidth * video.clientHeight;
  const sourceArea = video.videoWidth * video.videoHeight;
  return `${((displayedArea / sourceArea) * 100).toFixed(1)}%`;
}

/**
 * Returns or creates the cached telemetry state for a media element.
 * @param {HTMLMediaElement} media Media element whose state is requested.
 * @returns {MediaTelemetryState} Its rolling samples, baselines, and readouts.
 * @example
 * const telemetry = getMediaTelemetryState(videoElement);
 */
function getMediaTelemetryState(media) {
  let telemetry = mediaTelemetry.get(media);
  if (!telemetry) {
    telemetry = {
      samples: [],
      frameRateText: '—',
      bitrateText: '—',
      sampleAt: 0,
      frameCount: null,
      decodedBytes: null,
    };
    mediaTelemetry.set(media, telemetry);
  }
  return telemetry;
}

/**
 * Clears one media element's counter baselines without changing its cached averages.
 * @param {HTMLMediaElement | null} media Media element whose baseline is reset.
 * @returns {void}
 * @example
 * resetPlaybackTelemetryBaseline(activeMedia);
 */
function resetPlaybackTelemetryBaseline(media) {
  if (!media) return;
  const telemetry = getMediaTelemetryState(media);
  telemetry.sampleAt = 0;
  telemetry.frameCount = null;
  telemetry.decodedBytes = null;
}

/**
 * Displays a media element's cached telemetry values in the panel.
 * @param {MediaTelemetryState} telemetry Cached telemetry to display.
 * @returns {void}
 * @example
 * renderTelemetryReadouts(getMediaTelemetryState(activeMedia));
 */
function renderTelemetryReadouts(telemetry) {
  if (!controlPanel) return;
  updateHeaderReadout(
    controlPanel.querySelector('[data-readout="fps"]'),
    telemetry.frameRateText,
    getMetricTone(
      Number(telemetry.frameRateText),
      TELEMETRY_THRESHOLDS.frameRate,
    ),
  );
  updateHeaderReadout(
    controlPanel.querySelector('[data-readout="bitrate"]'),
    telemetry.bitrateText,
    getMetricTone(
      Number(telemetry.bitrateText),
      TELEMETRY_THRESHOLDS.bitrateKbps,
    ),
  );
}

/**
 * Adds an eligible playback sample to the trailing five-second averages.
 * Samples are ignored unless the active video is playing at normal speed and is
 * not seeking; invalid states clear only counter baselines, preserving readouts.
 * @returns {void}
 * @example
 * window.setInterval(samplePlaybackTelemetry, 500);
 */
function samplePlaybackTelemetry() {
  const video = activeMedia instanceof HTMLVideoElement ? activeMedia : null;
  const telemetry = activeMedia ? getMediaTelemetryState(activeMedia) : null;
  if (
    !video ||
    video.paused ||
    video.ended ||
    video.seeking ||
    video.playbackRate !== 1
  ) {
    resetPlaybackTelemetryBaseline(activeMedia);
    return;
  }

  const now = performance.now();
  const extendedVideo = /** @type {ExtendedVideoElement} */ (video);
  const frameCount =
    typeof video.getVideoPlaybackQuality === 'function'
      ? video.getVideoPlaybackQuality().totalVideoFrames
      : typeof extendedVideo.requestVideoFrameCallback === 'function'
        ? videoFrameCallbackCount
        : null;
  const decodedBytes =
    typeof extendedVideo.webkitVideoDecodedByteCount === 'number'
      ? extendedVideo.webkitVideoDecodedByteCount
      : null;

  if (!telemetry || !telemetry.sampleAt) {
    if (telemetry) {
      telemetry.sampleAt = now;
      telemetry.frameCount = frameCount;
      telemetry.decodedBytes = decodedBytes;
    }
    return;
  }

  const duration = (now - telemetry.sampleAt) / 1000;
  if (duration <= 0) return;
  const frameRate =
    frameCount !== null &&
    telemetry.frameCount !== null &&
    frameCount >= telemetry.frameCount
      ? (frameCount - telemetry.frameCount) / duration
      : null;
  const bitrate =
    decodedBytes !== null &&
    telemetry.decodedBytes !== null &&
    decodedBytes >= telemetry.decodedBytes
      ? ((decodedBytes - telemetry.decodedBytes) * 8) / duration
      : null;

  telemetry.sampleAt = now;
  telemetry.frameCount = frameCount;
  telemetry.decodedBytes = decodedBytes;
  telemetry.samples.push({ duration, frameRate, bitrate });

  let excessDuration =
    telemetry.samples.reduce((total, sample) => total + sample.duration, 0) - 5;
  while (excessDuration > 0 && telemetry.samples.length) {
    const oldestSample = telemetry.samples[0];
    if (oldestSample.duration <= excessDuration) {
      excessDuration -= oldestSample.duration;
      telemetry.samples.shift();
    } else {
      oldestSample.duration -= excessDuration;
      excessDuration = 0;
    }
  }

  let frameRateTotal = 0;
  let frameRateDuration = 0;
  let bitrateTotal = 0;
  let bitrateDuration = 0;
  for (const sample of telemetry.samples) {
    if (sample.frameRate !== null) {
      frameRateTotal += sample.frameRate * sample.duration;
      frameRateDuration += sample.duration;
    }
    if (sample.bitrate !== null) {
      bitrateTotal += sample.bitrate * sample.duration;
      bitrateDuration += sample.duration;
    }
  }

  if (frameRateDuration) {
    telemetry.frameRateText = (frameRateTotal / frameRateDuration).toFixed(1);
  }
  if (bitrateDuration) {
    const averageBitrate = bitrateTotal / bitrateDuration;
    telemetry.bitrateText = (averageBitrate / 1000).toFixed(0);
  }
  renderTelemetryReadouts(telemetry);
}

/**
 * Returns a brief explanation for a media readyState value.
 * @param {number} state HTMLMediaElement readyState.
 * @returns {string} Human-readable state explanation.
 * @example
 * const tooltip = readyStateDescription(video.readyState);
 */
function readyStateDescription(state) {
  return (
    [
      'No media information',
      'Metadata available',
      'Current frame available',
      'Future data available',
      'Enough data to play',
    ][state] ?? 'Ready state unavailable'
  );
}

/**
 * Returns a brief explanation for a media networkState value.
 * @param {number} state HTMLMediaElement networkState.
 * @returns {string} Human-readable state explanation.
 * @example
 * const tooltip = networkStateDescription(video.networkState);
 */
function networkStateDescription(state) {
  return (
    [
      'No media selected',
      'Network idle',
      'Loading media',
      'No supported media source',
    ][state] ?? 'Network state unavailable'
  );
}

/**
 * Explains the active media error code, if any.
 * @param {number} code MediaError code.
 * @returns {string} Human-readable error explanation.
 * @example
 * const tooltip = errorDescription(video.error?.code ?? 0);
 */
function errorDescription(code) {
  return (
    [
      'No media error',
      'Media loading aborted',
      'Network error',
      'Media decoding error',
      'Media source not supported',
    ][code] ?? 'Unknown media error'
  );
}

/**
 * Updates both overlapping volume ranges to reflect the same media volume.
 * @returns {void}
 * @example
 * updateVolumeControls();
 */
function updateVolumeControls() {
  if (!activeMedia || !controlPanel) return;
  controlPanel.querySelector('[data-control="volume-low"]').value = String(
    Math.min(activeMedia.volume, 0.25),
  );
  controlPanel.querySelector('[data-control="volume-high"]').value = String(
    Math.max(activeMedia.volume, 0.25),
  );
}

/**
 * Toggles playback and reports autoplay or permission failures to the user.
 * @returns {void}
 * @example
 * togglePlayPause();
 */
function togglePlayPause() {
  if (!activeMedia) return;
  if (activeMedia.paused) {
    void activeMedia.play().catch(error => {
      console.error('[Video Controls Lite] Playback could not start.', error);
      showNotice(
        'Playback could not start; the page may require a direct click.',
      );
    });
  } else {
    activeMedia.pause();
  }
}

/**
 * Seeks the active media within its valid duration.
 * @param {number} time Target time in seconds.
 * @returns {void}
 * @example
 * seekTo(0);
 */
function seekTo(time) {
  if (!activeMedia || !Number.isFinite(time)) return;
  const upperBound = Number.isFinite(activeMedia.duration)
    ? activeMedia.duration
    : Infinity;
  activeMedia.currentTime = Math.min(Math.max(time, 0), upperBound);
}

/**
 * Moves the active media by a signed number of seconds.
 * @param {number} seconds Positive to seek forward, negative to rewind.
 * @returns {void}
 * @example
 * seekBy(-5);
 */
function seekBy(seconds) {
  if (activeMedia) seekTo(activeMedia.currentTime + seconds);
}

/**
 * Pauses playback and seeks by one estimated frame.
 * @param {-1 | 1} direction Frame direction.
 * @returns {void}
 * @example
 * stepFrame(-1);
 */
function stepFrame(direction) {
  if (!activeMedia) return;
  const frameDuration =
    Number.isFinite(estimatedFrameDuration) && estimatedFrameDuration > 0
      ? estimatedFrameDuration
      : 1 / 30;
  activeMedia.pause();
  seekBy(direction * frameDuration);
}

/**
 * Toggles between normal playback and the configured fast playback rate.
 * @returns {void}
 * @example
 * togglePlaybackRate();
 */
function togglePlaybackRate() {
  if (!activeMedia) return;
  activeMedia.playbackRate =
    Math.abs(activeMedia.playbackRate - 1) < 0.01 ? settings.fastRate : 1;
  schedulePanelUpdate();
}

/**
 * Toggles the A repeat point between the current position and unset.
 * @returns {void}
 * @example
 * setRepeatStart();
 */
function setRepeatStart() {
  if (!activeMedia) return;
  repeatStart = activeMedia.currentTime;
  repeatEnd = null;
  showNotice(`A set at ${formatTime(repeatStart)}.`);
  schedulePanelUpdate();
}

/**
 * Sets the B repeat point and validates its order against marker A.
 * @returns {void}
 * @example
 * setRepeatEnd();
 */
function setRepeatEnd() {
  if (!activeMedia || repeatStart === null) {
    showNotice('Set marker A before marker B.');
    return;
  }
  if (activeMedia.currentTime <= repeatStart) {
    showNotice('Marker B must be after marker A.');
    return;
  }
  repeatEnd = activeMedia.currentTime;
  showNotice(
    `AB repeat set: ${formatTime(repeatStart)}–${formatTime(repeatEnd)}.`,
  );
  schedulePanelUpdate();
}

/**
 * Clears both repeat markers for the active media.
 * @returns {void}
 * @example
 * resetABRepeat();
 */
function resetABRepeat() {
  repeatStart = null;
  repeatEnd = null;
  showNotice('AB repeat cleared.');
}

/**
 * Repeats the selected A-B range when playback reaches its B marker.
 * @returns {void}
 * @example
 * handleABRepeat();
 */
function handleABRepeat() {
  if (
    activeMedia &&
    repeatStart !== null &&
    repeatEnd !== null &&
    activeMedia.currentTime >= repeatEnd
  ) {
    seekTo(repeatStart);
  }
}

/**
 * Rotates the active media by a relative quarter-turn.
 * @param {-90 | 90} degrees Rotation amount.
 * @returns {void}
 * @example
 * rotateMedia(90);
 */
function rotateMedia(degrees) {
  if (!activeMedia) return;
  const current = mediaRotations.get(activeMedia) ?? 0;
  const next = (current + degrees + 360) % 360;
  mediaRotations.set(activeMedia, next);
  activeMedia.style.rotate = `${next}deg`;
}

/**
 * Requests fullscreen for the active media element and reports browser/API failures.
 * @returns {Promise<void>}
 * @example
 * await requestFullscreen();
 */
async function requestFullscreen() {
  if (!activeMedia?.requestFullscreen) return;
  try {
    await activeMedia.requestFullscreen();
  } catch (error) {
    console.error('[Video Controls Lite] Fullscreen request failed.', error);
    showNotice('Fullscreen could not be activated.');
  }
}

/**
 * Requests picture-in-picture for the active video when the browser supports it.
 * @returns {Promise<void>}
 * @example
 * await requestPictureInPicture();
 */
async function requestPictureInPicture() {
  if (
    !(activeMedia instanceof HTMLVideoElement) ||
    typeof activeMedia.requestPictureInPicture !== 'function'
  ) {
    showNotice('Picture-in-picture is unavailable for this media.');
    return;
  }
  try {
    await activeMedia.requestPictureInPicture();
  } catch (error) {
    console.error(
      '[Video Controls Lite] Picture-in-picture request failed.',
      error,
    );
    showNotice('Picture-in-picture could not be activated.');
  }
}

/**
 * Toggles mute on the active media element.
 * @returns {void}
 * @example
 * toggleMute();
 */
function toggleMute() {
  if (activeMedia) activeMedia.muted = !activeMedia.muted;
}

/**
 * Draws the current video frame into a canvas and returns a PNG blob.
 * @returns {Promise<Blob | null>} PNG image or null when no video frame is available.
 * @example
 * const image = await getCurrentFrame();
 */
async function getCurrentFrame() {
  if (
    !(activeMedia instanceof HTMLVideoElement) ||
    !activeMedia.videoWidth ||
    !activeMedia.videoHeight
  ) {
    showNotice('A video frame is not currently available.');
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = activeMedia.videoWidth;
  canvas.height = activeMedia.videoHeight;
  const context = canvas.getContext('2d');
  if (!context) {
    showNotice('Could not create an image canvas.');
    return null;
  }
  try {
    context.drawImage(activeMedia, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error('The browser returned an empty frame image.'));
      }, 'image/png');
    });
  } catch (error) {
    console.error('[Video Controls Lite] Frame capture failed.', error);
    showNotice('Frame capture failed; the media may block canvas export.');
    return null;
  }
}

/**
 * Downloads the active video frame as a PNG file.
 * @returns {Promise<void>}
 * @example
 * await downloadCurrentFrame();
 */
async function downloadCurrentFrame() {
  const blob = await getCurrentFrame();
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `video-frame-${Date.now()}.png`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Copies the active video frame as PNG to the clipboard.
 * @returns {Promise<void>}
 * @example
 * await copyCurrentFrame();
 */
async function copyCurrentFrame() {
  const blob = await getCurrentFrame();
  if (!blob) return;
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    showNotice('Image clipboard access is unavailable in this browser.');
    return;
  }
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    showNotice('Video frame copied.');
  } catch (error) {
    console.error('[Video Controls Lite] Frame clipboard write failed.', error);
    showNotice('Could not copy the frame; check clipboard permission.');
  }
}

/**
 * Copies text with the userscript clipboard API or the browser clipboard API.
 * @param {string} text Text to copy.
 * @param {string} successMessage User-facing success message.
 * @returns {Promise<void>}
 * @example
 * await copyText(location.href, 'Page URL copied.');
 */
async function copyText(text, successMessage) {
  try {
    if (typeof userscriptGlobal.GM_setClipboard === 'function') {
      userscriptGlobal.GM_setClipboard(text);
    } else if (typeof userscriptGlobal.GM?.setClipboard === 'function') {
      await userscriptGlobal.GM.setClipboard(text);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      throw new Error('No clipboard API is available.');
    }
    showNotice(successMessage);
  } catch (error) {
    console.error('[Video Controls Lite] Clipboard write failed.', error);
    showNotice('Could not copy to the clipboard.');
  }
}

/**
 * Toggles the compact active-media position summary.
 * @returns {void}
 * @example
 * toggleTimeDetails();
 */
function toggleTimeDetails() {
  const details = controlPanel.querySelector('[data-role="time-details"]');
  details.hidden = !details.hidden;
  schedulePanelUpdate();
}

/**
 * Shows a temporary accessible message inside the control panel.
 * @param {string} message Message to display.
 * @returns {void}
 * @example
 * showNotice('Playback rate changed.');
 */
function showNotice(message) {
  const notice = controlPanel?.querySelector('[data-role="notice"]');
  if (!notice) {
    console.info(`[Video Controls Lite] ${message}`);
    return;
  }
  notice.textContent = message;
  notice.classList.add('visible');
  clearTimeout(noticeTimeoutId);
  noticeTimeoutId = setTimeout(() => notice.classList.remove('visible'), 2200);
}

/**
 * Ignores keyboard shortcuts while a text-entry control is focused.
 * @param {EventTarget | null} target Focused event target.
 * @returns {boolean} True when keyboard shortcuts should be suppressed.
 * @example
 * if (isTextEntryTarget(event.target)) return;
 */
function isTextEntryTarget(target) {
  return (
    target instanceof Element &&
    (target.matches(
      'input:not([type]), input[type="text"], input[type="search"], input[type="url"], input[type="tel"], input[type="email"], input[type="password"], input[type="number"], textarea, select, [contenteditable=""], [contenteditable="true"]',
    ) ||
      Boolean(target.closest('[contenteditable=""]')) ||
      Boolean(target.closest('[contenteditable="true"]')))
  );
}

/**
 * Applies the documented page shortcuts when text input is not active.
 * @param {KeyboardEvent} event Keyboard event.
 * @returns {void}
 * @example
 * document.addEventListener('keydown', handleKeyboardShortcut);
 */
function handleKeyboardShortcut(event) {
  if (
    !settings.shortcutsEnabled ||
    isTextEntryTarget(event.target) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.repeat
  )
    return;
  const key = event.key.toLowerCase();
  const actions = {
    k: togglePlayPause,
    z: togglePlaybackRate,
    m: toggleMute,
    '[': setRepeatStart,
    ']': setRepeatEnd,
    '\\': resetABRepeat,
  };
  if (actions[key]) {
    event.preventDefault();
    actions[key]();
  }
}

/**
 * Handles middle-click on a media element as a play/pause shortcut.
 * @param {MouseEvent} event Mouse event.
 * @returns {void}
 * @example
 * document.addEventListener('auxclick', handleMiddleClick);
 */
function handleMiddleClick(event) {
  if (
    event.button !== 1 ||
    !activeMedia ||
    controlPanel?.contains(event.target)
  )
    return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target === activeMedia || activeMedia.contains(target)) {
    event.preventDefault();
    togglePlayPause();
  }
}

/**
 * Pauses the active media when focus or visibility is lost and remembers it for safe resume.
 * @returns {void}
 * @example
 * document.addEventListener('visibilitychange', handleVisibilityChange);
 */
function pauseForBlur() {
  if (settings.autoPauseOnBlur && activeMedia && !activeMedia.paused) {
    pausedForBlur = activeMedia;
    activeMedia.pause();
  }
}

/**
 * Resumes only media that this script paused when the page becomes visible again.
 * @returns {void}
 * @example
 * handleVisibilityChange();
 */
function handleVisibilityChange() {
  if (document.hidden) {
    pauseForBlur();
    return;
  }
  const media = pausedForBlur;
  pausedForBlur = null;
  if (settings.autoPauseOnBlur && media?.isConnected && media.paused) {
    void media.play().catch(error => {
      console.error(
        '[Video Controls Lite] Resume after focus loss failed.',
        error,
      );
    });
  }
}

/**
 * Creates the panel after loading site settings, then begins mutation/event-driven discovery.
 * @returns {Promise<void>}
 * @example
 * await startVideoControlsLite();
 */
async function startVideoControlsLite() {
  await loadSettings();
  await initializePanel();
  window.setInterval(samplePlaybackTelemetry, 500);
  discoverMedia(document);

  const observer = new MutationObserver(records => {
    let pageChanged = false;
    let domTreeChanged = false;
    for (const record of records) {
      if (
        panelHost &&
        (record.target === panelHost || panelHost.contains(record.target))
      ) {
        continue;
      }
      if (record.type === 'attributes' && record.target instanceof Element) {
        if (record.attributeName === 'data-video-controls-media') {
          if (record.target.hasAttribute('data-video-controls-media')) {
            pageChanged = considerMediaElement(record.target) || pageChanged;
          } else {
            const previousMedia = customMediaReferences.get(record.target);
            if (previousMedia && previousMedia.getRootNode() !== document) {
              discoveredMedia.delete(previousMedia);
            }
            customMediaReferences.delete(record.target);
            pageChanged = true;
          }
        } else if (
          record.attributeName === 'class' ||
          record.attributeName === 'id'
        ) {
          pageChanged = true;
          domTreeChanged = true;
        }
      }
      for (const node of record.addedNodes) {
        domTreeChanged = true;
        pageChanged = discoverMedia(node) || pageChanged;
      }
      if (record.removedNodes.length) {
        domTreeChanged = true;
        for (const media of discoveredMedia) {
          if (
            [...record.removedNodes].some(
              node => node === media || node.contains(media),
            )
          ) {
            pageChanged = true;
            break;
          }
        }
      }
    }
    if (pageChanged) scheduleSelection();
    if (settings.attached && domTreeChanged) scheduleAttachmentRefresh();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-video-controls-media', 'class', 'id'],
    childList: true,
    subtree: true,
  });

  document.addEventListener(
    'play',
    event => {
      const media = event.target;
      if (media instanceof HTMLMediaElement) registerMedia(media);
    },
    true,
  );
  document.addEventListener('timeupdate', handleABRepeat, true);
  document.addEventListener('keydown', handleKeyboardShortcut);
  document.addEventListener('auxclick', handleMiddleClick);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('blur', pauseForBlur);
  window.addEventListener('focus', handleVisibilityChange);
  window.addEventListener('scroll', scheduleSelection, { passive: true });
  window.addEventListener(
    'resize',
    () => {
      handlePanelViewportResize();
      scheduleSelection();
    },
    { passive: true },
  );

  if (settings.autoPauseOnBlur && document.hidden) pauseForBlur();
}

const PANEL_MARKUP = `
  <section id="tm-video-controls-lite" aria-label="Video controls lite">
    <header data-role="header" title="Drag to move the control panel">
      <span class="state" data-state="active">No media</span>
      <span class="state" data-state="ready">R—</span>
      <span class="state" data-state="network">N—</span>
      <span class="state good" data-state="error">OK</span>
      <span class="state" data-readout="fps" title="Estimated frame rate in frames per second">—</span>
      <span class="state" data-readout="bitrate" title="Estimated bitrate in kilobits per second">—</span>
      <span class="state" data-readout="dimensions" title="Intrinsic video dimensions; color indicates source pixel area">—</span>
      <span class="state" data-readout="area" title="Displayed video area as a percentage of source video area">—</span>
      <span class="tracks" data-state="tracks" hidden>
         <span data-track="text" hidden>T 0</span>
         <span data-track="audio" hidden>A —</span>
         <span data-track="video" hidden>V —</span>
      </span>
      <div class="media-readouts">
         <span data-readout="progress">0.0%</span>
         <span data-readout="elapsed">—</span>
         <span data-readout="remaining">—</span>
         <span data-readout="adjusted-remaining"></span>
         <span><b data-readout="duration">—</b></span>
         <span>Rate <b data-readout="rate-details">—</b></span>
      </div>
      <input type="range" min="0" max="100" step="0.01" value="0" data-control="progress" aria-label="Playback position">
    </header>
    <div class="details" data-role="time-details" hidden>
      <span class="source">Source <b data-readout="source">—</b></span>
    </div>
    <div class="controls">
      <div class="row">
         <button type="button" data-action="play" data-requires-media title="Play / pause (K or middle-click)">&gt;</button>
         <button type="button" data-action="restart" data-requires-media title="Restart">0</button>
         <button type="button" data-action="seek-back-large" data-requires-media title="Back 60 seconds">🡸</button>
         <button type="button" data-action="seek-back" data-requires-media title="Back 5 seconds">🡠</button>
         <button type="button" data-action="seek-forward" data-requires-media title="Forward 5 seconds">🡢</button>
         <button type="button" data-action="seek-forward-large" data-requires-media title="Forward 60 seconds">🡺</button>
         <button type="button" data-action="frame-back" data-requires-media title="Previous frame">⇤</button>
         <button type="button" data-action="frame-forward" data-requires-media title="Next frame">⇥</button>
         <button type="button" data-action="rate" data-rate-state="normal" data-requires-media title="Toggle 1× / fast rate (Z)" aria-label="Playback rate: 1×">
           <svg data-rate-icon="normal" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="M9 8l3-2v12m-3 0h6"/></svg>
           <svg data-rate-icon="slow" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="M7 10a5 4 0 0 1 10 0v2a5 4 0 0 1-10 0zM9 8.5 12 12l3-3.5M12 12v4M7 11H4m3 3-1 2m11-5h2m-2 3 1 2M17 10h2a2 2 0 1 1-1.5 3.3"/></svg>
           <svg data-rate-icon="fast" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="M8 13c0-2.8 1.8-4.5 4.5-4.5S17 10 17 13v1a4.5 4.5 0 0 1-9 0zM10.3 8.8C8.5 5 8.6 2 10 2s2.5 3.3 2.7 6m1.3.2c0-4.3 1.3-6.5 2.5-6 1.4.6.4 4.6-.1 6.2M8 13H6m11 0h2M9.5 17 8 19m6.5-2 1.5 2"/><circle cx="14" cy="11.5" r=".5"/></svg>
         </button>
         <button type="button" data-action="mute" data-mute-state="unmuted" data-requires-media title="Mute / unmute (M)" aria-label="Mute">
           <svg data-icon="unmuted" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="M4 10v4h4l5 4V6l-5 4H4zM16 9a5 5 0 0 1 0 6m2-8a8 8 0 0 1 0 10"/></svg>
           <svg data-icon="muted" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="M4 10v4h4l5 4V6l-5 4H4zm13-1 5 6m0-6-5 6"/></svg>
         </button>
      </div>
      <div class="row">
         <button type="button" data-action="set-a" data-requires-media title="Set A marker ([)">A</button>
         <button type="button" data-action="set-b" data-requires-media title="Set B marker (])">B</button>
         <button type="button" data-action="reset-ab" data-requires-media title="Clear A-B markers (\\)">\\</button>
         <label class="inline">Fast <input type="number" min="0.1" max="16" step="0.1" data-setting="fast-rate"></label>
         <label class="inline"><input type="checkbox" data-control="loop"> Loop</label>
         <button type="button" data-action="scroll" data-requires-media title="Scroll active media into view">⌖</button>
         <button type="button" data-action="rotate-left" data-requires-media title="Rotate 90° anticlockwise">⭯</button>
         <button type="button" data-action="rotate-right" data-requires-media title="Rotate 90° clockwise">⭮</button>
         <button type="button" data-action="fullscreen" data-requires-media title="Fullscreen">⛶</button>
         <button type="button" data-action="pip" data-requires-media title="Picture-in-picture">▣</button>
         <button type="button" data-action="copy-page" title="Copy page URL" aria-label="Copy page URL">
           <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6zM14 3v5h5M9 13h6m-6 4h6"/></svg>
         </button>
         <button type="button" data-action="copy-source" data-requires-media title="Copy active media URL" aria-label="Copy active media URL">
           <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14m10-14v14M3 9h4m-4 6h4m10-6h4m-4 6h4"/></svg>
         </button>
         <button type="button" data-action="download-frame" data-requires-media title="Download current frame as PNG" aria-label="Download current frame as PNG">
           <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="M3 8h4l2-3h6l2 3h4v11H3z"/><circle cx="12" cy="13" r="4"/></svg>
         </button>
         <button type="button" data-action="copy-frame" data-requires-media title="Copy current frame as PNG" aria-label="Copy current frame as PNG">
           <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2"/></svg>
         </button>
         <button type="button" data-action="time-details" title="Show playback time details">+</button>
      </div>
    </div>

    <div class="seekbar">
      <div class="seekbar-controls">
        <label class="inline">L
          <input type="range" min="0" max="0.25" step="0.001" value="0" data-control="volume-low" data-volume-slider>
        </label>
        <label class="inline">E
          <input type="range" min="0.25" max="1" step="0.001" value="0.25" data-control="volume-high" data-volume-slider>
        </label>
      </div>
    </div>
    <details class="settings">
      <summary>Settings</summary>
      <label class="inline"><input type="checkbox" data-setting="auto-hide"> Auto-hide</label>
      <button type="button" data-action="attach" aria-pressed="false" title="Attach the panel to the selected page element">Attach</button>
      <label>Small seek (seconds) <input type="number" min="0.1" step="0.1" data-setting="small-step"></label>
      <label>Large seek (seconds) <input type="number" min="0.1" step="1" data-setting="large-step"></label>
      <label>Attach selector <input type="text" placeholder=".video-player" data-setting="attach-selector"></label>
      <label><input type="checkbox" data-setting="shortcuts"> Enable keyboard shortcuts</label>
      <label><input type="checkbox" data-setting="auto-pause"> Auto-pause when tab is hidden</label>
      <p>Shortcuts: K play/pause · Z rate · M mute · [ / ] / \\ set or clear A-B repeat. Middle-click a video to toggle playback.</p>
    </details>
    <output data-role="notice" aria-live="polite"></output>
  </section>
`;

// Keep this policy limited to the script's fixed markup, never page-provided strings.
const PANEL_MARKUP_POLICY =
  typeof trustedTypes === 'undefined'
    ? null
    : trustedTypes.createPolicy('tm-video-controls-lite', {
        createHTML: () => PANEL_MARKUP,
      });

const PANEL_STYLES = `
  :host {
    all: initial !important;
    position: fixed !important; left: 0 !important; top: 0 !important;
    display: block !important; width: 100vw !important; height: 100vh !important;
    z-index: 2147483646 !important; overflow: visible !important;
    pointer-events: none !important;
  }
  :host(.attached) {
    position: static !important; inset: auto !important;
    display: contents !important; width: auto !important; height: auto !important;
    z-index: auto !important; pointer-events: auto !important;
  }
  :host([hidden]) { display: none !important; }
  #tm-video-controls-lite {
    position: fixed; z-index: 2147483646; left: 12px; top: 100px;
    box-sizing: border-box; max-width: min(96vw, 430px); padding: 7px;
    color: #f4f7fb; background: #203246; border: 1px solid #4f6c85;
    border-radius: 8px; box-shadow: 0 4px 18px #0008;
    font: 12px/1.4 system-ui, sans-serif; opacity: .88; pointer-events: auto;
  }
  #tm-video-controls-lite:hover, #tm-video-controls-lite:focus-within { opacity: 1; }
  #tm-video-controls-lite * { box-sizing: border-box; }
  #tm-video-controls-lite [data-role="header"], #tm-video-controls-lite .summary,
  #tm-video-controls-lite .controls .row, #tm-video-controls-lite .seekbar,
  #tm-video-controls-lite .seekbar-controls {
    display: flex; flex-wrap: wrap; align-items: center; gap: 4px;
  }
  #tm-video-controls-lite .seekbar-controls {
    flex: 1 1 200px; min-width: 200px;
    flex-direction: column; align-items: stretch;
  }
  #tm-video-controls-lite .controls {
      display: flex;
      flex-direction: column;
      gap: 4px;
  }
  #tm-video-controls-lite [data-role="header"] { cursor: move; padding-bottom: 4px; }
  #tm-video-controls-lite [data-role="header"] > * { cursor: auto; }
  #tm-video-controls-lite .state, #tm-video-controls-lite .tracks span {
    display: inline-block; padding: 2px 5px; border-radius: 4px;
    color: #182631; background: #e5b93f; font-weight: 650;
  }
  #tm-video-controls-lite .state, #tm-video-controls-lite .tracks span,
  #tm-video-controls-lite .media-readouts [data-readout],
  #tm-video-controls-lite .details b[data-readout]:not([data-readout="source"]),
  #tm-video-controls-lite button[data-action="play"],
  #tm-video-controls-lite button[data-action="rate"],
  #tm-video-controls-lite button[data-action="mute"] {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-variant-numeric: tabular-nums; text-align: center;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  #tm-video-controls-lite .state[data-state="active"] {
    width: calc(4ch + 10px); flex: 0 0 calc(4ch + 10px);
  }
  #tm-video-controls-lite .state[data-state="ready"],
  #tm-video-controls-lite .state[data-state="network"],
  #tm-video-controls-lite .state[data-state="error"] {
    width: calc(2ch + 10px); flex-basis: calc(2ch + 10px);
  }
  #tm-video-controls-lite .state[data-readout="fps"] {
    width: calc(5ch + 10px); flex-basis: calc(5ch + 10px);
  }
  #tm-video-controls-lite .state[data-readout="bitrate"] {
    width: calc(6ch + 10px); flex-basis: calc(6ch + 10px);
  }
  #tm-video-controls-lite .state[data-readout="dimensions"] {
    width: calc(10ch + 10px); flex-basis: calc(10ch + 10px);
  }
  #tm-video-controls-lite .state[data-readout="area"] {
    width: calc(6ch + 10px); flex-basis: calc(6ch + 10px);
  }
  #tm-video-controls-lite .tracks span {
    width: calc(5ch + 10px); flex: 0 0 calc(5ch + 10px);
  }
  #tm-video-controls-lite .tracks[hidden],
  #tm-video-controls-lite .tracks span[hidden] { display: none; }
  #tm-video-controls-lite .state.good { background: #67ce8b; }
  #tm-video-controls-lite .state.bad { color: white; background: #d84c4c; }
  #tm-video-controls-lite .state.metric-low {
    color: white; background: #d84c4c;
  }
  #tm-video-controls-lite .state.metric-regular {
    color: #182631; background: #e5b93f;
  }
  #tm-video-controls-lite .state.metric-high { background: #67ce8b; }
  #tm-video-controls-lite .state.value-changed {
    animation: readout-pulse 450ms ease-out;
    transform-origin: center;
  }
  @keyframes readout-pulse {
    50% { filter: brightness(1.35); transform: scale(1.08); }
  }
  @media (prefers-reduced-motion: reduce) {
    #tm-video-controls-lite .state.value-changed { animation-duration: 1ms; }
  }
  #tm-video-controls-lite button, #tm-video-controls-lite input,
  #tm-video-controls-lite summary {
    color: inherit; font: inherit;
  }
  #tm-video-controls-lite button {
    min-height: 25px; padding: 3px 7px; border: 0; border-radius: 4px;
    background: #347da5; cursor: pointer;
  }
  #tm-video-controls-lite button > svg {
    display: block; width: 16px; height: 16px;
    fill: none; stroke: currentColor; stroke-linecap: round;
    stroke-linejoin: round; stroke-width: 1.8;
  }
  #tm-video-controls-lite button[data-action="rate"] > svg,
  #tm-video-controls-lite button[data-action="mute"] > svg { display: none; }
  #tm-video-controls-lite button[data-action="rate"][data-rate-state="normal"] > svg[data-rate-icon="normal"],
  #tm-video-controls-lite button[data-action="rate"][data-rate-state="slow"] > svg[data-rate-icon="slow"],
  #tm-video-controls-lite button[data-action="rate"][data-rate-state="fast"] > svg[data-rate-icon="fast"],
  #tm-video-controls-lite button[data-action="mute"][data-mute-state="unmuted"] > svg[data-icon="unmuted"],
  #tm-video-controls-lite button[data-action="mute"][data-mute-state="muted"] > svg[data-icon="muted"] {
    display: block;
  }
  #tm-video-controls-lite button:hover:not(:disabled) { background: #479ac5; }
  #tm-video-controls-lite button:disabled { cursor: not-allowed; opacity: .45; }
  #tm-video-controls-lite input[type="number"] { width: 55px; }
  #tm-video-controls-lite input[type="text"] { width: 170px; }
  #tm-video-controls-lite input[type="range"] { accent-color: #4cb4e8; }
  #tm-video-controls-lite .summary { padding: 3px 0; }
  #tm-video-controls-lite .tracks { margin-left: auto; display: flex; gap: 3px; }
  #tm-video-controls-lite .seekbar { margin-top: 4px; align-items: flex-start; }
  #tm-video-controls-lite .media-readouts {
    display: flex; flex-direction: row; flex: 0 0 auto; gap: 2px;
  }
  #tm-video-controls-lite .seekbar-controls .inline { width: 100%; }
  #tm-video-controls-lite input[data-volume-slider] { flex: 1; width: 100%; min-width: 0; }
  #tm-video-controls-lite input[data-control="progress"] { flex: 1 1 100%; width: 100%; min-width: 200px; }
  #tm-video-controls-lite input[data-control="volume"] { width: 110px; }
  #tm-video-controls-lite .inline { display: inline-flex; align-items: center; gap: 3px; }
  #tm-video-controls-lite .details { display: flex; flex-wrap: wrap; gap: 10px; padding: 5px; background: #172736; }
  #tm-video-controls-lite .details[hidden] { display: none; }
  #tm-video-controls-lite .details .source { max-width: 100%; overflow-wrap: anywhere; }
  #tm-video-controls-lite .settings { margin-top: 4px; }
  #tm-video-controls-lite .settings summary { cursor: pointer; }
  #tm-video-controls-lite .settings label { display: inline-flex; align-items: center; gap: 4px; margin: 3px 7px 3px 0; }
  #tm-video-controls-lite .settings p { margin: 4px 0; color: #cfdae4; }
  #tm-video-controls-lite .media-readouts [data-readout] {
    display: inline-block; width: calc(10ch + 10px); flex: 0 0 calc(10ch + 10px);
  }
  #tm-video-controls-lite .media-readouts [data-readout="progress"] {
    width: calc(7ch + 10px); flex-basis: calc(7ch + 10px);
  }
  #tm-video-controls-lite .media-readouts [data-readout="adjusted-remaining"] {
    width: calc(22ch + 10px); flex-basis: calc(22ch + 10px);
  }
  #tm-video-controls-lite .media-readouts b[data-readout] {
    display: inline-block; width: calc(10ch + 10px);
  }
  #tm-video-controls-lite .media-readouts b[data-readout="rate-details"] {
    width: calc(7ch + 10px);
  }
  #tm-video-controls-lite .details b[data-readout]:not([data-readout="source"]) {
    display: inline-block; width: calc(10ch + 10px);
  }
  #tm-video-controls-lite .details b[data-readout="rate-details"] {
    width: calc(7ch + 10px);
  }
  #tm-video-controls-lite button[data-action="rate"] {
    width: calc(3ch + 14px); flex: 0 0 calc(3ch + 14px);
  }
  #tm-video-controls-lite button[data-action="play"],
  #tm-video-controls-lite button[data-action="mute"] {
    width: calc(3ch + 14px); flex: 0 0 calc(3ch + 14px);
  }
  #tm-video-controls-lite output { display: none; color: #f5d779; padding-top: 3px; }
  #tm-video-controls-lite output.visible { display: block; }
  #tm-video-controls-lite.auto-hide:not(:hover):not(:focus-within) > :not([data-role="header"]) { display: none; }
  #tm-video-controls-lite.auto-hide:not(:hover):not(:focus-within) { opacity: .5; }
  #tm-video-controls-lite.attached { z-index: 2147483646; width: fit-content; }
`;

void startVideoControlsLite();
