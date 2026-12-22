import { isAssetRef } from './asset'
import { compareKeys, setKey } from './canonical'
import { errors } from './errors'
import { toJson, type JsonValue } from './value'

/** The KDM schema format version this build reads. */
export const KDM_VERSION = 1

/** The largest integer magnitude an `integer` field holds, exact in every implementation. */
const MAX_SAFE_INTEGER = 2 ** 53

/** The largest `kdm` and `schemaVersion`: the Rust crate reads them as `u32`. */
const MAX_U32 = 2 ** 32 - 1

/**
 * What a field holds. Registers hold one value (last writer wins); containers merge their
 * contents (text characters, list items, tree nodes, map keys).
 */
export type FieldKind = 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'json' | 'blob' | 'ref' | 'text' | 'list' | 'tree' | 'map'

export interface FieldDef {
  kind: FieldKind
  /** The field's wording in instructions; a boolean's positive state. */
  label?: string
  minimum?: number
  maximum?: number
  multipleOf?: number
  /** Numeric limits and descriptions at JSON paths of a `json` or `map` value (M31). */
  members?: Record<string, MemberDef>
  /** The shared type a `json` value, or every value of a `map`, has (M31): one of {@link SHARED_TYPES}. */
  type?: string
  /** The keys a `map` holds, each described as a member is (M31). */
  entries?: Record<string, MemberDef>
  /**
   * The keys of a `map`, or the members of a `json` object, that start with a prefix, by prefix
   * (M31, as the Rust `FieldDef::prefixes`): a key `entries` does not name takes the longest prefix it starts with.
   */
  prefixes?: Record<string, MemberDef>
  /** The shared type or definition whose members a `map`'s entries are (M31, `"entriesType": "office.Chart"`). */
  entriesType?: string
  /** The kind of a `json` field's whole value, as a member's `kind` (M31). */
  valueKind?: ValueKind
  /** A `json` field's whole value described with a member's keys (M31). */
  const?: JsonValue
  format?: ValueFormat
  minLength?: number
  maxLength?: number
  items?: MemberDef
  tuple?: MemberDef[]
  oneOf?: MemberDef[]
  tag?: string
  variants?: Record<string, MemberDef>
  /**
   * The unit of a `number` or `integer` field's value, or of a `json` field's value as a member's
   * `unit` (M29, M31): one of {@link UNITS} or of the schema's own `units`. Documentation only.
   */
  unit?: string
  /** What the field holds, for a person. */
  description?: string
  /** The type a ref, list, tree or typed owning map names. Typed map entries are object IDs. */
  of?: string
  /** The allowed values of an `enum` field; on a `json` field, the words its string value takes (M31). */
  values?: string[]
  optional?: boolean
  /**
   * The marks a `text` field takes (rich-text run properties), by key (rule M19). A field without
   * marks reads as a plain string in the canonical state; one with marks reads as its runs.
   */
  marks?: Record<string, MarkDef>
  /**
   * Content the kit keeps verbatim but does not model (rule OM8): the object model reads the
   * field and never writes it. The kit's own transactions and commands still do.
   */
  readOnly?: boolean
  /**
   * A `ref` field whose object is part of the object holding it (a shape's text body), as the items
   * of a `list` or `tree` field always are; a ref without it only points (a picture's shared media).
   * A `map` field declared `owns` holds, under each key, the objects its value names:
   * a table's cells, each value naming the cell's text body. Change sets attribute a change of an
   * object without a tool id to the nearest object holding it.
   */
  owns?: boolean
  /** Batch deletion of a node also deletes descendants of this tree, child-first. */
  cascade?: boolean
  /**
   * A field that says where its object is rather than what it is (a clip's `start` and `duration`
   * on its track): agent tools treat its change as a move of the object, never as a change of its
   * content (as the Rust `FieldDef::position`).
   */
  position?: boolean
  /** How a person reads the value, as the Rust `FieldDef::display`. */
  display?: { kind: 'time'; perSecond: number; fps?: number }
  /** Whether a training environment may sample an edit of it, as the Rust `FieldDef::sample`. */
  sample?: boolean
  /**
   * A field the kit keeps for its own records rather than as what a write did (a time it stamps
   * on every write): stored, synced, undone and saved like any other, but left out of change sets
   * (M4d, as the Rust `FieldDef::bookkeeping`). Only fields that hold a value take it.
   */
  bookkeeping?: boolean
  /**
   * A `map` whose every key is one writer's own entry, written only by that writer (the ids a
   * session's range has issued): Kition's agent guard never counts an entry's change as content
   * (M4e, as the Rust `FieldDef::per_writer`). Only a map that owns nothing takes it.
   */
  perWriter?: boolean
}

/** How a mark grows when text is inserted at one of its ends. */
export type Expand = 'after' | 'before' | 'both' | 'none'

/**
 * One mark a `text` field declares (M4c): how it grows, and a description of its value as a
 * member's (M31: `type`, `unit`, `values`, numeric limits, `default`, `description`; never
 * `optional` or `nullable`).
 */
export interface MarkDef extends Omit<MemberDef, 'optional' | 'nullable'> {
  expand: Expand
}

/** The kinds of JSON value a description names (M31 `kind`). */
export type ValueKind = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'any'

/** The forms of string a description names (M31 `format`). */
export type ValueFormat = 'rgb' | 'assetUrl' | 'char' | 'nonEmpty' | 'hex' | 'date'

const VALUE_KINDS: readonly string[] = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'any']
const VALUE_FORMATS: readonly string[] = ['rgb', 'assetUrl', 'char', 'nonEmpty', 'hex', 'date']

/**
 * One member of a `json` value or one entry of a `map` (M31): numeric limits (1.1) and what the
 * member is, as the Rust `NumberLimits`. Only the limits are checked against values on a write;
 * kition-kdm's `conformance` checks a document's content against the whole description.
 */
export interface MemberDef {
  minimum?: number
  maximum?: number
  multipleOf?: number
  nullable?: boolean
  type?: string
  /** One of {@link UNITS} or a unit the schema declares; beside a `type`, that of the numbers the type holds. */
  unit?: string
  /** The words of a member that is one of a fixed set; a word may be empty, except a mark's. */
  values?: string[]
  optional?: boolean
  default?: JsonValue
  description?: string
  /** The kind of value; left out, it follows from the other keys, a number when none says. */
  kind?: ValueKind
  /** The one value the member holds. */
  const?: JsonValue
  format?: ValueFormat
  /** The fewest characters a string holds. */
  minLength?: number
  /** The most characters a string holds. */
  maxLength?: number
  /** An object's members by name; `*` describes every member and admits other names. */
  members?: Record<string, MemberDef>
  /** An object's members whose names start with a prefix, by prefix; the longest prefix a name starts with describes it. */
  prefixes?: Record<string, MemberDef>
  /** Every item of an array. */
  items?: MemberDef
  /** An array of exactly these items. */
  tuple?: MemberDef[]
  /** Alternatives of different kinds of value. */
  oneOf?: MemberDef[]
  /** The member whose word names the variant. */
  tag?: string
  /** The shapes a value takes, by name (by `tag`, by the one member an object holds, or by an array's first item); `*` names none. */
  variants?: Record<string, MemberDef>
}

/** The shared type names a `type` annotation may give (M31); the same list as kition-kdm's `SHARED_TYPES`. */
export const SHARED_TYPES: readonly string[] = [
  'kdm.AssetRef',
  'kdm.Beat',
  'kdm.BlendMode',
  'kdm.Color',
  'kdm.ColorSpace',
  'kdm.CommentAnchor',
  'kdm.CommentMentions',
  'kdm.Easing',
  'kdm.FrameRate',
  'kdm.Keys',
  'kdm.Link',
  'kdm.MusicMap',
  'kdm.Tick',
  'kdm.TimeRange',
  'office.Chart',
  'office.ColorMap',
  'office.Crop',
  'office.DocProps',
  'office.Effects',
  'office.Fill',
  'office.Frame',
  'office.Geometry',
  'office.Glow',
  'office.Gradient',
  'office.Hyperlink',
  'office.InkStroke',
  'office.Math',
  'office.Paragraph',
  'office.Picture',
  'office.Reflection',
  'office.Run',
  'office.Shadow',
  'office.ShapeStyle',
  'office.Sides',
  'office.Stroke',
  'office.Table',
  'office.TextBody',
  'office.Theme',
]

/** The units a `unit` annotation may give in every schema (M29, M31); a schema may declare its domain's own in `units`. */
export const UNITS: readonly string[] = ['pt', 'deg', 'ratio', 'ms', 'tick', 'beat', 'px', 'm']

/** One unit a schema declares for its domain (M29, M31), as the Rust `UnitDef`. */
export interface UnitDef {
  description?: string
}

export interface TypeDef {
  fields: Record<string, FieldDef>
  projected?: boolean
  projectedOps?: Record<string, { command: string; params?: Record<string, string> }>
  batchOps?: Record<string, { direct: true } | { command: string; params?: Record<string, string> }>
  creation?: { fields?: Record<string, unknown>; command?: { command: string; params?: Record<string, string> }; fixtures?: Record<string, unknown> }
  /** Position field paths regenerated by a move, including on owned descendants. */
  moveConsequences?: string[]
  structuralConsequences?: Array<{ container: string; on: Array<'create' | 'delete' | 'move' | 'rename' | 'set'>; fields: string[] }>
  /** Every object of the type is read-only through the object model (rule OM8). */
  readOnly?: boolean
  /** The objects whose enum `field` holds one of `values` are read-only through the object model (rule OM8). */
  readOnlyWhen?: ReadOnlyWhen
  /**
   * The type's tool id (rule OM9): the field holding the id the kit's own tools give its objects,
   * which the object model then answers and takes as their `id`.
   */
  toolId?: ToolIdDef
  /**
   * How an object of the type is named in a path, as the kit's commands name it: a
   * field (`name`), or a member of a json field (`meta.match`); change sets then give an edit inside
   * a held object `named` beside its `field` (as the Rust `TypeDef::path_name`).
   */
  pathName?: string
  /** What names an object of the type to a person, as the Rust `TypeDef::label`. */
  label?: string
  /**
   * The names an agent reads and writes for stored members (OM10, as the Rust
   * `TypeDef::agent_names`): a stored path, an object of stored paths, or a list of them.
   */
  agentNames?: Record<string, AgentName>
  /** The precision a stored number keeps, by stored path (OM10, as the Rust `TypeDef::agent_precision`). */
  agentPrecision?: Record<string, 'f32' | 'byte'>
  /** Agent names for the objects whose `member` holds a word (OM10, as the Rust `TypeDef::agent_names_by`). */
  agentNamesBy?: { member: string; names: Record<string, Record<string, AgentName>> }
  /**
   * Values the kit computes for an object of the type on request and never stores: a
   * mesh's topology, its local bounds; change sets name one `~<name>` (as the Rust
   * `TypeDef::derived`).
   */
  derived?: Record<string, DerivedDef>
  /** The field or JSON member path containing the object's displayed text. */
  text?: string
  /** Raw field writes depend only on identity and the written fields, not placement. */
  batchIndependent?: boolean
}

/**
 * What one agent name of a type stands for (as the Rust `AgentName`): one stored path, an object
 * whose members are stored paths, or a list whose items are stored paths.
 */
export type AgentName = string | Record<string, string> | string[]

/** The stored paths an agent name stands for (as the Rust `AgentName::stored`). */
function agentNameStored(agent: AgentName): string[] {
  if (typeof agent === 'string') return [agent]
  if (Array.isArray(agent)) return [...agent]
  return sortedKeys(agent).map((member) => agent[member])
}

/** One agent name as written: a string, an object of strings, or a list of strings. */
function readAgentName(ty: string, name: string, raw: unknown): AgentName {
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw) && raw.every((path) => typeof path === 'string')) return [...raw] as string[]
  if (isRecord(raw) && Object.values(raw).every((path) => typeof path === 'string')) {
    const members: Record<string, string> = {}
    for (const member of sortedKeys(raw)) setKey(members, member, raw[member] as string)
    return members
  }
  throw errors.schema(`type \`${ty}\`: agent name \`${name}\` stands for stored paths of the type's fields`)
}

/**
 * Checks one of a type's agent names, as the Rust `check_agent_name`: each stored path is a field
 * of the type, or a member path inside one of its `json` fields, no stored path is named twice,
 * and the name is no field of the type unless it is a member path inside that field whose stored
 * paths are all in the same field (`kind.start` for `kind.a`).
 */
function checkAgentName(ty: string, def: TypeDef, name: string, agent: AgentName): void {
  const bad = (reason: string) => errors.schema(`type \`${ty}\`: agent name \`${name}\` ${reason}`)
  const stored = agentNameStored(agent)
  if (stored.length === 0) throw bad('stands for no stored member')
  const word = (text: string) => text !== '' && text.split('.').every((part) => part !== '' && !part.startsWith('$') && !part.startsWith('~'))
  if (!word(name)) throw bad('is no path of names')
  const seen = new Set<string>()
  for (const path of stored) {
    const dot = path.indexOf('.')
    const field = dot < 0 ? path : path.slice(0, dot)
    if (!Object.hasOwn(def.fields, field)) throw bad(`names \`${path}\`, and the type has no field \`${field}\``)
    if (!word(path) || (dot >= 0 && def.fields[field].kind !== 'json')) throw bad(`names \`${path}\`: a field of the type, or a member path inside one of its json fields`)
    if (seen.has(path)) throw bad(`names \`${path}\` twice`)
    seen.add(path)
  }
  const root = name.split('.')[0]
  if (Object.hasOwn(def.fields, root)) {
    const inside = name.includes('.') && stored.every((path) => path.split('.')[0] === root && path.includes('.'))
    if (!inside) throw bad(`is the type's field \`${root}\`: an agent name is a name of its own, or a member path inside the field it renames in`)
  }
}

/** Checks a type's agent names, `agentNamesBy` and `agentPrecision`, as the Rust `Schema::check`. */
function checkAgentNames(ty: string, def: TypeDef): void {
  for (const name of sortedKeys(def.agentNames ?? {})) checkAgentName(ty, def, name, (def.agentNames ?? {})[name])
  const by = def.agentNamesBy
  if (by !== undefined) {
    const dot = by.member.indexOf('.')
    const name = dot < 0 ? by.member : by.member.slice(0, dot)
    const field = Object.hasOwn(def.fields, name) ? def.fields[name] : undefined
    const fits = field !== undefined && (dot >= 0 ? field.kind === 'json' : field.kind === 'enum' || field.kind === 'string')
    if (!fits || Object.keys(by.names).length === 0) {
      throw errors.schema(`type \`${ty}\`: \`agentNamesBy.member\` \`${by.member}\` names no enum or string field of the type, nor a member of one of its json fields, or it gives no names`)
    }
    for (const word of sortedKeys(by.names)) for (const name of sortedKeys(by.names[word])) checkAgentName(ty, def, name, by.names[word][name])
  }
  for (const path of sortedKeys(def.agentPrecision ?? {})) {
    const dot = path.indexOf('.')
    const name = dot < 0 ? path : path.slice(0, dot)
    const field = Object.hasOwn(def.fields, name) ? def.fields[name] : undefined
    const fits = field !== undefined && (dot < 0 ? field.kind === 'number' || field.kind === 'json' : field.kind === 'json' && path.slice(dot + 1).split('.').every((part) => part !== ''))
    if (!fits) throw errors.schema(`type \`${ty}\`: \`agentPrecision\` \`${path}\` names no number or json field of the type, nor a member path inside a json field`)
  }
}

/** One derived value a type declares: what it says, for the agent (as the Rust `DerivedDef`). */
export interface DerivedDef {
  description?: string
  premiseOnly?: boolean
  onDemand?: boolean
}

/**
 * `{ field, prefix?, parent? }`: an object of the type is named at the tool interface by `prefix`
 * and the value of its read-only `integer` or `string` `field` (`item:` and `10` give `item:10`),
 * after its `parent`'s tool id and a `/` when the type's values are unique only within a parent
 * (`story:11/table:2`). `field` {@link OWN_ID} (`"$id"`) names the object by its own object id
 * (`thread:` and the thread's id), for a type whose objects have no number of their own. As the
 * Rust `ToolIdDef`.
 */
export interface ToolIdDef {
  field: string
  prefix: string
  /** The type whose object holds an object of this type in a `list`, `tree`, or `ref` field. */
  parent?: string
  /**
   * A prefix chosen by a word the object holds (`{ member: "data.kind", prefixes: { layer: "layer:" } }`):
   * the word's prefix, else `prefix`. As the Rust `PrefixBy`.
   */
  prefixBy?: { member: string; prefixes: Record<string, string> }
}

/** The `toolId` field that is the object's own object id, not a field of its type (as the Rust `OWN_ID`). */
export const OWN_ID = '$id'

/** The longest tool-id prefix a schema declares. */
const MAX_PREFIX = 32

/** Why `prefix` cannot start a tool id, or `null` when it can (as the Rust `bad_prefix`). */
function badPrefix(prefix: string): string | null {
  if (prefix === '') return null
  if (prefix.length > MAX_PREFIX) return 'a prefix has at most 32 characters'
  if (!/^[A-Za-z]/.test(prefix)) return 'a prefix starts with a letter'
  if (!/^[A-Za-z0-9_:/-]*$/.test(prefix)) return 'a prefix holds ASCII letters, digits, `_`, `-`, `:`, and `/` only'
  return null
}

/** Whether any type declares a tool id (rule OM9). */
export const hasToolIds = (schema: Schema): boolean => Object.values(schema.types).some((def) => def.toolId !== undefined)

/** `{ field: <an enum field of the type>, values }`: the objects holding one of the values are read-only. */
export interface ReadOnlyWhen {
  field: string
  values: string[]
}

/**
 * Whether the object model may not write an object of type `def` (rule OM8). `field` answers a
 * register's value (for `readOnlyWhen`).
 */
export function objectReadOnly(def: TypeDef, field: (name: string) => unknown): boolean {
  if (def.readOnly) return true
  const when = def.readOnlyWhen
  if (when === undefined) return false
  const value = field(when.field)
  return typeof value === 'string' && when.values.includes(value)
}

/** A kit's document schema (`model/schema.json` in its package). Built by `parseSchema`, which checks it. */
export interface Schema {
  readonly kdm: number
  readonly kit: string
  readonly schemaVersion: number
  readonly root: string
  readonly types: Readonly<Record<string, TypeDef>>
  /**
   * The kit's own value shapes (M31), by name, that a `type` anywhere in the schema may name
   * (as the Rust `Schema::definitions`): a name without `.`, or after the kit's name and a `.`.
   */
  readonly definitions?: Readonly<Record<string, MemberDef>>
  /**
   * The units of the kit's domain (M29, M31), by name, that a `unit` may name beside {@link UNITS}
   * (as the Rust `Schema::units`): a word of ASCII letters, digits and `_`, never one of `UNITS`.
   */
  readonly units?: Readonly<Record<string, UnitDef>>
}

const EXPANDS: readonly string[] = ['after', 'before', 'both', 'none']
const KINDS: readonly string[] = ['string', 'number', 'integer', 'boolean', 'enum', 'json', 'blob', 'ref', 'text', 'list', 'tree', 'map']
const CONTAINERS: readonly FieldKind[] = ['text', 'list', 'tree', 'map']
const TAKES_OF: readonly FieldKind[] = ['ref', 'list', 'tree']

export const isContainer = (kind: FieldKind): boolean => CONTAINERS.includes(kind)

/** Keys in the order the Rust crate visits them (`BTreeMap`: code point order), whatever JavaScript's own order. */
export const sortedKeys = (value: object): string[] => Object.keys(value).sort(compareKeys)

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

const isU32 = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_U32

/** Refuses keys outside `allowed`, as the Rust parser does (`deny_unknown_fields`). */
function onlyKeys(where: string, value: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw errors.schema(`${where}: unknown field \`${key}\``)
  }
}

/** Whether a name may be a `type`: a shared type's, or a definition of the schema being read; or a `unit`: one of `UNITS`, or the schema's. */
type Known = (name: string) => boolean

const isUnit: Known = (unit) => UNITS.includes(unit)

/** Why a `unit` is refused, as the Rust `unknown_unit`. */
const unknownUnit = (unit: unknown): string => `\`unit\` \`${String(unit)}\` is none of ${UNITS.join(', ')} nor a unit the schema declares in \`units\``

/** The keys with which a `json` field describes its whole value (M31), as a member's. */
const WHOLE_VALUE_KEYS = ['valueKind', 'const', 'format', 'minLength', 'maxLength', 'items', 'tuple', 'oneOf', 'tag', 'variants'] as const

/** One field definition as written, checked for shape only. */
function readField(where: string, raw: unknown, known: Known = isSharedTypeName, units: Known = isUnit): FieldDef {
  if (!isRecord(raw)) throw errors.schema(`${where}: a field definition is an object`)
  onlyKeys(where, raw, ['kind', 'of', 'values', 'optional', 'marks', 'readOnly', 'owns', 'cascade', 'position', 'display', 'sample', 'minimum', 'maximum', 'multipleOf', 'label', 'members', 'type', 'entries', 'prefixes', 'entriesType', 'description', 'unit', 'bookkeeping', 'perWriter', ...WHOLE_VALUE_KEYS])
  if (typeof raw.kind !== 'string' || !KINDS.includes(raw.kind)) throw errors.schema(`${where}: unknown kind \`${String(raw.kind)}\``)
  const field: FieldDef = { kind: raw.kind as FieldKind }
  if (raw.label !== undefined && raw.label !== null) {
    if (typeof raw.label !== 'string') throw errors.schema(`${where}: label is a string`)
    field.label = raw.label
  }
  for (const key of ['minimum', 'maximum', 'multipleOf'] as const) {
    const value = raw[key]
    if (value === undefined || value === null) continue
    if (!['number', 'integer', 'json'].includes(field.kind) || typeof value !== 'number' || !Number.isFinite(value) || (key === 'multipleOf' && value <= 0)) throw errors.schema(`${where}: invalid numeric limit ${key}`)
    field[key] = value
  }
  if (field.minimum !== undefined && field.maximum !== undefined && field.minimum > field.maximum) throw errors.schema(`${where}: minimum exceeds maximum`)
  if (raw.members !== undefined) {
    if (!isRecord(raw.members) || (!['json', 'map'].includes(field.kind) && Object.keys(raw.members).length > 0)) throw errors.schema(`${where}: members requires json or map and an object`)
    field.members = {}
    for (const [name, limits] of Object.entries(raw.members)) {
      if (name.split('.').some((segment) => !/^[^.[\]]+(?:\[\])*$/.test(segment))) throw errors.schema(`${where}: invalid member path ${name}`)
      setKey(field.members, name, readMember(`${where} member \`${name}\``, limits, true, known, units))
    }
  }
  if (raw.type !== undefined && raw.type !== null) {
    if (!['json', 'map'].includes(field.kind)) throw errors.schema(`${where}: only json and map fields take \`type\``)
    field.type = sharedType(where, raw.type, known)
  }
  if (raw.entries !== undefined) {
    if (!isRecord(raw.entries) || field.kind !== 'map') throw errors.schema(`${where}: only map fields take \`entries\`, an object`)
    field.entries = {}
    for (const [key, entry] of Object.entries(raw.entries)) setKey(field.entries, key, readMember(`${where} entry \`${key}\``, entry, false, known, units))
  }
  if (raw.entriesType !== undefined && raw.entriesType !== null) {
    if (field.kind !== 'map') throw errors.schema(`${where}: only map fields take \`entriesType\``)
    field.entriesType = sharedType(where, raw.entriesType, known)
  }
  if (raw.prefixes !== undefined) {
    if (!isRecord(raw.prefixes) || (field.kind !== 'map' && field.kind !== 'json')) throw errors.schema(`${where}: only json and map fields take \`prefixes\`, an object`)
    const prefixes: Record<string, MemberDef> = {}
    for (const prefix of sortedKeys(raw.prefixes)) {
      if (prefix === '') throw errors.schema(`${where}: a prefix in \`prefixes\` is not empty`)
      setKey(prefixes, prefix, readMember(`${where} prefix \`${prefix}\``, raw.prefixes[prefix], field.kind === 'json', known, units))
    }
    if (Object.keys(prefixes).length > 0) field.prefixes = prefixes
  }
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== 'string') throw errors.schema(`${where}: \`description\` is a string`)
    field.description = raw.description
  }
  if (raw.unit !== undefined && raw.unit !== null) {
    if (!['number', 'integer', 'json'].includes(field.kind)) throw errors.schema(`${where}: only number, integer and json fields take \`unit\``)
    if (typeof raw.unit !== 'string' || !units(raw.unit)) throw errors.schema(`${where}: ${unknownUnit(raw.unit)}`)
    field.unit = raw.unit
  }
  const wholeKeys = WHOLE_VALUE_KEYS.filter((key) => raw[key] !== undefined && raw[key] !== null)
  if (wholeKeys.length > 0 && field.kind !== 'json') throw errors.schema(`${where}: only json fields describe their whole value (\`valueKind\`, \`const\`, \`format\`, \`minLength\`, \`maxLength\`, \`items\`, \`tuple\`, \`oneOf\`, \`tag\`, \`variants\`)`)
  if (field.kind === 'json' && (wholeKeys.length > 0 || raw.values !== undefined || field.prefixes !== undefined || field.unit !== undefined)) {
    // Read as one member description, so its keys are checked together as a member's are; with
    // the field's `type`, beside which a `unit` is that of the numbers the type holds.
    const { valueKind, ...rest } = Object.fromEntries(wholeKeys.map((key) => [key, raw[key]]))
    const whole = readMember(where, { ...rest, ...(valueKind !== undefined ? { kind: valueKind } : {}), ...(raw.values !== undefined ? { values: raw.values } : {}), ...(raw.prefixes !== undefined ? { prefixes: raw.prefixes } : {}), ...(field.unit !== undefined ? { unit: field.unit } : {}), ...(field.type !== undefined ? { type: field.type } : {}) }, true, known, units)
    if (whole.kind !== undefined) field.valueKind = whole.kind
    for (const key of ['const', 'format', 'minLength', 'maxLength', 'items', 'tuple', 'oneOf', 'tag', 'variants'] as const) if (whole[key] !== undefined) (field as unknown as Record<string, unknown>)[key] = whole[key]
  }
  if (raw.of !== undefined && raw.of !== null) {
    if (typeof raw.of !== 'string') throw errors.schema(`${where}: \`of\` is a type name`)
    field.of = raw.of
  }
  if (raw.values !== undefined) {
    if (!Array.isArray(raw.values) || !raw.values.every((value) => typeof value === 'string')) throw errors.schema(`${where}: \`values\` is a list of strings`)
    field.values = [...raw.values]
  }
  if (raw.optional !== undefined) {
    if (typeof raw.optional !== 'boolean') throw errors.schema(`${where}: \`optional\` is a boolean`)
    field.optional = raw.optional
  }
  if (raw.marks !== undefined) {
    if (!isRecord(raw.marks)) throw errors.schema(`${where}: \`marks\` is an object of mark definitions`)
    const marks: Record<string, MarkDef> = {}
    for (const key of sortedKeys(raw.marks)) {
      const mark = raw.marks[key]
      if (!isRecord(mark)) throw errors.schema(`${where} mark \`${key}\`: a mark definition is an object`)
      if (typeof mark.expand !== 'string' || !EXPANDS.includes(mark.expand)) throw errors.schema(`${where} mark \`${key}\`: \`expand\` is after, before, both, or none`)
      const { expand, ...value } = mark
      if (value.optional === true || value.nullable === true) throw errors.schema(`${where} mark \`${key}\`: a mark is never \`optional\` or \`nullable\``)
      const read = readMember(`${where} mark \`${key}\``, value, true, known, units)
      if ((read.values ?? []).includes('')) throw errors.schema(`${where} mark \`${key}\`: a mark's \`values\` are words, not empty`)
      setKey(marks, key, { expand: expand as Expand, ...read })
    }
    field.marks = marks
  }
  if (raw.readOnly !== undefined) {
    if (typeof raw.readOnly !== 'boolean') throw errors.schema(`${where}: \`readOnly\` is a boolean`)
    if (raw.readOnly) field.readOnly = true
  }
  if (raw.owns !== undefined) {
    if (typeof raw.owns !== 'boolean') throw errors.schema(`${where}: \`owns\` is a boolean`)
    if (raw.owns) field.owns = true
  }
  if (raw.cascade !== undefined) {
    if (typeof raw.cascade !== 'boolean' || (raw.cascade && field.kind !== 'tree')) throw errors.schema(`${where}: cascade requires a tree and a boolean`)
    if (raw.cascade) field.cascade = true
  }
  if (raw.position !== undefined) {
    if (typeof raw.position !== 'boolean') throw errors.schema(`${where}: \`position\` is a boolean`)
    if (raw.position) field.position = true
  }
  if (raw.display !== undefined && raw.display !== null) {
    const display = raw.display
    const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0
    if (!isRecord(display) || display.kind !== 'time' || !positive(display.perSecond) || (display.fps !== undefined && display.fps !== null && !positive(display.fps))) {
      throw errors.schema(`${where}: \`display\` is { kind: "time", perSecond, fps? } with positive numbers`)
    }
    onlyKeys(`${where} display`, display, ['kind', 'perSecond', 'fps'])
    field.display = { kind: 'time', perSecond: display.perSecond as number, ...(positive(display.fps) ? { fps: display.fps as number } : {}) }
  }
  if (raw.sample !== undefined && raw.sample !== null) {
    if (typeof raw.sample !== 'boolean') throw errors.schema(`${where}: \`sample\` is a boolean`)
    field.sample = raw.sample
  }
  if (raw.bookkeeping !== undefined) {
    if (typeof raw.bookkeeping !== 'boolean') throw errors.schema(`${where}: \`bookkeeping\` is a boolean`)
    if (raw.bookkeeping) field.bookkeeping = true
  }
  if (raw.perWriter !== undefined) {
    if (typeof raw.perWriter !== 'boolean') throw errors.schema(`${where}: \`perWriter\` is a boolean`)
    if (raw.perWriter) field.perWriter = true
  }
  return field
}

/**
 * Whether `name` may be a `type` in a kit's schema (M31): one of `SHARED_TYPES`, or a part of one,
 * its name followed by upper camel case segments (`office.Chart.Series`), as the Rust
 * `is_shared_type_name`.
 */
export function isSharedTypeName(name: string): boolean {
  return SHARED_TYPES.includes(name) || SHARED_TYPES.some((shared) => name.startsWith(`${shared}.`) && name.slice(shared.length + 1).split('.').every((segment) => /^[A-Z][A-Za-z0-9]*$/.test(segment)))
}

/** A shared type name or a definition of the schema (M31), or a schema error. */
function sharedType(where: string, name: unknown, known: Known): string {
  if (typeof name !== 'string' || !known(name)) throw errors.schema(`${where}: \`type\` names no shared type (one of ${SHARED_TYPES.join(', ')}) nor a definition of the schema`)
  return name
}

/**
 * Why `name` cannot name one of a schema's definitions (M31), or `null`, as the Rust
 * `bad_definition_name`: a word of ASCII letters, digits and `_` starting with a letter, alone or
 * after the kit's name and a `.`; never in a shared type's namespace.
 */
function badDefinitionName(name: string, kit: string): string | null {
  if (SHARED_TYPES.some((shared) => name.startsWith(`${shared.split('.')[0]}.`))) return 'a definition is not named in a shared type\'s namespace (`office.`, `kdm.`)'
  const own = name.startsWith(`${kit}.`) ? name.slice(kit.length + 1) : name
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(own)) return 'a definition\'s name is a word of ASCII letters, digits and `_` starting with a letter, alone or after the kit\'s name and a `.`'
  return null
}

/** The kind a description names without resolving a `type`, as the Rust `NumberLimits::implied_kind`. */
export function impliedKind(def: MemberDef): ValueKind | undefined {
  if (def.kind !== undefined) return def.kind
  if (def.const !== undefined) {
    const value = def.const
    if (typeof value === 'string') return 'string'
    if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
    if (typeof value === 'boolean') return 'boolean'
    if (Array.isArray(value)) return 'array'
    return value === null ? 'any' : 'object'
  }
  if ((def.values ?? []).length > 0 || def.format !== undefined || def.minLength !== undefined || def.maxLength !== undefined) return 'string'
  if (Object.keys(def.members ?? {}).length > 0 || Object.keys(def.prefixes ?? {}).length > 0 || def.tag !== undefined) return 'object'
  if (def.items !== undefined || (def.tuple ?? []).length > 0) return 'array'
  if (Object.keys(def.variants ?? {}).length > 0) return 'object'
  if ((def.unit !== undefined && def.type === undefined) || def.minimum !== undefined || def.maximum !== undefined || def.multipleOf !== undefined || def.nullable) return 'number'
  return undefined
}

/** Whether a description gives a shape beyond numeric limits, as the Rust `NumberLimits::shapes`. */
function shapes(def: MemberDef): boolean {
  return (def.kind !== undefined && def.kind !== 'number' && def.kind !== 'integer') || def.const !== undefined || def.format !== undefined || def.minLength !== undefined || def.maxLength !== undefined
    || Object.keys(def.members ?? {}).length > 0 || Object.keys(def.prefixes ?? {}).length > 0 || def.items !== undefined || (def.tuple ?? []).length > 0 || (def.oneOf ?? []).length > 0
    || Object.keys(def.variants ?? {}).length > 0
}

/** One member (`limits` true: numeric limits allowed) or one map entry, as written (M31). */
function readMember(where: string, raw: unknown, limits: boolean, known: Known = isSharedTypeName, units: Known = isUnit): MemberDef {
  if (!isRecord(raw)) throw errors.schema(`${where}: a member is an object`)
  const numericKeys = ['minimum', 'maximum', 'multipleOf', 'nullable']
  onlyKeys(where, raw, [...(limits ? numericKeys : []), 'type', 'unit', 'values', 'optional', 'default', 'description', 'kind', 'const', 'format', 'minLength', 'maxLength', 'members', 'prefixes', 'items', 'tuple', 'oneOf', 'tag', 'variants'])
  const member: MemberDef = {}
  if (limits) {
    const { nullable, minimum, maximum, multipleOf } = raw
    if (nullable !== undefined && typeof nullable !== 'boolean') throw errors.schema(`${where}: nullable is a boolean`)
    const parsed = readField(where, { kind: 'number', minimum, maximum, multipleOf })
    if (nullable === true) member.nullable = true
    for (const key of ['minimum', 'maximum', 'multipleOf'] as const) if (parsed[key] !== undefined) member[key] = parsed[key]
  }
  if (raw.type !== undefined && raw.type !== null) member.type = sharedType(where, raw.type, known)
  if (raw.unit !== undefined && raw.unit !== null) {
    if (typeof raw.unit !== 'string' || !units(raw.unit)) throw errors.schema(`${where}: ${unknownUnit(raw.unit)}`)
    member.unit = raw.unit
  }
  if (raw.values !== undefined) {
    if (!Array.isArray(raw.values) || !raw.values.every((value) => typeof value === 'string')) throw errors.schema(`${where}: \`values\` is a list of words`)
    member.values = [...raw.values]
  }
  if (raw.optional !== undefined) {
    if (typeof raw.optional !== 'boolean') throw errors.schema(`${where}: \`optional\` is a boolean`)
    if (raw.optional) member.optional = true
  }
  if (raw.default !== undefined) member.default = toJson(raw.default, (reason) => errors.schema(`${where}: default ${reason}`))
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== 'string') throw errors.schema(`${where}: \`description\` is a string`)
    member.description = raw.description
  }
  readShape(where, raw, member, known, units)
  return member
}

/** The keys of a member description that give a shape (M31), checked as the Rust `bad_member` checks them. */
function readShape(where: string, raw: Record<string, unknown>, member: MemberDef, known: Known, units: Known): void {
  if (raw.kind !== undefined && raw.kind !== null) {
    if (typeof raw.kind !== 'string' || !VALUE_KINDS.includes(raw.kind)) throw errors.schema(`${where}: \`kind\` is one of ${VALUE_KINDS.join(', ')}`)
    member.kind = raw.kind as ValueKind
  }
  if (raw.const !== undefined && raw.const !== null) member.const = toJson(raw.const, (reason) => errors.schema(`${where}: const ${reason}`))
  if (raw.format !== undefined && raw.format !== null) {
    if (typeof raw.format !== 'string' || !VALUE_FORMATS.includes(raw.format)) throw errors.schema(`${where}: \`format\` is one of ${VALUE_FORMATS.join(', ')}`)
    member.format = raw.format as ValueFormat
  }
  for (const key of ['minLength', 'maxLength'] as const) {
    const value = raw[key]
    if (value === undefined || value === null) continue
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw errors.schema(`${where}: \`${key}\` is a whole number of characters`)
    member[key] = value
  }
  if (member.minLength !== undefined && member.maxLength !== undefined && member.minLength > member.maxLength) throw errors.schema(`${where}: \`minLength\` is at most \`maxLength\``)
  const named = (key: 'members' | 'variants' | 'prefixes'): Record<string, MemberDef> | undefined => {
    const value = raw[key]
    if (value === undefined) return undefined
    if (!isRecord(value)) throw errors.schema(`${where}: \`${key}\` is an object of descriptions`)
    const out: Record<string, MemberDef> = {}
    for (const name of sortedKeys(value)) {
      if (key === 'prefixes' && name === '') throw errors.schema(`${where}: a prefix in \`prefixes\` is not empty`)
      setKey(out, name, readMember(`${where} \`${name}\``, value[name], true, known, units))
    }
    return Object.keys(out).length > 0 ? out : undefined
  }
  const list = (key: 'tuple' | 'oneOf'): MemberDef[] | undefined => {
    const value = raw[key]
    if (value === undefined) return undefined
    if (!Array.isArray(value)) throw errors.schema(`${where}: \`${key}\` is a list of descriptions`)
    return value.length > 0 ? value.map((item) => readMember(`${where} \`[]\``, item, true, known, units)) : undefined
  }
  const members = named('members')
  if (members) member.members = members
  const prefixes = named('prefixes')
  if (prefixes) member.prefixes = prefixes
  if (raw.items !== undefined && raw.items !== null) member.items = readMember(`${where} \`[]\``, raw.items, true, known, units)
  const tuple = list('tuple')
  if (tuple) member.tuple = tuple
  const oneOf = list('oneOf')
  if (oneOf) member.oneOf = oneOf
  if (raw.tag !== undefined && raw.tag !== null) {
    if (typeof raw.tag !== 'string') throw errors.schema(`${where}: \`tag\` is a member name`)
    member.tag = raw.tag
  }
  const variants = named('variants')
  if (variants) member.variants = variants
  if (member.tag !== undefined && member.variants === undefined) throw errors.schema(`${where}: \`tag\` names the member that picks one of \`variants\``)
  if (member.items !== undefined && member.tuple !== undefined) throw errors.schema(`${where}: an array is described by \`items\` or by \`tuple\`, not both`)
  if (member.oneOf?.length === 1) throw errors.schema(`${where}: \`oneOf\` lists two or more alternatives`)
  const objecty = member.members !== undefined || member.prefixes !== undefined || member.tag !== undefined
  const arrayish = member.items !== undefined || member.tuple !== undefined
  const stringy = (member.values ?? []).length > 0 || member.format !== undefined || member.minLength !== undefined || member.maxLength !== undefined
  const clash = member.kind === undefined || member.kind === 'any'
    ? Number(objecty) + Number(arrayish) + Number(stringy) > 1
    : member.kind === 'object' ? arrayish || stringy
      : member.kind === 'array' ? objecty || stringy
        : member.kind === 'string' ? objecty || arrayish
          : objecty || arrayish || stringy
  if (clash) throw errors.schema(`${where}: \`kind\`, \`members\`, \`items\`, \`tuple\`, \`values\` and \`format\` describe one kind of value`)
  const kinds: string[] = []
  for (const alternative of member.oneOf ?? []) {
    const kind = impliedKind(alternative)
    if (kind === undefined) continue
    const general = kind === 'integer' ? 'number' : kind
    if (kinds.includes(general) || general === 'any') throw errors.schema(`${where}: \`oneOf\` alternatives are of different kinds of value`)
    kinds.push(general)
  }
}

/** Whether a member or mark description says what its value is (M31), as the Rust `NumberLimits::says_what`. */
export function saysWhat(def: MemberDef | MarkDef): boolean {
  return def.type !== undefined || def.unit !== undefined || (def.values ?? []).length > 0 || def.minimum !== undefined || def.maximum !== undefined || def.multipleOf !== undefined || shapes(def)
}

/** A `json` field's whole value as one member description (M31), as the Rust `FieldDef::value_description`. */
export function fieldValueDescription(field: FieldDef): MemberDef {
  if (field.kind !== 'json') return {}
  const out: MemberDef = {}
  if (field.valueKind !== undefined) out.kind = field.valueKind
  for (const key of ['const', 'format', 'minLength', 'maxLength', 'unit', 'values', 'items', 'tuple', 'oneOf', 'tag', 'variants', 'prefixes', 'description'] as const) if (field[key] !== undefined) (out as unknown as Record<string, unknown>)[key] = field[key]
  return out
}

/** Whether a field says what its value is (M31), as the Rust `FieldDef::is_described`. */
export function fieldDescribed(field: FieldDef): boolean {
  const has = (value: object | undefined) => Object.keys(value ?? {}).length > 0
  if (field.kind === 'json') return field.type !== undefined || has(field.members) || saysWhat(fieldValueDescription(field))
  if (field.kind === 'map') return field.type !== undefined || has(field.members) || has(field.entries) || has(field.prefixes) || field.entriesType !== undefined
  return true
}

/**
 * The values whose shape `schema` does not describe (M31): `Type.field` for a `json` or `map`
 * field that says nothing of its value (`fieldDescribed`), and
 * `Type.field mark key` for a mark that says neither its `type` nor what its value is
 * (`saysWhat`). A report, not an error.
 */
export function undescribed(schema: Schema): string[] {
  const out: string[] = []
  for (const ty of sortedKeys(schema.types)) {
    const fields = schema.types[ty]?.fields ?? {}
    for (const name of sortedKeys(fields)) {
      const field = fields[name]
      if (!field) continue
      if (!fieldDescribed(field)) out.push(`${ty}.${name}`)
      for (const key of sortedKeys(field.marks ?? {})) if (!saysWhat(field.marks?.[key] ?? {})) out.push(`${ty}.${name} mark ${key}`)
    }
  }
  return out
}

function badMarkKey(key: string): string | null {
  if (key === '') return 'a mark key is not empty'
  if (key.startsWith('$')) return 'names starting with `$` are reserved'
  if (key.includes(':')) return 'a mark key holds no `:`'
  if (key === '__proto__') return '`__proto__` is not a mark key'
  return null
}

/** Whether `def` is a `text` field that declares marks. */
export const hasMarks = (def: FieldDef): boolean => def.kind === 'text' && def.marks !== undefined && Object.keys(def.marks).length > 0

/** The schema as written, checked for shape only: what the Rust crate's deserialization accepts. */
function readSchema(raw: unknown): Schema {
  if (!isRecord(raw)) throw errors.schema('a schema is a JSON object')
  onlyKeys('schema', raw, ['kdm', 'kit', 'schemaVersion', 'root', 'types', 'definitions', 'units'])
  if (!isU32(raw.kdm)) throw errors.schema('`kdm` is required and is a whole number')
  if (typeof raw.kit !== 'string') throw errors.schema('`kit` is required and is a string')
  if (!isU32(raw.schemaVersion)) throw errors.schema('`schemaVersion` is required and is a whole number')
  if (typeof raw.root !== 'string') throw errors.schema('`root` is required and is a string')
  if (!isRecord(raw.types)) throw errors.schema('`types` is required and is an object')
  const declaredTypes = raw.types
  if (raw.definitions !== undefined && !isRecord(raw.definitions)) throw errors.schema('`definitions` is an object of descriptions')
  const rawDefinitions: Record<string, unknown> = isRecord(raw.definitions) ? raw.definitions : {}
  const known: Known = (name) => isSharedTypeName(name) || Object.hasOwn(rawDefinitions, name)
  if (raw.units !== undefined && !isRecord(raw.units)) throw errors.schema('`units` is an object of unit definitions')
  const rawUnits: Record<string, unknown> = isRecord(raw.units) ? raw.units : {}
  const declaredUnits: Record<string, UnitDef> = {}
  for (const name of sortedKeys(rawUnits)) {
    if (UNITS.includes(name)) throw errors.schema(`unit \`${name}\`: an M29 unit is every schema's; \`units\` declares the kit's own`)
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw errors.schema(`unit \`${name}\`: a unit's name is a word of ASCII letters, digits and \`_\` starting with a letter`)
    const unit = rawUnits[name]
    if (!isRecord(unit)) throw errors.schema(`unit \`${name}\`: a unit definition is an object`)
    onlyKeys(`unit \`${name}\``, unit, ['description'])
    if (unit.description !== undefined && unit.description !== null && typeof unit.description !== 'string') throw errors.schema(`unit \`${name}\`: \`description\` is a string`)
    setKey(declaredUnits, name, typeof unit.description === 'string' ? { description: unit.description } : {})
  }
  const units: Known = (unit) => isUnit(unit) || Object.hasOwn(declaredUnits, unit)
  const definitions: Record<string, MemberDef> = {}
  for (const name of sortedKeys(rawDefinitions)) {
    const reason = badDefinitionName(name, raw.kit)
    if (reason !== null) throw errors.schema(`definition \`${name}\`: ${reason}`)
    if (Object.hasOwn(declaredTypes, name)) throw errors.schema(`definition \`${name}\`: an object type has that name; a value shape takes another`)
    setKey(definitions, name, readMember(`definition \`${name}\``, rawDefinitions[name], true, known, units))
  }
  const types: Record<string, TypeDef> = {}
  for (const ty of sortedKeys(raw.types)) {
    const def = raw.types[ty]
    if (!isRecord(def)) throw errors.schema(`type \`${ty}\` is an object`)
    onlyKeys(`type \`${ty}\``, def, ['fields', 'projected', 'projectedOps', 'batchOps', 'creation', 'readOnly', 'readOnlyWhen', 'toolId', 'pathName', 'label', 'derived', 'text', 'batchIndependent', 'moveConsequences', 'structuralConsequences', 'agentNames', 'agentPrecision', 'agentNamesBy'])
    if (!isRecord(def.fields)) throw errors.schema(`type \`${ty}\` needs \`fields\``)
    const fields: Record<string, FieldDef> = {}
    for (const name of sortedKeys(def.fields)) setKey(fields, name, readField(`\`${ty}.${name}\``, def.fields[name], known, units))
    const out: TypeDef = { fields }
    if (def.projected !== undefined) {
      if (typeof def.projected !== 'boolean') throw errors.schema(`type \`${ty}\`: projected is a boolean`)
      if (def.projected) out.projected = true
    }
    if (def.projectedOps !== undefined) {
      if (!out.projected || !isRecord(def.projectedOps)) throw errors.schema(`type \`${ty}\`: projectedOps requires projected:true`)
      const mappings: NonNullable<TypeDef['projectedOps']> = {}
      for (const [op, mapping] of Object.entries(def.projectedOps)) {
        if (!op || !isRecord(mapping) || typeof mapping.command !== 'string' || !mapping.command
          || Object.keys(mapping).some(key => !['command', 'params'].includes(key))
          || (mapping.params !== undefined && (!isRecord(mapping.params) || Object.entries(mapping.params).some(([name, path]) => !name || typeof path !== 'string' || path.split('.').some(part => !part))))) {
          throw errors.schema(`type \`${ty}\`: projectedOps needs an operation, command and parameter paths`)
        }
        setKey(mappings, op, { command: mapping.command, ...(isRecord(mapping.params) ? { params: { ...mapping.params } as Record<string, string> } : {}) })
      }
      if (Object.keys(mappings).length) out.projectedOps = mappings
    }
    if (def.structuralConsequences !== undefined) {
      const rules = def.structuralConsequences
      if (!Array.isArray(rules) || rules.some(rule => !isRecord(rule)
        || Object.keys(rule).some(key => !['container', 'on', 'fields'].includes(key))
        || typeof rule.container !== 'string' || !Object.hasOwn(declaredTypes, rule.container)
        || !Array.isArray(rule.on) || !rule.on.length || rule.on.some((action: unknown) => !['create', 'delete', 'move', 'rename'].includes(action as string)
          && !(action === 'set' && Object.values(declaredTypes).some(type => isRecord(type) && type.projected === true)))
        || !Array.isArray(rule.fields) || !rule.fields.length || rule.fields.some((path: unknown) => typeof path !== 'string'
          || path.split('.').some(part => !part) || !fields[path.split('.')[0]]
          || (path.includes('.') && !['json', 'map'].includes(fields[path.split('.')[0]].kind)))
      )) throw errors.schema(`type \`${ty}\`: structuralConsequences needs a declared container, structural actions and stored field paths`)
      if (rules.length) out.structuralConsequences = rules.map(rule => ({ container: rule.container, on: [...rule.on], fields: [...rule.fields] }))
    }
    if (def.moveConsequences !== undefined) {
      if (!Array.isArray(def.moveConsequences) || def.moveConsequences.some((path: unknown) => {
        if (typeof path !== 'string' || path.split('.').some(part => !part)) return true
        const field = fields[path.split('.')[0]]
        return !field?.position || (path.includes('.') && field.kind !== 'json')
      })) throw errors.schema(`type \`${ty}\`: moveConsequences must name position fields or their JSON members`)
      if (def.moveConsequences.length) out.moveConsequences = [...def.moveConsequences] as string[]
    }
    if (def.creation !== undefined) {
      if (!isRecord(def.creation)) throw errors.schema('creation is an object')
      onlyKeys('creation',def.creation,['fields','command','fixtures'])
      for (const name of ['fields','fixtures']) if (def.creation[name] !== undefined && !isRecord(def.creation[name])) throw errors.schema(`creation.${name} is an object`)
      const command=def.creation.command
      if (command !== undefined) {
        if (!isRecord(command) || typeof command.command !== 'string' || !command.command) throw errors.schema('creation command required')
        onlyKeys('creation command',command,['command','params'])
        if (command.params !== undefined && (!isRecord(command.params) || Object.entries(command.params).some(([name,path])=>!name || typeof path!=='string' || path.split('.').some(part=>!part)))) throw errors.schema('invalid creation command paths')
      }
      out.creation=structuredClone(def.creation) as TypeDef['creation']
    }
    if (def.batchOps !== undefined) {
      if (!isRecord(def.batchOps)) throw errors.schema(`type \`${ty}\`: batchOps is a mapping`)
      const mappings: NonNullable<TypeDef['batchOps']> = {}
      for (const [op, mapping] of Object.entries(def.batchOps)) {
        if (!op || !isRecord(mapping)) throw errors.schema('invalid batchOps operation')
        if (mapping.direct === true) {
          onlyKeys('direct batchOps', mapping, ['direct'])
          mappings[op] = { direct: true }
        } else {
          onlyKeys('command batchOps', mapping, ['command', 'params'])
          if (typeof mapping.command !== 'string' || !mapping.command || (mapping.params !== undefined && (!isRecord(mapping.params) || Object.entries(mapping.params).some(([name, path]) => !name || typeof path !== 'string' || path.split('.').some((part) => !part))))) throw errors.schema('invalid batchOps command')
          mappings[op] = { command: mapping.command, params: mapping.params as Record<string, string> | undefined }
        }
      }
      out.batchOps = mappings
    }
    if (def.batchIndependent !== undefined) {
      if (typeof def.batchIndependent !== 'boolean') throw errors.schema(`type \`${ty}\`: \`batchIndependent\` is a boolean`)
      if (def.batchIndependent) out.batchIndependent = true
    }
    if (def.readOnly !== undefined) {
      if (typeof def.readOnly !== 'boolean') throw errors.schema(`type \`${ty}\`: \`readOnly\` is a boolean`)
      if (def.readOnly) out.readOnly = true
    }
    if (def.readOnlyWhen !== undefined && def.readOnlyWhen !== null) {
      const when = def.readOnlyWhen
      if (!isRecord(when)) throw errors.schema(`type \`${ty}\`: \`readOnlyWhen\` is { field, values }`)
      onlyKeys(`type \`${ty}\` readOnlyWhen`, when, ['field', 'values'])
      if (typeof when.field !== 'string') throw errors.schema(`type \`${ty}\`: \`readOnlyWhen.field\` is a field name`)
      if (!Array.isArray(when.values) || !when.values.every((value) => typeof value === 'string')) throw errors.schema(`type \`${ty}\`: \`readOnlyWhen.values\` is a list of strings`)
      out.readOnlyWhen = { field: when.field, values: [...when.values] }
    }
    if (def.toolId !== undefined && def.toolId !== null) {
      const tool = def.toolId
      if (!isRecord(tool)) throw errors.schema(`type \`${ty}\`: \`toolId\` is { field, prefix?, parent? }`)
      onlyKeys(`type \`${ty}\` toolId`, tool, ['field', 'prefix', 'parent', 'prefixBy'])
      if (typeof tool.field !== 'string') throw errors.schema(`type \`${ty}\`: \`toolId.field\` is a field name`)
      if (tool.prefix !== undefined && typeof tool.prefix !== 'string') throw errors.schema(`type \`${ty}\`: \`toolId.prefix\` is a string`)
      if (tool.parent !== undefined && tool.parent !== null && typeof tool.parent !== 'string') throw errors.schema(`type \`${ty}\`: \`toolId.parent\` is a type name`)
      let prefixBy: ToolIdDef['prefixBy']
      if (tool.prefixBy !== undefined && tool.prefixBy !== null) {
        const by = tool.prefixBy
        if (!isRecord(by) || typeof by.member !== 'string' || !isRecord(by.prefixes) || !Object.values(by.prefixes).every((prefix) => typeof prefix === 'string')) {
          throw errors.schema(`type \`${ty}\`: \`toolId.prefixBy\` is { member, prefixes: { <word>: <prefix> } }`)
        }
        onlyKeys(`type \`${ty}\` toolId.prefixBy`, by, ['member', 'prefixes'])
        prefixBy = { member: by.member, prefixes: by.prefixes as Record<string, string> }
      }
      out.toolId = { field: tool.field, prefix: typeof tool.prefix === 'string' ? tool.prefix : '', ...(typeof tool.parent === 'string' ? { parent: tool.parent } : {}), ...(prefixBy ? { prefixBy } : {}) }
    }
    if (def.pathName !== undefined && def.pathName !== null) {
      const path = def.pathName
      const kind = typeof path === 'string' ? fields[path.split('.')[0]]?.kind : undefined
      const fits = kind === 'json' || ((kind === 'string' || kind === 'enum') && typeof path === 'string' && !path.includes('.'))
      if (typeof path !== 'string' || !fits) throw errors.schema(`type \`${ty}\`: \`pathName\` \`${String(path)}\` names no string or enum field, nor a member of a json field`)
      out.pathName = path
    }
    for (const name of ['label', 'text'] as const) if (def[name] !== undefined && def[name] !== null) {
      const path = def[name]
      const kind = typeof path === 'string' ? fields[path.split('.')[0]]?.kind : undefined
      const fits = kind === 'json' || ((kind === 'string' || kind === 'text' || kind === 'enum') && typeof path === 'string' && !path.includes('.'))
      if (typeof path !== 'string' || !fits) throw errors.schema(`type \`${ty}\`: \`${name}\` \`${String(path)}\` names no string, text or enum field, nor a member of a json field`)
      out[name] = path
    }
    if (def.agentNames !== undefined && def.agentNames !== null) {
      if (!isRecord(def.agentNames)) throw errors.schema(`type \`${ty}\`: \`agentNames\` is an object of names`)
      const names: NonNullable<TypeDef['agentNames']> = {}
      for (const name of sortedKeys(def.agentNames)) setKey(names, name, readAgentName(ty, name, def.agentNames[name]))
      out.agentNames = names
    }
    if (def.agentNamesBy !== undefined && def.agentNamesBy !== null) {
      const by = def.agentNamesBy
      const shape = `type \`${ty}\`: \`agentNamesBy\` is { member, names: { <word>: { <name>: <stored path(s)> } } }`
      if (!isRecord(by) || typeof by.member !== 'string' || !isRecord(by.names)) throw errors.schema(shape)
      onlyKeys(`type \`${ty}\` agentNamesBy`, by, ['member', 'names'])
      const words: Record<string, Record<string, AgentName>> = {}
      for (const word of sortedKeys(by.names)) {
        const names = by.names[word]
        if (!isRecord(names)) throw errors.schema(shape)
        const read: Record<string, AgentName> = {}
        for (const name of sortedKeys(names)) setKey(read, name, readAgentName(ty, name, names[name]))
        setKey(words, word, read)
      }
      out.agentNamesBy = { member: by.member, names: words }
    }
    if (def.agentPrecision !== undefined && def.agentPrecision !== null) {
      const precision = def.agentPrecision
      if (!isRecord(precision) || !Object.values(precision).every((kind) => kind === 'f32' || kind === 'byte')) {
        throw errors.schema(`type \`${ty}\`: \`agentPrecision\` is { <stored path>: "f32" | "byte" }`)
      }
      out.agentPrecision = { ...precision } as Record<string, 'f32' | 'byte'>
    }
    if (def.derived !== undefined && def.derived !== null) {
      if (!isRecord(def.derived)) throw errors.schema(`type \`${ty}\`: \`derived\` is an object of names`)
      const derived: Record<string, DerivedDef> = {}
      for (const name of sortedKeys(def.derived)) {
        if (!/^[A-Za-z0-9_]+$/.test(name)) throw errors.schema(`type \`${ty}\`: derived \`${name}\` is no name (ASCII letters, digits and \`_\`)`)
        const one = def.derived[name]
        if (!isRecord(one)) throw errors.schema(`type \`${ty}\`: derived \`${name}\` is { description? }`)
        onlyKeys(`type \`${ty}\` derived \`${name}\``, one, ['description', 'premiseOnly', 'onDemand'])
        if (one.description !== undefined && typeof one.description !== 'string') throw errors.schema(`type \`${ty}\`: derived \`${name}\`.description is a string`)
        if (one.premiseOnly !== undefined && typeof one.premiseOnly !== 'boolean') throw errors.schema(`type \`${ty}\`: derived \`${name}\`.premiseOnly is a boolean`)
        if (one.onDemand !== undefined && typeof one.onDemand !== 'boolean') throw errors.schema(`type \`${ty}\`: derived \`${name}\`.onDemand is a boolean`)
        if (one.onDemand && !one.premiseOnly) throw errors.schema(`type \`${ty}\`: onDemand derived facts require premiseOnly`)
        setKey(derived, name, { ...(typeof one.description === 'string' ? { description: one.description } : {}), ...(one.premiseOnly ? { premiseOnly: true } : {}), ...(one.onDemand ? {onDemand:true} : {}) })
      }
      if (Object.keys(derived).length > 0) out.derived = derived
    }
    setKey(types, ty, out)
  }
  return { kdm: raw.kdm, kit: raw.kit, schemaVersion: raw.schemaVersion, root: raw.root, types, ...(Object.keys(definitions).length > 0 ? { definitions } : {}), ...(Object.keys(declaredUnits).length > 0 ? { units: declaredUnits } : {}) }
}

/** The rules of the Rust `Schema::check`, in the same order. */
function checkSchema(schema: Schema): void {
  if (schema.kdm !== KDM_VERSION) throw errors.schema(`kdm ${schema.kdm} is not supported; this build reads ${KDM_VERSION}`)
  if (!Object.hasOwn(schema.types, schema.root)) throw errors.schema(`root type \`${schema.root}\` is not declared`)
  if (schema.types[schema.root].projected) throw errors.schema('the root type cannot be projected')
  const expands = new Map<string, Expand>()
  for (const ty of sortedKeys(schema.types)) {
    if (ty.startsWith('$')) throw errors.schema(`type \`${ty}\`: names starting with \`$\` are reserved`)
    const def = schema.types[ty]
    const when = def.readOnlyWhen
    if (when !== undefined) {
      if (def.readOnly) throw errors.schema(`type \`${ty}\`: \`readOnly\` and \`readOnlyWhen\` exclude each other`)
      if (!Object.hasOwn(def.fields, when.field)) throw errors.schema(`type \`${ty}\`: \`readOnlyWhen\` names undeclared field \`${when.field}\``)
      const field = def.fields[when.field]
      if (field.kind !== 'enum') throw errors.schema(`type \`${ty}\`: \`readOnlyWhen\` names \`${when.field}\`, which is not an enum`)
      if (when.values.length === 0) throw errors.schema(`type \`${ty}\`: \`readOnlyWhen\` needs \`values\``)
      const stray = when.values.find((value) => !(field.values ?? []).includes(value))
      if (stray !== undefined) throw errors.schema(`type \`${ty}\`: \`readOnlyWhen\` value \`${stray}\` is not a value of \`${ty}.${when.field}\``)
    }
    if (def.toolId !== undefined) checkToolId(schema, ty, def.toolId)
    checkAgentNames(ty, def)
    for (const name of sortedKeys(def.fields)) {
      const field = def.fields[name]
      if (name.startsWith('$') || name.startsWith('~')) throw errors.schema(`\`${ty}.${name}\`: names starting with \`$\` or \`~\` are reserved`)
      const takesOf = TAKES_OF.includes(field.kind)
      const typedMap = field.kind === 'map' && field.owns === true
      if (field.of !== undefined && !takesOf && !typedMap) throw errors.schema(`\`${ty}.${name}\`: only ref, list, and tree fields take \`of\``)
      if (field.owns && (field.kind === 'list' || field.kind === 'tree')) {
        throw errors.schema(`\`${ty}.${name}\`: only ref fields take \`owns\` (list and tree fields always own their items)`)
      }
      if (field.owns && field.kind !== 'ref' && field.kind !== 'map') throw errors.schema(`\`${ty}.${name}\`: only ref and map fields take \`owns\``)
      if (field.bookkeeping && (field.kind === 'list' || field.kind === 'tree' || field.owns)) {
        throw errors.schema(`\`${ty}.${name}\`: only fields that hold a value take \`bookkeeping\` (not list or tree fields, nor a ref or map declared \`owns\`)`)
      }
      if (field.perWriter && (field.kind !== 'map' || field.owns)) throw errors.schema(`\`${ty}.${name}\`: only a map that owns nothing takes \`perWriter\``)
      if (field.values?.length && field.kind !== 'enum' && field.kind !== 'json') throw errors.schema(`\`${ty}.${name}\`: only enum fields take \`values\` (and json fields, for a word value)`)
      if (field.kind === 'json') {
        const kind = impliedKind({ ...fieldValueDescription(field), ...(field.type !== undefined ? { type: field.type } : {}) })
        if (Object.keys(field.members ?? {}).length > 0 && kind !== undefined && kind !== 'object' && kind !== 'any') throw errors.schema(`\`${ty}.${name}\`: \`members\` describe an object; the value's own keys describe another kind`)
      }
      if (field.kind === 'enum' && !field.values?.length) throw errors.schema(`\`${ty}.${name}\`: an enum needs \`values\``)
      if (takesOf || (typedMap && field.of !== undefined)) {
        if (field.of === undefined) throw errors.schema(`\`${ty}.${name}\` needs \`of\``)
        if (!Object.hasOwn(schema.types, field.of)) throw errors.schema(`\`${ty}.${name}\` refers to undeclared type \`${field.of}\``)
      }
      const marks = field.marks ?? {}
      const keys = sortedKeys(marks)
      if (keys.length > 0 && field.kind !== 'text') throw errors.schema(`\`${ty}.${name}\`: only text fields take \`marks\``)
      for (const key of keys) {
        const reason = badMarkKey(key)
        if (reason !== null) throw errors.schema(`\`${ty}.${name}\` mark \`${key}\`: ${reason}`)
        const expand = marks[key].expand
        const other = expands.get(key)
        if (other !== undefined && other !== expand) {
          throw errors.schema(`\`${ty}.${name}\` mark \`${key}\` expands \`${expand}\`, but it is declared elsewhere expanding \`${other}\`; a mark key has one expand in a schema`)
        }
        expands.set(key, expand)
      }
    }
  }
}

/** As the Rust `Schema::check_tool_id` (rule OM9). */
function checkToolId(schema: Schema, ty: string, tool: ToolIdDef): void {
  const bad = (reason: string) => errors.schema(`type \`${ty}\`: \`toolId\` ${reason}`)
  const fields = schema.types[ty].fields
  // `$id`: the object's own id, which no one writes.
  if (tool.field !== OWN_ID) {
    if (!Object.hasOwn(fields, tool.field)) throw bad(`names undeclared field \`${tool.field}\``)
    const field = fields[tool.field]
    if (field.kind !== 'integer' && field.kind !== 'string') throw bad(`names \`${tool.field}\`, which is not an integer or a string`)
    if (!field.readOnly) throw bad(`names \`${tool.field}\`, which is not \`readOnly\`: only the kit writes an object's tool id`)
  }
  const reason = badPrefix(tool.prefix)
  if (reason !== null) throw bad(`prefix \`${tool.prefix}\`: ${reason}`)
  if (tool.prefixBy !== undefined) {
    const member = tool.prefixBy.member
    const root = member.split('.')[0]
    const def = Object.hasOwn(fields, root) ? fields[root] : undefined
    const fits = def !== undefined && (member.includes('.') ? def.kind === 'json' : def.kind === 'enum' || def.kind === 'string')
    if (!fits) throw bad(`\`prefixBy.member\` \`${member}\` names no enum or string field of the type, nor a member of one of its json fields`)
    const chosen = Object.entries(tool.prefixBy.prefixes)
    if (chosen.length === 0) throw bad('`prefixBy.prefixes` names no word')
    for (const [word, prefix] of chosen) {
      if (prefix === '' || prefix === tool.prefix) throw bad(`\`prefixBy\` gives \`${word}\` the prefix \`${prefix}\`: a prefix of its own, not the type's`)
      const why = badPrefix(prefix)
      if (why !== null) throw bad(`prefix \`${prefix}\`: ${why}`)
    }
    if (tool.parent !== undefined) throw bad('takes `prefixBy` or `parent`, not both')
  }
  const parent = tool.parent
  if (parent === undefined) return
  if (!Object.hasOwn(schema.types, parent)) throw bad(`names undeclared parent type \`${parent}\``)
  const parentDef = schema.types[parent]
  if (parentDef.toolId === undefined) throw bad(`names parent \`${parent}\`, which declares no \`toolId\``)
  if (!Object.values(parentDef.fields).some((field) => (field.kind === 'list' || field.kind === 'tree' || field.kind === 'ref' || (field.kind === 'map' && field.owns)) && field.of === ty)) {
    throw bad(`names parent \`${parent}\`, which has no list, tree, or ref field of \`${ty}\``)
  }
  // A chain of parents that comes back to this type; a loop elsewhere is its own types' error.
  const seen: string[] = []
  let next: string | undefined = parent
  while (next !== undefined) {
    if (next === ty) throw bad(`parent \`${parent}\` leads back to \`${ty}\`: parents form no cycle`)
    if (seen.includes(next)) break
    seen.push(next)
    next = Object.hasOwn(schema.types, next) ? schema.types[next].toolId?.parent : undefined
  }
}

/** Parses and checks a schema with the same rules as the Rust `Schema::parse`. The result is a checked copy. */
export function parseSchema(input: string | object): Schema {
  let raw: unknown = input
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input)
    } catch (error) {
      throw errors.schema(String(error))
    }
  }
  const schema = readSchema(raw)
  checkSchema(schema)
  return schema
}

export function typeDef(schema: Schema, ty: string): TypeDef {
  if (!Object.hasOwn(schema.types, ty)) throw errors.unknownType(ty)
  return schema.types[ty]
}

export function fieldDef(schema: Schema, ty: string, field: string): FieldDef {
  const def = typeDef(schema, ty)
  if (!Object.hasOwn(def.fields, field)) throw errors.unknownField(ty, field, Object.keys(def.fields).sort())
  return def.fields[field]
}

/** Checks a value for a register field, as the Rust `Schema::check_value`. Container fields take no value. */
export function checkValue(schema: Schema, ty: string, field: string, value: unknown): void {
  checkedValue(schema, ty, field, value)
}

/** `checkValue` answering the value as the KDM stores it: a checked JSON copy (see `toJson`). */
export function checkedValue(schema: Schema, ty: string, field: string, value: unknown): JsonValue {
  const def = fieldDef(schema, ty, field)
  if (isContainer(def.kind)) throw errors.invalidValue(ty, field, containerAdvice(def.kind))
  if (value === null || value === undefined) {
    if (def.optional) return null
    throw errors.invalidValue(ty, field, 'is required')
  }
  const json = toJson(value, (reason) => errors.invalidValue(ty, field, reason))
  checkLimits(ty, field, json, def)
  if (def.members !== undefined && Object.keys(def.members).length > 0) {
    for (const [path, limits] of Object.entries(def.members)) for (const value of memberValues(json, path)) {
      const limited = limits.nullable || limits.minimum !== undefined || limits.maximum !== undefined || limits.multipleOf !== undefined
      if (!limited && (limits.type !== undefined || (limits.values ?? []).length > 0 || shapes(limits))) continue
      if (Array.isArray(value) || isRecord(value) || (value === null && limits.nullable)) continue
      if (typeof value !== 'number') throw errors.invalidValue(ty, field, 'bounded members require a number or an explicitly nullable null')
      checkLimits(ty, field, value, limits)
    }
  }
  let ok: boolean
  switch (def.kind) {
    case 'string':
    case 'ref':
      ok = typeof json === 'string'
      break
    case 'number':
      ok = typeof json === 'number'
      break
    case 'integer':
      ok = typeof json === 'number' && Number.isInteger(json) && Math.abs(json) <= MAX_SAFE_INTEGER
      break
    case 'boolean':
      ok = typeof json === 'boolean'
      break
    case 'enum':
      ok = typeof json === 'string' && (def.values ?? []).includes(json)
      break
    case 'blob':
      // An asset reference (M30): `{ asset: "kition-asset:<sha256>", mime, name?, size? }`.
      ok = isAssetRef(json)
      break
    default:
      ok = true
  }
  if (!ok && def.kind === 'enum') throw errors.invalidValue(ty, field, enumRefusal(def.values ?? [], json))
  if (!ok) throw errors.invalidValue(ty, field, `expects ${/^[aeiou]/.test(def.kind) ? 'an' : 'a'} ${def.kind} value`)
  return json
}

function memberValues(value: JsonValue, path: string): JsonValue[] {
  if (path === '') return [value]
  const end = path.search(/[.\[]/)
  const name = end < 0 ? path : path.slice(0, end)
  if (name === '*') return isRecord(value) ? Object.values(value).flatMap((value) => memberValues(value as JsonValue, path.slice(name.length))) : []
  if (name !== '') return isRecord(value) && Object.hasOwn(value, name) ? memberValues(value[name] as JsonValue, path.slice(name.length)) : []
  if (path.startsWith('[]')) return Array.isArray(value) ? value.flatMap((item) => memberValues(item, path.slice(2))) : []
  return path.startsWith('.') ? memberValues(value, path.slice(1)) : []
}

function checkLimits(ty: string, field: string, value: JsonValue, limits: { minimum?: number; maximum?: number; multipleOf?: number }): void {
  if (typeof value !== 'number') return
  const units = limits.multipleOf !== undefined ? value / limits.multipleOf : 0
  if ((limits.minimum !== undefined && value < limits.minimum) || (limits.maximum !== undefined && value > limits.maximum) || !Number.isFinite(units) || Math.abs(units - Math.round(units)) > 1e-9) throw errors.invalidValue(ty, field, 'is outside minimum/maximum or is not a multipleOf the declared step')
}

/** How many of an enum's values a refusal lists before it counts the rest. */
const ENUM_VALUES_SHOWN = 20

/** As the Rust `enum_refusal`: why `value` is not one of an enum's `values`, naming them (KHP A48). */
function enumRefusal(values: readonly string[], value: JsonValue): string {
  const shown = values.slice(0, ENUM_VALUES_SHOWN).map((one) => `\`${one}\``)
  const more = Math.max(0, values.length - ENUM_VALUES_SHOWN)
  const rest = more > 0 ? `, and ${more} more (\`describe\` lists them all)` : ''
  const given =
    typeof value === 'string'
      ? `\`${value}\``
      : typeof value === 'number'
        ? 'a number'
        : typeof value === 'boolean'
          ? 'a boolean'
          : Array.isArray(value)
            ? 'an array'
            : value === null
              ? 'null'
              : 'an object'
  return `takes one of ${shown.join(', ')}${rest}, not ${given}`
}

/** As the Rust `Schema::check_value`: which operations change a container field. */
function containerAdvice(kind: string): string {
  const ops: Record<string, string> = {
    text: 'text.insert, text.delete, text.set, text.mark, text.unmark',
    list: 'list.insert, list.move, list.remove',
    tree: 'tree.insert, tree.move',
    map: 'map.set, map.delete',
  }
  return `is a container, not a value: change it with ${ops[kind] ?? 'its operations'}, or set the fields of the objects it holds`
}
