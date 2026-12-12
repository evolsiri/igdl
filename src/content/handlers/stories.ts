import dayjs from "dayjs";
import { downloadViaFlow, reportFailure, reportLoading } from "../downloadBridge";
import { isBlobUrl, resolveBlobUrlToDataUrl } from "../extractors/blob";
import { getStoryProgress } from "../extractors/dom";
import { getMediaName } from "../extractors/filename";
import {
  embeddedStoryReels, fetchStoryReel, getStoryMediaInfo, openInNewTab,
  storyItemHasId, storyItemUrl, storyReelsInJson, type StoryReel,
} from "../extractors/fn";
import { storageCache } from "../extractors/storage";

// Allow time for the viewer or its intercepted story data to load.
let retryAttempts = 3;
let retryDelayMs = 1500;

/**
 * Test-only: override retry timings so tests don't have to wait the full
 * retry window. Production code never calls this.
 *
 * @example
 * beforeEach(() => __setRetryTimingsForTesting(1, 0));
 */
export function __setRetryTimingsForTesting(attempts: number, delayMs: number): void {
  retryAttempts = attempts;
  retryDelayMs = delayMs;
}

/** @deprecated Use __setRetryTimingsForTesting instead */
export function __setTierATimingsForTesting(waitMs: number, pollMs: number): void {
  retryDelayMs = waitMs;
  void pollMs;
}

interface StoryView {
  url?: string;
  blobUrl?: string;
  poster?: string;
  time?: string | null;
}

/** Read the media in the same viewer as the button. Ignore offscreen slides and avatars. */
function readStoryView(button: HTMLElement): StoryView {
  const section = button.closest("section");
  const bounds = section?.getBoundingClientRect();
  const left = Math.max(0, bounds?.left ?? 0);
  const top = Math.max(0, bounds?.top ?? 0);
  const right = Math.min(window.innerWidth, bounds?.right ?? window.innerWidth);
  const bottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight);
  let root = section ?? button.parentElement;
  while (root && root !== document.body) {
    let media: HTMLVideoElement | HTMLImageElement | undefined;
    let largestArea = 0;
    for (const el of root.querySelectorAll<HTMLVideoElement | HTMLImageElement>("video, img")) {
      const style = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0" ||
        el.closest('[hidden], [aria-hidden="true"]') || r.width < 100 || r.height < 100) continue;
      const width = Math.max(0, Math.min(right, r.right) - Math.max(left, r.left));
      const height = Math.max(0, Math.min(bottom, r.bottom) - Math.max(top, r.top));
      const area = width * height;
      if (area > largestArea || (area === largestArea && media instanceof HTMLImageElement && el instanceof HTMLVideoElement)) {
        media = el;
        largestArea = area;
      }
    }
    if (!media) {
      if (root.tagName === "SECTION") break;
      root = root.parentElement;
      continue;
    }
    const time = root.querySelector("time")?.getAttribute("datetime");
    if (media instanceof HTMLVideoElement) {
      const sources = Array.from(media.querySelectorAll<HTMLSourceElement>("source[src]"), s => s.src);
      const urls = [media.currentSrc, media.src, ...sources];
      const blobUrl = urls.find(isBlobUrl);
      return { url: urls.find(isMediaUrl) ?? blobUrl, blobUrl, poster: media.poster, time };
    }
    return { url: media.currentSrc || media.srcset.split(/\s+/)[0] || media.src, time };
  }
  return {};
}

function isMediaUrl(url: unknown): url is string {
  return typeof url === "string" && /^https:\/\//i.test(url);
}

function matchStory(
  reel: StoryReel, username: string, mediaId: string | undefined,
  view: StoryView, index: number, steps: number,
): number {
  if (String(reel?.id).startsWith("highlight:")) return -1;
  if (reel?.user?.username?.toLowerCase() !== username.toLowerCase() || !Array.isArray(reel.items)) return -1;
  if (mediaId) return reel.items.findIndex(item => storyItemHasId(item, mediaId));
  const signal = view.poster || view.url;
  if (isMediaUrl(signal)) {
    const filename = new URL(signal).pathname.split("/").pop();
    const matched = reel.items.findIndex(i => [...i.video_versions ?? [], ...i.image_versions2?.candidates ?? []]
      .some(v => isMediaUrl(v.url) && filename && new URL(v.url).pathname.split("/").pop() === filename));
    if (matched >= 0) return matched;
    if (isMediaUrl(view.url) || !steps) return -1;
  }
  if (steps && steps !== reel.items.length) return -1;
  return reel.items.length === 1 ? 0 : index;
}

/** Keep story data from the active tab available across viewer navigation. */
export function cacheStoryResponse(endpoint: string, body: unknown): void {
  if (typeof endpoint !== "string" || !body || typeof body !== "object") return;
  const data = body as { data?: object; reels?: Record<string, StoryReel>; reels_media?: StoryReel[] };
  let reels: Iterable<StoryReel>;
  if (endpoint.includes("/graphql/query") && data.data) {
    const payload = data.data as Record<string, unknown>;
    if (!payload.xdt_api__v1__feed__reels_media && !payload.xdt_api__v1__feed__reels_media__connection) return;
    reels = storyReelsInJson(payload);
  } else if (endpoint.includes("/feed/reels_media/")) {
    reels = Array.isArray(data.reels_media) ? data.reels_media : Object.values(data.reels ?? {});
  } else {
    return;
  }
  for (const reel of reels) {
    if (!/^\d+$/.test(String(reel?.id)) || typeof reel?.user?.username !== "string" || !Array.isArray(reel.items)) continue;
    storageCache.storiesReelsMedia.set(String(reel.id), reel);
    storageCache.storiesUserIds.set(reel.user.username, String(reel.id));
  }
}

function* pageStoryReels(): Generator<StoryReel> {
  yield* storageCache.storiesReelsMedia.values() as Iterable<StoryReel>;
  yield* embeddedStoryReels();
}

export async function storyOnClicked(target: HTMLAnchorElement, saveAs = false): Promise<void> {
  const path = window.location.pathname;
  const [, username, rawId] = path.split("/").filter(Boolean);
  const mediaId = rawId?.split("_")[0];
  if (!username) return;
  const download = target.classList.contains("download-btn") || saveAs;
  const dismiss = download ? reportLoading("Downloading…") : undefined;
  const { index, count } = getStoryProgress(target);
  let view = readStoryView(target);
  let requested = false;

  async function save(url: string, id: string, datetime?: dayjs.Dayjs, itemIndex?: number, fullName?: string, shortcode?: string, storyId = mediaId) {
    if (download) {
      await downloadViaFlow({
        url, username, id, datetime, type: "story",
        index: itemIndex, fullName, shortcode, storyId,
      }, saveAs);
    } else {
      await openInNewTab(url);
    }
  }

  async function useReel(reel: StoryReel): Promise<boolean> {
    const matched = matchStory(reel, username, mediaId, view, index, count);
    const item = reel?.items?.[matched];
    if (!item || (item.expiring_at && item.expiring_at <= Date.now() / 1000)) return false;
    const url = storyItemUrl(item);
    if (!url) return false;
    const storyId = mediaId || String(item.id ?? item.pk ?? "").split("_")[0];
    await save(url, reel.id, item.taken_at ? dayjs.unix(item.taken_at) : undefined, matched + 1,
      item.user?.full_name ?? reel.user.full_name, item.code, storyId);
    return true;
  }

  async function usePageReel(): Promise<boolean> {
    for (const reel of pageStoryReels()) {
      if (await useReel(reel)) return true;
    }
    return false;
  }

  try {
    for (let attempt = 0; attempt < (download ? retryAttempts : 1); attempt++) {
      if (attempt) {
        await new Promise(r => setTimeout(r, retryDelayMs));
        if (path !== window.location.pathname) break;
        const current = readStoryView(target);
        const progress = getStoryProgress(target);
        const samePlayer = (view.blobUrl && view.blobUrl === current.blobUrl) ||
          (view.poster && view.poster === current.poster);
        const sameStory = index >= 0 ? progress.index === index && progress.count === count : mediaId || samePlayer;
        if (sameStory) view = current;
      }
      if (await usePageReel()) return;
      if (mediaId && !requested) {
        const item = await getStoryMediaInfo(mediaId);
        const url = item && storyItemUrl(item);
        if (url) {
          await save(url, getMediaName(url), item.taken_at ? dayjs.unix(item.taken_at) : undefined,
            undefined, item.user?.full_name, item.code);
          return;
        }
      }
      if (!requested && (mediaId || !isMediaUrl(view.url))) {
        requested = true;
        const reel = await fetchStoryReel(username, storageCache.storiesUserIds.get(username));
        if (reel && await useReel(reel)) return;
        if (mediaId && await usePageReel()) return;
      }
      if (isMediaUrl(view.url)) {
        await save(view.url, getMediaName(view.url), view.time ? dayjs(view.time) : undefined);
        return;
      }
      if (download && isBlobUrl(view.url)) {
        const data = await resolveBlobUrlToDataUrl(view.url);
        if (data) {
          await save(data, getMediaName(view.url), view.time ? dayjs(view.time) : undefined);
          return;
        }
      }
    }
    reportFailure("story: media not ready — try again in a moment");
  } catch (err) {
    reportFailure(err instanceof Error ? err.message : "story media unavailable");
  } finally {
    dismiss?.();
  }
}
