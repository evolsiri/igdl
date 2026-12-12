import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../downloadBridge", () => ({
  downloadViaFlow: vi.fn(async () => undefined),
  reportFailure: vi.fn(),
  reportLoading: vi.fn(() => vi.fn()),
}));

vi.mock("../../extractors/fn", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../extractors/fn")>(),
  fetchStoryReel: vi.fn(async () => null),
  getStoryMediaInfo: vi.fn(async () => null),
  getUrlFromInfoApi: vi.fn(async () => null),
  openInNewTab: vi.fn(() => undefined),
}));

vi.mock("../../extractors/storage", () => ({
  storageCache: {
    settings: { setting_format_use_indexing: false },
    storiesReelsMedia: new Map<string, unknown>(),
    storiesUserIds: new Map<string, string>(),
  },
}));

import { cacheStoryResponse, storyOnClicked, __setRetryTimingsForTesting } from "../stories";
import { downloadViaFlow, reportFailure, reportLoading } from "../../downloadBridge";
import { fetchStoryReel, getStoryMediaInfo, openInNewTab } from "../../extractors/fn";
import { storageCache } from "../../extractors/storage";

function setPathname(pathname: string) {
  Object.defineProperty(window, "location", {
    value: { pathname },
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 360, 640),
  );
  // Single attempt, no delay — tests finish instantly.
  __setRetryTimingsForTesting(1, 0);
});

afterEach(() => {
  document.body.innerHTML = "";
  // Reset shared module state between tests so cache pollution from one
  // test (e.g., the polling-success test) doesn't leak into another.
  (storageCache.storiesReelsMedia as Map<string, unknown>).clear();
  (storageCache.storiesUserIds as Map<string, string>).clear();
  vi.clearAllMocks();
});

describe("storyOnClicked — DOM fallback (feed story, 2-part URL)", () => {
  it("downloads a video story when no <section> ancestor but video is found walking up", async () => {
    setPathname("/stories/alice/");

    const wrapper = document.createElement("div");
    const header = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";
    header.appendChild(button);

    const content = document.createElement("div");
    const video = document.createElement("video");
    video.src = "https://cdn.example.com/story.mp4";
    content.appendChild(video);

    wrapper.appendChild(header);
    wrapper.appendChild(content);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    expect(downloadViaFlow).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://cdn.example.com/story.mp4",
        username: "alice",
        type: "story",
      }),
      false,
    );
  });

  it("downloads an image story via img[decoding=sync] found walking up", async () => {
    setPathname("/stories/bob/");

    const wrapper = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";

    const img = document.createElement("img");
    img.setAttribute("decoding", "sync");
    img.srcset = "https://cdn.example.com/story.jpg 320w";

    wrapper.appendChild(button);
    wrapper.appendChild(img);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    expect(downloadViaFlow).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://cdn.example.com/story.jpg" }),
      false,
    );
  });

  it("reports failure when no ancestor contains story media", async () => {
    setPathname("/stories/carol/");

    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";
    document.body.appendChild(button);

    await storyOnClicked(button, false);

    expect(downloadViaFlow).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalledWith(
      expect.stringContaining("media not ready"),
    );
  });

  it("extracts video URL via .src property when getAttribute('src') would be absent", async () => {
    setPathname("/stories/dave/");

    const wrapper = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";

    const video = document.createElement("video");
    // Simulate React-style property-only src (no HTML attribute reflected).
    Object.defineProperty(video, "src", {
      get: () => "https://cdn.example.com/react-video.mp4",
      configurable: true,
    });
    // Ensure getAttribute("src") would return null (attribute not set).
    // jsdom reflects .src to the attribute on real assignment, but this
    // Object.defineProperty bypasses that reflection.

    wrapper.appendChild(button);
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    expect(downloadViaFlow).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://cdn.example.com/react-video.mp4" }),
      false,
    );
  });
});

describe("storyOnClicked — <section> ancestor present (profile story, 3-part URL)", () => {
  it("uses <section> as search root and downloads when section is an ancestor", async () => {
    setPathname("/stories/eve/99999/");

    const section = document.createElement("section");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";

    const video = document.createElement("video");
    video.src = "https://cdn.example.com/profile-story.mp4";

    section.appendChild(button);
    section.appendChild(video);
    document.body.appendChild(section);

    await storyOnClicked(button, false);

    expect(downloadViaFlow).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://cdn.example.com/profile-story.mp4" }),
      false,
    );
  });
});

describe("storyOnClicked — blob: URL conversion (Instagram MSE/HLS)", () => {
  it("fetches the blob, converts to a data URL, and dispatches with UUID-derived id", async () => {
    setPathname("/stories/eve/");

    const blob = new Blob([new Uint8Array([0x00, 0x00, 0x00, 0x18])], { type: "video/mp4" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      blob: async () => blob,
    } as Response);

    const wrapper = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";
    const video = document.createElement("video");
    Object.defineProperty(video, "src", {
      get: () => "blob:https://www.instagram.com/abc-123",
      configurable: true,
    });

    wrapper.appendChild(button);
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    expect(fetchSpy).toHaveBeenCalledWith("blob:https://www.instagram.com/abc-123");
    expect(downloadViaFlow).toHaveBeenCalledTimes(1);
    const [params] = (downloadViaFlow as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(params.url).toMatch(/^data:video\/mp4;base64,/);
    expect(params.username).toBe("eve");
    expect(params.type).toBe("story");
    // UUID preserved from the original blob URL — see storyGetDownloadableUrl.
    expect(params.id).toBe("abc-123");

    fetchSpy.mockRestore();
  });

  it("reports failure when the blob fetch rejects", async () => {
    setPathname("/stories/frank/");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("network down"));

    const wrapper = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";
    const video = document.createElement("video");
    Object.defineProperty(video, "src", {
      get: () => "blob:https://www.instagram.com/dead-blob",
      configurable: true,
    });

    wrapper.appendChild(button);
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    expect(downloadViaFlow).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalledWith(expect.stringContaining("media not ready"));

    fetchSpy.mockRestore();
  });

  it("prefers a non-blob <source src> over a blob <video>.src on the same node", async () => {
    setPathname("/stories/grace/");

    const wrapper = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";

    const video = document.createElement("video");
    Object.defineProperty(video, "src", {
      get: () => "blob:https://www.instagram.com/should-not-be-used",
      configurable: true,
    });
    const source = document.createElement("source");
    source.setAttribute("src", "https://cdn.example.com/declarative.mp4");
    video.appendChild(source);

    wrapper.appendChild(button);
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    expect(downloadViaFlow).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://cdn.example.com/declarative.mp4" }),
      false,
    );
  });

  it("reports unavailable media when only a playback blob exists", async () => {
    setPathname("/stories/henry/");

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const wrapper = document.createElement("div");
    // The button does NOT have the "download-btn" class — this is the
    // open-in-new-tab branch. saveAs is also false.
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "view-btn";

    const video = document.createElement("video");
    Object.defineProperty(video, "src", {
      get: () => "blob:https://www.instagram.com/preview-blob",
      configurable: true,
    });

    wrapper.appendChild(button);
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(downloadViaFlow).not.toHaveBeenCalled();
    expect(openInNewTab).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalled();

    fetchSpy.mockRestore();
  });
});

/**
 * Embeds a JSON `<script>` containing `xdt_api__v1__feed__reels_media` SSR
 * data — the same shape Instagram emits on the initial story-page render.
 * Wrapped in a deeply nested envelope to exercise the recursive walker.
 *
 * `type="application/json"` matches Instagram's real markup (their SSR
 * scripts carry that type plus a `data-sjs` attribute) and prevents jsdom
 * from evaluating the content as JavaScript.
 */
function installSsrScript(reelsMedia: Array<Record<string, unknown>>): HTMLScriptElement {
  const payload = {
    require: [
      [
        "RelayPrefetchedStreamCache",
        "next",
        [],
        { __bbox: { result: { data: { xdt_api__v1__feed__reels_media: { reels_media: reelsMedia } } } } },
      ],
    ],
  };
  const script = document.createElement("script");
  script.setAttribute("type", "application/json");
  script.textContent = JSON.stringify(payload);
  document.body.appendChild(script);
  return script;
}

describe("storyOnClicked — Tier B (xdt_api__v1__feed__reels_media SSR)", () => {
  const future = Math.floor(Date.now() / 1000) + 3600;
  const taken = Math.floor(Date.now() / 1000) - 60;

  it("(3-part URL) extracts URL by item.pk match before falling through to DOM", async () => {
    setPathname("/stories/alice/9999/");

    installSsrScript([
      {
        id: "reel-1",
        user: { username: "alice" },
        items: [
          {
            pk: "8888",
            expiring_at: future,
            taken_at: taken,
            image_versions2: { candidates: [{ url: "https://cdn.example.com/wrong.jpg" }] },
          },
          {
            pk: "9999",
            expiring_at: future,
            taken_at: taken,
            image_versions2: { candidates: [{ url: "https://cdn.example.com/right.jpg" }] },
            video_versions: [{ url: "https://cdn.example.com/right.mp4" }],
          },
        ],
      },
    ]);

    // DOM has only a blob video — Tier C would normally fail. Tier B should
    // catch first.
    const wrapper = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";
    const video = document.createElement("video");
    Object.defineProperty(video, "src", {
      get: () => "blob:https://www.instagram.com/should-be-bypassed",
      configurable: true,
    });
    wrapper.appendChild(button);
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await storyOnClicked(button, false);

    // No conversion attempt should have been made — Tier B short-circuited.
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(downloadViaFlow).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://cdn.example.com/right.mp4",
        username: "alice",
        type: "story",
        id: "reel-1",
      }),
      false,
    );

    fetchSpy.mockRestore();
  });

  it("(2-part URL) matches by username + dot-count, uses active dot index", async () => {
    setPathname("/stories/bob/");

    installSsrScript([
      {
        id: "reel-2",
        user: { username: "bob" },
        items: [
          {
            pk: "1",
            expiring_at: future,
            taken_at: taken,
            image_versions2: { candidates: [{ url: "https://cdn.example.com/item-1.jpg" }] },
          },
          {
            pk: "2",
            expiring_at: future,
            taken_at: taken,
            image_versions2: { candidates: [{ url: "https://cdn.example.com/item-2.jpg" }] },
          },
        ],
      },
    ]);

    // Build the DOM structure the handler expects: button.parentElement has
    // a firstElementChild whose `:scope>div` children are the dot indicators.
    // The dot with exactly one child is the active media index.
    const wrapper = document.createElement("div");
    const dotRow = document.createElement("div");
    const dot0 = document.createElement("div");
    const dot1 = document.createElement("div");
    dot1.appendChild(document.createElement("div")); // dot1 is active → mediaIndex = 1
    dotRow.appendChild(dot0);
    dotRow.appendChild(dot1);
    wrapper.appendChild(dotRow);

    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";
    wrapper.appendChild(button);

    // DOM also has a video so the handler doesn't bail at the section walk.
    const video = document.createElement("video");
    Object.defineProperty(video, "src", {
      get: () => "blob:https://www.instagram.com/should-be-bypassed",
      configurable: true,
    });
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await storyOnClicked(button, false);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(downloadViaFlow).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://cdn.example.com/item-2.jpg",
        username: "bob",
        type: "story",
      }),
      false,
    );

    fetchSpy.mockRestore();
  });

  it("rejects stale SSR (item count !== dot count) for 2-part URLs and falls through", async () => {
    setPathname("/stories/carol/");

    // SSR has 1 item, but DOM shows 3 dots — stale SSR.
    installSsrScript([
      {
        id: "reel-3",
        user: { username: "carol" },
        items: [
          {
            pk: "old",
            expiring_at: future,
            taken_at: taken,
            image_versions2: { candidates: [{ url: "https://cdn.example.com/stale.jpg" }] },
          },
        ],
      },
    ]);

    const wrapper = document.createElement("div");
    const dotRow = document.createElement("div");
    for (let i = 0; i < 3; i++) {
      const dot = document.createElement("div");
      if (i === 0) dot.appendChild(document.createElement("div"));
      dotRow.appendChild(dot);
    }
    wrapper.appendChild(dotRow);

    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";
    wrapper.appendChild(button);

    // DOM fallback URL for assertion — non-blob so we can verify the tier
    // fell through cleanly instead of erroring.
    const video = document.createElement("video");
    video.src = "https://cdn.example.com/dom-fallback.mp4";
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    // SSR should have been rejected. DOM fallback served instead.
    expect(downloadViaFlow).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://cdn.example.com/dom-fallback.mp4" }),
      false,
    );
    // The stale SSR URL must NOT appear.
    const allCalls = (downloadViaFlow as ReturnType<typeof vi.fn>).mock.calls;
    for (const [params] of allCalls) {
      expect(params.url).not.toBe("https://cdn.example.com/stale.jpg");
    }
  });

  it("(3-part URL) skips expired items and falls through to DOM", async () => {
    setPathname("/stories/dave/12345/");

    const past = Math.floor(Date.now() / 1000) - 3600; // expired
    installSsrScript([
      {
        id: "reel-4",
        user: { username: "dave" },
        items: [
          {
            pk: "12345",
            expiring_at: past,
            taken_at: taken,
            image_versions2: { candidates: [{ url: "https://cdn.example.com/expired.jpg" }] },
          },
        ],
      },
    ]);

    const wrapper = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";
    const video = document.createElement("video");
    video.src = "https://cdn.example.com/dom-fresh.mp4";
    wrapper.appendChild(button);
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    // Expired SSR rejected by handleMedia, DOM fallback fires.
    expect(downloadViaFlow).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://cdn.example.com/dom-fresh.mp4" }),
      false,
    );
  });
});

describe("storyOnClicked — Tier A polling retry (race recovery)", () => {
  const future = Math.floor(Date.now() / 1000) + 3600;
  const taken = Math.floor(Date.now() / 1000) - 60;

  it("shows the loading toast and resolves when the cache populates after click", async () => {
    setPathname("/stories/eve/77777/");
    // 4 attempts at 50ms spacing = 150ms total window; cache fires at 100ms.
    __setRetryTimingsForTesting(4, 50);

    // Empty cache at click time — simulates Instagram's XHR not yet returned.
    expect((storageCache.storiesReelsMedia as Map<string, unknown>).size).toBe(0);

    // Schedule cache population after 100ms (mid-poll).
    setTimeout(() => {
      const reel = {
        id: "reel-eve",
        user: { username: "eve" },
        items: [
          {
            pk: "77777",
            expiring_at: future,
            taken_at: taken,
            image_versions2: { candidates: [{ url: "https://cdn.example.com/eve.jpg" }] },
            video_versions: [{ url: "https://cdn.example.com/eve.mp4" }],
          },
        ],
      };
      (storageCache.storiesReelsMedia as Map<string, unknown>).set("eve-uid", reel);
    }, 100);

    // DOM has only a blob video — early attempts reach Tier C and fail the
    // blob conversion, but the retry loop keeps going. Once the cache
    // populates, Tier A fires and the CDN URL is used.
    const wrapper = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";
    const video = document.createElement("video");
    Object.defineProperty(video, "src", {
      get: () => "blob:https://www.instagram.com/should-not-fire",
      configurable: true,
    });
    wrapper.appendChild(button);
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    // Loading toast surfaced during the wait.
    expect(reportLoading).toHaveBeenCalledWith(expect.stringContaining("Downloading"));
    // Ultimately resolved via Tier A CDN URL, not the blob data URL.
    expect(downloadViaFlow).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://cdn.example.com/eve.mp4", username: "eve" }),
      false,
    );
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("falls through to DOM tier when the cache never populates", async () => {
    setPathname("/stories/finn/88888/");
    __setRetryTimingsForTesting(1, 0);

    const wrapper = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";
    const video = document.createElement("video");
    video.src = "https://cdn.example.com/dom-final.mp4";
    wrapper.appendChild(button);
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    // Polling toast appeared, then deadline elapsed and we fell to DOM.
    expect(reportLoading).toHaveBeenCalled();
    expect(downloadViaFlow).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://cdn.example.com/dom-final.mp4" }),
      false,
    );
  });

  it("does NOT poll on the open-in-new-tab path (no loading toast)", async () => {
    setPathname("/stories/gina/");

    const wrapper = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "view-btn"; // not download-btn — open-in-new-tab path
    const video = document.createElement("video");
    Object.defineProperty(video, "src", {
      get: () => "blob:https://www.instagram.com/preview-blob",
      configurable: true,
    });
    wrapper.appendChild(button);
    wrapper.appendChild(video);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    // A preview has no download toast.
    expect(reportLoading).not.toHaveBeenCalled();
    expect(openInNewTab).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalled();
  });
});

describe("storyOnClicked — silent-exit replacements", () => {
  it("reports failure when storyGetUrl returns null (no media URL anywhere)", async () => {
    setPathname("/stories/holly/");

    // section node exists (so we don't bail at the section walk) but it
    // contains no <video>, no <img[decoding=sync]>, and the info API mock
    // returns null — storyGetUrl yields null.
    const wrapper = document.createElement("div");
    const button = document.createElement("a") as HTMLAnchorElement;
    button.className = "download-btn";
    const placeholder = document.createElement("video"); // present but with no src
    wrapper.appendChild(button);
    wrapper.appendChild(placeholder);
    document.body.appendChild(wrapper);

    await storyOnClicked(button, false);

    expect(downloadViaFlow).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalledWith(
      expect.stringContaining("media not ready"),
    );
  });
});

describe("story selection", () => {
  it.each(["download-btn", "view-btn"])("resolves the playing video by poster for %s", async (action) => {
    setPathname("/stories/alice/");
    document.body.innerHTML = `<section><a class="${action}"></a>
      <video src="blob:player" poster="https://cdn.example.com/two.jpg?old"></video>
      <img decoding="sync" src="https://cdn.example.com/preview.jpg"></section>`;
    vi.mocked(fetchStoryReel).mockResolvedValueOnce({
      id: "22", user: { username: "alice" },
      items: ["one", "two"].map((name) => ({
        image_versions2: { candidates: [{ url: `https://cdn.example.com/${name}.jpg?signed` }] },
        video_versions: [{ url: `https://cdn.example.com/${name}.mp4` }],
      })),
    });
    await storyOnClicked(document.querySelector("a")!);
    const url = "https://cdn.example.com/two.mp4";
    if (action === "view-btn") expect(openInNewTab).toHaveBeenCalledWith(url);
    else expect(downloadViaFlow).toHaveBeenCalledWith(expect.objectContaining({ url }), false);
  });

  it("resolves the ID at click time even when the viewer has no media element", async () => {
    setPathname("/stories/alice/123/");
    const button = document.createElement("a");
    const url = "https://cdn.example.com/123.mp4";
    vi.mocked(getStoryMediaInfo).mockResolvedValueOnce({ pk: "123", video_versions: [{ url }] });
    await storyOnClicked(button, true);
    expect(getStoryMediaInfo).toHaveBeenCalledWith("123");
    expect(downloadViaFlow).toHaveBeenCalledWith(expect.objectContaining({ url, storyId: "123" }), true);
  });

  it("matches composite story IDs in server-rendered data", async () => {
    setPathname("/stories/alice/123/");
    const url = "https://cdn.example.com/selected.jpg";
    installSsrScript([{ id: "22", user: { username: "alice" },
      items: [{ id: "123_22", image_versions2: { candidates: [{ url }] } }] }]);
    await storyOnClicked(document.createElement("a"));
    expect(openInNewTab).toHaveBeenCalledWith(url);
  });

  it("does not guess the first of several items when the viewer has no selection signal", async () => {
    setPathname("/stories/alice/");
    installSsrScript([{ id: "22", user: { username: "alice" }, items: ["a", "b"].map(id => ({
      pk: id, image_versions2: { candidates: [{ url: `https://cdn.example.com/${id}.jpg` }] },
    })) }]);
    await storyOnClicked(document.createElement("a"));
    expect(openInNewTab).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalled();
  });
});

it("uses the story list from an intercepted response after navigating inside Instagram", async () => {
  setPathname("/stories/alice/123/");
  const url = "https://cdn.example.com/captured.mp4";
  cacheStoryResponse("/graphql/query", { data: { xdt_api__v1__feed__reels_media__connection: {
    edges: [{ node: { id: "42", user: { username: "alice" }, items: [{ id: "123_42", video_versions: [{ url }] }] } }],
  } } });
  await storyOnClicked(document.createElement("a"));
  expect(openInNewTab).toHaveBeenCalledWith(url);
  expect(fetchStoryReel).not.toHaveBeenCalled();
});

it("opens the visible story photo when an offscreen video and avatar are preloaded", async () => {
  setPathname("/stories/alice/");
  document.body.innerHTML = `<section><a></a><video src="https://cdn.example.com/next.mp4"></video>
    <img src="https://cdn.example.com/avatar.jpg"><img src="https://cdn.example.com/photo.jpg"></section>`;
  Object.defineProperty(document.querySelector("video"), "getBoundingClientRect", { value: () => new DOMRect(-900, 0, 360, 640) });
  Object.defineProperty(document.querySelector("img"), "getBoundingClientRect", { value: () => new DOMRect(0, 0, 32, 32) });
  await storyOnClicked(document.querySelector("a")!);
  expect(openInNewTab).toHaveBeenCalledWith("https://cdn.example.com/photo.jpg");
});

it("uses the current photo when the cache contains an older single story", async () => {
  setPathname("/stories/alice/");
  installSsrScript([{ id: "22", user: { username: "alice" }, items: [
    { pk: "1", image_versions2: { candidates: [{ url: "https://cdn.example.com/old.jpg" }] } },
  ] }]);
  document.body.innerHTML += '<section><a></a><img src="https://cdn.example.com/current.jpg"></section>';
  await storyOnClicked(document.querySelector("a")!);
  expect(openInNewTab).toHaveBeenCalledWith("https://cdn.example.com/current.jpg");
});

it("opens the full-size photo when the next story has a smaller video preview", async () => {
  setPathname("/stories/alice/");
  document.body.innerHTML = `<section><a></a><video src="https://cdn.example.com/next.mp4"></video>
    <img src="https://cdn.example.com/photo.jpg"></section>`;
  Object.defineProperty(document.querySelector("video"), "getBoundingClientRect", { value: () => new DOMRect(400, 100, 120, 200) });
  await storyOnClicked(document.querySelector("a")!);
  expect(openInNewTab).toHaveBeenCalledWith("https://cdn.example.com/photo.jpg");
});

it.each([
  { scales: [1, 0.4, 0], selected: "two" },
  { scales: [1, 0, 0], selected: "two" },
  { scales: [0, 0, 0], selected: "one" },
  { scales: [1, 1, 1], selected: "three" },
])("opens $selected when the progress bars show $scales", async ({ scales, selected }) => {
  setPathname("/stories/alice/");
  installSsrScript([{ id: "22", user: { username: "alice" }, items: ["one", "two", "three"].map(id =>
    ({ pk: id, video_versions: [{ url: `https://cdn.example.com/${id}.mp4` }] })) }]);
  document.body.insertAdjacentHTML("beforeend", `<section><div>${scales.map(scale =>
    `<div><div style="transform:scaleX(${scale})"></div></div>`).join("")}</div><a></a></section>`);
  await storyOnClicked(document.querySelector("a")!);
  expect(openInNewTab).toHaveBeenCalledWith(`https://cdn.example.com/${selected}.mp4`);
});

it("resolves an explicit story ID from the account list before using a stale viewer URL", async () => {
  setPathname("/stories/alice/123/");
  document.body.innerHTML = '<section><a></a><video src="https://cdn.example.com/previous.mp4"></video></section>';
  const url = "https://cdn.example.com/requested.mp4";
  vi.mocked(fetchStoryReel).mockResolvedValueOnce({
    id: "42", user: { username: "alice" }, items: [{ id: "123_42", video_versions: [{ url }] }],
  });
  await storyOnClicked(document.querySelector("a")!);
  expect(openInNewTab).toHaveBeenCalledWith(url);
});

it.each([-359, 359])("ignores a neighboring video with one visible pixel at x=%i", async (left) => {
  setPathname("/stories/alice/");
  document.body.innerHTML = `<section><a></a><video src="https://cdn.example.com/neighbor.mp4"></video>
    <img src="https://cdn.example.com/selected.jpg"></section>`;
  Object.defineProperty(document.querySelector("video"), "getBoundingClientRect", {
    value: () => new DOMRect(left, 0, 360, 640),
  });
  await storyOnClicked(document.querySelector("a")!);
  expect(openInNewTab).toHaveBeenCalledExactlyOnceWith("https://cdn.example.com/selected.jpg");
});

it("uses the clicked story ID when a page response arrives during the account lookup", async () => {
  setPathname("/stories/alice/123/");
  document.body.innerHTML = '<section><a></a><video src="https://cdn.example.com/previous.mp4"></video></section>';
  const url = "https://cdn.example.com/selected.mp4";
  vi.mocked(fetchStoryReel).mockImplementationOnce(async () => {
    cacheStoryResponse("/api/v1/feed/reels_media/", { reels_media: [{
      id: "42", user: { username: "alice" }, items: [{ id: "123_42", video_versions: [{ url }] }],
    }] });
    return null;
  });
  await storyOnClicked(document.querySelector("a")!);
  expect(openInNewTab).toHaveBeenCalledExactlyOnceWith(url);
});

it.each(["/stories/alice/123/", "/stories/alice/"])("retries the video when its HTTPS source arrives on %s", async (path) => {
  setPathname(path);
  __setRetryTimingsForTesting(2, 0);
  document.body.innerHTML = '<section><a class="download-btn"></a><video src="blob:player"></video></section>';
  const url = "https://cdn.example.com/selected.mp4";
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    document.querySelector("video")!.innerHTML = `<source src="${url}">`;
    return new Response(null, { status: 404 });
  });
  await storyOnClicked(document.querySelector("a")!);
  expect(downloadViaFlow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url }), false);
});

it("does not switch to the next story when an account viewer advances during a retry", async () => {
  setPathname("/stories/alice/");
  __setRetryTimingsForTesting(2, 0);
  document.body.innerHTML = `<section><div id="steps"><div><div></div></div><div></div></div>
    <a class="download-btn"></a><video></video></section>`;
  vi.mocked(fetchStoryReel).mockImplementationOnce(async () => {
    document.querySelector("#steps")!.innerHTML = "<div></div><div><div></div></div>";
    document.querySelector("video")!.src = "https://cdn.example.com/next.mp4";
    return null;
  });
  await storyOnClicked(document.querySelector("a")!);
  expect(downloadViaFlow).not.toHaveBeenCalled();
  expect(reportFailure).toHaveBeenCalledWith(expect.stringContaining("media not ready"));
});
