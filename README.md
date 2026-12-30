# Global Video Controls Userscript

## Lite Version

Install **[`[tm] global-video-controls-lite.user.js`](./%5Btm%5D%20global-video-controls-lite.user.js)** as a separate userscript when you want a smaller controller without the full script's subtitle automation, profile routing, playtime history, Shadow DOM indexing, iframe bridge, or Gist sync.

The lite control panel and its stylesheet live in an open Shadow DOM root, isolating the controls from page styles and preventing the panel's styles from affecting the site. The panel appears only while at least one eligible media element is present and hides when the last one is removed or becomes ineligible; it responds to media added or removed as the page changes. In floating mode, its shadow host is a viewport-sized, pointer-transparent overlay attached directly to the document element, keeping the panel independent of page-body sizing and layout. In attached mode, the host moves into the selected page element and returns to floating mode if that element is removed. Saved floating coordinates are clamped so the panel header stays reachable after a viewport-size change. When Trusted Types are available, the script uses a dedicated policy for its fixed panel markup so initialization works in documents that require `TrustedHTML` for HTML assignments.

The lite script discovers page `<video>` and `<audio>` elements as the page changes, then chooses one active item in this order: playing, visible in the viewport, highest paint order, CSS `z-index`, and displayed area. It ignores media without loaded metadata, media reporting a source error or no source, and media with a zero or unavailable duration; live media with an infinite duration remains eligible. Videos must report at least 64 pixels in both intrinsic dimensions, which filters out tracking pixels and tiny thumbnails. Eligibility is reevaluated as media readiness, duration, and error state change. A custom player can opt in by adding `data-video-controls-media` to its host and exposing its native `HTMLMediaElement` as a `mediaElement`, `video`, or `audio` property. Open or closed Shadow DOM and cross-frame media are intentionally not traversed. For example, on a page with no recognized media or only ineligible media, the panel remains hidden; once a recognized item becomes eligible, the panel appears, and it hides again when no eligible media remains.

Track badges in the panel header appear only when there is at least one text track or more than one audio or video track. Audio and video counts depend on the browser exposing their track collections; when unavailable, those badges are omitted.

Example custom-player integration:

```html
<my-player data-video-controls-media></my-player>
```

```js
customElements.define('my-player', class extends HTMLElement {
  get mediaElement() {
    return this.querySelector('video');
  }
});
```

The page should define the custom element and expose its native media node; the lite script then observes the player host and controls that node.

Use the panel buttons for play/pause, restart, 5-second and 60-second seeks, frame stepping, A-B repeat, rate toggle, loop, mute, volume, rotation, fullscreen, picture-in-picture, frame export, and URL copying. The rate button shows a turtle below 1×, a `1` at 1×, and a rabbit above 1×; hover or focus it (or use a screen reader) to get the exact current rate and toggle target. Keyboard shortcuts are enabled initially: **K** toggles playback, **Z** toggles 1×/configured fast rate, **M** toggles mute, **[** sets A, **]** sets B, and **\\** clears A-B markers. Middle-clicking the active media also toggles playback. Shortcuts are ignored while typing and can be disabled in **Settings**.

To use it, choose an active media item and click the playback controls; set the fast rate and seek intervals in the panel or **Settings**. The low-volume slider covers **0–0.25**, while the extended slider covers **0.25–1**; either slider changes the same media volume. Click **📷** to download a PNG frame or **📋** to copy it where image clipboard permissions are available.

Drag the panel header to move the floating panel; use **Attach** with a CSS selector to place it in a page element. If the target is added later or replaced during page navigation, the panel retries attachment as the DOM changes. If the saved position would place the panel off-screen, it is moved back into the viewport and the corrected coordinates are saved; viewport resizing also repositions it when needed. Auto-hide, position, attachment, shortcut and focus-pause toggles, seek intervals, and fast rate are saved separately for each hostname through userscript storage. The time summary reports the active media's position and duration only; it does not record per-page play/wait history. Frame-rate and bitrate indicators are best-effort estimates from browser counters, averaged over the last five seconds of eligible playback. They update only while the active video is playing at 1× and not seeking, retain their last calculated averages while playback is paused, stopped, seeking, or at another speed, and restore the cached values when switching between media elements. The FPS badge is red below 24, yellow from 24 to below 60, and green from 60 FPS; bitrate uses the same colors below 1000, from 1000 to below 5000, and at least 5000 kbps. The intrinsic-dimensions badge is red below 2,073,600 pixels and green at or above that area; the displayed/source area percentage is green through 100% and red above 100%. Each of these four badges pulses when its displayed value changes.

These color boundaries are script-configurable in `TELEMETRY_THRESHOLDS` near the top of the lite userscript (not in the panel UI). For example, change `frameRate.high` to `50` to make readings from 50 FPS green, or change `videoAreaPixels` to adjust the resolution boundary. Bitrate thresholds are expressed in kbps.

## Features

- **Site-wide media discovery:** Automatically finds `<video>` and `<audio>` elements and selects the most relevant eligible item. Elements without loaded metadata, with an error or no source, with no positive duration, or videos smaller than 64×64 intrinsic pixels are ignored.
- **Floating control panel:** Drag or attach the panel to a page element; drag positions, attachment, auto-hide, and profile settings persist by hostname. **Use:** open the panel on a media page, drag it to a preferred position, or click `📌` for attached mode.
- **Playback controls:** Play/pause, loop, restart, 5-second and 60-second seeking, precise frame stepping, scroll-to-player, resize, 90-degree rotation, full screen, and Picture-in-Picture. **Use:** use the header and control-panel buttons, or middle-click the active video to toggle playback.
- **Speed controls:** Manual 0x–2x speed adjustment, instant 1x/fast-speed toggling, and synchronized slider and number input. **Use:** click `💨`, or right-click it to open the precise speed popup.
- **Keyboard controls:** `j`/`l` seek by 5 seconds, `z` toggles normal/fast speed, `x`/`c` decrease/increase speed by 0.5x, `m` toggles mute, `b`/`n` adjust volume in coarse steps, and `Shift+B`/`Shift+N` adjust volume in fine steps. `Shift+Z` toggles subtitle auto-speed.
- **Volume controls:** Independent low-volume (0–0.25) and extended-volume (0.25–1) sliders, mute, and `Shift+M` for reset-to-50-percent. **Use:** adjust either volume slider; either one updates the actual media volume.
- **Subtitle auto-speed:** Reads visible subtitle text from a CSS selector, including open Shadow DOM, switches to 1x while subtitles are present, and switches to a configurable fast speed after a 180 ms grace period when text disappears. Music symbols force fast speed. **Use:** enter a selector such as `.ytp-caption-segment`, then enable `Subtitle auto-speed` or `🚀`.
- **Subtitle selector tools:** Validates and remembers per-profile selectors, highlights availability with the `🚀` indicator, enables subtitle text selection/copy styling, centers matched subtitle roots in iframe contexts, and detects matching selectors across profiles for merge prompts.
- **Pause on focus loss:** Automatically pauses in the active tab or iframe when the window loses focus and resumes on focus when safe. **Use:** enable `Pause on focus loss`.
- **Frame export:** Download the current frame as a PNG or copy it to the clipboard. **Use:** click `📷` to download or `📋` to copy.
- **Page and media copying:** Copy the current page URL or active media `currentSrc` directly from the panel with userscript clipboard APIs.
- **Live playback summary:** Percentage, elapsed/remaining time, adjusted remaining time, duration, and playback rate appear in a column to the left of the seekbar. These readouts use fixed-width monospace text to keep the panel steady during playback. **Use:** click the `Time progress` row to open per-page playtime, waiting time, duration, and current-position details.
- **Optional playtime tracking:** Separately stored, disabled by default, and normalized by top-level page URL. Iframe media requests the parent-tab URL so iframe views count under the parent page. **Use:** enable `Enable playtime tracking` in the time-progress popup.
- **Live media telemetry:** Reports frame rate, estimated bitrate, displayed-to-source dimensions, text/audio/video track availability, playback state, ready state, network state, and media errors. Header colors classify FPS, bitrate, intrinsic video pixel area, and displayed/source area percentage; hover over the readouts for units and context. FPS, bitrate, dimensions, and area percentage pulse when their displayed values change. State badges update from media events; dimensions update through `ResizeObserver`.
- **Profile and hostname routing:** Stores one canonical JSON profile/rule configuration, supports exact and wildcard hostname rules, duplicate-selector startup detection, and profile merge prompts.
- **GitHub Gist sync:** Optional push/pull/status setup using a private token and hardcoded gist/file targets. Supports debounced automatic pushes, cross-tab storage-change listeners, startup/pull loop suppression, and a lightweight cross-tab lock.
- **Shadow DOM support:** Indexes open/nested shadow roots for efficient media and subtitle discovery and observes DOM mutations; closed roots are only best-effort by browser encapsulation.
- **Iframe support:** Keeps positions and playback focus behavior frame-local, bridges top-page URL tracking between frames, and can center matched subtitle roots inside the iframe.
- **Special/optional requirements:** Best performance uses a modern userscript manager with GM storage/menu/clipboard APIs, `MutationObserver` or the shared Central Observer API, `ResizeObserver`, `fetch`, Canvas 2D, `navigator.clipboard`/`ClipboardItem` for image copy, and browser Picture-in-Picture and Fullscreen APIs.

## Subtitle Auto-Speed (DOM Selector Mode)

This userscript now includes a speed-transition mode inspired by mpv behavior, adapted for webpages.

Shadow DOM support:

- Video and audio detection now searches through reachable shadow roots.
- Subtitle selector matching also searches through reachable shadow roots.
- Shadow roots are indexed at startup and when new subtrees are added, avoiding a full-page wildcard scan on every media or subtitle lookup.
- Closed shadow roots are best-effort only: they can be supported when created after script injection, but browser encapsulation can still block full coverage.

Behavior:

- If your subtitle selector matches visible, non-empty subtitle text, playback is forced to normal speed (`1x`).
- If your subtitle selector is not found, playback is forced to your configured fast speed after a short grace window so brief subtitle gaps do not cause speed flapping.
- If your selector matches elements but they are empty (or only whitespace), playback stays at your configured fast speed.
- If matched subtitle text contains common musical symbols (`♪`, `♫`, `♬`, `♩`, `🎵`, `🎶`), playback is forced to fast speed.
- Elements matching the subtitle selector (and their descendants) are forced to text-selection-friendly styles (`user-select: text`, pointer events enabled, text cursor), so subtitle text can be selected/copied more reliably.
- When the userscript is running inside an iframe and a subtitle selector is set, the matched subtitle root is also repositioned toward the iframe center (`50% / 50%`) as a best-effort override.

This approach is site-agnostic and works even when native media text tracks are unavailable.

## How To Use

1. Open the control panel on a page with video.
2. In the header's second row, use the `💨` button for manual speed toggle and the `🚀` toggle button for subtitle speed transition mode.
   - **Right-click on the `💨` speed toggle button** to open the speed controls popup for precise speed adjustment.
   - The speed slider in the popup ranges from **0 to 2**, with the middle (center) at **1x** (normal speed).
   - Drag the slider **left** to reduce speed, **right** to increase speed.
   - The speed number input and slider stay synchronized in real-time.
3. You can also enable the same transition mode from `Subtitle auto-speed` (checkbox); both controls stay synchronized.
4. When the active site profile has a subtitle CSS selector saved in userscript storage, the `🚀` button shows a tiny green corner dot.
5. Enter a subtitle CSS selector in `Subtitle selector`.
6. If you try to enable subtitle speed transition while the selector is empty, the script refuses to enable it and prompts you to enter the selector manually.
7. Set `Auto fast speed` (for subtitle gaps).
8. Enable `Pause on focus loss` if you want playback to stop when the tab loses focus, the browser is minimized, or you switch away.
9. Use the two volume sliders to control playback volume: the main slider controls `0` to `0.25`; the extended slider controls `0.25` to `1`.
10. Use `📷` to download a PNG snapshot, or `📋` to copy the current frame image to your clipboard.
11. The header now also shows compact fixed-width media-state badges next to the cycle button for player, ready, network, and error status; hover each badge to see the full code mapping.
12. Click the `Time progress` row in the header to open a small summary popup. Playtime tracking and storage are disabled by default; enable `Enable playtime tracking` in this popup when you want the summary and per-page playtime data saved.
13. Click `📌` to attach the panel. If no selector is configured, it opens the settings popup and focuses `Panel attach selector`; enter a page-element CSS selector, then click `📌` again. You can also open the popup by right-clicking the `🚀` button.
14. Attached mode keeps the panel in the page layout and disables dragging, which helps keep it away from important content. If the selector matches nothing yet, the panel stays floating until `waitFor` detects the target element; invalid selectors remain floating.
15. Floating popups that should survive panel view changes now use the shared `control-popup` class, so new popups can stay visible without adding more UI-state exceptions.

## Sync Config Across Devices (GitHub Gist)

The script now supports optional config sync using GitHub Gists.

What syncs:

- The canonical `globalVideoControls` JSON payload (`profiles` + `rules`).

What does not sync:

- Your GitHub token. The token is stored locally in userscript storage and never uploaded into the gist file.

### Setup

1. Open your userscript manager menu for this script.
2. Run `Video Controls: Sync Setup (GitHub Gist)`.
3. Provide:

- A GitHub personal access token with `gist` scope.
- Gist ID is hardcoded to `fa95900daa3e342803a3014e4a1285e9`.
- File name is hardcoded to `video-controls.json`.
- Visibility for newly created gists (`secret` or `public`).

Setup now prompts only for the GitHub token (stored locally in userscript storage).

### Manual Sync Actions

- `Video Controls: Sync Push -> Gist`: uploads current local config to gist.
- `Video Controls: Sync Pull <- Gist`: downloads gist config and applies immediately.
- `Video Controls: Sync Status`: shows current sync setup and last sync timestamp.

### Automatic Sync

- Local config writes now trigger automatic sync push to gist.
- Auto-push is debounced (about 2.5 seconds), so rapid UI edits are batched.
- Auto-push is silent (no success alert); failures are logged to console.
- Auto-push is intentionally skipped during startup config hydration and during `pull` imports to avoid sync loops.
- A `GM_addValueChangeListener` / `GM.addValueChangeListener` hook listens for cross-tab config storage changes and schedules sync from those updates too.
- A lightweight userscript-storage lock is used so multiple tabs do not spam duplicate auto-push requests at the same time.

If your userscript manager does not expose menu commands, use console helpers:

- `window.globalVideoControlsSync.setup()`
- `window.globalVideoControlsSync.push()`
- `window.globalVideoControlsSync.pull()`
- `window.globalVideoControlsSync.status()`

### Security Notes

- Keep your gist token private and prefer `secret` gist visibility unless you intentionally want public sharing.
- Anyone with a secret gist URL can read it.
- `pull` replaces local config with gist content after normalization.

The subtitle auto-speed status badge was removed from the panel UI. The feature behavior still follows visible-text subtitle detection and music-symbol override rules described above.

## Suggested Selectors

Examples to try and adjust per site:

- `.ytp-caption-segment`
- `.caption-window`
- `.jw-text-track-cue`
- `.vjs-text-track-cue`
- `.subtitle`

Tip:

- Prefer a selector that appears only when subtitle text is shown (not always-on wrapper elements).
- If subtitles live inside a web component, keep the selector relative to the subtitle nodes themselves; the script now searches inside shadow roots automatically.

## Notes

- Settings are stored in one canonical userscript JSON object under `globalVideoControls`, with separate `profiles` (settings payloads) and `rules` (hostname routing).
- Canonical storage key is `globalVideoControls`, and its value must be an object containing `profiles` and `rules`.
- Old per-host flat keys are no longer read or migrated. Storage is profile/rule JSON only.
- On first run, the script seeds a default config object. If no rule matches the current hostname, the first setting write auto-creates an exact-host rule and profile (for example `auto:example.com`).
- Wildcard rule patterns are supported (for example `vidrock.*` and `*.vidsrc.*`) so TLD/domain changes can keep using the same profile.
- Setting changes are persisted immediately to the active profile when they are meant to survive reloads (for example panel drag position, subtitle selector edits, auto-hide toggle, and fast speed value).
- Playtime tracking is controlled by the per-profile `timeTrackingEnabled` setting and defaults to `false`. When disabled, the script does not read, collect, or write playtime data.
- Panel attachment mode and its CSS selector are persisted in the active profile and included in the canonical gist sync payload.
- Panel drag position is stored per context: top-level pages use `panelPosition`, and iframe runs use `panelPositionIframe` with a fallback to the top-level position when no iframe-specific value exists yet.
- Subtitle auto-speed enabled is session-only now; it resets on reload and is not written into profile storage.
- On startup, the script scans for duplicate subtitle selectors across profiles and can prompt to merge them into one profile.
- Duplicate selector matching is escape-tolerant for common quote variants (for example `[data-testid=\"caption-container\"]` and `[data-testid=caption-container]` are treated as the same selector for duplicate detection).
- Duplicate-profile merge target defaults to the active profile. If non-selector fields conflict, active profile values win and missing target fields may be filled from merged profiles.
- Subtitle auto-speed presence checks are observer-driven and re-evaluate subtitle state immediately on DOM mutations, with a local `MutationObserver` fallback for compatibility.
- Subtitle auto-speed also waits briefly before switching back to fast speed when captions disappear, which smooths tiny gaps between subtitle segments.
- When `Pause on focus loss` is enabled, playback resumes automatically when the tab regains focus after an automatic pause.
- While auto-speed is enabled, manual speed hotkeys (`z`, `x`, `c`) are ignored to avoid conflicts.
- Disabling subtitle auto-speed immediately resets playback to `1x`.
- The auto-pause behavior is frame-local, so it continues to work when the userscript is running inside an iframe.
- Time tracking is stored separately in local userscript storage under `globalVideoControlsTimeTracking` and is not included in the GitHub Gist sync payload.
- Time tracking is keyed by a normalized top-level page URL (hash and volatile playback query params are ignored). In iframe contexts, the script now requests the parent-tab URL from the top frame via `window.postMessage` so iframe playback is stored under the parent page key.
- Subtitle centering in iframes is only attempted when you provide a non-empty subtitle selector.
- Cross-origin iframe players may expose subtitles outside the userscript context; in that case, use a selector that is visible from the current page context.
- Open shadow roots are supported directly; closed shadow roots are only partially discoverable by platform design.
- Two volume sliders provide fine-grained volume control: the base slider adjusts `0` to `0.25` (quiet range), and the extended slider adjusts `0.25` to `1` (normal to loud range). Both sliders are always visible and work independently.
- The control panel remembers its dragged position in the active profile and respawns there on reload; if no saved position exists yet, it starts at the default location and does not write a position until you manually drag it.
- If saved coordinates become off-screen (for example after viewport size changes), they are clamped back into view automatically.
- The header now shows playback percentage (`played / duration * 100`) and updates continuously during playback.
- Header value badges briefly pulse whenever their displayed text changes for the frame rate, bitrate, video-dimension, and displayed-area percentage readouts. Their color thresholds are editable in the lite script's `TELEMETRY_THRESHOLDS` configuration.
- Header status badges now cover player state, ready state, network state, and media errors, and they update from video event listeners instead of polling.
- The header now has two rows inside `contPanelHeader`; the second row contains manual speed toggle (`💨`) and subtitle transition toggle (`🚀`).
- The subtitle transition toggle (`🚀`) now shows a tiny green corner dot when the active site profile has a stored subtitle CSS selector.
- Internal control panel DOM updates are ignored by the page-level `MutationObserver` trigger path, which prevents self-induced refresh loops while paused.

### Storage Shape

```json
{
  "profiles": {
    "default": {
      "autoHide": false,
      "autoPauseOnBlur": false,
      "autoSpeedSelector": "",
      "autoSpeedFast": 3,
      "panelAttached": false,
      "panelAttachSelector": ""
    },
    "streamingDefault": {
      "autoHide": true,
      "autoPauseOnBlur": true,
      "panelPosition": { "left": 12, "top": 1 },
      "panelPositionIframe": { "left": 24, "top": 18 }
    },
    "vidrock": {
      "autoHide": true,
      "autoSpeedSelector": "[data-testid=\"caption-container\"]",
      "panelPosition": { "left": 177, "top": 2 }
    }
  },
  "rules": {
    "cloudnestra.com": "streamingDefault",
    "vidrock.*": "vidrock",
    "*.vidsrc.*": "streamingDefault"
  }
}
```
