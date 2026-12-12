// @vitest-environment-options { "url": "https://www.instagram.com/" }
// The story lookup reads the full page URL, host included.
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../downloadBridge", () => ({ reportFailure: vi.fn() }));
import { reportFailure } from "../../downloadBridge";
import * as messages from "../../../utils/messages";
import { fetchStoryReel, openInNewTab, findMediaId, findPostId, getDataFromAPI, getUrlFromInfoApi } from "../fn";

function setPath(pathname: string) {
  window.history.replaceState({}, "", pathname);
}

afterEach(() => {
  document.body.innerHTML = "";
  setPath("/");
  vi.restoreAllMocks();
});

describe("findPostId", () => {
  it.each([
    ["/p/CODE1/", "CODE1"],
    ["/alice/p/CODE1", "CODE1"],
    ["/reels/CODE1/", "CODE1"],
    ["/reel/CODE1/", "CODE1"],
    ["/stories/alice/3141592653/", "3141592653"],
    ["/alice/reel/CODE1/", "CODE1"],
  ])("reads the id from the URL on %s", (pathname, expected) => {
    setPath(pathname);
    expect(findPostId(null)).toBe(expected);
  });

  it("uses the URL on /:user/reel/:id even when the page links to other posts", () => {
    // The reel's own links there are /reel/ links; a /p/ link belongs to something else.
    setPath("/alice/reel/CODE1/");
    document.body.innerHTML = '<main><a href="/p/OTHERPOST/">another post</a></main>';
    expect(findPostId(document.querySelector("main"))).toBe("CODE1");
  });

  it("finds a reel permalink in the selected feed article", () => {
    document.body.innerHTML = '<article><a href="/alice/reel/CODE1?source=feed">2h</a></article>';
    expect(findPostId(document.querySelector("article"))).toBe("CODE1");
  });

  it("uses the feed article's timestamp permalink when its caption links to another post", () => {
    document.body.innerHTML = `<article>
      <a href="/p/OTHER/">Related post</a><a href="/alice/reel/CODE1/"><time>2h</time></a>
    </article>`;
    expect(findPostId(document.querySelector("article"))).toBe("CODE1");
  });

  it("falls back to the first /p/ link inside the article elsewhere", () => {
    setPath("/");
    document.body.innerHTML = '<article><a href="/alice/">alice</a><a href="/p/POST9/">2h</a></article>';
    expect(findPostId(document.querySelector("article"))).toBe("POST9");
    expect(findPostId(null)).toBeNull();
  });
});

describe("getDataFromAPI", () => {
  function mockInstagram() {
    const requested: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requested.push(url);
      const info = url.match(/\/media\/(\d+)\/info\//);
      if (info) return new Response(JSON.stringify({ items: [{ pk: info[1] }] }));
      return new Response("", { status: 404 });
    });
    return requested;
  }

  function addAppId() {
    const script = document.createElement("script");
    script.type = "application/json";
    script.text = '{"X-IG-App-ID":"936619743392459"}';
    document.body.appendChild(script);
  }

  it("looks up the post named by knownPostId, not the one in the URL", async () => {
    addAppId();
    const requested = mockInstagram();
    // The user clicked CLICKED, then the feed moved on.
    setPath("/reels/SCROLLED/");

    const item = await getDataFromAPI(null, "CLICKED");

    expect(item).toEqual({ pk: "149384896771" });
    expect(requested).toEqual(["https://www.instagram.com/api/v1/media/149384896771/info/"]);
    expect(requested.some((url) => url.includes("SCROLLED"))).toBe(false);
  });

  it("finds the post from the URL when no id is given", async () => {
    addAppId();
    mockInstagram();
    setPath("/reels/FROMURL/");

    expect(await getDataFromAPI(null)).toEqual({ pk: "362089104459" });
  });

  it("looks up the named post even when the page has moved on to a story", async () => {
    addAppId();
    const requested = mockInstagram();
    // Left alone, a story URL supplies its own media id and the shortcode is ignored.
    setPath("/stories/bob/9876543210/");

    const item = await getDataFromAPI(null, "CLICKED2");

    expect(item).toEqual({ pk: "9560633393398" });
    expect(requested.some((url) => url.includes("9876543210"))).toBe(false);
  });
});

describe("getUrlFromInfoApi", () => {
  it("keeps the selected carousel slide and its owner", async () => {
    setPath("/p/CAROUSEL/");
    const video = "https://scontent.cdninstagram.com/second.mp4";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ items: [{
      user: { username: "alice" },
      carousel_media: [
        { image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/first.jpg" }] } },
        { video_versions: [{ url: video }] },
      ],
    }] }));

    expect(await getUrlFromInfoApi(null, 1)).toMatchObject({ url: video, owner: "alice" });
  });

  it("passes a known post id through, so the lookup doesn't go by the URL", async () => {
    const script = document.createElement("script");
    script.type = "application/json";
    script.text = '{"X-IG-App-ID":"936619743392459"}';
    document.body.appendChild(script);
    const requested: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requested.push(url);
      if (url.includes("/media/9560633393399/info/")) {
        return new Response(
          JSON.stringify({
            items: [{ code: "CLICKED3", owner: { username: "alice" }, video_versions: [{ url: "https://cdn.example.com/v.mp4" }] }],
          }),
        );
      }
      return new Response("", { status: 404 });
    });
    setPath("/reels/SCROLLED3/");

    const res = await getUrlFromInfoApi(null, 0, "CLICKED3");

    expect(res).toEqual(
      expect.objectContaining({ code: "CLICKED3", owner: "alice", url: "https://cdn.example.com/v.mp4" }),
    );
    expect(requested.some((url) => url.includes("SCROLLED3"))).toBe(false);
  });
});

describe("findMediaId", () => {
  it("reads a story's media id from the URL", async () => {
    const fetched = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));
    setPath("/stories/alice/3141592653/");

    expect(await findMediaId("3141592653")).toBe("3141592653");
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each(["../../accounts/logout", "CODE/extra", "CODE?x=1", "", "a b"])(
    "refuses %j instead of putting it in a request path",
    async (postId) => {
      const fetched = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));

      expect(await findMediaId(postId, true)).toBeNull();
      expect(fetched).not.toHaveBeenCalled();
    },
  );
});

describe("story API fallback", () => {
  it.each(["reels", "reels_media", "items"])("reads the selected account from a %s response", async (shape) => {
    const reel = { id: "42", user: { username: "alice" }, items: [{ id: "123_42" }] };
    const other = { id: "10", user: { username: "bob" }, items: [] };
    const bodies = { reels: { reels: { "10": other, "42": reel } }, reels_media: { reels_media: [other, reel] }, items: { items: reel.items } };
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ data: { user: { id: "42" } } }))
      .mockResolvedValueOnce(Response.json(bodies[shape as keyof typeof bodies]));
    expect(await fetchStoryReel("alice")).toEqual(reel);
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      "https://www.instagram.com/api/v1/users/web_profile_info/?username=alice",
      "https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=42",
    ]);
  });

  it.each([
    ["HTTP error", () => Promise.resolve(new Response(null, { status: 404 }))],
    ["empty list", () => Promise.resolve(Response.json({ items: [] }))],
    ["empty reel", () => Promise.resolve(Response.json({ reels: { "42": { id: "42", items: [] } } }))],
    ["invalid JSON", () => Promise.resolve(new Response("<html>"))],
    ["network error", () => Promise.reject(new TypeError("Network error"))],
  ] as const)("uses the GraphQL story list after a feed %s", async (_reason, feedResponse) => {
    const reel = { id: "42", user: { username: "alice" }, items: [{ pk: "123" }] };
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockImplementationOnce(feedResponse)
      .mockResolvedValueOnce(Response.json({ data: { reels_media: [reel] } }));
    expect(await fetchStoryReel("alice", "42")).toEqual(reel);
    const url = new URL(String(fetch.mock.calls[1][0]));
    expect(url.pathname).toBe("/graphql/query/");
    expect(JSON.parse(url.searchParams.get("variables")!)).toEqual({ reel_ids: ["42"] });
  });

  it("never sends a playback blob to either new-tab API", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const send = vi.spyOn(messages, "sendMessage").mockResolvedValue({ ok: false, error: "unavailable" });
    await openInNewTab("blob:https://www.instagram.com/player");
    expect(send).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalled();
  });

  it("opens the source of the matching video when a caller passes its playback blob", async () => {
    document.body.innerHTML = `<video src="blob:other"><source src="https://cdn.example.com/wrong.mp4"></video>
      <video src="blob:active"><source src="https://cdn.example.com/right.mp4"></video>`;
    const send = vi.spyOn(messages, "sendMessage").mockResolvedValue({ ok: true, data: {} });
    await openInNewTab("blob:active");
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: "OPEN_URL", url: "https://cdn.example.com/right.mp4" });
  });
});
