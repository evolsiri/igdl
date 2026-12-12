import type { Meta, StoryObj } from "@storybook/preact-vite";
import { useState } from "preact/hooks";
import { expect, userEvent, within } from "storybook/test";
import { SETTINGS_DEFAULTS } from "../../../../services/settings/schema";
import { FilenameCard } from "../FilenameCard";

const meta: Meta<typeof FilenameCard> = {
  title: "Options/Cards/FilenameCard",
  component: FilenameCard,
  render: () => {
    const [settings, setSettings] = useState(SETTINGS_DEFAULTS);
    return <FilenameCard settings={settings} onPatch={changes => setSettings(s => ({ ...s, ...changes }))} />;
  },
};
export default meta;
export const Defaults: StoryObj<typeof FilenameCard> = {};

export const EditPattern: StoryObj<typeof FilenameCard> = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /^Clear$/ }));
    await userEvent.click(canvas.getByRole("button", { name: "Username" }));
    await userEvent.click(canvas.getByRole("button", { name: "Shortcode" }));
    await expect(canvas.getByText("username_CxR4kLmN_1.jpg")).toBeVisible();
  },
};
