import dayjs from "dayjs";
import { createDownloadService } from "../services/download/download";
import { createSettingsService } from "../services/settings/settings";
import { createToastService } from "../services/toast/toast";
import type { MediaResource, MediaType } from "../types/instagram";
import {
  handleDownloadClick,
  queueResource,
  vp9FallbackMessage,
  type DownloadFlowDeps,
} from "./flow/download";
import type { DownloadParams } from "./extractors/filename";
import { inferExtension, shortcodeToMediaId } from "./extractors/filename";
import { storageCache } from "./extractors/storage";
import { createShadowMount, type ShadowMount } from "./modals/mount";

/**
 * Bridges the reference's `DownloadParams`-shaped handler output into our
 * per-profile-directory download flow (NoDirPopup, toast, chrome.downloads).
 *
 * Services are created lazily on first use so non-extension environments
 * (tests, options preview) don't trip `chrome.storage.local` access when
 * button.ts / content/index.ts are imported transitively.
 */

let cached: DownloadFlowDeps | null = null;

let _prewarmedMount: ShadowMount | null = null;

/**
 * VP9 streams with a download in flight. Preparing a VP9 file takes seconds
 * and up to a hundred megabytes of memory in the background, so a second
 * click on the same reel waits for the first instead of starting over.
 */
const vp9InFlight = new Set<string>();

/**
 * Names a VP9 stream for the in-flight guard by its path alone. The query
 * string carries the CDN signature, which can differ between two responses
 * that describe the same file.
 */
function mediaUrlPath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function prewarmModalMount(): void {
  if (!_prewarmedMount) _prewarmedMount = createShadowMount();
}

function modalMountFactory(): ShadowMount {
  const m = _prewarmedMount ?? createShadowMount();
  _prewarmedMount = null;
  const reprewarm = () => { _prewarmedMount = createShadowMount(); };
  setTimeout(reprewarm, 0);
  return m;
}

function getFlowDeps(): DownloadFlowDeps {
  if (!cached) {
    cached = {
      settings: createSettingsService(),
      download: createDownloadService(),
      toast: createToastService(),
      mountFactory: modalMountFactory,
    };
  }
  return cached;
}

export function referenceTypeToCanonical(t: string | undefined): MediaType {
  switch ((t ?? "").toLowerCase()) {
    case "post":
      return "post";
    case "reel":
      return "reel";
    case "stor":
    case "story":
      return "story";
    case "hght":
    case "highlight":
      return "highlight";
    case "thrd":
    case "threads":
      return "threads";
    default:
      return "post";
  }
}

export async function confirmRepeatDownload(key: string): Promise<boolean> {
  const deps = getFlowDeps();
  try {
    return !(await deps.settings.hasDownloaded(key)) ||
      window.confirm("This item has already been downloaded. Download it again?");
  } catch {
    deps.toast.failure("Could not check download history. Please try again.");
    return false;
  }
}

function mediaHistoryKey(resource: MediaResource, params: DownloadParams): string {
  const { shortcode, type, url, index, id } = resource;
  if (type === "story" || type === "highlight") {
    const itemId = params.storyId || (shortcode && (shortcodeToMediaId(shortcode) ?? shortcode));
    if (itemId) return `story:${itemId}`;
  }
  if (shortcode && !params.useUrlForHistory) {
    return `${type === "threads" ? "threads" : "ig"}:${shortcode}:${index ?? 1}`;
  }
  if (/^https?:\/\//i.test(url)) return `file:${mediaUrlPath(url)}`;
  return `${type}:${id}:${index ?? 1}`;
}

/**
 * Converts reference-shaped download params into our canonical MediaResource
 * and routes through `handleDownloadClick`.
 */
export async function downloadViaFlow(params: DownloadParams, saveAs = false): Promise<void> {
  if (!params.vp9) return startFlow(params, saveAs);
  const key = mediaUrlPath(params.vp9.videoUrl);
  if (vp9InFlight.has(key)) {
    getFlowDeps().toast.info("VP9 download already in progress");
    return;
  }
  vp9InFlight.add(key);
  try {
    await startFlow(params, saveAs);
  } finally {
    vp9InFlight.delete(key);
  }
}

async function startFlow(params: DownloadParams, saveAs: boolean): Promise<void> {
  const datetime = params.datetime ? dayjs(params.datetime as string | number) : dayjs();
  const username = params.username?.trim() || "instagram";
  const id = params.id || dayjs(datetime).format("YYYYMMDD_HHmmss");
  const resource: MediaResource = {
    url: params.url,
    id,
    type: referenceTypeToCanonical(params.type),
    username,
    index: params.index,
    fullName: params.fullName,
    shortcode: params.shortcode,
    uploadedAt: params.datetime != null && datetime.isValid() ? datetime.valueOf() : undefined,
    extension: inferExtension(params.url),
    isVideo: /\.mp4($|\?)|video/i.test(params.url),
    ...(params.vp9 && { vp9: params.vp9 }),
  };
  if (storageCache.canonical.skipPreviouslyDownloaded) {
    resource.historyKey = mediaHistoryKey(resource, params);
    if (!await confirmRepeatDownload(resource.historyKey)) return;
  }
  if (saveAs) {
    const deps = getFlowDeps();
    const result = await queueResource(resource, deps, { saveAs: true });
    if (!result.ok) deps.toast.failure(`Download failed: ${result.error}`);
    else if (result.usedVp9 === false) deps.toast.info(vp9FallbackMessage(username, result.convertedToH264));
    return;
  }
  await handleDownloadClick([resource], getFlowDeps());
}

/** Failure toast for extraction errors that can't produce a MediaResource. */
export function reportFailure(message: string): void {
  getFlowDeps().toast.failure(message);
}

/** Success toast (reserved; currently not used externally). */
export function reportSuccess(message: string): void {
  getFlowDeps().toast.success(message);
}

/**
 * Show a loading message during a VP9 manifest request.
 * Call the returned function to close the message.
 */
export function reportVp9Lookup(): () => void {
  return getFlowDeps().toast.loading("Checking for a VP9 version…");
}

/**
 * Persistent loading toast — shown while we wait for asynchronous data
 * (e.g. Instagram's XHR populating the storage cache after a SPA story
 * navigation). Does NOT auto-dismiss — call the returned function once
 * the wait completes or times out.
 *
 * @example
 * const dismiss = reportLoading("Loading story data…");
 * try { await waitForData(); } finally { dismiss(); }
 */
export function reportLoading(message: string): () => void {
  return getFlowDeps().toast.loading(message);
}
