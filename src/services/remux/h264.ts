import { BlobSource, BufferTarget, Conversion, Input, MP4, Mp4OutputFormat, Output, QUALITY_HIGH } from "mediabunny";
import type { DashRendition } from "../../types/instagram";
import { createRemuxService, DEFAULT_MAX_BYTES } from "./remux";

/**
 * Encode the VP9 video as H.264 and keep the audio in the output MP4.
 *
 * @example
 * const file = await buildH264({ videoUrl, audioUrl });
 */
export async function buildH264(rendition: DashRendition): Promise<Blob> {
  const source = await createRemuxService().build(rendition);
  const input = new Input({ source: new BlobSource(source), formats: [MP4] });
  try {
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat(), target });
    const conversion = await Conversion.init({ input, output, video: { codec: "avc", quality: QUALITY_HIGH } });
    if (!conversion.isValid || conversion.discardedTracks.length > 0) {
      throw new Error("The browser cannot convert all tracks for this H.264 download.");
    }
    const stopWatching = target.on("write", ({ end }) => {
      if (end <= DEFAULT_MAX_BYTES) return;
      stopWatching();
      void conversion.cancel().catch(() => undefined);
    });
    await conversion.execute();
    if (!target.buffer) throw new Error("The H.264 encoder produced no output.");
    if (target.buffer.byteLength > DEFAULT_MAX_BYTES) throw new Error("The converted reel exceeds the download size limit.");
    return new Blob([target.buffer], { type: "video/mp4" });
  } finally {
    input.dispose();
  }
}
