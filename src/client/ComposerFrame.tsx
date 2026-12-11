import { Cog, Zap } from "lucide-react";
import { createPortal } from "react-dom";
import { modelEfforts, modelProvider, type ModelProvider } from "../modelCatalog";
import { useEffect, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from "react";
import type { ModelReasoningEffort } from "./appTypes";
import { COMPACT_FILE_DROP_QUERY } from "./globalFileDrop";

const GEAR_MODEL_PROVIDER_GROUPS: ReadonlyArray<{ provider: ModelProvider; label: string }> = [
  { provider: "codex", label: "Codex" },
  { provider: "claude", label: "Claude Code (CC)" },
  { provider: "agy", label: "Antigravity (AGY)" },
  { provider: "kiro", label: "Kiro" }
];

/** Opus/Sonnet exist on both Claude Code and AGY; tag CC ones so the closed select stays unambiguous. */
export function gearModelOptionLabel(model: string, baseLabel: string): string {
  return modelProvider(model) === "claude" ? `${baseLabel} (CC)` : baseLabel;
}

export type ComposerGearProfile = {
  model: string;
  effort: ModelReasoningEffort;
  fastMode?: boolean;
};

type ComposerFrameProps = {
  children: ReactNode;
};

type ComposerSurfaceProps = {
  children: ReactNode;
  onDropFiles?: (files: FileList) => void | Promise<void>;
};

type ComposerToolbarProps = {
  children: ReactNode;
  modelControls?: ReactNode;
};

type ComposerFastModeSwitchProps = {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  disabledReason?: string;
  className?: string;
};

export type ChatGptHarness = "codex" | "freehand";

type ComposerGearSelectorProps = {
  idPrefix: string;
  label: string;
  gears: ComposerGearProfile[];
  activeGearIndex: number;
  modelOptions: readonly string[];
  effortOptions: readonly ModelReasoningEffort[];
  ultraEffortOptions: readonly ModelReasoningEffort[];
  supportsUltraEffort: (model: string) => boolean;
  modelOptionLabel: (model: string) => string;
  onActivateGear: (index: number) => void;
  onModelChange: (index: number, model: string) => void;
  onEffortChange: (index: number, effort: ModelReasoningEffort) => void;
  fastMode?: Omit<ComposerFastModeSwitchProps, "className">;
  chatgptHarness?: {
    value: ChatGptHarness;
    onChange: (harness: ChatGptHarness) => void;
    freeHandDisabledReason?: string;
  };
  autoModelValue?: string;
  autoEffort?: ModelReasoningEffort;
  disabledReason?: string;
  inherited?: boolean;
  onEnableOverride?: () => void;
  className?: string;
};

const COMPACT_EFFORT_LABELS: Record<ModelReasoningEffort, string> = {
  minimal: "Min",
  low: "L",
  medium: "M",
  high: "H",
  xhigh: "XH",
  max: "Max",
  ultra: "U"
};

function effortOptionLabel(effort: ModelReasoningEffort) {
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

function compactModelLabel(model: string, label: string, isAuto: boolean) {
  if (isAuto) return "Auto";
  return label
    .replace(/^6\s+(Astra|Luna|Sol)$/i, "$1")
    .replace(/^5\.6\s+(Terra|Luna|Sol)$/i, "$1")
    .replace(/^5\.4\s+Mini$/i, "5.4m")
    .replace(/^Gemini\s+4\s+(Neon|Carbon|Argon|Hydrogen)$/i, "$1")
    .replace(/^Gemini\s+3\.8\s+Flash$/i, "3.8F")
    .replace(/^AGY\s+Orchestrator\s+\(([^)]+)\)$/i, "Orch·$1")
    .replace(/^(.+?)\s+\((CC|AGY|Kiro)\)$/, "$1·$2")
    .replace(/^GPT-/i, "");
}

export function ComposerFrame({ children }: ComposerFrameProps) {
  function preserveEditorFocus(event: MouseEvent<HTMLDivElement>) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest("button");
    if (!button && !target.closest(".composer-gear-radio, .composer-gear-summary")) return;
    if (button?.classList.contains("send-button")) return;
    const editor = event.currentTarget.querySelector(".composer-editor");
    if (editor?.contains(document.activeElement)) event.preventDefault();
  }

  return <div className="composer-layout" onMouseDownCapture={preserveEditorFocus}>{children}</div>;
}

export function ComposerSurface({ children, onDropFiles: onDesktopDropFiles }: ComposerSurfaceProps) {
  const [isDragActive, setIsDragActive] = useState(false);
  const [compact, setCompact] = useState(() => typeof window !== "undefined" && window.matchMedia(COMPACT_FILE_DROP_QUERY).matches);
  const onDropFiles = compact ? undefined : onDesktopDropFiles;

  useEffect(() => {
    const media = window.matchMedia(COMPACT_FILE_DROP_QUERY);
    const update = () => {
      setCompact(media.matches);
      setIsDragActive(false);
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  function isFileDrag(event: DragEvent<HTMLDivElement>) {
    return Array.from(event.dataTransfer.types).includes("Files");
  }

  function handleDragEnter(event: DragEvent<HTMLDivElement>) {
    if (!onDropFiles || !isFileDrag(event)) return;
    event.preventDefault();
    setIsDragActive(true);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (!onDropFiles || !isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setIsDragActive(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget as Node)) return;
    setIsDragActive(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (!onDropFiles || !isFileDrag(event)) return;
    event.preventDefault();
    setIsDragActive(false);
    if (event.dataTransfer.files.length > 0) {
      void onDropFiles(event.dataTransfer.files);
    }
  }

  return (
    <div
      className="composer-shell"
      data-drag-active={isDragActive ? "true" : undefined}
      data-file-drop-target={onDropFiles ? "true" : undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragActive && <div className="composer-drop-overlay">Drop files to attach</div>}
      {children}
    </div>
  );
}

export function ComposerToolbar({ children, modelControls }: ComposerToolbarProps) {
  return <div className="composer-toolbar-row">
    {modelControls}
    <div className="composer-bar">{children}</div>
  </div>;
}

export function useComposerFastModePreference(scope: string) {
  const storageKey = `threadex.composerFastMode:${scope}`;
  const [preferences, setPreferences] = useState<Record<string, boolean>>({});
  let enabled = preferences[storageKey];
  if (enabled === undefined) {
    enabled = false;
    try { enabled = sessionStorage.getItem(storageKey) === "true"; } catch { /* Default to standard speed. */ }
  }
  function setEnabled(nextEnabled: boolean) {
    setPreferences(current => ({ ...current, [storageKey]: nextEnabled }));
    try { sessionStorage.setItem(storageKey, String(nextEnabled)); } catch { /* Keep the in-memory setting. */ }
  }
  return { enabled, setEnabled };
}

export function ComposerFastModeSwitch({ enabled, onChange, disabledReason, className }: ComposerFastModeSwitchProps) {
  return (
    <button type="button" className={className ?? "composer-gear-fast-switch"} role="switch"
      aria-label="Fast Mode" aria-checked={enabled} disabled={Boolean(disabledReason)}
      title={disabledReason ?? (enabled ? "Fast Mode on · higher usage cost" : "Fast Mode off")}
      onClick={() => onChange(!enabled)}>
      <Zap aria-hidden="true" />
    </button>
  );
}

export function ComposerGearSelector({
  idPrefix,
  label,
  gears,
  activeGearIndex,
  modelOptions,
  effortOptions,
  ultraEffortOptions,
  supportsUltraEffort,
  modelOptionLabel,
  onActivateGear,
  onModelChange,
  onEffortChange,
  fastMode,
  chatgptHarness,
  autoModelValue,
  autoEffort,
  disabledReason,
  inherited = false,
  onEnableOverride,
  className = ""
}: ComposerGearSelectorProps) {
  const disabled = Boolean(disabledReason);
  const classes = className ? `composer-gears ${className}` : "composer-gears";
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const rootRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPosition, setMenuPosition] = useState({ left: 12, top: 12, width: 420, maxHeight: 360 });
  const menuId = `${idPrefix}-menu`;
  const configureId = `${idPrefix}-configure`;
  const freeHandActive = chatgptHarness?.value === "freehand";
  const opensMenu = !inherited || freeHandActive;
  const activeGear = gears[activeGearIndex] ?? gears[0];

  useEffect(() => {
    if (!isMenuOpen) return;

    function closeOnOutsidePointer(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) setIsMenuOpen(false);
    }

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setIsMenuOpen(false);
    }

    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isMenuOpen]);

  useEffect(() => {
    if (!isMenuOpen) return;
    function positionMenu() {
      const anchor = rootRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const viewport = window.visualViewport;
      const leftEdge = (viewport?.offsetLeft ?? 0) + 12;
      const topEdge = (viewport?.offsetTop ?? 0) + 12;
      const width = Math.min(446, (viewport?.width ?? window.innerWidth) - 24);
      const bottomEdge = topEdge + (viewport?.height ?? window.innerHeight) - 24;
      const above = Math.max(0, anchor.top - topEdge - 6);
      const below = Math.max(0, bottomEdge - anchor.bottom - 6);
      const openAbove = above >= below;
      const maxHeight = Math.max(1, openAbove ? above : below);
      const height = Math.min(menuRef.current?.scrollHeight ?? 360, maxHeight);
      setMenuPosition({ width, maxHeight,
        left: Math.max(leftEdge, Math.min(anchor.left, leftEdge + (viewport?.width ?? window.innerWidth) - 24 - width)),
        top: openAbove ? Math.max(topEdge, anchor.top - height - 6) : anchor.bottom + 6 });
    }
    positionMenu();
    const observer = new ResizeObserver(positionMenu);
    if (menuRef.current) observer.observe(menuRef.current);
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);
    window.visualViewport?.addEventListener("resize", positionMenu);
    window.visualViewport?.addEventListener("scroll", positionMenu);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", positionMenu);
      window.removeEventListener("scroll", positionMenu, true);
      window.visualViewport?.removeEventListener("resize", positionMenu);
      window.visualViewport?.removeEventListener("scroll", positionMenu);
    };
  }, [isMenuOpen]);

  const inheritedGearTitle = inherited
    ? `${gearModelOptionLabel(activeGear.model, modelOptionLabel(activeGear.model))} · ${effortOptionLabel(activeGear.effort)} · Inherited from the last turn`
    : undefined;

  return (
    <aside ref={rootRef} className={classes} aria-label={label} data-state={inherited ? "inherited" : undefined}>
      <div className="composer-gear-controls">
        <div className="composer-gear-settings-stack" data-fast-switch={fastMode ? "true" : undefined}>
          <button
            id={configureId}
            className="composer-gear-settings"
            type="button"
            aria-controls={opensMenu ? menuId : undefined}
            aria-expanded={opensMenu ? isMenuOpen : undefined}
            aria-label={opensMenu ? "Configure model gears" : "Override session model settings"}
            aria-describedby={inherited ? `${idPrefix}-summary` : undefined}
            title={freeHandActive ? "Configure model gears · FreeHand" : opensMenu ? "Configure model gears" : disabledReason ?? inheritedGearTitle}
            data-freehand={freeHandActive || undefined}
            disabled={!opensMenu && disabled}
            onClick={opensMenu ? () => setIsMenuOpen((open) => !open) : onEnableOverride}
          >
            <Cog aria-hidden="true" />
          </button>
          {fastMode && <ComposerFastModeSwitch {...fastMode} disabledReason={disabledReason ?? fastMode.disabledReason} />}
        </div>
        {!inherited && activeGear && <label className="composer-gear-summary composer-gear-active-summary" htmlFor={configureId}>
          <span>{gearModelOptionLabel(activeGear.model, modelOptionLabel(activeGear.model))}</span>
          <span>{effortOptionLabel(activeGear.model === autoModelValue && autoEffort ? autoEffort : activeGear.effort)}{freeHandActive && " · FreeHand"}</span>
        </label>}
        {inherited ? <label className="composer-gear-summary composer-gear-inherited-summary" htmlFor={configureId} id={`${idPrefix}-summary`}
          title={disabledReason ?? inheritedGearTitle}>
          <span className="composer-gear-inherited-model">{gearModelOptionLabel(activeGear.model, modelOptionLabel(activeGear.model))}</span>
          <span className="composer-gear-inherited-details">
            <span className="composer-gear-inherited-options">{effortOptionLabel(activeGear.effort)}</span>
            <span>· {freeHandActive ? "FreeHand" : "Inherited"}</span>
          </span>
        </label> : <div className="composer-gear-radios" role="radiogroup" aria-label={label}>
          {gears.map((gear, index) => {
            const isActive = activeGearIndex === index;
            const isAuto = autoModelValue !== undefined && gear.model === autoModelValue;
            const selectedEffort = isAuto && autoEffort ? autoEffort : gear.effort;
            const gearDescription = isAuto ? "Auto: Jev selects each turn when configured in Settings; otherwise uses automatic upgrades" : `Gear ${index + 1}: ${gearModelOptionLabel(gear.model, modelOptionLabel(gear.model))} ·${effortOptionLabel(selectedEffort)}`;
            const gearLabel = isAuto ? "Auto" : `${compactModelLabel(gear.model, gearModelOptionLabel(gear.model, modelOptionLabel(gear.model)), isAuto)}·${COMPACT_EFFORT_LABELS[selectedEffort]}`;

            return (
              <label className="composer-gear-radio" data-active={isActive ? "true" : undefined} title={disabledReason ?? gearDescription} key={index} onClick={(event) => {
                if (disabled) return;
                if (event.target instanceof HTMLInputElement) return;
                const editor = event.currentTarget.closest(".composer-layout")?.querySelector(".composer-editor");
                if (!editor?.contains(document.activeElement)) return;
                event.preventDefault();
                onActivateGear(index);
              }}>
                <input
                  id={`${idPrefix}-${index + 1}`}
                  type="radio"
                  name={`${idPrefix}-active`}
                  value={index}
                  checked={isActive}
                  disabled={disabled}
                  title={disabledReason}
                  aria-label={gearDescription}
                  onChange={() => onActivateGear(index)}
                />
                <span>{gearLabel}</span>
              </label>
            );
          })}
        </div>}
      </div>
      {opensMenu && isMenuOpen && createPortal(
        <div ref={menuRef} id={menuId} className="composer-gear-menu" role="group" aria-label="Model gear configuration"
          style={{ position: "fixed", zIndex: 1000, bottom: "auto", ...menuPosition, boxSizing: "border-box", overflowY: "auto", overscrollBehavior: "contain" }}>
          {chatgptHarness && <div className="composer-gear-harness">
            <label htmlFor={`${idPrefix}-harness`}>ChatGPT harness</label>
            <select id={`${idPrefix}-harness`} value={chatgptHarness.value}
              disabled={disabled} aria-describedby={chatgptHarness.freeHandDisabledReason ? `${idPrefix}-harness-reason` : undefined}
              onChange={(event) => chatgptHarness.onChange(event.target.value === "freehand" ? "freehand" : "codex")}>
              <option value="codex">Codex (default)</option>
              <option value="freehand" disabled={Boolean(chatgptHarness.freeHandDisabledReason)}>FreeHand (native bash)</option>
            </select>
            {chatgptHarness.freeHandDisabledReason && <small id={`${idPrefix}-harness-reason`}>{chatgptHarness.freeHandDisabledReason}</small>}
          </div>}
          <div className="composer-gear-menu-title">
            <span className="composer-gear-menu-icon"><Cog aria-hidden="true" /></span>
            <span><strong>Model gears</strong><small>{inherited ? "Inherited from the last turn" : "Choose a model and effort for each gear"}</small></span>
          </div>
          {inherited ? <div className="composer-gear-config composer-gear-override">
            <button type="button" disabled={disabled} title={disabledReason} onClick={onEnableOverride}>Override model gears</button>
          </div> : <div className="composer-gear-config-list">
            {gears.map((gear, index) => {
              const isActive = activeGearIndex === index;
              const isAuto = autoModelValue !== undefined && gear.model === autoModelValue;
              const selectedEffort = isAuto && autoEffort ? autoEffort : gear.effort;

              return (
                <div className="composer-gear-config" data-active={isActive ? "true" : undefined} key={index}>
                  <button type="button" disabled={disabled} title={disabledReason} onClick={() => onActivateGear(index)} aria-label={`Activate gear ${index + 1}`}>
                    Gear {index + 1}
                  </button>
                  <select
                    value={gear.model}
                    disabled={disabled}
                    title={disabledReason}
                    onChange={(event) => onModelChange(index, event.target.value)}
                    aria-label={`Gear ${index + 1} model`}
                  >
                    {autoModelValue !== undefined && <option value={autoModelValue}>Auto</option>}
                    {GEAR_MODEL_PROVIDER_GROUPS.map(({ provider, label }) => {
                      const providerModels = modelOptions.filter((model) => modelProvider(model) === provider);
                      return providerModels.length ? (
                        <optgroup label={label} key={provider}>
                          {providerModels.map((model) => <option value={model} key={model}>{gearModelOptionLabel(model, modelOptionLabel(model))}</option>)}
                        </optgroup>
                      ) : null;
                    })}
                  </select>
                  <select
                    value={selectedEffort}
                    disabled={disabled || isAuto}
                    title={disabledReason ?? (isAuto ? "Auto selects the reasoning effort for each turn." : undefined)}
                    onChange={(event) => onEffortChange(index, event.target.value as ModelReasoningEffort)}
                    aria-label={`Gear ${index + 1} effort`}
                  >
                    {(isAuto ? ultraEffortOptions : modelEfforts(gear.model)).map((effort) => (
                      <option value={effort} key={effort}>
                        {effortOptionLabel(effort)}{isAuto && effort === autoEffort ? " (current)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>}
        </div>, document.body
      )}
    </aside>
  );
}
