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

export const LongPattern: StoryObj<typeof FilenameCard> = {
  decorators: [Story => <div class="flex w-[1050px] justify-center"><Story /></div>],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = canvas.getByRole("combobox", { name: "Naming pattern" }) as HTMLInputElement;
    const field = canvas.getByRole("button", { name: "Clear pattern" }).parentElement!;
    const fieldWidth = field.clientWidth;
    const inputWidth = input.clientWidth;
    const card = canvas.getByRole("region", { name: "Filename" });
    await expect(card.getBoundingClientRect().width).toBeLessThan(card.parentElement!.clientWidth);
    const source = canvas.getByRole("button", { name: "Source" });
    input.setSelectionRange(input.value.length, input.value.length);
    for (let i = 0; i < 20; i++) await userEvent.click(source);

    await expect(field.clientWidth).toBe(fieldWidth);
    await expect(input.clientWidth).toBe(inputWidth);
    await expect(input.scrollWidth).toBeGreaterThan(input.clientWidth);
    await expect(input).toHaveFocus();
    await expect(getComputedStyle(field).outlineStyle).toBe("solid");
    await expect(getComputedStyle(input).outlineStyle).toBe("none");
  },
};
