import dayjs from "dayjs";
import { CACHE_KEYS } from "../../services/media-cache/keys";
import type {
  HighlightMedia,
  HighlightReelEntry,
} from "../../types/media-cache";
import { downloadViaFlow, reportFailure } from "../downloadBridge";
import { isBlobUrl, resolveBlobUrlToDataUrl } from "../extractors/blob";
import { getStoryProgress } from "../extractors/dom";
import { getMediaName } from "../extractors/filename";
import {
  embeddedStoryReels, fetchStoryReel, getStoryMediaInfo, openInNewTab, storyItemHasId, storyItemUrl,
} from "../extractors/fn";

function getSectionNode(target: HTMLAnchorElement): HTMLElement {
  let sectionNode: HTMLElement = target;
  while (sectionNode.tagName !== "SECTION" && sectionNode.parentElement) {
    sectionNode = sectionNode.parentElement;
  }
  return sectionNode;
}

interface VisibleMedia {
  url: string;
  isVideo: boolean;
}

/**
 * Returns the currently-visible video or image inside the highlight modal.
 * Adjacent reels are preloaded into the same `<section>` but positioned off
 * screen — we filter to the largest element whose horizontal center sits
 * within the section bounds. Returns null when the result is ambiguous so
 * the caller can fail loudly instead of grabbing the wrong reel's media.
 */
function findVisibleHighlightMedia(section: Element): VisibleMedia | null {
  const sectionRect = section.getBoundingClientRect();
  type Candidate = { url: string; isVideo: boolean; area: number };
  const candidates: Candidate[] = [];

  for (const video of Array.from(section.querySelectorAll<HTMLVideoElement>("video"))) {
    const rect = video.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const cx = rect.left + rect.width / 2;
    if (cx < sectionRect.left || cx > sectionRect.right) continue;
    const sources = [video.currentSrc, video.src, ...Array.from(video.querySelectorAll<HTMLSourceElement>("source[src]"), s => s.src)];
    const url = sources.find(src => src.startsWith("https://")) ?? sources.find(isBlobUrl);
    if (url) candidates.push({ url, isVideo: true, area: rect.width * rect.height });
  }

  for (const img of Array.from(
    section.querySelectorAll<HTMLImageElement>('img[referrerpolicy="origin-when-cross-origin"]'),
  )) {
    if (img.classList.length <= 1) continue;
    const rect = img.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const cx = rect.left + rect.width / 2;
    if (cx < sectionRect.left || cx > sectionRect.right) continue;
    candidates.push({ url: img.src, isVideo: false, area: rect.width * rect.height });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.area - a.area);
  return { url: candidates[0].url, isVideo: candidates[0].isVideo };
}

export async function highlightsOnClicked(target: HTMLAnchorElement, saveAs = false): Promise<void> {
  const sectionNode = getSectionNode(target);
  const pathnameArr = window.location.pathname.split("/");
  const pk = pathnameArr[3];
  const storyId = pathnameArr[4]?.split("_")[0];

  let { index: mediaIndex } = getStoryProgress(target);

  const downloadFromMetadata = async (
    item: { url: string; isVideo: boolean; takenAt: number; extension?: string },
    reel: { id: string; username: string; itemCount: number; fullName?: string; shortcode?: string },
  ): Promise<void> => {
    if (target.className.includes("download-btn") || saveAs) {
      await downloadViaFlow(
        {
          url: item.url,
          username: reel.username,
          fullName: reel.fullName,
          shortcode: reel.shortcode,
          datetime: item.takenAt > 0 ? dayjs.unix(item.takenAt) : undefined,
          id: reel.id,
          index: reel.itemCount > 1 ? mediaIndex + 1 : undefined,
          type: "highlight",
          storyId,
        },
        saveAs,
      );
    } else {
      openInNewTab(item.url);
    }
  };

  const downloadFromBareUrl = async (url: string): Promise<void> => {
    if (isBlobUrl(url) && pk) {
      const reel = await fetchStoryReel("highlights", `highlight:${pk}`);
      const item = reel?.items[reel.items.length === 1 ? 0 : mediaIndex];
      const videoUrl = item?.video_versions?.find(v => v.url?.startsWith("https://"))?.url;
      if (videoUrl && reel && item) {
        await downloadFromMetadata({ url: videoUrl, isVideo: true, takenAt: item.taken_at ?? 0 },
          { id: reel.id, username: reel.user.username, fullName: reel.user.full_name, shortcode: item.code, itemCount: reel.items.length });
        return;
      }
    }
    if (target.className.includes("download-btn") || saveAs) {
      let downloadUrl = url;
      if (isBlobUrl(downloadUrl)) {
        const dataUrl = await resolveBlobUrlToDataUrl(downloadUrl);
        if (!dataUrl) {
          reportFailure("highlight: cannot read MSE video stream — try refreshing");
          return;
        }
        downloadUrl = dataUrl;
      }
      let posterName = "highlights";
      for (const item of Array.from(sectionNode.querySelectorAll("a[role=link]"))) {
        const hrefArr = item
          .getAttribute("href")
          ?.split("/")
          .filter((s) => s);
        if (hrefArr?.length === 1) {
          posterName = hrefArr[0];
          break;
        }
      }
      const postTime = Array.from(sectionNode.querySelectorAll("time"))
        .find((i) => i.classList.length !== 0)
        ?.getAttribute("datetime");
      await downloadViaFlow(
        {
          url: downloadUrl,
          username: posterName,
          datetime: postTime ? dayjs(postTime) : undefined,
          id: getMediaName(url),
          type: "highlight",
          storyId,
        },
        saveAs,
      );
    } else if (isBlobUrl(url)) {
      reportFailure("highlight: cannot find a playable video URL");
    } else {
      openInNewTab(url);
    }
  };

  try {
    // Tier A — XHR cache. Populated by MediaCacheService.ingestXhrSnapshot
    // from intercepted `/graphql/query` responses. Source of truth when
    // present.
    if (!storyId && typeof pk === "string" && pk.length > 0) {
      const stored = (await chrome.storage.local.get([CACHE_KEYS.highlightMedia])) as {
        [k: string]: HighlightMedia | undefined;
      };
      const cache = stored[CACHE_KEYS.highlightMedia];
      const reel: HighlightReelEntry | undefined = cache?.[pk];
      const item = reel?.items[reel.items.length === 1 ? 0 : mediaIndex];
      if (reel && item) {
        await downloadFromMetadata(
          { url: item.url, isVideo: item.isVideo, takenAt: item.takenAt, extension: item.extension },
          { id: reel.id, username: reel.username, fullName: reel.fullName, shortcode: item.shortcode, itemCount: reel.items.length },
        );
        return;
      }
    }

    for (const node of embeddedStoryReels()) {
      if (String(node.id).replace(/^highlight:/, "") !== pk) continue;
      const index = storyId ? node.items.findIndex(item => storyItemHasId(item, storyId))
        : node.items.length === 1 ? 0 : mediaIndex;
      const media = node.items[index];
      if (!media) continue;
      const url = storyItemUrl(media);
      if (!url) {
        if (storyId) continue;
        reportFailure("highlight: cannot extract media URL");
        return;
      }
      mediaIndex = index;
      await downloadFromMetadata(
        {
          url,
          isVideo: !!media.video_versions?.[0]?.url,
          takenAt: media.taken_at ?? 0,
        },
        { id: node.id, username: node.user.username, fullName: node.user.full_name, shortcode: media.code, itemCount: node.items.length },
      );
      return;
    }

    if (storyId) {
      const reel = await fetchStoryReel("highlights", `highlight:${pk}`);
      mediaIndex = reel?.items.findIndex(item => storyItemHasId(item, storyId)) ?? -1;
      const reelItem = reel?.items[mediaIndex];
      const item = reelItem && storyItemUrl(reelItem) ? reelItem : await getStoryMediaInfo(storyId);
      const url = item && storyItemUrl(item);
      if (!item || !url) {
        reportFailure("highlight: could not find the selected story");
        return;
      }
      await downloadFromMetadata({ url, isVideo: !!item.video_versions?.length, takenAt: item.taken_at ?? 0 },
        { id: `highlight:${pk}`, username: reel?.user.username ?? item.user?.username ?? "highlights",
          fullName: item.user?.full_name ?? reel?.user.full_name, shortcode: item.code,
          itemCount: mediaIndex >= 0 && reel ? reel.items.length : 1 });
      return;
    }

    // Tier C — DOM fallback. Restricted to the visible carousel slide so we
    // don't accidentally pick up a preloaded sibling reel's media. Blob
    // playback URLs require a separate lookup for the video file.
    const visible = findVisibleHighlightMedia(sectionNode);
    if (visible) {
      await downloadFromBareUrl(visible.url);
      return;
    }

    reportFailure("highlight: could not locate active media");
  } catch (err) {
    console.warn("[igdl] highlightsOnClicked", err);
    reportFailure(err instanceof Error ? err.message : "highlight download failed");
  }
}
