import { describe, expect, it } from "vitest";
import {
  buildFilename,
  buildFullPath,
  resolveDirectory,
} from "../naming";
import { SETTINGS_DEFAULTS } from "../../settings/schema";
import type { MediaResource } from "../../../types/instagram";
import type { Settings } from "../../../types/settings";

function makeResource(overrides: Partial<MediaResource> = {}): MediaResource {
  return {
    url: "https://example.com/media.jpg",
    id: "ABC",
    type: "post",
    username: "alice",
    extension: "jpeg",
    isVideo: false,
    ...overrides,
  };
}

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return { ...SETTINGS_DEFAULTS, ...overrides };
}

const FIXED = new Date(2026, 3, 16, 15, 7, 42);

describe("buildFilename", () => {
  it("interpolates username, id, type, datetime with the default template", () => {
    const settings = makeSettings({ filenameTemplate: "{username}-{id}-{datetime}" });
    expect(buildFilename(makeResource(), settings, FIXED)).toBe(
      "alice-ABC-20260416_150742.jpg",
    );
  });

  it("replaces jpeg with jpg when the toggle is on", () => {
    const settings = makeSettings({ replaceJpegWithJpg: true });
    expect(buildFilename(makeResource({ extension: "jpeg" }), settings, FIXED).endsWith(".jpg")).toBe(true);
  });

  it("keeps jpeg when the toggle is off", () => {
    const settings = makeSettings({ replaceJpegWithJpg: false });
    expect(buildFilename(makeResource({ extension: "jpeg" }), settings, FIXED).endsWith(".jpeg")).toBe(true);
  });

  it("omits {datetime} when enableDatetimeFormat is false (+ strips separators)", () => {
    const settings = makeSettings({
      enableDatetimeFormat: false,
      filenameTemplate: "{username}-{id}-{datetime}",
    });
    expect(buildFilename(makeResource(), settings, FIXED)).toBe("alice-ABC.jpg");
  });

  it("applies carousel indexing when useCarouselIndexing is true", () => {
    const settings = makeSettings({ useCarouselIndexing: true });
    expect(
      buildFilename(makeResource({ index: 3 }), settings, FIXED),
    ).toBe("alice-ABC-20260416_150742_3.jpg");
  });

  it("omits index when useCarouselIndexing is false", () => {
    const settings = makeSettings({
      useCarouselIndexing: false,
      filenameTemplate: "{username}-{id}",
    });
    const filename = buildFilename(makeResource({ index: 2 }), settings, FIXED);
    expect(filename).toBe("alice-ABC.jpg");
  });

  it("interpolates {type} placeholder", () => {
    const settings = makeSettings({ filenameTemplate: "{type}-{id}" });
    expect(buildFilename(makeResource({ type: "reel" }), settings, FIXED)).toBe("reel-ABC.jpg");
  });

  it("uses the ID alone for VP9 when the template contains only the ID", () => {
    const reel = makeResource({ vp9: { videoUrl: "v.mp4" }, extension: "mp4" });
    expect(buildFilename(reel, makeSettings({ filenameTemplate: "{id}" }))).toBe("ABC.mp4");
  });

  it("keeps the username in the position specified by the reel template", () => {
    const reel = makeResource({ type: "reel", extension: "mp4" });
    expect(buildFilename(reel, makeSettings({ filenameTemplate: "{id}-{username}" }))).toBe("ABC-alice.mp4");
  });

  it("sanitizes illegal filename characters", () => {
    const settings = makeSettings({ filenameTemplate: "{username}" });
    const filename = buildFilename(makeResource({ username: "a/b:c" }), settings, FIXED);
    expect(filename).toMatch(/^a_b_c\./);
  });

  it("lowercases and strips a leading dot on the extension", () => {
    const settings = makeSettings();
    const filename = buildFilename(makeResource({ extension: ".JPG" }), settings, FIXED);
    expect(filename.endsWith(".jpg")).toBe(true);
  });
});

describe("resolveDirectory", () => {
  it("returns the profile-specific directory when present", () => {
    const settings = makeSettings({
      profileDirectories: [
        {
          username: "alice",
          directory: "instagram/alice",
          downloadCount: 0,
          lastDownloadAt: null,
          addedAt: 0,
          lastEditedAt: 0,
        },
      ],
    });
    expect(resolveDirectory("Alice", settings)).toBe("instagram/alice");
  });

  it("returns the default download directory when no profile match", () => {
    const settings = makeSettings({ defaultDownloadDirectory: "downloads/ig" });
    expect(resolveDirectory("bob", settings)).toBe("downloads/ig");
  });

  it("is case-insensitive on username", () => {
    const settings = makeSettings({
      profileDirectories: [
        {
          username: "alice",
          directory: "ig/alice",
          downloadCount: 0,
          lastDownloadAt: null,
          addedAt: 0,
          lastEditedAt: 0,
        },
      ],
    });
    expect(resolveDirectory("ALICE", settings)).toBe("ig/alice");
  });
});

describe("buildFullPath", () => {
  it("joins resolved directory and filename with /", () => {
    const settings = makeSettings({
      defaultDownloadDirectory: "instagram",
      filenameTemplate: "{username}-{id}",
    });
    expect(buildFullPath(makeResource(), settings, FIXED)).toBe("instagram/alice-ABC.jpg");
  });
});

describe("Filename editor tokens", () => {
  it("names the file with the source, identity, download time, upload time and selected index", () => {
    const resource = makeResource({ url: "https://cdn.example/photo.edit.jpg?signature=123",
      fullName: "Alice Example", shortcode: "AbC", uploadedAt: new Date(2024, 1, 3, 9, 5, 1).getTime(), index: 2 });
    const settings = makeSettings({ filenameTemplate: "{source}_{full_name}_{shortcode}_{index}_{date}_{time}_{upload_date}_{upload_time}" });
    expect(buildFilename(resource, settings, FIXED)).toBe("photo.edit_Alice Example_AbC_2_2026-04-16_15-07-42_2024-02-03_09-05-01.jpg");
  });

  it("uses the original basename for a cleared pattern, including for carousel items", () => {
    expect(buildFilename(makeResource({ index: 2, url: "https://cdn.example/media__original.jpg" }),
      makeSettings({ filenameTemplate: "" }), FIXED)).toBe("media__original.jpg");
  });

  it("falls back to the source when the selected metadata is missing", () => {
    expect(buildFilename(makeResource(), makeSettings({ filenameTemplate: "{full_name}_{upload_date}" }), FIXED)).toBe("media.jpg");
  });
});

it("keeps the extension after the automatic carousel index", () => {
  expect(buildFilename(makeResource({ index: 3 }), makeSettings({ filenameTemplate: "{username}.{ext}" }), FIXED))
    .toBe("alice_3.jpg");
});

it.each(["{full_name}", "{full_name}_{index}", "{full_name}_{index}-{username}"])(
  "keeps the carousel position and extension within the UTF-8 byte limit for %s", pattern => {
    const result = buildFilename(makeResource({ fullName: "📷".repeat(100), index: 12 }),
      makeSettings({ filenameTemplate: pattern }), FIXED);
    expect(result).toBe("📷".repeat(62) + "_12.jpg");
  },
);

it.each(["{username}", "{username}.{ext}", "{username}.JPG", "{username}.jpeg"])(
  "preserves the full username in %s", pattern => {
    expect(buildFilename(makeResource({ username: "alice.jpg", index: 2 }),
      makeSettings({ filenameTemplate: pattern }), FIXED)).toBe("alice.jpg_2.jpg");
  },
);

it("keeps an explicit index at the start of a long filename", () => {
  const result = buildFilename(makeResource({ fullName: "📷".repeat(100), index: 12 }),
    makeSettings({ filenameTemplate: "{index}_{full_name}" }), FIXED);
  expect(result).toBe("12_" + "📷".repeat(62) + ".jpg");
});

it.each([["{username}", "alice.jpg"], ["{index}-{username}", "2-alice.jpg"]])(
  "keeps the Threads carousel position explicit in %s", (pattern, expected) => {
    expect(buildFilename(makeResource({ type: "threads", index: 2 }),
      makeSettings({ filenameTemplate: pattern }), FIXED)).toBe(expected);
  },
);
