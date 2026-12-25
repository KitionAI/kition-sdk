/**
 * A kit's engine without its editor (`@kition/kit-editor/engine`): for a host's own page that makes
 * a new file, brings one in, or writes one to another format, in a worker, with no kit page open.
 * The engine gets the files its kit brings and the fonts the host lends as an editor's does
 * (docs/standards/kit-resources.md): `shareResources` names the folder the host keeps them in.
 */
export { KitEngine, type KitEngineInfo, type KitFonts } from './kitEngine'
export { createKitFile } from './createKitFile'
export { stampFromHeaders, type KitHost } from './kitHost'
export { shareResources } from './sharedResources'
export type { KitCommand, KitModuleCreation, KitModuleManifest } from './kitModule'
