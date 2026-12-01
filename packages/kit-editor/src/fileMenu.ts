/**
 * The File menu of every kit (KitCommon 1.0, CM-S1, CM-T1): its rows in one order, with the
 * shared labels, from what the kit has; and printing through the host (CM-F15, CM-H4). New, Open,
 * Save, Save As, Close and recent files are the host's and never rows here.
 */
import { useCallback } from 'react'
import { useKitEditor, type KitEditor } from './editor'
import { exportedFiles } from './useExport'
import { isMac } from './host'
import { cededKeys } from './sharedKeys'
import type { MenuRow } from './uiCatalog'

/** A row of the kit's own in the File menu's fourth group (a render queue, a package command). */
export type FileMenuRow = { label: string; command: string; shortcut?: string | null }

export type FileMenuOptions = {
  /** The menu's name, the rows' path (`File`). */
  menu?: string
  /** The kit's own rows, between Out and About the file. */
  own?: readonly FileMenuRow[]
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
export function fileMenu(editor: Pick<KitEditor, 'byId' | 'host' | 't'>, { menu = 'File', own = [] }: FileMenuOptions = {}): MenuRow[] {
  const ceded = cededKeys([...editor.byId.values()], { mac: isMac() })
  const has = (id: string) => {
    if (!editor.byId.has(id)) return false
    if (id === 'file.export') return (editor.host.exports?.length ?? 0) > 0 && editor.host.permissions?.export !== false
    if (id === 'file.print') return editor.host.kitFiles?.canPrint === true
    return true
  }
  const rows: MenuRow[] = []
  for (const group of GROUPS) {
    const items: MenuRow[] =
      group === 'own'
        ? own.map((row) => ({ path: [menu], label: row.label, command: row.command, ...(row.shortcut ? { shortcut: row.shortcut } : {}) }))
        : group.filter((row) => has(row.id)).map((row) => ({ path: [menu], label: editor.t(row.label), command: row.id, ...(row.shortcut && !(row.key && ceded.has(row.key)) ? { shortcut: row.shortcut } : {}) }))
    if (!items.length) continue
    if (rows.length) rows.push({ path: [menu], label: '---', command: '---' })
    rows.push(...items)
  }
  return rows
}

/**
 * Printing through the host (CM-F15): `file.print` without `path` answers the pages as PDF bytes,
 * as `file.export` answers a file, and the host's print dialog prints them (`files/print`).
 * `available` is false when the engine has no `file.print` or the host does not print.
 */
export function usePrint() {
  const editor = useKitEditor()
  const { host } = editor
  const available = editor.byId.has('file.print') && host.kitFiles?.canPrint === true
  const print = useCallback(async () => {
    const doc = editor.session.doc
    if (!doc) return false
    const title = (host.init.document.path.split('/').pop() ?? '').replace(/\.[^.]+$/, '')
    try {
      const text = await editor.session.run('file.print', {})
      if (text === null) return false
      const [file] = await exportedFiles(JSON.parse(text), { format: 'pdf', baseName: title, dataField: host.exportData, takeOutput: (id) => doc.takeOutput(id) })
      return await host.kitFiles.print({ bytes: file.bytes, title })
    } catch (error) {
      editor.report(editor.t('printFailed'), error)
      return false
    }
  }, [editor, host])
  return { available, print }
}
