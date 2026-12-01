/**
 * The File menu of every kit (KitCommon 1.0, CM-S1, CM-T1): its rows in one order, with the
 * shared labels, from what the kit has; and printing through the host (CM-F15, CM-H4). New, Open,
 * Save, Save As, Close and recent files are the host's and never rows here.
 */
import { createElement, useCallback, useMemo, useState } from 'react'
import { CommandDialog } from './CommandDialog'
import type { KitCommand } from './engine/kitModule'
import { useKitEditor, type KitEditor } from './editor'
import { exportedFiles } from './useExport'
import { isMac } from './host'
import { cededKeys } from './sharedKeys'
import type { MenuRow } from './uiCatalog'
import type { FrameTab, MenuTree } from './frame/menus'

/** A row of the kit's own in the File menu's fourth group (a render queue, a package command), or a submenu of such rows. */
export type FileMenuRow = { label: string; command: string; shortcut?: string | null } | { label: string; rows: readonly FileMenuRow[] }

/** A kit row's catalog rows under `path`: a submenu's rows one level down. */
function ownRows(row: FileMenuRow, path: readonly string[]): MenuRow[] {
  if ('rows' in row) return row.rows.flatMap((inner) => ownRows(inner, [...path, row.label]))
  return [{ path, label: row.label, command: row.command, ...(row.shortcut ? { shortcut: row.shortcut } : {}) }]
}

export type FileMenuOptions = {
  /** The menu's name, the rows' path (`File`). */
  menu?: string
  /** The kit's own rows, between Out and About the file. */
  own?: readonly FileMenuRow[]
  /** Commands the kit never shows (the frame's `hiddenCommands`): their rows are not there. */
  hidden?: (command: string) => boolean
}

/** The groups of the File menu in order (CM-S1): each row's id, its label's key, and its shortcut. */
const GROUPS: ReadonlyArray<ReadonlyArray<{ id: string; label: string; shortcut?: string; key?: string }> | 'own'> = [
  [{ id: 'file.newFromTemplate', label: 'commonNewFromTemplate' }],
  [
    { id: 'file.import', label: 'commonImport' },
    { id: 'file.place', label: 'commonPlace' },
  ],
  [
    { id: 'file.saveCopy', label: 'commonSaveCopy' },
    { id: 'file.export', label: 'commonExport', shortcut: 'Cmd+Shift+E', key: 'export' },
    { id: 'file.print', label: 'commonPrint', shortcut: 'Cmd+P', key: 'print' },
  ],
  'own',
  [{ id: 'file.properties', label: 'commonProperties' }],
]

/**
 * The File menu's rows (CM-S1) for `editor`, as a menu catalog (`catalogTabs`, a tab's `menu.rows`,
 * or `defineKitUi`'s `menus`): New from Template…; Import…, Place…; Save a Copy…, Export…,
 * Print…; the kit's own rows; Properties…, each group apart. A row is there when the engine has
 * its command; Export… also needs the manifest's `exports`, Print… a host that prints (CM-H4).
 * The labels are the shared strings in the host's locale (CM-T1); a row shows its shared key unless
 * a command of the kit holds it on this platform (CM-T4).
 */
export function fileMenu(editor: Pick<KitEditor, 'byId' | 'host' | 't'>, { menu = 'File', own = [], hidden }: FileMenuOptions = {}): MenuRow[] {
  const ceded = cededKeys([...editor.byId.values()], { mac: isMac() })
  const has = (id: string) => {
    if (!editor.byId.has(id) || hidden?.(id)) return false
    if (id === 'file.export') return (editor.host.exports?.length ?? 0) > 0 && editor.host.permissions?.export !== false
    if (id === 'file.print') return editor.host.kitFiles?.canPrint === true
    return true
  }
  const rows: MenuRow[] = []
  for (const group of GROUPS) {
    const items: MenuRow[] =
      group === 'own'
        ? own.flatMap((row) => ownRows(row, [menu]))
        : group.filter((row) => has(row.id)).map((row) => ({ path: [menu], label: editor.t(row.label), command: row.id, ...(row.shortcut && !(row.key && ceded.has(row.key)) ? { shortcut: row.shortcut } : {}) }))
    if (!items.length) continue
    if (rows.length) rows.push({ path: [menu], label: '---', command: '---' })
    rows.push(...items)
  }
  return rows
}

/**
 * The File menu as a tab of the editor frame (CM-S1): id `File` (so its Kit UI id is `menu:File`
 * in every locale), the shared label "File", and the rows of `fileMenu`.
 */
export function fileTab(editor: Pick<KitEditor, 'byId' | 'host' | 't'>, options: Omit<FileMenuOptions, 'menu'> & Omit<MenuTree, 'rows'> = {}): FrameTab {
  const { own, ...tree } = options
  return { id: 'File', label: editor.t('commonFile'), menu: { ...tree, rows: fileMenu(editor, { menu: 'File', ...(own ? { own } : {}), ...(tree.hidden ? { hidden: (command: string) => tree.hidden!({ path: ['File'], label: command, command }) } : {}) }) } }
}

/**
 * Printing through the host (CM-F15): `file.print` without `path` answers the pages as PDF bytes,
 * as `file.export` answers a file, and the host's print dialog prints them (`files/print`). A
 * command with parameters besides `path` asks for them first in a small dialog (`pages` and
 * `copies` first, then the kit's own); one without prints at once. `available` is false when the
 * engine has no `file.print` or the host does not print.
 */
export function usePrint(hidden?: (command: string) => boolean) {
  const editor = useKitEditor()
  const { host } = editor
  const command = editor.byId.get('file.print')
  const available = command !== undefined && host.kitFiles?.canPrint === true && !hidden?.('file.print')
  const [asking, setAsking] = useState(false)
  const print = useCallback(
    async (params: Record<string, unknown> = {}) => {
      const doc = editor.session.doc
      if (!doc) return false
      const title = (host.init.document.path.split('/').pop() ?? '').replace(/\.[^.]+$/, '')
      try {
        const text = await editor.session.run('file.print', params)
        if (text === null) return false
        const [file] = await exportedFiles(JSON.parse(text), { format: 'pdf', baseName: title, dataField: host.exportData, takeOutput: (id) => doc.takeOutput(id) })
        return await host.kitFiles.print({ bytes: file.bytes, title })
      } catch (error) {
        editor.report(editor.t('printFailed'), error)
        return false
      }
    },
    [editor, host],
  )
  /** The print options: `file.print`'s parameters but `path`, `pages` and `copies` first. */
  const options = useMemo(() => {
    const schema = (command?.schema ?? {}) as Record<string, unknown>
    const names = Object.keys(schema).filter((name) => name !== 'path')
    if (!command || !names.length) return null
    const ordered = [...names.filter((name) => name === 'pages' || name === 'copies').sort(), ...names.filter((name) => name !== 'pages' && name !== 'copies')]
    return { ...command, schema: Object.fromEntries(ordered.map((name) => [name, schema[name]])) } as KitCommand
  }, [command])
  /** File ▸ Print…, Mod+P: the options first when the command has any, else straight to the host. */
  const open = useCallback(() => {
    if (options) setAsking(true)
    else void print()
  }, [options, print])
  const { t } = editor
  const dialog =
    asking && options
      ? createElement(CommandDialog, {
          command: options,
          values: {},
          title: t('commonPrint'),
          labels: { run: t('printRun'), cancel: t('cancel'), required: t('required'), more: t('moreOptions'), add: t('addItem'), remove: t('removeItem'), chooseFile: t('chooseFile'), chooseFolder: t('chooseFolder'), saveFileAs: t('saveFileAs') },
          onClose: () => setAsking(false),
          onRun: (params: Record<string, unknown>) => {
            setAsking(false)
            void print(params)
          },
        })
      : null
  return { available, print, open, dialog }
}
