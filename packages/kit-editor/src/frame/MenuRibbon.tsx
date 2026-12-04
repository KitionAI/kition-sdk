/**
 * A menu tab's commands as ribbon groups, for a tab without a ribbon of its own, in the menu's
 * order: the menu's own rows split at its separators, each run an unlabeled group (rows carry no
 * title; the kit's `before` actions join the first), and one group per submenu, named after it
 * (deeper submenus' rows join it). Each group is a grid of small buttons with the commands' icons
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

/**
 * One ribbon group of a menu tab: a run of the menu's own rows between separators, or a submenu
 * (its label, its `menu:` path, and all its rows).
 */
export type MenuRibbonGroup = { kind: 'rows'; rows: MenuRow[] } | { kind: 'submenu'; label: string; path: string; rows: MenuRow[] }

/**
 * A menu's nodes as ribbon groups, in the menu's order: its own rows split into runs at separators
 * (and where a submenu stands between them), then each submenu with all its rows. Rows `keep`
 * refuses are left out, and a group left empty is dropped. Pure.
 */
export function menuRibbonGroups(nodes: readonly CatalogNode[], keep: (row: MenuRow) => boolean = () => true): MenuRibbonGroup[] {
  const groups: MenuRibbonGroup[] = []
  let run: MenuRow[] = []
  const close = () => {
    if (run.length) groups.push({ kind: 'rows', rows: run })
    run = []
  }
  for (const node of nodes) {
    if (node.kind === 'row') {
      if (keep(node.row)) run.push(node.row)
      continue
    }
    close()
    if (node.kind === 'submenu') {
      const rows = rowsOf(node.children).filter(keep)
      if (rows.length) groups.push({ kind: 'submenu', label: node.label, path: node.path, rows })
    }
  }
  close()
  return groups
}

export function MenuRibbon({ tab, nodes }: { tab: FrameTab; nodes: readonly CatalogNode[] }) {
  const { byId, phrase } = useKitEditor()
  // Undo and Redo the top bar draws are not drawn again here (the menu keeps them).
  const history = useHistoryState()
  const above = new Set([...(history.undo.hidden ? [] : ['edit.undo']), ...(history.redo.hidden ? [] : ['edit.redo'])])
  // A group's icon (the button it becomes when collapsed): its first row's command icon.
  const groupIcon = (rows: readonly MenuRow[]) => {
    const row = rows.find((item) => item.command !== '---')
    return row ? commandIcon(byId.get(row.command) ?? { id: row.command.replace(KIT_COMMAND_PREFIX, ''), title: row.label }) : undefined
  }
  const tree = tab.menu
  if (!tree) return null
  const groups = menuRibbonGroups(nodes, (row) => !above.has(row.command))
  const before = tree.before ?? []
  // The kit's `before` actions open the first run of the menu's own rows (a run of their own when the menu starts otherwise).
  if (before.length && groups[0]?.kind !== 'rows') groups.unshift({ kind: 'rows', rows: [] })
  const runs = groups.filter((group) => group.kind === 'rows')
  return (
    <>
      {groups.map((group) => {
        if (group.kind === 'submenu')
          return (
            <RibbonGroup key={group.path} id={`menu:${group.path}`} label={phrase(group.label)} icon={groupIcon(group.rows)}>
              <div className="kui-command-grid">
                {group.rows.map((row, index) => (
                  <MenuRowButton key={`${row.command}@${index}`} row={row} tree={tree} />
                ))}
              </div>
            </RibbonGroup>
          )
        const index = runs.indexOf(group)
        // The last run is the menu's own (`menu:<tab>`: the host's buttons for the menu end it); the others are numbered under it.
        const id = index === runs.length - 1 ? `menu:${tab.id}` : `menu:${tab.id}/#${index + 1}`
        return (
          <RibbonGroup key={id} id={id} label="" icon={groupIcon(group.rows)}>
            <div className="kui-command-grid">
              {index === 0
                ? before.map((action) => {
                    const icon = action.icon ?? commandIcon({ id: action.testId ?? action.label, title: action.label })
                    return <RibbonButton key={action.label} icon={icon} label={action.label} onClick={action.onSelect} data-testid={action.testId} />
                  })
                : null}
              {group.rows.map((row, rowIndex) => (
                <MenuRowButton key={`${row.command}@${rowIndex}`} row={row} tree={tree} />
              ))}
            </div>
          </RibbonGroup>
        )
      })}
    </>
  )
}
