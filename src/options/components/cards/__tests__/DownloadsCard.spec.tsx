import { cleanup, fireEvent, render, screen, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DownloadsCard } from "../DownloadsCard";
import { SETTINGS_DEFAULTS } from "../../../../services/settings/schema";
import type { Settings } from "../../../../types/settings";

afterEach(cleanup);

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return { ...SETTINGS_DEFAULTS, ...overrides };
}

describe("DownloadsCard", () => {
  it("renders all 15 settings by default", () => {
    render(<DownloadsCard settings={makeSettings()} onPatch={() => {}} />);
    expect(screen.getByLabelText("Default download directory")).toBeTruthy();
    expect(screen.getByLabelText("Prefix")).toBeTruthy();
    expect(screen.getByLabelText("Always prompt Save As")).toBeTruthy();
    expect(screen.getByLabelText("Filename template")).toBeTruthy();
    expect(screen.getByLabelText("Datetime format")).toBeTruthy();
    expect(screen.getByLabelText("Include datetime in filenames")).toBeTruthy();
    expect(screen.getByLabelText("Replace .jpeg with .jpg")).toBeTruthy();
    expect(screen.getByLabelText("Index carousel items")).toBeTruthy();
    expect(screen.getByLabelText("Download reels in VP9")).toBeTruthy();
    expect(screen.getByLabelText('Show "open in new tab" icon')).toBeTruthy();
    expect(screen.getByLabelText('Show "ZIP download" icon')).toBeTruthy();
    expect(screen.getByLabelText("Threads.com support")).toBeTruthy();
    expect(screen.getByLabelText("Enhanced video controls")).toBeTruthy();
    expect(screen.getByLabelText("Explore video clickthrough")).toBeTruthy();
  });

  it("filters settings by search query", () => {
    render(<DownloadsCard settings={makeSettings()} onPatch={() => {}} />);
    const search = screen.getByRole("searchbox", { name: /search downloads/i });
    fireEvent.input(search, { target: { value: "threads" } });
    const list = screen.getByTestId("downloads-list");
    expect(within(list).getByLabelText("Threads.com support")).toBeTruthy();
    expect(within(list).queryByLabelText("Default download directory")).toBeNull();
  });

  it("shows all settings when the query matches zero items (per PAC-4.3)", () => {
    render(<DownloadsCard settings={makeSettings()} onPatch={() => {}} />);
    const search = screen.getByRole("searchbox", { name: /search downloads/i });
    fireEvent.input(search, { target: { value: "zzzzzzzzzz" } });
    const list = screen.getByTestId("downloads-list");
    expect(within(list).getByLabelText("Default download directory")).toBeTruthy();
    expect(within(list).getByLabelText("Threads.com support")).toBeTruthy();
  });

  it("emits onPatch with the new value when a non-directory TextField changes", () => {
    const onPatch = vi.fn();
    render(<DownloadsCard settings={makeSettings()} onPatch={onPatch} />);
    const input = screen.getByLabelText("Filename template");
    fireEvent.input(input, { target: { value: "{username}-{id}" } });
    expect(onPatch).toHaveBeenCalledWith({ filenameTemplate: "{username}-{id}" });
  });

  it("does not patch directory fields while typing; saves on blur", () => {
    const onPatch = vi.fn();
    render(<DownloadsCard settings={makeSettings()} onPatch={onPatch} />);
    const input = screen.getByLabelText("Default download directory");
    fireEvent.input(input, { target: { value: "downloads/igdl/" } });
    expect(onPatch).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onPatch).toHaveBeenCalledWith({ defaultDownloadDirectory: "downloads/igdl" });
  });

  it("strips trailing slashes from directory fields on blur", () => {
    const onPatch = vi.fn();
    render(<DownloadsCard settings={makeSettings()} onPatch={onPatch} />);
    const input = screen.getByLabelText("Prefix");
    fireEvent.input(input, { target: { value: "instagram///" } });
    fireEvent.blur(input);
    expect(onPatch).toHaveBeenCalledWith({ prefix: "instagram" });
  });

  it("patches the reset value immediately when a directory reset button is clicked", () => {
    const onPatch = vi.fn();
    render(<DownloadsCard settings={makeSettings({ defaultDownloadDirectory: "custom/dir" })} onPatch={onPatch} />);
    fireEvent.click(screen.getAllByTitle(`Reset to default: ${SETTINGS_DEFAULTS.defaultDownloadDirectory}`)[0]);
    expect(onPatch).toHaveBeenCalledWith({
      defaultDownloadDirectory: SETTINGS_DEFAULTS.defaultDownloadDirectory,
    });
  });

  it("emits onPatch with the new value when a Toggle changes", () => {
    const onPatch = vi.fn();
    render(
      <DownloadsCard
        settings={makeSettings({ enableThreadsSupport: true })}
        onPatch={onPatch}
      />,
    );
    const toggle = screen.getByLabelText("Threads.com support");
    fireEvent.click(toggle);
    expect(onPatch).toHaveBeenCalledWith({ enableThreadsSupport: false });
  });

  it("leaves 'Download reels in VP9' off by default and patches preferVp9Reels when switched on", () => {
    const onPatch = vi.fn();
    render(<DownloadsCard settings={makeSettings()} onPatch={onPatch} />);
    const toggle = screen.getByLabelText("Download reels in VP9") as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    expect(onPatch).toHaveBeenCalledWith({ preferVp9Reels: true });
  });

  it("requires VP9 downloads before enabling H.264 conversion", () => {
    const onPatch = vi.fn();
    const { rerender } = render(<DownloadsCard settings={makeSettings()} onPatch={onPatch} />);
    const input = screen.getByLabelText("Convert VP9 reels to H.264") as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(input.checked).toBe(false);
    rerender(<DownloadsCard settings={makeSettings({ preferVp9Reels: true })} onPatch={onPatch} />);
    expect(input.disabled).toBe(false);
    fireEvent.click(input);
    expect(onPatch).toHaveBeenCalledWith({ convertVp9ToH264: true });
  });

  it("resets 'Download reels in VP9' back to off", () => {
    const onPatch = vi.fn();
    render(<DownloadsCard settings={makeSettings({ preferVp9Reels: true })} onPatch={onPatch} />);
    const toggle = screen.getByLabelText("Download reels in VP9") as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    const row = toggle.closest("div.flex.items-start.gap-3.py-3") as HTMLElement;
    fireEvent.click(within(row).getByTitle("Reset to default: off"));
    expect(onPatch).toHaveBeenCalledWith({ preferVp9Reels: false });
  });

  it.each(["vp9", "download reels", "reels in vp9", "Download reels in VP9", "1080p", "highest", "high quality"])(
    "finds the VP9 setting when searching for %j",
    (query) => {
      render(<DownloadsCard settings={makeSettings()} onPatch={() => {}} />);
      const search = screen.getByRole("searchbox", { name: /search downloads/i });
      fireEvent.input(search, { target: { value: query } });
      const list = screen.getByTestId("downloads-list");
      expect(within(list).getByLabelText("Download reels in VP9")).toBeTruthy();
      expect(within(list).queryByLabelText("Index carousel items")).toBeNull();
    },
  );
});
