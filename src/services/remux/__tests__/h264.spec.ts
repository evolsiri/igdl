// @vitest-environment node
import { Conversion, Output } from "mediabunny";
import { expect, it, vi } from "vitest";
import { buildH264 } from "../h264";
import { VP9_VIDEO_STREAM } from "./fixtures";

vi.mock("../remux", async (importOriginal) => ({
  ...await importOriginal<typeof import("../remux")>(),
  DEFAULT_MAX_BYTES: 256,
}));

it("stops an oversized output before the MP4 muxer starts finalization", async () => {
  // Repeat the fragmented stream so the muxer writes several chunks before finalization.
  const source = new Blob([VP9_VIDEO_STREAM, VP9_VIDEO_STREAM, VP9_VIDEO_STREAM]);
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(source));
  // Use encoded fixture packets to exercise the muxer without a browser encoder.
  const init = Conversion.init.bind(Conversion);
  vi.spyOn(Conversion, "init").mockImplementation(({ input, output }) => init({ input, output }));
  const finalize = vi.spyOn(Output.prototype, "finalize");

  await expect(buildH264({ videoUrl: "https://scontent.cdninstagram.com/video.mp4" })).rejects.toThrow("download size limit");
  expect(finalize).not.toHaveBeenCalled();
});
