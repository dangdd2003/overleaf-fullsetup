import { formatCreditBalance } from '@/shared/utils/format-credit-balance'
import CreditAmount from '@/features/subscription/components/shared/credit-amount'
import { forwardRef } from "react";
import { useTranslation } from "react-i18next";
import { CaretRight, Coins } from "@phosphor-icons/react";
import OLTooltip from "@/shared/components/ol/ol-tooltip";

import type { CreditBalanceSnapshot } from '@/features/subscription/util/credit-balance'
export type { CreditBalanceSnapshot } from '@/features/subscription/util/credit-balance'

type CreditBalanceMeterProps = {
  balance: CreditBalanceSnapshot | null;
  open: boolean;
  onToggle: () => void;
  variant?: "toolbar" | "menu-row";
};

export const CreditBalanceMeter = forwardRef<
  HTMLButtonElement,
  CreditBalanceMeterProps
>(function CreditBalanceMeter(
  { balance, open, onToggle, variant = "toolbar" },
  ref,
) {
  const { t, i18n } = useTranslation();
  if (!balance) return null;

  const { allowance, remaining } = balance;
  const unlimited = allowance === null || remaining === null;
  const isLow = !unlimited && remaining <= Math.max(10, allowance * 0.1);
  const label = unlimited
    ? `${t("ai_assist_credits_popover_title", "AI Credits")}: ${t("unlimited")}`
    : t("ai_assist_credit_balance_label", "__creditCount__ AI credits left", {
        creditCount: formatCreditBalance(remaining, i18n.language),
      });

  if (variant === "menu-row") {
    return (
      <button
        ref={ref}
        type="button"
        className={`ai-assist-model-menu-row ai-assist-model-credit-row${isLow ? " is-low" : ""}${open ? " is-open" : ""}`}
        onClick={onToggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
      >
        <span className="ai-assist-model-credit-leading">
          <Coins size={15} weight="regular" aria-hidden="true" />
          <span>{t("ai_assist_credits_popover_title", "AI Credits")}</span>
        </span>
        <span className="ai-assist-model-credit-trailing">
          <span className="ai-assist-credit-meter-text">
            <CreditAmount credits={remaining} />
          </span>
          <CaretRight
            size={13}
            weight="bold"
            className="ai-assist-model-menu-chevron"
            aria-hidden="true"
          />
        </span>
      </button>
    );
  }

  return (
    <OLTooltip
      id="ai-assist-credit-balance-tooltip"
      description={label}
      hidden={open}
      overlayProps={{ placement: "top" }}
    >
      <button
        ref={ref}
        type="button"
        className={`ai-assist-mode-selector-btn ai-assist-credit-meter${isLow ? " is-low" : ""}${open ? " is-open" : ""}`}
        onClick={onToggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
      >
        <Coins size={14} weight="regular" aria-hidden="true" />
        <span className="ai-assist-credit-meter-text">
          <CreditAmount credits={remaining} />
        </span>
      </button>
    </OLTooltip>
  );
});
