import { useRef, useState, useEffect } from "preact/hooks";
import { buildFilename } from "../../../services/download/naming";
import { SETTINGS_DEFAULTS } from "../../../services/settings/schema";
import type { Settings } from "../../../types/settings";
import { Card } from "../Card";

const groups = {
  Identity: [
    ["source", "Source", "Original Instagram filename"],
    ["username", "Username", "Profile that owns the media"],
    ["full_name", "Full name", "Profile display name"],
    ["shortcode", "Shortcode", "Short ID from the post URL"],
  ],
  Content: [
    ["id", "ID", "Instagram media identifier"],
    ["type", "Type", "Post, reel, story, or other media type"],
    ["index", "Index", "Position in the carousel"],
  ],
  Downloaded: [["date", "Date", "Download date"], ["time", "Time", "Download time"]],
  Uploaded: [["upload_date", "Date uploaded", "Publication date"], ["upload_time", "Time uploaded", "Publication time"]],
};
const tokens = Object.entries(groups).flatMap(([group, buttons]) =>
  buttons.map(([key, label]) => ({ key, label, group })));
const known = new Set([...tokens.map(token => token.key), "datetime", "original", "ext"]);
const separators = [["_", "Underscore"], ["-", "Dash"], [".", "Dot"], [" ", "Space"]] as const;
const sample = {
  url: "https://cdn.example/592384710_17921038472019384_8273649102847562910_n.jpg", type: "post" as const,
  id: "3210987654", username: "username", shortcode: "CxR4kLmN", fullName: "Full Name", index: 1,
  uploadedAt: new Date(2026, 3, 12, 9, 15).getTime(), extension: "jpg", isVideo: false,
};

interface Props {
  settings: Settings;
  onPatch: (partial: Partial<Settings>) => unknown;
}

export function FilenameCard({ settings, onPatch }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState({ filenameTemplate: settings.filenameTemplate, filenameSeparator: settings.filenameSeparator });
  const latest = useRef(draft);
  const saving = useRef(false);
  const [saveError, setSaveError] = useState(false);
  const { filenameTemplate: pattern, filenameSeparator: separator } = draft;
  const [anchor, setAnchor] = useState(-1);
  const [active, setActive] = useState(0);
  const [partial, setPartial] = useState("");
  const suggestions = anchor < 0 ? [] : tokens.filter(({ key, label }) =>
    key.startsWith(partial) || label.toLowerCase().startsWith(partial));
  const parts = pattern.split(/(\{[^{}]*\})/);
  const invalid = parts.some(part => part.startsWith("{") && part.endsWith("}") && !known.has(part.slice(1, -1)));
  const preview = buildFilename(sample, { ...settings, filenameTemplate: pattern });

  useEffect(() => {
    if (!saving.current) {
      latest.current = { filenameTemplate: settings.filenameTemplate, filenameSeparator: settings.filenameSeparator };
      setDraft(latest.current);
    }
  }, [settings.filenameTemplate, settings.filenameSeparator]);

  async function save(value: string, sep = separator) {
    latest.current = { filenameTemplate: value, filenameSeparator: sep };
    setDraft(latest.current);
    if (saving.current) return;
    saving.current = true;
    setSaveError(false);
    try {
      let snapshot;
      do {
        snapshot = latest.current;
        await onPatch(snapshot);
      } while (snapshot !== latest.current);
    } catch {
      setSaveError(true);
    } finally {
      saving.current = false;
    }
  }

  function replace(start: number, end: number, text: string) {
    const field = input.current!;
    const value = field.value.slice(0, start) + text + field.value.slice(end);
    field.value = value;
    field.focus();
    field.setSelectionRange(start + text.length, start + text.length);
    setAnchor(-1);
    save(value);
  }

  function insert(text: string, token = false, complete = false) {
    const field = input.current!;
    const start = complete ? anchor : field.selectionStart ?? field.value.length;
    let end = field.selectionEnd ?? start;
    if (complete) end += field.value.slice(end).match(/^[a-z_]*\}?/i)?.[0].length ?? 0;
    const before = field.value.slice(0, start);
    const after = field.value.slice(end);
    const prefix = token && !complete && before && !before.endsWith(separator) && !before.endsWith("{") ? separator : "";
    const suffix = token && after && !after.startsWith(separator) && !after.startsWith("}") ? separator : "";
    replace(start, end, prefix + text + suffix);
  }

  function remove(token: string) {
    let start = pattern.lastIndexOf(token);
    if (start < 0) return;
    let end = start + token.length;
    const left = /[-_. ]/.test(pattern.charAt(start - 1));
    const right = /[-_. ]/.test(pattern.charAt(end));
    if (right && (left || start === 0)) end++;
    else if (left && end === pattern.length) start--;
    replace(start, end, "");
  }

  function suggest() {
    const field = input.current!;
    const caret = field.selectionStart ?? 0;
    const match = field.value.slice(0, caret).match(/\{([a-z_]*)$/i);
    setAnchor(match ? caret - match[0].length : -1);
    setPartial(match?.[1].toLowerCase() ?? "");
    setActive(0);
  }

  return <Card id="filename" title="Filename" subtitle="Customize how downloaded files are named." collapsible>
    <label for="filename-pattern" class="block mb-1 text-sm font-semibold">Naming pattern</label>
    <div class="relative">
      <div class="filename-field flex items-center border border-border bg-bg">
        <span aria-hidden="true" class="px-3 text-muted">✎</span>
        <div class="relative min-w-0 grow">
          <div ref={overlay} aria-hidden="true" class="filename-overlay">
            {parts.map((part, i) => <span key={i} class={part.startsWith("{") && part.endsWith("}")
              ? known.has(part.slice(1, -1)) ? "filename-known" : "text-destructive underline" : ""}>{part}</span>)}
          </div>
          <input id="filename-pattern" ref={input} class="filename-input" value={pattern}
            placeholder="Type a pattern or use tokens below…" spellcheck={false} autoComplete="off"
            role="combobox" aria-autocomplete="list" aria-expanded={suggestions.length > 0}
            aria-controls="filename-suggestions" aria-activedescendant={suggestions.length ? `filename-option-${active}` : undefined}
            aria-describedby="filename-help" aria-invalid={invalid}
            onScroll={e => { if (overlay.current) overlay.current.scrollLeft = e.currentTarget.scrollLeft; }}
            onInput={e => { save(e.currentTarget.value); suggest(); }}
            onClick={suggest} onKeyUp={e => {
              if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) suggest();
            }} onBlur={() => setAnchor(-1)}
            onKeyDown={e => {
              if (!suggestions.length) return;
              if (e.key === "Escape") setAnchor(-1);
              else if (e.key === "ArrowDown") setActive(Math.min(active + 1, suggestions.length - 1));
              else if (e.key === "ArrowUp") setActive(Math.max(0, active - 1));
              else if (e.key === "Enter" || e.key === "Tab") insert(`{${suggestions[active].key}}`, true, true);
              else return;
              e.preventDefault();
            }} />
        </div>
        {pattern && <button type="button" aria-label="Clear pattern" class="px-3 text-muted"
          onClick={() => replace(0, pattern.length, "")}>×</button>}
      </div>
      <div id="filename-suggestions" role="listbox" aria-label="Filename tokens" hidden={!suggestions.length}
        class="absolute z-10 w-full max-w-sm border border-border bg-bg shadow-lg">
        {suggestions.map(({ key, label, group }, i) => <button type="button" key={key} id={`filename-option-${i}`}
          data-group={group} role="option" aria-selected={active === i} tabIndex={-1} class={`filename-option flex items-center gap-2 w-full px-3 py-1 text-sm ${active === i ? "bg-surface-hover" : ""}`}
          onMouseDown={e => e.preventDefault()} onMouseEnter={() => setActive(i)}
          onClick={() => insert(`{${key}}`, true, true)}>{label}<code class="ml-auto text-muted">{`{${key}}`}</code></button>)}
      </div>
    </div>
    <p class="text-xs text-muted mt-2 mb-4" id="filename-help">Type freely, enter <code>{"{"}</code> to browse tokens, or select one below.</p>
    {Object.entries(groups).map(([group, buttons]) => <div key={group} class="filename-row" data-group={group} role="group" aria-label={group}>
      <span class="filename-label">{group}</span>
      <div class="flex flex-wrap gap-2">{buttons.map(([key, label, tip]) => {
        const token = `{${key}}`;
        return <button type="button" key={key} class="filename-token" title={tip} aria-pressed={pattern.includes(token)}
          onClick={() => insert(token, true)} onContextMenu={e => { e.preventDefault(); remove(token); }}>{label}</button>;
      })}</div>
    </div>)}
    <p class="text-xs text-muted my-2">Click a token to insert it. Right-click to remove its last occurrence.</p>
    <div class="filename-row border-t border-border pt-3" role="group" aria-label="Separator">
      <span class="filename-label">Separator</span>
      <div class="flex flex-wrap gap-2">{separators.map(([sep, label]) =>
        <button key={sep} type="button" class="filename-separator" aria-pressed={separator === sep}
          onClick={() => insert(sep)} onContextMenu={e => {
            e.preventDefault();
            void save(pattern, separator === sep ? "" : sep);
          }}>{label}</button>)}</div>
    </div>
    <p class="text-xs text-muted my-2">Click to insert at the cursor. Right-click to lock or unlock the automatic separator.</p>
    <div class="mt-4 border border-border bg-bg px-3 py-2">
      <span class="filename-label">Preview</span>
      <output class="block [contain:inline-size] font-mono text-sm break-all" aria-live="polite">{preview}</output>
      {invalid && <p class="text-xs text-muted">Unknown tokens are omitted from the filename.</p>}
      {!pattern.trim() && <p class="text-xs text-muted">An empty pattern uses the original filename.</p>}
    </div>
    {saveError && <p role="alert" class="text-sm text-destructive">Could not save the filename settings. <button type="button"
      class="underline" onClick={() => void save(pattern)}>Retry</button></p>}
    <div class="flex gap-4 mt-3 text-sm">
      <button type="button" class="underline" onClick={() => replace(0, pattern.length, "")}>Clear</button>
      {pattern !== SETTINGS_DEFAULTS.filenameTemplate && <button type="button" class="underline"
        onClick={() => replace(0, pattern.length, SETTINGS_DEFAULTS.filenameTemplate)}>Reset to default</button>}
    </div>
  </Card>;
}
