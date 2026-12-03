/**
 * The display modes (`action:mode`) as rows of the top bar's More menu: each allowed mode, the
 * chosen one checked. A frame without tabs draws the same in both modes and shows no rows.
 */
import { MenuIcon as Menu, PanelTopIcon as PanelTop, type IconComponent } from '@kition/tessera/icons/react'
import { MenuItem } from '@kition/tessera/ui'
import { useKitEditor } from '../editor'
import { useUi } from '../uiContext'
import type { DisplayMode } from './modes'
import type { DisplayModeState } from './useFrameLayout'

const MODE_ICONS: Record<DisplayMode, IconComponent> = { menus: Menu, classic: PanelTop }

/**
 * The display modes as rows of the top bar's More menu (`action:mode`): each allowed mode, the
 * chosen one checked; while the frame steps down to fit, the row of the mode shown says so.
 */
export function ModeMenuItems({ display, shown }: { display: DisplayModeState; shown: DisplayMode }) {
  const { t, testId } = useKitEditor()
  const ui = useUi()
  const state = ui.state('action:mode')
  if (state.hidden || display.allowed.length < 2) return null
  return (
    <>
      <div className="kui-menu-heading" role="presentation" data-testid={`${testId}-mode`} data-stepped={shown !== display.chosen || undefined}>
        {t('modeMenu')}
      </div>
      {display.allowed.map((mode) => (
        <MenuItem key={mode} icon={MODE_ICONS[mode]} label={t(`mode_${mode}`)} checked={mode === display.chosen} disabled={state.disabled} onSelect={() => display.choose(mode)} testId={`${testId}-mode-${mode}`} uiId="action:mode" />
      ))}
    </>
  )
}
