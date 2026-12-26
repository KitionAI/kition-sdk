/**
 * The File menu as people know it from Word and Google Docs (KitCommon CM-S1): the save state
 * first, then New and Open, the document's copies and outputs (Save a Copy, Import, Place,
 * Export ▸ by format, Print), the file itself (Share, Rename, Move, Show in Finder, Version History,
 * Delete), the kit's own rows, and Properties. New, Open and the file rows are the host's
 * (`host/service`, section 7k): a row is there only when the host serves it.
 */
import { createContext, useContext, type ReactNode } from 'react'
import {
  FileOutputIcon as ExportIcon,
  CircleCheckIcon as SavedIcon,
  CopyIcon as Copy,
  FileInputIcon as ImportIcon,
  FilePlusIcon as FilePlus,
  FolderInputIcon as MoveIcon,
  FolderOpenIcon as FolderOpen,
  ImageIcon as PlaceIcon,
  InfoIcon as Info,
  PencilLineIcon as Rename,
  PrinterIcon as Printer,
  RotateCcwClockIcon as History,
  Share2Icon as Share,
  TrashIcon as Trash,
  EyeIcon as Reveal,
  SendIcon as SendCopy,
  BoxIcon,
  FileArchiveIcon,
  LayoutTemplateIcon as TemplateIcon,
  FileCodeIcon,
  FileIcon,
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FileTypeCornerIcon,
  FileVideoCameraIcon,
  MusicIcon,
  PenToolIcon,
  PresentationIcon,
  SlidersHorizontalIcon,
  type IconComponent,
} from '@kition/tessera/icons/react'
import { ICON_STROKE, MenuItem, MenuSeparator } from '@kition/tessera/ui'
import type { KitHostService } from '@kition/kit-ui-protocol'
import { CommandItem, SubMenu, useKitEditor } from '../editor'
import { isMac } from '../host'
import { Nodes } from './MenuNodes'
import type { CatalogNode } from '../catalogMenus'
import type { MenuTree } from './menus'

/** What the frame gives the File menu: the export formats and the dialog's opener. */
export type FrameFile = {
  formats: ReadonlyArray<{ id: string; label: string }>
  openExport: (format?: string) => void
  exportAvailable: boolean
  /** The shared template gallery and Save as Template (`KitTemplates 1.0` TH4, TH7); absent in a frame without them. */
  templates?: { gallery: boolean; openGallery: () => void; saveAvailable: boolean; saveAsTemplate: () => void }
}
export const FrameFileContext = createContext<FrameFile | null>(null)

const ICONS: Record<string, IconComponent> = {
  'file.newFromTemplate': FilePlus,
  'file.import': ImportIcon,
  'file.place': PlaceIcon,
  'file.saveCopy': Copy,
  'file.export': ExportIcon,
  'file.print': Printer,
  'file.properties': Info,
}
const OUT = ['file.saveCopy', 'file.import', 'file.place', 'file.export', 'file.print']

/** File ▸ Export ▸'s icon for each kind of format, by the formats' extensions. */
const FORMAT_KINDS: ReadonlyArray<readonly [IconComponent, readonly string[]]> = [
  [FileImageIcon, ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'heif', 'ico', 'psd', 'exr', 'hdr', 'tga', 'qoi']],
  [FileTypeCornerIcon, ['pdf']],
  [PenToolIcon, ['svg', 'svgz', 'eps', 'ai', 'emf', 'wmf', 'dxf', 'dwg']],
  [FileTextIcon, ['docx', 'doc', 'odt', 'rtf', 'txt', 'md', 'markdown', 'html', 'htm', 'epub', 'tex', 'pages', 'fdx', 'fountain']],
  [FileSpreadsheetIcon, ['xlsx', 'xls', 'xlsm', 'ods', 'csv', 'tsv', 'numbers']],
  [PresentationIcon, ['pptx', 'ppt', 'odp', 'key']],
  [FileVideoCameraIcon, ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'apng', 'lottie']],
  [MusicIcon, ['mp3', 'wav', 'ogg', 'oga', 'flac', 'aac', 'm4a', 'opus', 'aiff', 'mid', 'midi']],
  [FileCodeIcon, ['json', 'jsonl', 'xml', 'yaml', 'yml', 'toml', 'js', 'ts', 'css', 'glsl', 'wgsl', 'srt', 'vtt']],
  [BoxIcon, ['glb', 'gltf', 'obj', 'stl', 'fbx', 'usd', 'usdz', 'ply', '3mf', 'step', 'stp', 'iges', 'igs']],
  [FileArchiveIcon, ['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'kitpkg']],
]
const FORMAT_ICONS = new Map(FORMAT_KINDS.flatMap(([icon, extensions]) => extensions.map((extension) => [extension, icon] as const)))

/** The icon of an export format (its extension, any case): one per kind of format, a plain file for one not listed. */
export function exportFormatIcon(extension: string): IconComponent {
  return FORMAT_ICONS.get(extension.toLowerCase().replace(/^\./, '')) ?? FileIcon
}

export function FileMenuNodes({ tree, nodes }: { tree: MenuTree; nodes: readonly CatalogNode[] }) {
  const editor = useKitEditor()
  const { host, t, testId, session, phrase } = editor
  const file = useContext(FrameFileContext)
  const serves = (service: KitHostService) => host.hasService?.(service) ?? false
  const ask = (service: KitHostService) => () => {
    void host.service(service as 'file.new', {}).catch((error: unknown) => editor.report(t('commandFailed'), error))
  }

  const rowOf = (command: string) => nodes.find((node) => node.kind === 'row' && node.row.command === command)
  const engineRow = (command: string) => {
    const node = rowOf(command)
    if (!node || node.kind !== 'row') return null
    const { row } = node
    return <CommandItem key={command} command={command} path={row.path} label={phrase(row.label)} icon={ICONS[command]} shortcut={row.shortcut ?? undefined} onRun={tree.onCommand} />
  }
  const hostRow = (service: KitHostService, label: string, icon: IconComponent, tone?: 'danger') =>
    serves(service) ? <MenuItem key={service} icon={icon} label={label} tone={tone} onSelect={ask(service)} testId={`${testId}-file-${service.replace('.', '-')}`} /> : null

  // The save state, as Word's File menu opens: where the document is kept and whether it is.
  const path = host.init.document.path
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')).split('/').pop() : ''
  const saved = !session.dirty && !session.held && !session.dataUnkept && !session.saving
  const header = host.readOnly ? null : (
    <div className="kui-file-status" data-state={session.saving ? 'saving' : saved ? 'saved' : 'unsaved'} data-testid={`${testId}-file-status`}>
      <SavedIcon size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
      <span>{session.saving ? t('fileSaving') : !saved ? t('fileUnsaved') : folder ? t('fileSavedIn', { folder }) : t('fileSavedHere')}</span>
    </div>
  )

  // New ▸ (the host's new document, the kit's New from Template…) and Open…. A host that lists
  // template.list and not file.new gets the shared gallery as New… (TH4, UI-V8): file.new wins.
  const template = rowOf('file.newFromTemplate')
  const templates = file?.templates
  const galleryRow = templates?.gallery ? <MenuItem key="new" icon={FilePlus} label={t('fileNewFromGallery')} onSelect={templates.openGallery} testId={`${testId}-file-new-gallery`} /> : null
  const newRow = serves('file.new') ? (
    template ? (
      <SubMenu key="new" label={t('fileNew')} path="File/New" icon={FilePlus} testId={`${testId}-file-new-menu`}>
        <MenuItem icon={FilePlus} label={t('fileNewDocument')} onSelect={ask('file.new')} testId={`${testId}-file-file-new`} />
        {engineRow('file.newFromTemplate')}
      </SubMenu>
    ) : (
      <MenuItem key="new" icon={FilePlus} label={t('fileNew')} onSelect={ask('file.new')} testId={`${testId}-file-file-new`} />
    )
  ) : galleryRow ?? (template ? engineRow('file.newFromTemplate') : null)
  // Open shows its key only when the host keeps Cmd+O (it runs it), written as the frame's other keys are.
  const openKey = host.init.shortcuts?.includes('Cmd+O') ? (isMac() ? 'Cmd+O' : 'Ctrl+O') : undefined
  const start = [newRow, serves('file.open') ? <MenuItem key="open" icon={FolderOpen} label={t('fileOpen')} shortcut={openKey} onSelect={ask('file.open')} testId={`${testId}-file-file-open`} /> : null]

  // Export ▸ one row per format, each opening the dialog on it, when there is more than one.
  const exportNode = rowOf('file.export')
  const formats = file?.formats ?? []
  const exportRow =
    exportNode && file?.exportAvailable && formats.length > 1 ? (
      <SubMenu key="export" label={t('fileExportMenu')} path="File/Export" icon={ExportIcon} testId={`${testId}-file-export-menu`}>
        {formats.map((format, index) => (
          <MenuItem key={format.id} icon={exportFormatIcon(format.id)} label={t('fileExportAs', { format: format.label })} shortcut={index === 0 && exportNode.kind === 'row' ? exportNode.row.shortcut ?? undefined : undefined} onSelect={() => file.openExport(format.id)} testId={`${testId}-file-export-${format.id}`} />
        ))}
        <MenuSeparator />
        <MenuItem icon={SlidersHorizontalIcon} label={t('fileExportMore')} onSelect={() => file.openExport()} testId={`${testId}-file-export-more`} />
      </SubMenu>
    ) : (
      engineRow('file.export')
    )
  // Save as Template… (TH7) beside Save a Copy…: a copy of the document handed to the host.
  const saveTemplateRow = templates?.saveAvailable ? <MenuItem key="save-template" icon={TemplateIcon} label={t('fileSaveAsTemplate')} onSelect={templates.saveAsTemplate} testId={`${testId}-file-save-template`} /> : null
  const out = OUT.flatMap((command) => (command === 'file.export' ? [exportRow] : command === 'file.saveCopy' ? [engineRow(command), saveTemplateRow] : [engineRow(command)]))

  const reveal = isMac() ? t('fileRevealMac') : t('fileRevealOther')
  const manage = [
    hostRow('file.sendCopy', t('fileSendCopy'), SendCopy),
    hostRow('share.open', t('fileShare'), Share),
    hostRow('file.rename', t('fileRename'), Rename),
    hostRow('file.move', t('fileMove'), MoveIcon),
    hostRow('file.reveal', reveal, Reveal),
    hostRow('file.history', t('fileHistory'), History),
    hostRow('file.delete', t('fileDelete'), Trash, 'danger'),
  ]

  // The kit's own rows (CM-S1's fourth group), as the catalog drew them.
  const own = nodes.filter((node) => !(node.kind === 'row' && (node.row.command in ICONS)))
  const ownTrimmed = trimSeparators(own)
  const ownRows = ownTrimmed.length ? <Nodes key="own" nodes={ownTrimmed} checked={tree.checked} onKitCommand={tree.onKitCommand} onCommand={tree.onCommand} icons /> : null

  const groups: ReactNode[][] = [start, out, manage, [ownRows], [engineRow('file.properties')]].map((group) => group.filter(Boolean))
  const shown = groups.filter((group) => group.length)
  return (
    <>
      {header}
      {tree.before?.map((action) => <MenuItem key={action.label} icon={action.icon} label={action.label} onSelect={action.onSelect} testId={action.testId} />)}
      {tree.before?.length && shown.length ? <MenuSeparator /> : null}
      {shown.map((group, index) => (
        <FileGroup key={index} first={index === 0}>
          {group}
        </FileGroup>
      ))}
    </>
  )
}

function FileGroup({ first, children }: { first: boolean; children: ReactNode }) {
  return (
    <>
      {first ? null : <MenuSeparator />}
      {children}
    </>
  )
}

/** Nodes without separators at either end or two in a row. */
function trimSeparators(nodes: readonly CatalogNode[]) {
  const out: CatalogNode[] = []
  for (const node of nodes) {
    if (node.kind === 'separator' && (!out.length || out[out.length - 1].kind === 'separator')) continue
    out.push(node)
  }
  while (out.length && out[out.length - 1].kind === 'separator') out.pop()
  return out
}
