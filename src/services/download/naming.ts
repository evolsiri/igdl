import type { MediaResource } from "../../types/instagram";
import type { Settings } from "../../types/settings";
import { formatDate } from "../../utils/date";
import { joinPath, sanitizeFilename } from "../../utils/path";

/**
 * Interpolates the filename template with resource + settings + clock-value.
 * Applies the `.jpeg → .jpg` normalization and the carousel indexing suffix
 * when enabled. Strips leading/trailing separators left behind by empty
 * placeholders (e.g. when `enableDatetimeFormat` is false).
 *
 * @example
 * buildFilename(
 *   { username: "alice", id: "ABC", type: "post", extension: "jpeg",
 *     url: "https://…", isVideo: false, index: 2 },
 *   { ...SETTINGS_DEFAULTS, filenameTemplate: "{username}-{id}-{datetime}" },
 *   new Date("2026-04-16T15:07:42"),
 * );
 * // → "alice-ABC-20260416_150742_2.jpg"
 */
export function buildFilename(
  resource: MediaResource,
  settings: Settings,
  now: Date = new Date(),
  legacyDatetime: Date = now,
): string {
  const template = settings.filenameTemplate.trim();
  const basename = /^https?:\/\//i.test(resource.url) && URL.canParse(resource.url)
    ? new URL(resource.url).pathname.split("/").pop() : "";
  const source = sanitizeFilename((basename || "").replace(/\.[^.]+$/, "") || resource.id, true) || "instagram_media";
  const uploaded = resource.uploadedAt;
  let ext = resource.extension.toLowerCase().replace(/^\./, "");
  if (settings.replaceJpegWithJpg && ext === "jpeg") ext = "jpg";
  const values: Record<string, string> = {
    source, original: source, ext,
    username: resource.username, full_name: resource.fullName ?? "",
    shortcode: resource.shortcode ?? "", id: resource.id, type: resource.type,
    index: resource.index?.toString() ?? "",
    date: formatDate(now, "YYYY-MM-DD"), time: formatDate(now, "HH-mm-ss"),
    upload_date: uploaded == null ? "" : formatDate(uploaded, "YYYY-MM-DD"),
    upload_time: uploaded == null ? "" : formatDate(uploaded, "HH-mm-ss"),
    datetime: settings.enableDatetimeFormat ? formatDate(legacyDatetime, settings.datetimeFormat) : "",
  };
  const rendered = template.replace(/\{(\w+)\}/g, (_, key: string) => Object.hasOwn(values, key) ? values[key] : "");
  const usesSource = /\{(?:source|original)\}/.test(template);
  let name = sanitizeFilename(rendered.replace(/^[-_.\s]+|[-_.\s]+$/g, "").replace(/-{2,}/g, "-"), usesSource);
  if (name.toLowerCase().endsWith(`.${ext}`)) name = name.slice(0, -(ext.length + 1));
  if (name && resource.index !== undefined && settings.useCarouselIndexing && !template.includes("{index}")) {
    name += `_${resource.index}`;
  }
  return `${name || source}.${ext}`;
}

/**
 * Returns the directory for the given author's username. Uses the profile's
 * configured directory when present (case-insensitive match), else the global
 * default directory. Never includes a trailing slash.
 *
 * @example
 * resolveDirectory("alice", settings); // → "instagram/alice"
 * resolveDirectory("nobody", settings); // → settings.defaultDownloadDirectory
 */
export function resolveDirectory(username: string, settings: Settings): string {
  const normalized = username.trim().toLowerCase();
  const match = settings.profileDirectories.find((p) => p.username === normalized);
  return match?.directory || settings.defaultDownloadDirectory;
}

/**
 * Combines `resolveDirectory` + `buildFilename` into the final relative path
 * suitable for `chrome.downloads.download`'s `filename` field (relative to
 * the browser's Downloads folder).
 *
 * @example
 * buildFullPath(resource, settings); // → "instagram/alice/alice-ABC-20260416_150742.jpg"
 */
export function buildFullPath(
  resource: MediaResource,
  settings: Settings,
  now: Date = new Date(),
): string {
  return joinPath(resolveDirectory(resource.username, settings), buildFilename(resource, settings, now));
}
