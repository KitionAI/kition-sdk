/**
 * Translations of a kit's English interface text (command titles, menu and group names) from the
 * catalogs its upstream editor already ships, in either form:
 * - `*.tsv`: `context <TAB> English <TAB> translation` lines (`#` starts a comment; `\n`, `\t`,
 *   `\\` are escapes);
 * - `*.rs`: a Rust `match` table of `"English" => "translation",` arms.
 * A kit loads them with `import.meta.glob('…/i18n/*.tsv', { query: '?raw', import: 'default' })`.
 *
 * One English word may stand in several lines, each with a context of its own: "Black" the colour
 * has none, "Black" the weight of a typeface has `fontWeight`. Asked with a context, the
 * translation is that line's; asked without one, it is the line that has no context.
 */
export type Phrases = {
  (english: string, context?: string): string
  /** The translation of the line that stands in exactly this context, for `withPhrases`; none for a word whose translation is another line's. */
  only?(english: string, context: string): string | undefined
}

const unescape = (text: string) => text.replace(/\\(.)/g, (_, next: string) => (next === 'n' ? '\n' : next === 't' ? '\t' : next))

/** The key of a phrase in one context (U+0004 stands between the two; no phrase holds it). */
const inContext = (english: string, context: string) => `${context}\u0004${english}`

/**
 * One catalog's English → translation table. The English alone finds the line without a context;
 * a word that has lines with a context only is found by itself too, by the last of them.
 */
export function parsePhrases(tsv: string) {
  const table = new Map<string, string>()
  const plain = new Set<string>()
  for (const line of tsv.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue
    const [context, source, translation] = line.split('\t')
    if (!source || !translation) continue
    const english = unescape(source)
    const translated = unescape(translation.replace(/\r$/, ''))
    if (context) table.set(inContext(english, context), translated)
    else plain.add(english)
    if (!context || !plain.has(english)) table.set(english, translated)
  }
  return table
}

/** One Rust `match` table's English → translation arms. */
export function parseRustPhrases(source: string) {
  const table = new Map<string, string>()
  for (const match of source.matchAll(/"((?:[^"\\]|\\.)*)"\s*=>\s*"((?:[^"\\]|\\.)*)"/g)) table.set(unescape(match[1]), unescape(match[2]))
  return table
}

/** The catalog names a locale may be in, best first: `zh-CN` → `zh-hans`, `pt-BR` → `pt-br`. */
export function catalogNames(locale: string) {
  const tag = locale.toLowerCase()
  const [language, region] = tag.split('-')
  const names = [tag]
  if (language === 'zh') names.push(['tw', 'hk', 'mo', 'hant'].includes(region ?? '') ? 'zh-hant' : 'zh-hans')
  if (language === 'sr' && tag.includes('latn')) names.push('sr-latn')
  names.push(language)
  return names
}

/**
 * The phrases for `locale` from `loaders` (path → its text, as from `import.meta.glob`); English
 * text passes through unchanged when no catalog matches or a phrase is missing.
 */
export async function loadPhrases(loaders: Record<string, () => Promise<unknown>>, locale: string): Promise<Phrases> {
  const byName = new Map(Object.entries(loaders).map(([path, load]) => [path.split('/').pop()!.replace(/\.(tsv|rs)$/, '').toLowerCase(), { path, load }]))
  const name = catalogNames(locale).find((candidate) => byName.has(candidate))
  if (!name || locale.toLowerCase().startsWith('en')) return (english) => english
  const { path, load } = byName.get(name)!
  const text = String(await load())
  const table = path.endsWith('.rs') ? parseRustPhrases(text) : parsePhrases(text)
  const only = (english: string, context: string) => table.get(inContext(english, context))
  return Object.assign((english: string, context?: string) => (context ? only(english, context) : undefined) ?? table.get(english) ?? english, { only })
}

/**
 * `upstream` with a kit's own translations of English labels checked first (`extra[locale]`,
 * with the same locale fallbacks), for labels the upstream catalog lacks. A kit's own are plain: a
 * line the upstream has for the context asked for comes before them.
 */
export function withPhrases(upstream: Phrases, extra: Record<string, Record<string, string>>, locale: string): Phrases {
  const tag = catalogNames(locale).concat(locale).find((name) => Object.keys(extra).some((key) => key.toLowerCase() === name))
  const table = tag ? Object.entries(extra).find(([key]) => key.toLowerCase() === tag)?.[1] : undefined
  if (!table || locale.toLowerCase().startsWith('en')) return upstream
  const only = upstream.only ?? (() => undefined)
  return Object.assign((english: string, context?: string) => (context ? only(english, context) : undefined) ?? table[english] ?? upstream(english, context), { only })
}
