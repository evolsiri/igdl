import { BlobSource, Conversion, Input, MP4, Mp4OutputFormat, Output, QUALITY_HIGH, StreamTarget } from "mediabunny";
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
    let bytes = new Uint8Array(0);
    let length = 0;
    const target = new StreamTarget(new WritableStream({
      write({ position, data }) {
        const end = position + data.byteLength;
        if (end > DEFAULT_MAX_BYTES) throw new Error("The converted reel exceeds the download size limit.");
        if (end > bytes.length) {
          const capacity = Math.min(DEFAULT_MAX_BYTES, Math.max(end, bytes.length * 2));
          const grown = new Uint8Array(capacity);
          grown.set(bytes);
          bytes = grown;
        }
        bytes.set(data, position);
        length = Math.max(length, end);
      },
    }));
    // Write media during conversion. The muxer updates the MP4 header at the end.
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
    const conversion = await Conversion.init({ input, output, video: { codec: "avc", quality: QUALITY_HIGH } });
    if (!conversion.isValid || conversion.discardedTracks.length > 0) {
      throw new Error("The browser cannot convert all tracks for this H.264 download.");
    }
    await conversion.execute();
    if (!length) throw new Error("The H.264 encoder produced no output.");
    return new Blob([bytes.subarray(0, length)], { type: "video/mp4" });
  } finally {
    input.dispose();
  }
}
