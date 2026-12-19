/**
 * `KitionViewer.mount` (`KitEmbed 1.9`, EM32): the short form of `KitionEmbed.mount` for pages
 * that preview files. It takes the page's kit packages (`kits`), picks the kit by the file name's
 * extension, and always opens the file read-only (`permissions: { mode: 'view' }`) without the
 * kit's ribbon tabs (`ui: { toolbar: 'none' }`); the page's agent reads the document through
 * `agentPort` and cannot change it. Nothing here changes a kit or the Kit UI protocol.
 */
import { EmbedError } from './errors'
import { kitForFile } from './kitRoutes'
import { mountEmbed, type EmbedDependencies } from './mount'
import type { EmbedViewer, EmbedViewerOptions, StorageProvider } from './types'

export async function mountViewer(element: HTMLElement, options: EmbedViewerOptions, dependencies?: EmbedDependencies): Promise<EmbedViewer> {
  const { file, kits } = options
  if (!file?.name) throw new TypeError('the viewer needs the file name: it picks the kit by its extension')
  // The viewer reads and stamps the file and nothing else: the kit's saves are refused in view
  // mode before they reach the storage, it is given no `create` (exports make no files), and it
  // keeps no KDM state.
  const storage: StorageProvider = {
    read: (fileId) => options.storage.read(fileId),
    stamp: (fileId) => options.storage.stamp(fileId),
    write: async () => {
      throw new EmbedError('read-only', `${file.name} is open in a viewer: nothing is written`)
    },
  }
  const editor = await mountEmbed(
    element,
    {
      kits,
      file: { id: file.id, name: file.name },
      storage,
      ...(options.identity ? { identity: options.identity } : {}),
      ...(options.locale ? { locale: options.locale } : {}),
      ...(options.theme ? { theme: options.theme } : {}),
      ...(options.display ? { display: options.display } : {}),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
      permissions: { mode: 'view' },
      ui: { toolbar: 'none' },
    },
    dependencies,
  )
  return {
    kit: kitForFile(file.name, kits)!,
    mode: 'view',
    ready: () => editor.ready(),
    on: (event, listener) => editor.on(event, listener),
    setTheme: (theme) => editor.setTheme(theme),
    setLocale: (locale) => editor.setLocale(locale),
    check: () => editor.check(),
    // No draft in a viewer: every write the agent tries is refused as `read-only`.
    agentPort: (portOptions) => editor.agentPort({ ...(portOptions?.principal ? { principal: portOptions.principal } : {}), ...(portOptions?.label ? { label: portOptions.label } : {}), draft: false }),
    destroy: () => editor.destroy(),
  }
}
