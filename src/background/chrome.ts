import type { DashRendition } from "../types/instagram";
import { sendMessage } from "../utils/messages";
import { createMediaCacheService } from "../services/media-cache/media-cache";
import { createRemuxService } from "../services/remux/remux";
import { createSettingsService } from "../services/settings/settings";
import { registerSharedBackground } from "./shared/register";

/**
 * Chrome MV3 service worker entry. Declared in `chrome.manifest.json` as
 * `background.service_worker`. Keep this file free of module-scope side
 * effects beyond listener registration — the SW can restart at any time.
 */

// The download queue runs one conversion at a time. WebCodecs requires a document or dedicated worker.
async function buildH264(rendition: DashRendition): Promise<Blob> {
  if (!await chrome.offscreen.hasDocument()) {
    await chrome.offscreen.createDocument({
      url: "offscreen-h264.html",
      reasons: [chrome.offscreen.Reason.BLOBS],
      justification: "Encode the reel as H.264 before saving the MP4.",
    });
  }
  try {
    const result = await sendMessage<string>({ type: "BUILD_H264", rendition });
    if (!result.ok) throw new Error(result.error);
    const response = await fetch(result.data);
    if (!response.ok) throw new Error("Could not read the converted MP4.");
    return await response.blob();
  } finally {
    // Closing the document also releases its file URL.
    await chrome.offscreen.closeDocument();
  }
}

const deps = {
  buildH264,
  settings: createSettingsService(),
  mediaCache: createMediaCacheService(),
  remux: createRemuxService(),
};

registerSharedBackground(deps);
