import { useTranslation } from 'react-i18next'
import { useSplitTestContext } from '../context/split-test-context'
import BetaBadge from './beta-badge'

type TooltipProps = {
  id?: string
  className?: string
}

type SplitTestBadgeProps = {
  splitTestName: string
  displayOnVariants: string[]
  tooltip?: TooltipProps
}

export default function SplitTestBadge({
  splitTestName,
  displayOnVariants,
  tooltip = {},
}: SplitTestBadgeProps) {
  const { t } = useTranslation()
  const { splitTestVariants, splitTestInfo } = useSplitTestContext()

  const testInfo = splitTestInfo[splitTestName]
  if (!testInfo) {
    return null
  }

  const variant = splitTestVariants[splitTestName]
  if (!variant || !displayOnVariants.includes(variant)) {
    return null
  }

  return (
    <BetaBadge
      tooltip={{
        id: tooltip.id || `${splitTestName}-badge-tooltip`,
        className: `split-test-badge-tooltip ${tooltip.className}`,
        text: testInfo.badgeInfo?.tooltipText || (
          <>
            {t('we_are_testing_this_new_feature')}
            <br />
            {t('click_to_give_feedback')}
          </>
        ),
      }}
      phase={testInfo.phase}
      link={{
        href: testInfo.badgeInfo?.url?.length
          ? testInfo.badgeInfo?.url
          : undefined,
      }}
    />
  )
}
