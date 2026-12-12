/**
 * Utilities ported from the reference extension's `src/content/utils/fn.ts`.
 *
 * The key functions are:
 *  - `getDataFromAPI` — fetches `/api/v1/media/{id}/info/` directly, bypassing
 *    the DOM, to get a high-quality media payload (image versions, video
 *    versions, owner username, taken_at).
 *  - `getUrlFromInfoApi` — wraps getDataFromAPI and normalizes single vs
 *    carousel.
 *  - `findPostId` / `findMediaId` / `findAppId` — scrape the page for the
 *    identifiers the info API needs.
 *  - `openInNewTab` — sends an OPEN_URL message to the background.
 *  - `fetchHtml` / `checkType`.
 *
 * These are kept intentionally close to the reference so future upstream
 * changes port cleanly.
 */

import { reportFailure } from "../downloadBridge";
import { sendMessage } from "../../utils/messages";

export async function openInNewTab(url: string): Promise<void> {
  if (url.startsWith("blob:")) {
    const player = Array.from(document.querySelectorAll("video"))
      .find(video => video.src === url || video.currentSrc === url);
    const source = Array.from(player?.querySelectorAll<HTMLSourceElement>("source[src]") ?? [])
      .find(node => node.src.startsWith("https://"));
    if (!source) {
      reportFailure("Could not find a playable media URL.");
      return;
    }
    url = source.src;
  }
  const response = await sendMessage({ type: "OPEN_URL", url });
  if (!response.ok) {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

const mediaInfoCache: Map<string, Record<string, unknown>> = new Map();
export const POST_MEDIA_UNAVAILABLE =
  "Couldn’t find the media for this post. Check that you can view it while logged in to Instagram, then try again.";

const MEDIA_INFO_BASE = "https://www.instagram.com/api/v1/media";

export function findAppId(): string | null {
  const appIdPattern = /"(?:X-IG-App-ID|APP_ID)":"([\d]+)"/;
  const bodyScripts: NodeListOf<HTMLScriptElement> = document.querySelectorAll("body > script");
  for (let i = 0; i < bodyScripts.length; ++i) {
    const match = bodyScripts[i].text.match(appIdPattern);
    if (match) return match[1];
  }
  return null;
}

function parsePostPermalink(pathname: string) {
  const match = pathname.match(/^\/(?:([\w.]+)\/)?(p|reels?)\/([\w-]+)\/?$/);
  return match && { code: match[3], isReel: match[2] !== "p", username: match[1] };
}

export function findPostPermalink(articleNode: HTMLElement | null) {
  const page = parsePostPermalink(window.location.pathname);
  if (page) return page;

  let firstPermalink: ReturnType<typeof parsePostPermalink> = null;
  for (const anchor of articleNode?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? []) {
    if (anchor.origin !== window.location.origin) continue;
    const permalink = parsePostPermalink(anchor.pathname);
    if (!permalink) continue;
    if (anchor.querySelector("time")) return permalink;
    firstPermalink ??= permalink;
  }
  return firstPermalink;
}

export function findPostId(articleNode: HTMLElement | null): string | null {
  const pathname = window.location.pathname;
  if (pathname.startsWith("/stories/")) return pathname.split("/")[3] || null;
  return findPostPermalink(articleNode)?.code ?? null;
}

/**
 * Resolves a post's shortcode to the numeric media id the info API wants. On
 * a story page the id is read straight from the URL — unless `isKnownPost`
 * says the caller named the post itself, in which case the page is not
 * consulted: it may have moved on to something else since the click.
 */
export function findMediaId(postId: string, isKnownPost = false): string | null {
  if (!isKnownPost) {
    const storyId = window.location.pathname.match(/^\/stories\/[^/]+\/(\d+)\/?$/)?.[1];
    if (storyId) return storyId;
  }
  return shortcodeToMediaId(postId);
}

function shortcodeToMediaId(shortcode: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,11}$/.test(shortcode)) return null;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let mediaId = 0n;
  for (const char of shortcode) {
    mediaId = mediaId * 64n + BigInt(alphabet.indexOf(char));
  }
  return mediaId.toString();
}

export function getImgOrVideoUrl(item: Record<string, unknown>): string | null {
  if (Array.isArray(item.video_versions) && item.video_versions.length > 0) {
    const versions = item.video_versions as Array<{ url: string }>;
    return versions[0]?.url ?? null;
  }
  const image = item.image_versions2 as { candidates: Array<{ url: string }> } | undefined;
  return image?.candidates?.[0]?.url ?? null;
}

/**
 * Fetches the info-API item for a post. The post is found from the page —
 * the URL, or the links inside `articleNode` — unless `knownPostId` names it.
 * Pass `knownPostId` whenever the caller already knows which post it means
 * and an `await` has happened since: on the reels feed the URL moves on as
 * the user scrolls.
 */
export async function getDataFromAPI(
  articleNode: HTMLElement | null,
  knownPostId?: string,
): Promise<Record<string, unknown> | null> {
  try {
    const postId = knownPostId ?? findPostId(articleNode);
    if (!postId) return null;
    const mediaId = findMediaId(postId, knownPostId !== undefined);
    if (!mediaId) return null;

    const cached = mediaInfoCache.get(mediaId);
    if (cached) return cached;
    const item = await fetchMediaInfo(`${MEDIA_INFO_BASE}/${mediaId}/info/`);
    if (item) mediaInfoCache.set(mediaId, item);
    return item;
  } catch (err) {
    console.warn("[igdl] getDataFromAPI error", err);
    return null;
  }
}

/** Get the desktop media data for a reel shortcode. */
export async function getDesktopMediaInfo(
  shortcode: string,
  signal: AbortSignal,
): Promise<Record<string, unknown> | null> {
  const mediaId = shortcodeToMediaId(shortcode);
  if (!mediaId) return null;
  // The igdl=vp9 parameter identifies this request to the desktop User-Agent rule.
  return fetchMediaInfo(`${MEDIA_INFO_BASE}/${mediaId}/info/?igdl=vp9`, signal);
}

async function fetchMediaInfo(url: string, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
  const data = await fetchInstagramJson<{ items?: Record<string, unknown>[] }>(url, signal);
  return data?.items?.[0] ?? null;
}

async function fetchInstagramJson<T>(url: string, signal?: AbortSignal): Promise<T | null> {
  const response = await fetch(url, {
    credentials: "include",
    headers: {
      Accept: "*/*",
      "X-IG-App-ID": findAppId() ?? "936619743392459",
      "X-Requested-With": "XMLHttpRequest",
    },
    signal,
  });
  if (!response.ok) return null;
  return response.json();
}

export interface StoryItem {
  pk?: string | number;
  id?: string;
  user?: { username: string; full_name?: string };
  code?: string;
  media_type?: number;
  expiring_at?: number;
  taken_at?: number;
  image_versions2?: { candidates?: Array<{ url: string }> };
  video_versions?: Array<{ url: string }>;
}

export interface StoryReel {
  id: string;
  user: { username: string; full_name?: string };
  items: StoryItem[];
}

export function* storyReelsInJson(value: unknown): Generator<StoryReel> {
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

export function* embeddedStoryReels(): Generator<StoryReel> {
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

export function storyItemHasId(item: StoryItem, mediaId: string): boolean {
  return [item.pk, item.id].some(id => id != null && String(id).split("_")[0] === mediaId);
}

export function storyItemUrl(item: StoryItem): string | undefined {
  const video = item.video_versions?.find(v => v.url?.startsWith("https://"));
  if (video || item.media_type === 2 || item.video_versions?.length) return video?.url;
  return item.image_versions2?.candidates?.find(i => i.url?.startsWith("https://"))?.url;
}

export async function getStoryMediaInfo(mediaId: string): Promise<StoryItem | null> {
  if (!/^\d+$/.test(mediaId)) return null;
  try {
    const item = await fetchMediaInfo(`${MEDIA_INFO_BASE}/${mediaId}/info/`, AbortSignal.timeout(4000));
    return item && storyItemHasId(item, mediaId) ? item : null;
  } catch {
    return null;
  }
}

/** Use the account ID or highlight ID to get the story items. */
export async function fetchStoryReel(username: string, reelId?: string): Promise<StoryReel | null> {
  const api = "https://www.instagram.com/api/v1";
  const signal = AbortSignal.timeout(4000);
  try {
    if (!reelId) {
      const profile = await fetchInstagramJson<{ data?: { user?: { id?: string } } }>(
        `${api}/users/web_profile_info/?username=${encodeURIComponent(username)}`, signal);
      reelId = profile?.data?.user?.id;
    }
    if (!reelId) return null;
    const data = await fetchInstagramJson<{
      reels?: Record<string, StoryReel>;
      reels_media?: StoryReel[];
      items?: StoryItem[];
    }>(`${api}/feed/reels_media/?reel_ids=${encodeURIComponent(reelId)}`, signal).catch(() => null);
    const reel = data?.reels?.[reelId] ?? data?.reels_media?.find(r => String(r.id) === String(reelId));
    if (Array.isArray(reel?.items) && reel.items.length) return reel;
    if (Array.isArray(data?.items) && data.items.length) return { id: reelId, user: { username }, items: data.items };

    const variables = encodeURIComponent(JSON.stringify({ reel_ids: [reelId] }));
    const graphql = await fetchInstagramJson<{ data?: {
      reels_media?: StoryReel[];
      xdt_api__v1__feed__reels_media?: { reels_media?: StoryReel[] };
    } }>(`https://www.instagram.com/graphql/query/?query_id=303923573826982&variables=${variables}`, AbortSignal.timeout(4000));
    const reels = graphql?.data?.xdt_api__v1__feed__reels_media?.reels_media ?? graphql?.data?.reels_media;
    return reels?.find(r => String(r.id) === String(reelId) && Array.isArray(r.items)) ?? null;
  } catch {
    return null;
  }
}

/**
 * `getDataFromAPI`, flattened for a download: a carousel yields the item at
 * `mediaIdx`, and `url`, `owner` and `coauthor_producers` are filled in.
 * `knownPostId` works as it does there.
 */
export async function getUrlFromInfoApi(
  articleNode: HTMLElement | null,
  mediaIdx = 0,
  knownPostId?: string,
): Promise<Record<string, unknown> | null> {
  const data = await getDataFromAPI(articleNode, knownPostId);
  if (!data) return null;

  const author = (data.owner ?? data.user) as { full_name?: string } | undefined;
  if (Array.isArray(data.carousel_media)) {
    const arr = data.carousel_media as Array<Record<string, unknown>>;
    const item = arr[Math.max(mediaIdx, 0)];
    if (!item) return null;
    const owner =
      (item.owner as { username?: string } | undefined)?.username ||
      ((data.owner ?? data.user) as { username?: string } | undefined)?.username ||
      "unknown";
    return {
      ...item,
      url: getImgOrVideoUrl(item),
      taken_at: data.taken_at,
      code: data.code,
      fullName: author?.full_name,
      owner,
      coauthor_producers:
        (data.coauthor_producers as Array<{ username?: string }> | undefined)?.map(
          (i) => i.username,
        ) ?? [],
      origin_data: data,
    };
  }

  return {
    ...data,
    fullName: author?.full_name,
    url: getImgOrVideoUrl(data),
    owner: ((data.owner ?? data.user) as { username?: string } | undefined)?.username ?? "unknown",
    coauthor_producers:
      (data.coauthor_producers as Array<{ username?: string }> | undefined)?.map(
        (i) => i.username,
      ) ?? [],
  };
}

export function checkType(): "ios" | "android" | "pc" {
  if (
    typeof navigator !== "undefined" &&
    navigator.userAgent &&
    /Mobi|Android|iPhone/i.test(navigator.userAgent)
  ) {
    if (/(iPhone|iPad|iPod|iOS)/i.test(navigator.userAgent)) return "ios";
    return "android";
  }
  return "pc";
}

export async function fetchHtml(): Promise<NodeListOf<HTMLScriptElement>> {
  const resp = await fetch(window.location.href, { referrerPolicy: "no-referrer" });
  const content = await resp.text();
  const parser = new DOMParser();
  const doc = parser.parseFromString(content, "text/html");
  return doc.querySelectorAll("script");
}
