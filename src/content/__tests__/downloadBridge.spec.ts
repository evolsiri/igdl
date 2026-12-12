import { afterEach, describe, expect, it, vi } from "vitest";

const hasDownloaded = vi.hoisted(() => vi.fn());
const queue = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  success: vi.fn(() => () => undefined),
  failure: vi.fn(() => () => undefined),
  info: vi.fn(() => () => undefined),
  loading: vi.fn(() => vi.fn()),
  dispose: vi.fn(),
}));

vi.mock("../../services/download/download", () => ({
  createDownloadService: () => ({ queue }),
}));
vi.mock("../../services/settings/settings", () => ({
  createSettingsService: () => ({ hasDownloaded }),
}));
vi.mock("../../services/toast/toast", () => ({
  createToastService: () => toast,
}));
vi.mock("../flow/download", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../flow/download")>()),
  handleDownloadClick: vi.fn(async () => undefined),
}));

import { downloadViaFlow, referenceTypeToCanonical, reportVp9Lookup } from "../downloadBridge";
import { storageCache } from "../extractors/storage";
import { handleDownloadClick } from "../flow/download";

afterEach(() => {
  storageCache.canonical.skipPreviouslyDownloaded = false;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("referenceTypeToCanonical", () => {
  it("maps uppercase reference codes", () => {
    expect(referenceTypeToCanonical("POST")).toBe("post");
    expect(referenceTypeToCanonical("REEL")).toBe("reel");
    expect(referenceTypeToCanonical("STOR")).toBe("story");
    expect(referenceTypeToCanonical("HGHT")).toBe("highlight");
    expect(referenceTypeToCanonical("THRD")).toBe("threads");
  });

  it("maps lowercase strings (as used by handlers like storyOnClicked)", () => {
    expect(referenceTypeToCanonical("story")).toBe("story");
    expect(referenceTypeToCanonical("post")).toBe("post");
    expect(referenceTypeToCanonical("reel")).toBe("reel");
    expect(referenceTypeToCanonical("highlight")).toBe("highlight");
    expect(referenceTypeToCanonical("threads")).toBe("threads");
  });

  it("falls back to post for unknown or undefined input", () => {
    expect(referenceTypeToCanonical(undefined)).toBe("post");
    expect(referenceTypeToCanonical("")).toBe("post");
    expect(referenceTypeToCanonical("unknown")).toBe("post");
  });
});

describe("downloadViaFlow — VP9 rendition", () => {
  const vp9 = {
    videoUrl: "https://cdn.example.com/vp9-1080p.mp4",
    audioUrl: "https://cdn.example.com/aac.mp4",
  };
  const params = {
    url: "https://cdn.example.com/standard-720p.mp4",
    username: "alice",
    id: "REEL1",
    type: "reel" as const,
  };

  it("carries the rendition into the MediaResource, keeping the standard URL and .mp4 extension", async () => {
    await downloadViaFlow({ ...params, vp9 });

    expect(handleDownloadClick).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          url: params.url,
          extension: "mp4",
          isVideo: true,
          type: "reel",
          vp9,
        }),
      ],
      expect.anything(),
    );
  });

  it("adds no vp9 key when the handler found no rendition", async () => {
    await downloadViaFlow({ ...params, vp9: undefined });

    const [[resource]] = vi.mocked(handleDownloadClick).mock.calls[0];
    expect("vp9" in resource).toBe(false);
  });

  it("on right-click Save As: shows the loading toast, queues with saveAs, and stays quiet on success", async () => {
    const dismiss = vi.fn();
    toast.loading.mockReturnValueOnce(dismiss);
    queue.mockResolvedValueOnce({ ok: true, downloadId: 1, usedVp9: true });

    await downloadViaFlow({ ...params, vp9 }, true);

    expect(toast.loading).toHaveBeenCalledWith("Preparing VP9 download…");
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(queue).toHaveBeenCalledWith(expect.objectContaining({ vp9 }), { saveAs: true });
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.failure).not.toHaveBeenCalled();
  });

  it("on right-click Save As: tells the user when the standard video was saved instead", async () => {
    queue.mockResolvedValueOnce({ ok: true, downloadId: 1, usedVp9: false });

    await downloadViaFlow({ ...params, vp9 }, true);

    expect(toast.info).toHaveBeenCalledWith("Downloaded @alice in standard quality — VP9 failed");
  });

  it("ignores a second click on a reel whose VP9 download is still being prepared", async () => {
    let finish: () => void = () => undefined;
    vi.mocked(handleDownloadClick).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );

    const first = downloadViaFlow({ ...params, vp9 });
    await downloadViaFlow({ ...params, vp9 });

    // The second click starts nothing and says why.
    expect(handleDownloadClick).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith("VP9 download already in progress");

    finish();
    await first;

    // Once the first has settled, the reel can be downloaded again.
    await downloadViaFlow({ ...params, vp9 });
    expect(handleDownloadClick).toHaveBeenCalledTimes(2);
  });

  it("recognizes the same stream under a differently signed URL", async () => {
    let finish: () => void = () => undefined;
    vi.mocked(handleDownloadClick).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    // The CDN signature lives in the query string, and a fresh page fetch can return a new one.
    const signed = (signature: string) => ({ ...vp9, videoUrl: `${vp9.videoUrl}?oh=${signature}&oe=6A0B` });

    const first = downloadViaFlow({ ...params, vp9: signed("00_AfA") });
    await downloadViaFlow({ ...params, vp9: signed("00_AfB") });

    expect(handleDownloadClick).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith("VP9 download already in progress");

    finish();
    await first;
  });

  it("does not mistake a different reel for the one in flight", async () => {
    let finish: () => void = () => undefined;
    vi.mocked(handleDownloadClick).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const other = { ...vp9, videoUrl: "https://cdn.example.com/another-reel-vp9.mp4" };

    const first = downloadViaFlow({ ...params, vp9 });
    await downloadViaFlow({ ...params, id: "REEL2", vp9: other });

    expect(handleDownloadClick).toHaveBeenCalledTimes(2);
    expect(toast.info).not.toHaveBeenCalled();

    finish();
    await first;
  });

  it("lets the reel be downloaded again after a failed attempt", async () => {
    vi.mocked(handleDownloadClick).mockRejectedValueOnce(new Error("boom"));

    await expect(downloadViaFlow({ ...params, vp9 })).rejects.toThrow("boom");
    await downloadViaFlow({ ...params, vp9 });

    expect(handleDownloadClick).toHaveBeenCalledTimes(2);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("never holds back a download that has no VP9 rendition", async () => {
    vi.mocked(handleDownloadClick).mockImplementationOnce(() => new Promise<void>(() => undefined));

    void downloadViaFlow(params);
    await downloadViaFlow(params);

    expect(handleDownloadClick).toHaveBeenCalledTimes(2);
  });
});

describe("reportVp9Lookup", () => {
  it("shows a loading toast and hands back its dismiss function", () => {
    const dismiss = vi.fn();
    toast.loading.mockReturnValueOnce(dismiss);

    const done = reportVp9Lookup();

    expect(toast.loading).toHaveBeenCalledWith("Checking for a VP9 version…");
    expect(dismiss).not.toHaveBeenCalled();
    done();
    expect(dismiss).toHaveBeenCalledTimes(1);
  });
});

describe("repeat downloads", () => {
  const params = { url: "https://cdn.example/media.jpg?sig=old", shortcode: "ABC", type: "post" as const };
  it.each([false, true])("cancel stops the download before routing (Save As %s)", async saveAs => {
    storageCache.canonical.skipPreviouslyDownloaded = true;
    hasDownloaded.mockResolvedValue(true);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    if (saveAs) queue.mockResolvedValue({ ok: true });
    await downloadViaFlow(params, saveAs);
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/already been downloaded.*download it again/i));
    expect(handleDownloadClick).not.toHaveBeenCalled();
    expect(queue).not.toHaveBeenCalled();
  });
  it("tracks the same slide across signed URLs and allows an explicit repeat", async () => {
    storageCache.canonical.skipPreviouslyDownloaded = true;
    hasDownloaded.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await downloadViaFlow(params);
    await downloadViaFlow({ ...params, url: params.url.replace("old", "new"), index: 1 });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(handleDownloadClick).toHaveBeenCalledTimes(2);
    const key = hasDownloaded.mock.calls[0][0];
    expect(key).toBeTruthy();
    expect(hasDownloaded.mock.calls[1][0]).toBe(key);
    expect(vi.mocked(handleDownloadClick).mock.calls[1][0][0].historyKey).toBe(key);
  });
  it("leaves history untouched while disabled", async () => {
    await downloadViaFlow(params);
    expect(hasDownloaded).not.toHaveBeenCalled();
    expect(vi.mocked(handleDownloadClick).mock.calls[0][0][0].historyKey).toBeUndefined();
  });
});

it("distinguishes carousel slides and recognizes a story when its position changes", async () => {
  storageCache.canonical.skipPreviouslyDownloaded = true;
  hasDownloaded.mockResolvedValue(false);
  const params = { url: "https://cdn.example/a", shortcode: "ABC", type: "post" as const };
  await downloadViaFlow(params);
  await downloadViaFlow({ ...params, index: 2 });
  await downloadViaFlow({ ...params, type: "reel" });
  await downloadViaFlow({ ...params, type: "story", index: 3 });
  await downloadViaFlow({ ...params, type: "highlight", index: 1 });
  const keys = hasDownloaded.mock.calls.map(([key]) => key);
  expect(keys).toHaveLength(5);
  expect(keys[0]).not.toBe(keys[1]);
  expect(keys[0]).toBe(keys[2]);
  expect(keys[3]).toBe(keys[4]);
});

it("distinguishes new profile photos and ignores renewed CDN signatures", async () => {
  storageCache.canonical.skipPreviouslyDownloaded = true;
  hasDownloaded.mockResolvedValue(false);
  const params = { id: "alice", type: "post" as const };
  for (const name of ["old.jpg?sig=1", "old.jpg?sig=2", "new.jpg?sig=1"]) {
    await downloadViaFlow({ ...params, url: "https://cdn.example/" + name });
  }
  const keys = hasDownloaded.mock.calls.map(([key]) => key);
  expect(keys).toHaveLength(3);
  expect(keys[0]).toBe(keys[1]);
  expect(keys[0]).not.toBe(keys[2]);
});

it("keeps slides with unknown positions separate when they share a permalink", async () => {
  storageCache.canonical.skipPreviouslyDownloaded = true;
  hasDownloaded.mockResolvedValue(false);
  const params = { shortcode: "ABC", useUrlForHistory: true, type: "post" as const };
  await downloadViaFlow({ ...params, url: "https://cdn.example/a.jpg" });
  await downloadViaFlow({ ...params, url: "https://cdn.example/b.jpg" });
  expect(hasDownloaded.mock.calls[0][0]).not.toBe(hasDownloaded.mock.calls[1][0]);
});

it("recognizes a story link after its shortcode and CDN URL disappear", async () => {
  storageCache.canonical.skipPreviouslyDownloaded = true;
  hasDownloaded.mockResolvedValue(false);
  await downloadViaFlow({ type: "highlight", shortcode: "B7", url: "https://cdn.example/a.mp4" });
  await downloadViaFlow({ type: "story", storyId: "123", id: "new-blob-id", url: "data:video/mp4;base64,AA==" });
  expect(hasDownloaded.mock.calls[0][0]).toBe(hasDownloaded.mock.calls[1][0]);
});
