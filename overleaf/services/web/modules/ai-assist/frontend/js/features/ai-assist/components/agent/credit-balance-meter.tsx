import { formatCreditBalance } from "@/shared/utils/format-credit-balance";
import { forwardRef } from "react";
import { useTranslation } from "react-i18next";
import { CaretRight, Coins } from "@phosphor-icons/react";

import type { CreditBalanceSnapshot } from "@/features/subscription/util/credit-balance";
export type { CreditBalanceSnapshot } from "@/features/subscription/util/credit-balance";

type CreditBalanceMeterProps = {
  balance: CreditBalanceSnapshot | null;
  open: boolean;
  onToggle: () => void;
};

export const CreditBalanceMeter = forwardRef<
  HTMLButtonElement,
  CreditBalanceMeterProps
>(function CreditBalanceMeter(
  { balance, open, onToggle },
  ref,
) {
  const { t, i18n } = useTranslation();
  if (!balance) return null;

  const formattedRemaining = formatCreditBalance(balance.remaining, i18n.language);
  const isLow = balance.remaining <= Math.max(10, balance.allowance * 0.1);
  const label = t("ai_assist_credit_balance_label", "__creditCount__ AI credits left", {
    creditCount: formattedRemaining,
  });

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
          {formattedRemaining}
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
});
