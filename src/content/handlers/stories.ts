import dayjs from "dayjs";
import { downloadViaFlow, reportFailure, reportLoading } from "../downloadBridge";
import { isBlobUrl, resolveBlobUrlToDataUrl } from "../extractors/blob";
import { getStoryProgress } from "../extractors/dom";
import { getMediaName } from "../extractors/filename";
import { fetchStoryReel, getStoryMediaInfo, openInNewTab, storyItemUrl, type StoryReel } from "../extractors/fn";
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
  poster?: string;
  time?: string | null;
}

/** Read the media in the same viewer as the button. Ignore offscreen slides and avatars. */
function readStoryView(button: HTMLElement): StoryView {
  let root = button.closest("section") ?? button.parentElement;
  while (root && root !== document.body) {
    const candidates = Array.from(root.querySelectorAll<HTMLVideoElement | HTMLImageElement>(
      "video, img",
    )).filter(el => {
      const style = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0" &&
        !el.closest('[hidden], [aria-hidden="true"]') && r.width >= 100 && r.height >= 100 &&
        r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight;
    });
    if (!candidates.length) {
      if (root.tagName === "SECTION") break;
      root = root.parentElement;
      continue;
    }
    candidates.sort((a, b) => {
      const ar = a.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      return br.width * br.height - ar.width * ar.height ||
        Number(b instanceof HTMLVideoElement) - Number(a instanceof HTMLVideoElement);
    });
    const media = candidates[0];
    const time = root.querySelector("time")?.getAttribute("datetime");
    if (media instanceof HTMLVideoElement) {
      const sources = Array.from(media.querySelectorAll<HTMLSourceElement>("source[src]"), s => s.src);
      const urls = [media.currentSrc, media.src, ...sources];
      return { url: urls.find(isMediaUrl) ?? urls.find(isBlobUrl), poster: media.poster, time };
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
  if (mediaId) return reel.items.findIndex(i =>
    [i.pk, i.id].some(id => String(id).split("_")[0] === mediaId));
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

function* storyReelsInJson(value: unknown): Generator<StoryReel> {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "xdt_api__v1__feed__reels_media" && Array.isArray(child?.reels_media)) {
      yield* child.reels_media;
    } else if (key === "xdt_api__v1__feed__reels_media__connection" && Array.isArray(child?.edges)) {
      for (const edge of child.edges) if (edge?.node) yield edge.node;
    } else {
      yield* storyReelsInJson(child);
    }
  }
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
  for (const script of document.scripts) {
    const json = script.textContent;
    if (!json?.includes("xdt_api__v1__feed__reels_media")) continue;
    try {
      yield* storyReelsInJson(JSON.parse(json));
    } catch {
      // Some script elements contain JavaScript.
    }
  }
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

  async function save(url: string, id: string, datetime?: dayjs.Dayjs, itemIndex?: number) {
    if (download) {
      await downloadViaFlow({
        url, username, id, datetime, type: "story",
        index: storageCache.settings.setting_format_use_indexing ? itemIndex : undefined,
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
    await save(url, reel.id, item.taken_at ? dayjs.unix(item.taken_at) : undefined, matched + 1);
    return true;
  }

  try {
    for (let attempt = 0; attempt < (download ? retryAttempts : 1); attempt++) {
      if (attempt) {
        await new Promise(r => setTimeout(r, retryDelayMs));
        if (path !== window.location.pathname) break;
        if (!view.url && !view.poster) view = readStoryView(target);
      }
      for (const reel of pageStoryReels()) {
        if (await useReel(reel)) return;
      }
      if (mediaId && !requested) {
        const item = await getStoryMediaInfo(mediaId);
        const url = item && storyItemUrl(item);
        if (url) {
          await save(url, getMediaName(url), item.taken_at ? dayjs.unix(item.taken_at) : undefined);
          return;
        }
      }
      if (!requested && (mediaId || !isMediaUrl(view.url))) {
        requested = true;
        const reel = await fetchStoryReel(username, storageCache.storiesUserIds.get(username));
        if (reel && await useReel(reel)) return;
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
