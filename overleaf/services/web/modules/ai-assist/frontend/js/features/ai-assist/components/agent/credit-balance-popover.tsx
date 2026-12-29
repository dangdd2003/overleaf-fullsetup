import { formatCreditDeadline } from "@/features/subscription/util/credit-balance";
import { RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Placement } from "@floating-ui/react";
import { useTranslation } from "react-i18next";
import RequestCreditsButton from "@/features/subscription/components/shared/request-credits-button";
import CreditAmount from "@/features/subscription/components/shared/credit-amount";
import { MonthlyUsageLimit } from "@/features/subscription/components/shared/credit-usage";
import { formatCreditBalance } from "@/shared/utils/format-credit-balance";
import { useFloatingBox } from "../../floating/use-floating-box";
import type { CreditBalanceSnapshot } from "./credit-balance-meter";

type CreditBalancePopoverProps = {
  show: boolean;
  onHide: () => void;
  targetRef: RefObject<HTMLElement | null>;
  balance: CreditBalanceSnapshot;
  onRequestCredits: () => void;
  placement?: Placement;
  portal?: boolean;
};

export function CreditBalancePopover({
  show,
  onHide,
  targetRef,
  balance,
  onRequestCredits,
  placement = "top-end",
  portal = false,
}: CreditBalancePopoverProps) {
  const { t, i18n } = useTranslation();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState<Element | null>(null);
  const { refs, floatingStyles, update } = useFloatingBox({
    boundary: portal ? undefined : panel,
    open: show,
    placement,
    fallbackPlacements:
      placement === "left-end"
        ? ["right-end", "top-end", "left-start", "right-start"]
        : undefined,
    // As the Effort submenu's, next to the model menu
    gap: portal ? 4 : 6,
  });

  useLayoutEffect(() => {
    const meter = targetRef.current;
    if (!show || !meter) return;
    // In the model menu the box lines up with the menu, not with its row
    refs.setReference(meter.closest(".ai-assist-model-menu") ?? meter);
    setPanel(portal ? null : meter.closest(".ai-assist-panel"));
  }, [show, refs, targetRef, portal]);

  // autoUpdate observes the meter and popup; dragging the chat divider can
  // change the clipping boundary without resizing either of those elements.
  useEffect(() => {
    if (!show || !panel || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [show, panel, update]);

  useEffect(() => {
    if (!show) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onHide();
        targetRef.current?.focus();
      }
    };
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        boxRef.current &&
        !boxRef.current.contains(target) &&
        targetRef.current &&
        !targetRef.current.contains(target)
      ) {
        onHide();
      }
    };
    window.addEventListener("keydown", handleKey);
    window.addEventListener("mousedown", handleOutside);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("mousedown", handleOutside);
    };
  }, [show, onHide, targetRef]);

  const setBox = useCallback(
    (node: HTMLDivElement | null) => {
      boxRef.current = node;
      refs.setFloating(node);
    },
    [refs]
  );

  if (!show) return null;

  const content = (
    <div
      ref={setBox}
      style={floatingStyles}
      className={`ai-assist-credit-popover${portal ? " is-submenu-popover" : ""}`}
      data-ai-credit-popover="true"
      role="dialog"
      aria-label={t("ai_assist_credits_popover_title", "AI Credits")}
    >
      <div className="ai-assist-credit-popover-header">
        <strong>{t("ai_assist_credits_popover_title", "AI Credits")}</strong>
      </div>

      <div className="ai-assist-credit-popover-section">
        <MonthlyUsageLimit balance={balance} />
      </div>

      <div className="ai-assist-credit-popover-section">
        <div className="ai-assist-credit-popover-row">
          <span>{t("ai_assist_topup_wallet", "Top-up wallet")}</span>
          <span>{formatCreditBalance(balance.topUpRemaining, i18n.language)}</span>
        </div>
        {balance.topUpNextExpiry && (
          <div className="ai-assist-credit-popover-sub">
            {t("ai_assist_next_expiry", "Next expiry __date__", {
              date: formatCreditDeadline(balance.topUpNextExpiry),
            })}
          </div>
        )}
      </div>

      <div className="ai-assist-credit-popover-total">
        <span>{t("ai_assist_total_remaining", "Total available")}</span>
        <strong>
          <CreditAmount credits={balance.remaining} />
        </strong>
      </div>

      {/* Without a monthly limit there is nothing to request */}
      {balance.allowance !== null && (
        <div className="ai-assist-credit-popover-actions">
          <RequestCreditsButton
            onClick={() => {
              onHide();
              onRequestCredits();
            }}
          />
        </div>
      )}
    </div>
  );

  if (portal && typeof document !== "undefined") {
    return createPortal(content, document.body);
  }
  return content;
}
