/**
 * A menu tab's commands as ribbon groups, for a tab without a ribbon of its own: the menu's own
 * rows (and the kit's `before` actions) in a group named after the tab, then one group per
 * submenu (deeper submenus' rows join it), each a grid of small buttons with the commands' icons
 * (a `before` action without an icon of its own gets one by its name, here only: menu rows need none).
 * A group's icon, the button it collapses to, is its first row's. Undo and Redo, which the top bar
 * draws, are left out (unless the host hides them there); the tab's menu keeps them.
 */
import { needsParams } from '../CommandDialog'
import { useHistoryState, useKitEditor } from '../editor'
import { commandIcon } from '../toolIcons'
import { RibbonButton, RibbonGroup } from '@kition/tessera/ui'
import { useUi } from '../uiContext'
import { KIT_COMMAND_PREFIX, catalogRowId, type MenuRow } from '../uiCatalog'
import type { CatalogNode } from '../catalogMenus'
import type { FrameTab, MenuTree } from './menus'

const rowsOf = (nodes: readonly CatalogNode[]): MenuRow[] => nodes.flatMap((node) => (node.kind === 'row' ? [node.row] : node.kind === 'submenu' ? rowsOf(node.children) : []))

/** A row's button. */
function MenuRowButton({ row, tree }: { row: MenuRow; tree: MenuTree }) {
  const editor = useKitEditor()
  const ui = useUi()
  const { byId, phrase, testId } = editor
  const label = phrase(row.label)
  if (row.command.startsWith(KIT_COMMAND_PREFIX)) {
    const id = catalogRowId(row.command)
    const state = ui.state(id, row.path)
    const icon = commandIcon({ id: row.command.slice(KIT_COMMAND_PREFIX.length), title: row.label })
    return (
      <RibbonButton
        icon={icon}
        label={label}
        pressed={tree.checked?.(row.command)}
        disabled={state.disabled}
        onClick={() => !state.denied && tree.onKitCommand?.(row.command)}
        data-testid={`${testId}-${id.replace(':', '-')}`}
        data-kit-ui-id={id}
      />
    )
  }
  const known = byId.get(row.command)
  const drawnUnder = ui.state(`command:${row.command}`, row.path)
  const icon = commandIcon(known ?? { id: row.command, title: row.label })
  return (
    <RibbonButton
      icon={icon}
      label={label}
      pressed={tree.checked?.(row.command)}
      disabled={!editor.enabled(row.command) || drawnUnder.disabled}
      onClick={() => {
        if (tree.onCommand && !(known && needsParams(known))) tree.onCommand(row.command)
        else void editor.run(row.command)
      }}
      data-testid={`${testId}-cmd-${row.command}`}
      data-kit-ui-id={`command:${row.command}`}
    />
  )
}

export function MenuRibbon({ tab, nodes }: { tab: FrameTab; nodes: readonly CatalogNode[] }) {
  const { byId, phrase } = useKitEditor()
  // Undo and Redo the top bar draws are not drawn again here (the menu keeps them).
  const history = useHistoryState()
  const above = new Set([...(history.undo.hidden ? [] : ['edit.undo']), ...(history.redo.hidden ? [] : ['edit.redo'])])
  const kept = (rows: readonly MenuRow[]) => rows.filter((row) => !above.has(row.command))
  // A group's icon (the button it becomes when collapsed): its first row's command icon.
  const groupIcon = (rows: readonly MenuRow[]) => {
    const row = rows.find((item) => item.command !== '---')
    return row ? commandIcon(byId.get(row.command) ?? { id: row.command.replace(KIT_COMMAND_PREFIX, ''), title: row.label }) : undefined
  }
  const tree = tab.menu
  if (!tree) return null
  const own = kept(nodes.flatMap((node) => (node.kind === 'row' ? [node.row] : [])))
  const subs = nodes.flatMap((node) => (node.kind === 'submenu' && kept(rowsOf(node.children)).length ? [node] : []))
  return (
    <>
      {own.length || tree.before?.length ? (
        <RibbonGroup id={`menu:${tab.id}`} label={tab.label} icon={groupIcon(own)}>
          <div className="kui-command-grid">
            {tree.before?.map((action) => {
              const icon = action.icon ?? commandIcon({ id: action.testId ?? action.label, title: action.label })
              return <RibbonButton key={action.label} icon={icon} label={action.label} onClick={action.onSelect} data-testid={action.testId} />
            })}
            {own.map((row, index) => (
              <MenuRowButton key={`${row.command}@${index}`} row={row} tree={tree} />
            ))}
          </div>
        </RibbonGroup>
      ) : null}
      {subs.map((sub) => (
        <RibbonGroup key={sub.path} id={`menu:${sub.path}`} label={phrase(sub.label)} icon={groupIcon(kept(rowsOf(sub.children)))}>
          <div className="kui-command-grid">
            {kept(rowsOf(sub.children)).map((row, index) => (
              <MenuRowButton key={`${row.command}@${index}`} row={row} tree={tree} />
            ))}
          </div>
        </RibbonGroup>
      ))}
    </>
  )
}
