import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "preact/hooks";
import { FilenameCard } from "../FilenameCard";
import { SETTINGS_DEFAULTS } from "../../../../services/settings/schema";

afterEach(cleanup);

function setup(pattern = "") {
  const patch = vi.fn();
  function Editor() {
    const [settings, set] = useState({ ...SETTINGS_DEFAULTS, filenameTemplate: pattern });
    return <FilenameCard settings={settings} onPatch={changes => {
      patch(changes);
      set(s => ({ ...s, ...changes }));
    }} />;
  }
  render(<Editor />);
  return { input: screen.getByLabelText("Naming pattern") as HTMLInputElement, patch };
}

it("inserts tokens at the caret, removes the last occurrence, and locks or unlocks a separator", () => {
  const { input } = setup("{id}");
  input.setSelectionRange(0, 0);
  fireEvent.contextMenu(screen.getByRole("button", { name: "Dash" }));
  const user = screen.getByRole("button", { name: "Username" });
  fireEvent.click(user);
  expect(input.value).toBe("{username}-{id}");
  fireEvent.contextMenu(user);
  expect(input.value).toBe("{id}");
  fireEvent.contextMenu(screen.getByRole("button", { name: "Dash" }));
  input.setSelectionRange(4, 4);
  fireEvent.click(user);
  expect(input.value).toBe("{id}{username}");
});

it("completes a typed token, previews it, clears the pattern and restores the default", () => {
  const { input } = setup();
  fireEvent.input(input, { target: { value: "post-{upl" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("post-{upload_time}");
  expect(screen.getByText("post-09-15-00_1.jpg")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Clear$/ }));
  expect(input.value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
  expect(input.value).toBe(SETTINGS_DEFAULTS.filenameTemplate);
});

it("uses the new separator immediately while settings are saving", async () => {
  let release!: () => void;
  const write = vi.fn().mockImplementationOnce(() => new Promise<void>(done => { release = done; }));
  render(<FilenameCard settings={{ ...SETTINGS_DEFAULTS, filenameTemplate: "{id}" }} onPatch={write} />);
  const input = screen.getByLabelText("Naming pattern") as HTMLInputElement;
  input.setSelectionRange(4, 4);
  fireEvent.contextMenu(screen.getByRole("button", { name: "Dash" }));
  fireEvent.click(screen.getByRole("button", { name: "Username" }));
  expect(input.value).toBe("{id}-{username}");
  release();
  await Promise.resolve();
  expect(write).toHaveBeenLastCalledWith({ filenameTemplate: "{id}-{username}", filenameSeparator: "-" });
});

it.each([
  ["{usholiday", "{username}_holiday"],
  ["{us}holiday", "{username}_holiday"],
  ["{username}holiday", "{username}_holiday"],
])("completes a token at the caret in %s and preserves the following text", (value, expected) => {
  const { input } = setup(value);
  input.setSelectionRange(3, 3);
  fireEvent.click(input);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe(expected);
});

it("shows a preview within the filename byte limit", () => {
  setup(Array(6).fill("{source}").join("_"));
  const preview = screen.getByRole("status").textContent!;
  expect(new TextEncoder().encode(preview).length).toBeLessThanOrEqual(255);
  expect(preview.endsWith("_1.jpg")).toBe(true);
});
