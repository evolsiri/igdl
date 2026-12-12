import { buildFilename } from "../../services/download/naming";
import { createToastService, type ToastService } from "../../services/toast/toast";
import { createZipService, type ZipService } from "../../services/zip/zip";
import type { MediaResource } from "../../types/instagram";
import type { Settings } from "../../types/settings";
import { blobToDataUrl } from "../../utils/blob";
import { sendMessage } from "../../utils/messages";
import { confirmRepeatDownload, reportFailure } from "../downloadBridge";
import { getParentArticleNode } from "../extractors/dom";
import { getDataFromAPI, getImgOrVideoUrl } from "../extractors/fn";
import { inferExtension } from "../extractors/filename";
import { storageCache } from "../extractors/storage";

/**
 * Dependencies the zip handler pulls from module scope. Injectable for tests
 * so unit tests don't need a live `chrome.*` environment.
 */
export interface ZipHandlerDeps {
  zipService: ZipService;
  toast: ToastService;
  confirmRepeat: (key: string) => Promise<boolean>;
  /**
   * Sends the built zip to the background for `chrome.downloads` with
   * `saveAs: true`. Injectable for tests to avoid a live chrome.runtime
   * environment.
   */
  sendDownloadZip: (dataUrl: string, filename: string, historyKey?: string) => Promise<{ ok: boolean; error?: string }>;
  /** Resolves the Instagram info-API payload for the article that owns `node`. */
  getInfo: (articleNode: HTMLElement | null) => Promise<Record<string, unknown> | null>;
  /** Walks up from `node` to the enclosing `<article>`. Used on feed / dialog pages. */
  getArticle: (node: HTMLElement | null) => HTMLElement | null;
  /**
   * Returns the page-level container on permalink pages (`/p/POSTID`) where
   * there is no wrapping `<article>`. Defaults to
   * `document.querySelector("section main")`.
   */
  getDetailContainer: () => HTMLElement | null;
  /** Synchronous Settings snapshot — content script pulls from `storageCache.canonical`. */
  getSettings: () => Settings;
  /** Reports a user-facing failure message. */
  onFailure: (message: string) => void;
}

let cached: ZipHandlerDeps | null = null;

function getDefaultDeps(): ZipHandlerDeps {
  if (!cached) {
    cached = {
      zipService: createZipService(),
      toast: createToastService(),
      confirmRepeat: confirmRepeatDownload,
      sendDownloadZip: (dataUrl, filename, historyKey) =>
        sendMessage({ type: "DOWNLOAD_ZIP", dataUrl, filename, saveAs: true, historyKey }),
      getInfo: getDataFromAPI,
      getArticle: getParentArticleNode,
      getDetailContainer: () => document.querySelector<HTMLElement>("section main"),
      getSettings: () => storageCache.canonical,
      onFailure: reportFailure,
    };
  }
  return cached;
}

/**
 * Test-only: reset the memoized default deps so the next call re-initializes
 * them.
 *
 * @example
 * afterEach(() => __resetZipHandlerDepsForTesting());
 */
export function __resetZipHandlerDepsForTesting(): void {
  cached = null;
}

/**
 * Handles a click on the injected `zip-btn` next to a carousel post's like
 * icon. Resolves every carousel item via Instagram's media info API, streams
 * each one through `ZipService.build`, converts the resulting blob to a
 * base64 data URL, and dispatches a `DOWNLOAD_ZIP` message to the background
 * so `chrome.downloads` shows the Save As dialog.
 *
 * On success, fires a success "Downloaded zip from @user" toast. On any
 * failure — missing article node, non-carousel post, info-API miss, fetch
 * error — fires a red failure toast with the cause in the message.
 *
 * @example
 * document.body.addEventListener("click", (e) => {
 *   const btn = e.target.closest(".igdl-custom-btn.zip-btn");
 *   if (btn) zipOnClicked(btn as HTMLAnchorElement);
 * });
 */
export async function zipOnClicked(
  target: HTMLAnchorElement,
  deps: ZipHandlerDeps = getDefaultDeps(),
): Promise<void> {
  try {
    const articleNode = deps.getArticle(target) ?? deps.getDetailContainer();
    if (!articleNode) throw new Error("cannot find article node");

    const info = await deps.getInfo(articleNode);
    if (!info) throw new Error("cannot resolve post media");

    const carousel = Array.isArray(info.carousel_media)
      ? (info.carousel_media as Array<Record<string, unknown>>)
      : null;
    if (!carousel || carousel.length < 2) {
      throw new Error("not a carousel post");
    }

    const owner = (info.owner ?? info.user) as { username?: string; full_name?: string } | undefined;
    const now = new Date();
    const uploadedAt = typeof info.taken_at === "number" ? info.taken_at * 1000 : undefined;
    const settings = deps.getSettings();
    const postId = readPostId(info);
    const archive: MediaResource = {
      url: "", id: postId ?? "post", username: owner?.username?.trim() || "instagram",
      fullName: owner?.full_name, shortcode: typeof info.code === "string" ? info.code : undefined,
      type: "post", uploadedAt, extension: "zip", isVideo: false,
    };
    const legacyDatetime = uploadedAt === undefined ? now : new Date(uploadedAt);
    const entries = carousel.flatMap((item, i) => {
      const url = getImgOrVideoUrl(item);
      if (!url) return [];
      const resource = { ...archive, url, index: i + 1, extension: inferExtension(url), isVideo: "video_versions" in item };
      return [{ url, filename: buildFilename(resource, settings, now, legacyDatetime) }];
    });
    let historyKey: string | undefined;
    if (settings.skipPreviouslyDownloaded) {
      const archiveId = archive.shortcode || postId || entries[0]?.url.split("?")[0];
      if (archiveId) {
        historyKey = `zip:${archiveId}`;
        if (!await deps.confirmRepeat(historyKey)) return;
      }
    }
    const outerFilename = buildFilename(archive, settings, now, legacyDatetime);

    const dismissProgress = deps.toast.loading(
      "Starting zip download. The current tab may freeze until complete.",
    );
    await new Promise((resolve) => setTimeout(resolve, 250));

    let blob: Blob;
    try {
      blob = await deps.zipService.build(entries);
    } finally {
      dismissProgress();
    }

    const dataUrl = await blobToDataUrl(blob);
    const result = await deps.sendDownloadZip(dataUrl, outerFilename, historyKey);
    if (!result.ok) throw new Error(result.error ?? "zip download failed");

    const suffix = entries.length === 1 ? "item" : "items";
    deps.toast.success(`Downloaded ${entries.length} ${suffix} from @${archive.username} as zip`);
  } catch (err) {
    console.warn("[igdl] zipOnClicked", err);
    deps.onFailure(err instanceof Error ? err.message : "zip download failed");
  }
}

function readPostId(info: Record<string, unknown>): string | undefined {
  if (typeof info.id === "string" && info.id.length > 0) return info.id;
  if (typeof info.pk === "string" && info.pk.length > 0) return info.pk;
  if (typeof info.code === "string" && info.code.length > 0) return info.code;
  return undefined;
}
