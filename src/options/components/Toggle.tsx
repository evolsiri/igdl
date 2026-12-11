import type { ComponentChildren } from "preact";
import { useId } from "preact/hooks";
import { ResetButton } from "./ResetButton";

export interface ToggleProps {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  description?: string;
  id?: string;
  /** When defined, a per-row reset button is rendered that restores this value. */
  resetValue?: boolean;
  testId?: string;
  /**
   * Optional element rendered inline after the label text — used for badges
   * such as the Experimental indicator. Rendered outside the `<label>` element
   * so clicking the badge does not toggle the switch.
   */
  badge?: ComponentChildren;
}

export function Toggle({
  label,
  checked,
  disabled = false,
  onChange,
  description,
  id,
  resetValue,
  testId,
  badge,
}: ToggleProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const descriptionId = description ? `${inputId}-description` : undefined;
  return (
    <div class="flex items-start gap-3 py-3 border-t border-border first:border-t-0">
      <div class="flex items-start gap-3 flex-1 min-w-0">
        <label
          for={inputId}
          class="relative inline-block w-10 h-6 shrink-0 mt-0.5 cursor-pointer"
        >
          <input
            id={inputId}
            type="checkbox"
            disabled={disabled}
            checked={checked}
            onChange={(e) => onChange((e.currentTarget as HTMLInputElement).checked)}
            aria-describedby={descriptionId}
            data-testid={testId}
            class="peer sr-only"
          />
          <span class="absolute inset-0 bg-border transition-colors duration-200 peer-checked:bg-accent peer-disabled:opacity-50 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent" />
          <span class="absolute top-0.5 left-0.5 w-5 h-5 bg-bg shadow-sm transition-transform duration-200 ease-out peer-checked:translate-x-4" />
        </label>
        <div class="flex-1 min-w-0">
          <div class="flex items-center">
            <label
              for={inputId}
              class="text-sm font-medium text-fg cursor-pointer"
            >
              {label}
            </label>
            {badge}
          </div>
          {description && (
            <p id={descriptionId} class="text-xs text-muted mt-0.5">
              {description}
            </p>
          )}
        </div>
      </div>
      {resetValue !== undefined && (
        <ResetButton
          disabled={disabled}
          onClick={() => onChange(resetValue)}
          title={`Reset to default: ${resetValue ? "on" : "off"}`}
        />
      )}
    </div>
  );
}
