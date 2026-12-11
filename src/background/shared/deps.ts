import type { DashRendition } from "../../types/instagram";
import type { MediaCacheService } from "../../services/media-cache/media-cache";
import type { RemuxService } from "../../services/remux/remux";
import type { SettingsService } from "../../services/settings/settings";

/**
 * Dependencies handed to every background handler. Tests inject stubs;
 * production wires up real services.
 */
export interface BackgroundDeps {
  settings: SettingsService;
  mediaCache: MediaCacheService;
  remux: RemuxService;
  buildH264(rendition: DashRendition): Promise<Blob>;
}
