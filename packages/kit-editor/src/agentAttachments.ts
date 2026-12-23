/**
 * An agent's command that brings an attachment into an open editor (kit-assets standard K1, K4).
 * The engine runs in a worker and reaches no host, so it can neither keep the bytes nor hold them
 * in the session. The session does it before the engine runs the command: the kit reads the
 * attachments out of the command's params, the host keeps their bytes (`asset.put`), and the engine
 * runs the params that name them by reference (`kition-asset:<sha256>`), the form a person's insert
 * has. A host that does not both keep and give back attachments refuses the command, and says why.
 */
import type { AssetRef } from '@kition/kdm'
import { hostKeepsAssets, putAssetRef } from './assets'
import type { HostConnection } from './host'
import type { KitEngine } from './engine/kitEngine'
import { KitEngineRefusal, UNSUPPORTED_REASON } from './engine/refusal'

/** What an agent's command brings: its attachments, and the params the engine runs once they are kept. */
export type AgentAttachments = {
  files: ReadonlyArray<{ bytes: ArrayBuffer | Uint8Array; mime: string; name?: string }>
  /**
   * The command's params with each file's reference in place of its bytes, in the order of `files`. A
   * kit whose engine reads the file itself (one that decodes sound) hands it over here: the command
   * runs once this is settled, and not at all when it fails.
   */
  params: (assets: AssetRef[]) => Record<string, unknown> | Promise<Record<string, unknown>>
}

/**
 * A kit's reader of the attachments in an agent's command: `null` for a command that brings none.
 * It throws for params it cannot read (`KitParamsError` names the parameter).
 */
export type ReadAgentAttachments = (command: string, params: Record<string, unknown>, engine: KitEngine) => AgentAttachments | null | Promise<AgentAttachments | null>

/** The params the engine runs for an agent's `command`: as given, or with its attachments kept by the host. */
export async function withKeptAttachments(host: HostConnection, read: ReadAgentAttachments | undefined, command: string, params: Record<string, unknown>, engine: KitEngine): Promise<Record<string, unknown>> {
  const brought = read ? await read(command, params, engine) : null
  if (!brought || brought.files.length === 0) return params
  const refused = () =>
    new KitEngineRefusal(
      UNSUPPORTED_REASON,
      `\`${command}\` adds an attachment, and the app this document is open in keeps none (it does not offer both asset.put and asset.get). Nothing was added. Run it on the file while it is not open in an editor, or ask the person to add the attachment`,
    )
  if (!hostKeepsAssets(host)) throw refused()
  const assets: AssetRef[] = []
  for (const file of brought.files) {
    const asset = await putAssetRef(host, file.bytes, file.mime, file.name)
    if (!asset) throw refused()
    assets.push(asset)
  }
  return brought.params(assets)
}
