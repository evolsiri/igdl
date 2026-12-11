import { render } from "preact";
import type { DownloadService, QueueResult } from "../../services/download/download";
import type { SettingsService } from "../../services/settings/settings";
import type { ToastService } from "../../services/toast/toast";
import type { MediaResource } from "../../types/instagram";
import type { Settings } from "../../types/settings";
import { storageCache } from "../extractors/storage";
import { NoDirPopup, type NoDirAction } from "../modals/NoDirPopup";
import { createShadowMount, type ShadowMount } from "../modals/mount";

export interface DownloadFlowDeps {
  settings: SettingsService;
  download: DownloadService;
  toast: ToastService;
  /** Shadow mount factory — injected for tests. Defaults to the real one. */
  mountFactory?: () => ShadowMount;
  /** Injected settings snapshot for tests — skips storageCache.canonical lookup. */
  settingsSnapshot?: Settings;
}

/**
 * Shared click pipeline for every download button. Runs on every surface
 * (post, reel, story, highlight, etc.) after the surface-specific handler
 * has extracted the `MediaResource[]`.
 *
 * Flow (PAC-2.3 / 2.4 / 2.5 / 2.6 / 2.7):
 *  0. If alwaysPromptSaveAs is enabled → Save As prompt, no routing.
 *  1. Else if the profile has a configured directory → silent download.
 *  2. Else if the profile is on the never-ask list → Save As prompt (browser dialog).
 *  3. Else → show NoDirPopup with three choices.
 *
 * Toasts fire on success/failure (PAC-3.1 / 3.2).
 */
export async function handleDownloadClick(
  resources: MediaResource[],
  deps: DownloadFlowDeps,
): Promise<void> {
  if (resources.length === 0) return;
  const username = resources[0].username;
  const normalized = username.trim().toLowerCase();

  const settings = deps.settingsSnapshot ?? storageCache.canonical;

  if (settings.alwaysPromptSaveAs) {
    await downloadAll(resources, deps, { saveAs: true });
    return;
  }

  const hasCustomDir = settings.profileDirectories.some((p) => p.username === normalized);
  const isNeverAsk = settings.neverAskProfiles.some((e) => e.username === normalized);

  if (hasCustomDir) {
    await downloadAll(resources, deps);
    return;
  }
  if (isNeverAsk) {
    await downloadAll(resources, deps, { saveAs: true });
    return;
  }

  const choice = await promptNoDir(
    {
      username,
      initialDirectory: `${settings.prefix}/`,
      defaultDirectory: settings.defaultDownloadDirectory,
    },
    deps.mountFactory ?? createShadowMount,
  );
  if (!choice) return;

  switch (choice.kind) {
    case "setDirectory":
      try {
        await deps.settings.addProfile({ username, directory: choice.directory });
      } catch (err) {
        deps.toast.failure(err instanceof Error ? err.message : String(err));
        return;
      }
      await downloadAll(resources, deps);
      return;
    case "default":
      await downloadAll(resources, deps);
      return;
    case "neverAsk":
      await deps.settings.addNeverAsk(username);
      await downloadAll(resources, deps, { saveAs: true });
      return;
  }
}

/**
 * Queues one resource through `DownloadService`. A resource with a VP9
 * rendition is fetched and remuxed before its download starts, which takes
 * seconds rather than milliseconds — a persistent loading toast covers the
 * wait and is dismissed however the call ends.
 *
 * The background falls back to the standard video by itself when it can't
 * build the VP9 file. If it never answers at all — its context was torn down
 * mid-remux — that fallback died with it, so the standard video is requested
 * here instead, once.
 *
 * "Never answered" is not proof that nothing was saved: a background stopped
 * after it started the download, but before it replied, leaves a file behind,
 * and the retry would add a second one. Without a Save As dialog that window
 * is a few milliseconds, and the retry is worth it. With one, the request
 * stays open for as long as the dialog does, so a Save As download is never
 * retried — the failure is reported instead.
 *
 * @example
 * const result = await queueResource(resource, deps, { saveAs: true });
 * if (result.ok && result.usedVp9 === false) deps.toast.info(vp9FallbackMessage(resource.username));
 */
export async function queueResource(
  resource: MediaResource,
  deps: Pick<DownloadFlowDeps, "download" | "toast">,
  options?: { saveAs?: boolean },
): Promise<QueueResult> {
  if (!resource.vp9) return deps.download.queue(resource, options);
  const dismiss = deps.toast.loading("Preparing VP9 download…");
  try {
    const result = await deps.download.queue(resource, options);
    if (result.ok || !result.transport || options?.saveAs) return result;
    const { vp9: _vp9, ...standard } = resource;
    const retried = await deps.download.queue(standard, options);
    return retried.ok ? { ...retried, usedVp9: false } : retried;
  } finally {
    dismiss();
  }
}

/**
 * Toast copy for a download that asked for VP9 but got the standard video
 * because the VP9 file couldn't be built. Leads with the outcome, like the
 * success toasts, so it doesn't read as a failed download.
 *
 * @example
 * deps.toast.info(vp9FallbackMessage("alice")); // "Downloaded @alice in standard quality — VP9 failed"
 */
export function vp9FallbackMessage(username: string, convertedToH264?: boolean): string {
  if (convertedToH264 === false) return `Downloaded @${username} in standard quality — H.264 preparation failed`;
  return `Downloaded @${username} in standard quality — VP9 failed`;
}

async function downloadAll(
  resources: MediaResource[],
  deps: DownloadFlowDeps,
  options: { saveAs?: boolean } = {},
): Promise<void> {
  let successes = 0;
  let canceled = 0;
  let firstError = "";
  // Only reels carry a VP9 rendition, and a reel is always a single resource.
  let usedVp9: boolean | undefined;
  let convertedToH264: boolean | undefined;
  for (const resource of resources) {
    const result = await queueResource(resource, deps, options.saveAs ? { saveAs: true } : undefined);
    if (result.ok) {
      successes += 1;
      convertedToH264 = result.convertedToH264 ?? convertedToH264;
      usedVp9 = result.usedVp9 ?? usedVp9;
    } else if (isUserCanceled(result.error)) {
      canceled += 1;
    } else if (!firstError) {
      firstError = result.error;
    }
  }
  const username = resources[0].username;
  if (firstError && successes === 0) {
    deps.toast.failure(`Download failed: ${firstError}`);
    return;
  }
  if (firstError) {
    deps.toast.failure(`Only ${successes}/${resources.length} downloaded — ${firstError}`);
    return;
  }
  if (canceled > 0 && successes === 0) {
    deps.toast.info(canceled === 1 ? "Download canceled" : `${canceled} downloads canceled`);
    return;
  }
  if (usedVp9 === false) {
    deps.toast.info(vp9FallbackMessage(username, convertedToH264));
    return;
  }
  if (resources.length > 1) {
    // Fewer than all can have succeeded: the rest were canceled in Save As.
    const noun = successes === 1 ? "item" : "items";
    deps.toast.success(`Downloaded ${successes} ${noun} from @${username}`);
    return;
  }
  if (convertedToH264) {
    deps.toast.success(`Downloaded @${username} in H.264`);
    return;
  }
  deps.toast.success(usedVp9 ? `Downloaded @${username} in VP9` : `Downloaded @${username}`);
}

// Chrome surfaces "User canceled" when the Save As dialog is dismissed;
// Firefox uses similar wording. Match both without overreaching.
function isUserCanceled(error: string): boolean {
  return /cancel/i.test(error);
}

interface NoDirArgs {
  username: string;
  initialDirectory: string;
  defaultDirectory: string;
}

async function promptNoDir(
  args: NoDirArgs,
  mountFactory: () => ShadowMount,
): Promise<NoDirAction | null> {
  return new Promise((resolve) => {
    const mount = mountFactory();
    const close = (result: NoDirAction | null) => {
      mount.dispose();
      resolve(result);
    };
    mount.render(
      <NoDirPopup
        username={args.username}
        initialDirectory={args.initialDirectory}
        defaultDirectory={args.defaultDirectory}
        onChoice={(action) => close(action)}
        onCancel={() => close(null)}
      />,
    );
  });
}

// Keep preact `render` reachable so tree-shaking doesn't strip it before we
// construct the dynamic Preact roots above.
void render;
