import { useTranslation } from 'react-i18next'
import BetaBadge from './beta-badge'
import { FC, ReactNode, useMemo } from 'react'

export const FeedbackBadge: FC<{
  url: string
  id: string
  text?: ReactNode
}> = ({ url, id, text }) => {
  const tooltip = useMemo(() => {
    return {
      id: `${id}-tooltip`,
      text: text || <DefaultContent />,
    }
  }, [id, text])

  return <BetaBadge tooltip={tooltip} phase="release" link={{ href: url }} />
}

const DefaultContent = () => {
  const { t } = useTranslation()

  return (
    <>
      {t('we_are_testing_this_new_feature')}
      <br />
      {t('click_to_give_feedback')}
    </>
  )
}
