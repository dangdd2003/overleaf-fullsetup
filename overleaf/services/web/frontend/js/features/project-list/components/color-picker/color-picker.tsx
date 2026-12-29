import useSelectColor from '../../hooks/use-select-color'
import { SketchPicker } from 'react-color'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import MaterialIcon from '@/shared/components/material-icon'

const PRESET_COLORS: ReadonlyArray<{
  color: string
  getName: (t: TFunction) => string
}> = [
  { color: '#A7B1C2', getName: t => t('color_grey') },
  { color: '#F04343', getName: t => t('color_red') },
  { color: '#DD8A3E', getName: t => t('color_orange') },
  { color: '#E4CA3E', getName: t => t('color_yellow') },
  { color: '#33CF67', getName: t => t('color_green') },
  { color: '#43A7F0', getName: t => t('color_light_blue') },
  { color: '#434AF0', getName: t => t('color_dark_blue') },
  { color: '#B943F0', getName: t => t('color_purple') },
  { color: '#FF4BCD', getName: t => t('color_pink') },
]

type ColorPickerItemProps = {
  color: string
  name: string
}

function ColorPickerItem({ color, name }: ColorPickerItemProps) {
  const { selectColor, selectedColor, pickingCustomColor } = useSelectColor()
  const { t } = useTranslation()

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Enter' || event.key === ' ') {
      selectColor(color)
    }
  }

  return (
    /* eslint-disable-next-line jsx-a11y/click-events-have-key-events,
      jsx-a11y/no-static-element-interactions, jsx-a11y/interactive-supports-focus */
    <div
      aria-label={`${name}, ${t('set_color')}`}
      className="color-picker-item"
      onClick={() => selectColor(color)}
      role="button"
      style={{ backgroundColor: color }}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <span id={name} className="visually-hidden">
        {t('select_color', { name })}
      </span>
      {!pickingCustomColor && color === selectedColor && (
        <MaterialIcon type="check" className="color-picker-item-icon" />
      )}
    </div>
  )
}

function MoreButton() {
  const {
    selectedColor,
    selectColor,
    showCustomPicker,
    openCustomPicker,
    closeCustomPicker,
    setPickingCustomColor,
  } = useSelectColor()
  const [localColor, setLocalColor] = useState<string>()
  const { t } = useTranslation()

  useEffect(() => {
    setLocalColor(selectedColor)
  }, [selectedColor])

  const isCustomColorSelected =
    localColor && !PRESET_COLORS.some(colorObj => colorObj.color === localColor)

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Enter' || event.key === ' ') {
      if (showCustomPicker) {
        closeCustomPicker()
      } else {
        openCustomPicker()
      }
    }
  }

  return (
    <div className="color-picker-more-wrapper" data-content="My Content">
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events,
      jsx-a11y/no-static-element-interactions, jsx-a11y/interactive-supports-focus */}
      <div
        className="color-picker-item more-button"
        role="button"
        onClick={showCustomPicker ? closeCustomPicker : openCustomPicker}
        style={{
          backgroundColor: isCustomColorSelected
            ? localColor || selectedColor
            : 'white',
        }}
        tabIndex={0}
        onKeyDown={handleKeyDown}
      >
        <OLTooltip
          key="tooltip-color-picker-plus"
          id="tooltip-color-picker-plus"
          description={t('choose_a_custom_color')}
          overlayProps={{ placement: 'bottom', trigger: ['hover', 'focus'] }}
        >
          <div>
            {isCustomColorSelected ? (
              <MaterialIcon type="check" className="color-picker-item-icon" />
            ) : showCustomPicker ? (
              <MaterialIcon
                type="expand_more"
                className="color-picker-more-open"
              />
            ) : (
              <MaterialIcon type="add" className="color-picker-more" />
            )}
          </div>
        </OLTooltip>
      </div>
      {showCustomPicker && (
        <>
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events,
      jsx-a11y/no-static-element-interactions, jsx-a11y/interactive-supports-focus */}
          <div
            className="popover-backdrop"
            role="button"
            onClick={() => closeCustomPicker()}
          />
          <SketchPicker
            disableAlpha
            presetColors={[]}
            onChange={color => {
              setPickingCustomColor(true)
              setLocalColor(color.hex)
            }}
            onChangeComplete={color => {
              selectColor(color.hex)
              setPickingCustomColor(false)
            }}
            color={localColor}
            className="custom-picker"
          />
        </>
      )}
    </div>
  )
}

export function ColorPicker({
  disableCustomColor,
}: {
  disableCustomColor?: boolean
}) {
  const { t } = useTranslation()
  const { selectColor, selectedColor } = useSelectColor()

  useEffect(() => {
    if (!selectedColor) {
      selectColor(
        PRESET_COLORS[Math.floor(Math.random() * PRESET_COLORS.length)].color
      )
    }
  }, [selectColor, selectedColor])

  return (
    <>
      {PRESET_COLORS.map(({ color, getName }) => (
        <ColorPickerItem color={color} name={getName(t)} key={color} />
      ))}
      {!disableCustomColor && <MoreButton />}
    </>
  )
}
