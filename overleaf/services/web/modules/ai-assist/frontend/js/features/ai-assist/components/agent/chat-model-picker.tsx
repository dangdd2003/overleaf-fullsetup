import React, {
  KeyboardEvent,
  RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  CaretDown,
  CaretRight,
  Check,
} from "@phosphor-icons/react";
import OLTooltip from "@/shared/components/ol/ol-tooltip";
import { placementSide, useFloatingBox } from "../../floating/use-floating-box";
import {
  COMPOSER_PREFERENCES_CHANGED_EVENT,
  isFastChatModelAvailable,
  loadComposerPreferences,
  readChatProviderSettings,
  readReasoningEffort,
  writeReasoningEffort,
} from "../../provider-store";
import {
  REASONING_EFFORTS,
  ReasoningEffort,
} from "../../providers/types";
import {
  CreditBalanceMeter,
  type CreditBalanceSnapshot,
} from "./credit-balance-meter";
import { CreditBalancePopover } from "./credit-balance-popover";
import { RequestCreditsModal } from "@/features/subscription/components/shared/request-credits-button";

export type ChatModelPickerProps = {
  selectedModel: "fast" | "advanced";
  advancedConfigured?: boolean;
  disabled?: boolean;
  onSelectModel: (model: "fast" | "advanced") => void;
  creditBalance: CreditBalanceSnapshot | null;
  creditPopoverOpen: boolean;
  onCreditPopoverOpenChange: (open: boolean) => void;
  creditMeterRef: RefObject<HTMLButtonElement>;
};

const SUBMENU_CLOSE_DELAY_MS = 120;

function modelSubmenuAnchor(trigger: HTMLElement) {
  return {
    get contextElement() {
      return trigger;
    },
    getBoundingClientRect: () => {
      const row = trigger.getBoundingClientRect();
      const menu = trigger.closest<HTMLElement>(".ai-assist-model-menu");
      const box = menu?.getBoundingClientRect();
      const x = box?.x ?? row.x;
      const width = box?.width ?? row.width;
      const y = row.y;
      const height = row.height;
      return {
        x,
        y,
        width,
        height,
        top: y,
        left: x,
        right: x + width,
        bottom: y + height,
      };
    },
  };
}

export function ChatModelPicker({
  selectedModel,
  advancedConfigured = true,
  disabled = false,
  onSelectModel,
  creditBalance,
  creditPopoverOpen,
  onCreditPopoverOpenChange,
  creditMeterRef,
}: ChatModelPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // Kept here, not in the menu: the menu unmounts on an outside click
  const [showRequest, setShowRequest] = useState(false);
  const [effortOpen, setEffortOpen] = useState(false);
  const [activeProvider, setActiveProvider] = useState(() =>
    readChatProviderSettings(selectedModel),
  );
  const [fastAvailable, setFastAvailable] = useState(() =>
    isFastChatModelAvailable(),
  );
  const activeType = activeProvider?.type;
  const [effort, setEffort] = useState<ReasoningEffort | undefined>(() =>
    activeType ? readReasoningEffort(activeType) : undefined,
  );

  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const effortTriggerRef = useRef<HTMLButtonElement | null>(null);
  const effortMenuRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusEffortOnOpenRef = useRef(false);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  const syncProviderAndPreferences = useCallback(() => {
    const nextProvider = readChatProviderSettings(selectedModel);
    setActiveProvider(nextProvider);
    setFastAvailable(isFastChatModelAvailable());
    const nextType = nextProvider?.type;
    setEffort(nextType ? readReasoningEffort(nextType) : undefined);
  }, [selectedModel]);

  useEffect(() => {
    setEffortOpen(false);
  }, [selectedModel]);

  useEffect(() => {
    syncProviderAndPreferences();
    window.addEventListener("aiAssist:providerChanged", syncProviderAndPreferences);
    window.addEventListener(
      "aiAssist:fastProviderChanged",
      syncProviderAndPreferences,
    );
    window.addEventListener(
      COMPOSER_PREFERENCES_CHANGED_EVENT,
      syncProviderAndPreferences,
    );
    return () => {
      window.removeEventListener(
        "aiAssist:providerChanged",
        syncProviderAndPreferences,
      );
      window.removeEventListener(
        "aiAssist:fastProviderChanged",
        syncProviderAndPreferences,
      );
      window.removeEventListener(
        COMPOSER_PREFERENCES_CHANGED_EVENT,
        syncProviderAndPreferences,
      );
    };
  }, [syncProviderAndPreferences]);

  useEffect(() => {
    if (activeType) void loadComposerPreferences();
  }, [activeType]);

  const {
    refs: mainRefs,
    floatingStyles: mainFloatingStyles,
    update: updateMainPosition,
  } = useFloatingBox({
    open,
    placement: "top-end",
    fallbackPlacements: ["top-start", "bottom-end", "bottom-start"],
    gap: 6,
  });

  const setToggle = useCallback(
    (node: HTMLButtonElement | null) => {
      toggleRef.current = node;
      mainRefs.setReference(node);
    },
    [mainRefs],
  );

  const setMenu = useCallback(
    (node: HTMLDivElement | null) => {
      menuRef.current = node;
      mainRefs.setFloating(node);
    },
    [mainRefs],
  );

  useLayoutEffect(() => {
    if (!open || !toggleRef.current) return;
    mainRefs.setReference(toggleRef.current);
  }, [open, mainRefs]);

  useEffect(() => {
    if (!open || !toggleRef.current || typeof ResizeObserver === "undefined") {
      return;
    }
    const panel = toggleRef.current.closest(".ai-assist-panel");
    if (!panel) return;
    const observer = new ResizeObserver(updateMainPosition);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [open, updateMainPosition]);

  const levels = activeType ? REASONING_EFFORTS[activeType] : undefined;
  const effortOptions = useMemo(
    () => (levels ? [undefined, ...levels] : []),
    [levels],
  );

  const showEffortSubmenu = Boolean(open && effortOpen && activeType && levels);

  const {
    refs: effortRefs,
    floatingStyles: effortFloatingStyles,
    placement: effortPlacement,
  } = useFloatingBox({
    open: showEffortSubmenu,
    placement: "left-end",
    fallbackPlacements: ["right-end", "left-start", "right-start"],
    gap: 4,
    shiftMainAxis: false,
  });

  const setEffortTrigger = useCallback(
    (node: HTMLButtonElement | null) => {
      effortTriggerRef.current = node;
      effortRefs.setReference(node);
      effortRefs.setPositionReference(node ? modelSubmenuAnchor(node) : null);
    },
    [effortRefs],
  );

  const setEffortMenu = useCallback(
    (node: HTMLDivElement | null) => {
      effortMenuRef.current = node;
      effortRefs.setFloating(node);
    },
    [effortRefs],
  );

  const closeAll = useCallback(
    (returnFocus = false) => {
      clearCloseTimer();
      setEffortOpen(false);
      onCreditPopoverOpenChange(false);
      setOpen(false);
      if (returnFocus) toggleRef.current?.focus();
    },
    [clearCloseTimer, onCreditPopoverOpenChange],
  );

  const closeEffortOnly = useCallback(
    (returnFocus = false) => {
      clearCloseTimer();
      setEffortOpen(false);
      if (returnFocus) effortTriggerRef.current?.focus();
    },
    [clearCloseTimer],
  );

  const openEffortSubmenu = useCallback(
    (focusFirst: boolean) => {
      clearCloseTimer();
      focusEffortOnOpenRef.current = focusFirst;
      onCreditPopoverOpenChange(false);
      setEffortOpen(true);
    },
    [clearCloseTimer, onCreditPopoverOpenChange],
  );

  const scheduleCloseEffort = useCallback(
    (delayMs = SUBMENU_CLOSE_DELAY_MS) => {
      clearCloseTimer();
      if (delayMs <= 0) {
        setEffortOpen(false);
        return;
      }
      closeTimerRef.current = setTimeout(() => {
        setEffortOpen(false);
      }, delayMs);
    },
    [clearCloseTimer],
  );

  useEffect(() => {
    if (!showEffortSubmenu || !focusEffortOnOpenRef.current) return;
    focusEffortOnOpenRef.current = false;
    const target =
      effortMenuRef.current?.querySelector<HTMLElement>(
        '[aria-checked="true"]',
      ) ??
      effortMenuRef.current?.querySelector<HTMLElement>(
        '[role="menuitemradio"]',
      );
    target?.focus();
  }, [showEffortSubmenu]);

  useEffect(() => {
    if (!open) return;

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (
        toggleRef.current?.contains(target) ||
        menuRef.current?.contains(target) ||
        effortMenuRef.current?.contains(target) ||
        target.closest?.('[data-ai-credit-popover="true"]')
      ) {
        return;
      }
      closeAll(false);
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      // Only the menu closes; the panel would also stop the run
      event.stopPropagation();
      if (effortOpen) {
        closeEffortOnly(true);
        return;
      }
      if (creditPopoverOpen) {
        onCreditPopoverOpenChange(false);
        creditMeterRef.current?.focus();
        return;
      }
      closeAll(true);
    };

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    open,
    effortOpen,
    creditPopoverOpen,
    onCreditPopoverOpenChange,
    creditMeterRef,
    closeAll,
    closeEffortOnly,
  ]);

  const effortLabels: Record<ReasoningEffort, string> = {
    none: t("ai_assist_effort_none", "None"),
    low: t("ai_assist_effort_low", "Low"),
    medium: t("ai_assist_effort_medium", "Medium"),
    high: t("ai_assist_effort_high", "High"),
    xhigh: t("ai_assist_effort_xhigh", "Extra"),
    max: t("ai_assist_effort_max", "Max"),
  };

  const effortDescriptions: Record<ReasoningEffort, string> = {
    none: t("ai_assist_effort_none_desc", "No extra reasoning"),
    low: t("ai_assist_effort_low_desc", "Quick, direct answers"),
    medium: t("ai_assist_effort_medium_desc", "Balanced speed and depth"),
    high: t("ai_assist_effort_high_desc", "Deep multi-step reasoning"),
    xhigh: t("ai_assist_effort_xhigh_desc", "Thorough complex analysis"),
    max: t("ai_assist_effort_max_desc", "Maximum reasoning depth"),
  };

  const autoLabel = t("ai_assist_effort_auto", "Auto");
  const autoDesc = t("ai_assist_effort_auto_desc", "Provider default");

  const activeModelLabel =
    selectedModel === "fast"
      ? t("ai_assist_model_fast", "Fast")
      : t("ai_assist_model_advanced", "Advanced");

  const triggerMeta = effort ? effortLabels[effort] : null;

  const chooseEffort = (next: ReasoningEffort | undefined) => {
    if (!activeType) return;
    writeReasoningEffort(activeType, next);
    setEffort(next);
    closeEffortOnly(true);
  };

  const handleModelPick = (model: "fast" | "advanced") => {
    onSelectModel(model);
    closeAll(true);
  };

  const onMainMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const focusables = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled):not(.disabled)',
      ) ?? [],
    );
    if (focusables.length === 0) return;
    event.preventDefault();
    const index = focusables.indexOf(document.activeElement as HTMLElement);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = (index + delta + focusables.length) % focusables.length;
    focusables[nextIndex].focus();
  };

  const onEffortTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (
      event.key === "ArrowRight" ||
      event.key === "Enter" ||
      event.key === " "
    ) {
      event.preventDefault();
      openEffortSubmenu(true);
    }
  };

  const onEffortSubmenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const rows = Array.from(
      effortMenuRef.current?.querySelectorAll<HTMLElement>(
        '[role="menuitemradio"]',
      ) ?? [],
    );
    if (rows.length === 0) return;
    const index = rows.indexOf(document.activeElement as HTMLElement);

    if (event.key === "ArrowDown") {
      event.preventDefault();
      rows[(index + 1) % rows.length].focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      rows[(index - 1 + rows.length) % rows.length].focus();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      closeEffortOnly(true);
    } else {
      const num = parseInt(event.key, 10);
      if (!isNaN(num) && num >= 1 && num <= effortOptions.length) {
        event.preventDefault();
        chooseEffort(effortOptions[num - 1]);
      }
    }
  };

  const advancedLabel = t("ai_assist_model_advanced", "Advanced");
  const fastLabel = t("ai_assist_model_fast", "Fast");
  const advancedDisabled = !advancedConfigured;
  const advancedDisabledReason = !advancedConfigured
    ? t("ai_assist_advanced_unavailable", "Advanced model is not available now.")
    : undefined;
  const fastDisabled = !fastAvailable && selectedModel !== "fast";

  const mainMenu = open ? (
    <div
      ref={setMenu}
      style={mainFloatingStyles}
      className="ai-assist-model-menu"
      role="menu"
      aria-label={t("ai_assist_model", "Model")}
      onKeyDown={onMainMenuKeyDown}
    >
      <div className="ai-assist-model-menu-header">
        {t("ai_assist_model", "Model")}
      </div>
      <OLTooltip
        id="ai-assist-model-advanced-disabled"
        description={advancedDisabledReason}
        hidden={!advancedDisabledReason}
      >
      <button
        type="button"
        role="menuitemradio"
        aria-checked={selectedModel === "advanced"}
        aria-label={advancedLabel}
        aria-describedby={advancedDisabledReason ? "ai-assist-model-desc-advanced ai-assist-model-disabled-reason" : "ai-assist-model-desc-advanced"}
        aria-disabled={advancedDisabled || undefined}
        className={`ai-assist-model-menu-row${selectedModel === "advanced" ? " is-selected" : ""}${advancedDisabled ? " disabled" : ""}`}
        onMouseEnter={() => scheduleCloseEffort(0)}
        onClick={() => {
          if (advancedDisabled) return;
          handleModelPick("advanced");
        }}
      >
        <span className="ai-assist-model-option-text">
          <span className="ai-assist-model-option-title">{advancedLabel}</span>
          <span
            id="ai-assist-model-desc-advanced"
            className="ai-assist-model-option-desc"
          >
            {t(
              "ai_assist_model_advanced_desc",
              "Most capable for complex work",
            )}
          </span>
          {advancedDisabledReason && <span id="ai-assist-model-disabled-reason" className="visually-hidden">{advancedDisabledReason}</span>}
        </span>
        <span className="ai-assist-model-option-trailing">
          {!advancedDisabled && selectedModel === "advanced" ? (
            <Check
              size={15}
              weight="bold"
              className="ai-assist-model-check"
              aria-hidden="true"
            />
          ) : null}
        </span>
      </button>
      </OLTooltip>

      <button
        type="button"
        role="menuitemradio"
        aria-checked={selectedModel === "fast"}
        aria-label={fastLabel}
        aria-describedby="ai-assist-model-desc-fast"
        disabled={fastDisabled}
        aria-disabled={fastDisabled || undefined}
        className={`ai-assist-model-menu-row${selectedModel === "fast" ? " is-selected" : ""}${fastDisabled ? " disabled" : ""}`}
        onMouseEnter={() => scheduleCloseEffort(0)}
        onClick={() => {
          if (fastDisabled) return;
          handleModelPick("fast");
        }}
      >
        <span className="ai-assist-model-option-text">
          <span className="ai-assist-model-option-title">{fastLabel}</span>
          <span
            id="ai-assist-model-desc-fast"
            className="ai-assist-model-option-desc"
          >
            {t("ai_assist_model_fast_desc", "Fastest for everyday answers")}
          </span>
        </span>
        <span className="ai-assist-model-option-trailing">
          {fastDisabled ? (
            <span className="ai-assist-model-badge">
              {t("ai_assist_model_badge_unavailable", "Unavailable")}
            </span>
          ) : selectedModel === "fast" ? (
            <Check
              size={15}
              weight="bold"
              className="ai-assist-model-check"
              aria-hidden="true"
            />
          ) : null}
        </span>
      </button>

      {activeType && levels && (
        <>
          <div className="ai-assist-model-menu-divider" role="separator" />
          <button
            ref={setEffortTrigger}
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={effortOpen}
            className={`ai-assist-model-menu-row ai-assist-model-effort-row${effortOpen ? " is-open" : ""}`}
            onMouseEnter={() => openEffortSubmenu(false)}
            onMouseLeave={() => scheduleCloseEffort()}
            onClick={() => {
              if (effortOpen) closeEffortOnly(false);
              else openEffortSubmenu(false);
            }}
            onKeyDown={onEffortTriggerKeyDown}
          >
            <span className="ai-assist-model-option-text">
              <span className="ai-assist-model-option-title">
                {t("ai_assist_effort", "Effort")}
              </span>
              <span className="ai-assist-model-option-desc">
                {t("ai_assist_effort_desc", "Adjust reasoning depth")}
              </span>
            </span>
            <span className="ai-assist-model-effort-trailing">
              <span className="ai-assist-model-effort-value">
                {triggerMeta ?? autoLabel}
              </span>
              <CaretRight
                size={13}
                weight="bold"
                className="ai-assist-model-menu-chevron"
                aria-hidden="true"
              />
            </span>
          </button>
        </>
      )}

      {creditBalance && (
        <>
          <div className="ai-assist-model-menu-divider" role="separator" />
          <div
            onMouseEnter={() => scheduleCloseEffort(0)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && creditPopoverOpen) {
                event.stopPropagation();
                onCreditPopoverOpenChange(false);
                creditMeterRef.current?.focus();
              }
            }}
          >
            <CreditBalanceMeter
              variant="menu-row"
              ref={creditMeterRef}
              balance={creditBalance}
              open={creditPopoverOpen}
              onToggle={() => {
                setEffortOpen(false);
                onCreditPopoverOpenChange(!creditPopoverOpen);
              }}
            />
          </div>
        </>
      )}
    </div>
  ) : null;

  const effortSubmenu = showEffortSubmenu ? (
    <div
      ref={setEffortMenu}
      style={effortFloatingStyles}
      className="ai-assist-model-effort-submenu"
      data-placement={placementSide(effortPlacement)}
      role="menu"
      aria-label={t("ai_assist_reasoning_effort", "Reasoning effort")}
      onMouseEnter={clearCloseTimer}
      onMouseLeave={() => scheduleCloseEffort()}
      onKeyDown={onEffortSubmenuKeyDown}
    >
      <div className="ai-assist-model-menu-header">
        {t("ai_assist_effort", "Effort")}
      </div>
      {effortOptions.map((level) => {
        const isSelected = level === effort;
        return (
          <button
            key={level ?? "auto"}
            type="button"
            role="menuitemradio"
            aria-checked={isSelected}
            className={`ai-assist-model-menu-row ai-assist-model-effort-option${isSelected ? " is-selected" : ""}`}
            onClick={() => chooseEffort(level)}
          >
            <span className="ai-assist-model-option-text">
              <span className="ai-assist-model-option-title">
                {level ? effortLabels[level] : autoLabel}
              </span>
              <span className="ai-assist-model-option-desc">
                {level ? effortDescriptions[level] : autoDesc}
              </span>
            </span>
            <span className="ai-assist-model-option-trailing">
              {isSelected && (
                <Check
                  size={14}
                  weight="bold"
                  className="ai-assist-model-check"
                  aria-hidden="true"
                />
              )}
            </span>
          </button>
        );
      })}
    </div>
  ) : null;

  return (
    <>
      <button
        id="ai-assist-model-toggle"
        ref={setToggle}
        type="button"
        className="ai-assist-model-trigger"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={
          triggerMeta
            ? `${activeModelLabel}, ${triggerMeta}`
            : activeModelLabel
        }
        onClick={() => {
          if (open) closeAll(false);
          else setOpen(true);
        }}
      >
        <span className="ai-assist-model-trigger-name">{activeModelLabel}</span>
        {triggerMeta && (
          <span className="ai-assist-model-trigger-meta">
            <span className="ai-assist-model-trigger-sep" aria-hidden="true">
              ·
            </span>
            <span>{triggerMeta}</span>
          </span>
        )}
        <CaretDown
          size={11}
          weight="bold"
          className="ai-assist-model-trigger-caret"
          aria-hidden="true"
        />
      </button>

      {mainMenu &&
        (typeof document !== "undefined"
          ? createPortal(mainMenu, document.body)
          : mainMenu)}
      {effortSubmenu &&
        (typeof document !== "undefined"
          ? createPortal(effortSubmenu, document.body)
          : effortSubmenu)}
      {creditBalance && (
        <CreditBalancePopover
          show={creditPopoverOpen}
          onHide={() => onCreditPopoverOpenChange(false)}
          targetRef={creditMeterRef}
          balance={creditBalance}
          placement="left-end"
          portal
          onRequestCredits={() => {
            closeAll(false);
            setShowRequest(true);
          }}
        />
      )}
      <RequestCreditsModal
        show={showRequest}
        onHide={() => setShowRequest(false)}
      />
    </>
  );
}
