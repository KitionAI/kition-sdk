/**
 * Mentions in a comment (KitCommon CM-C11): while the person types `@` and a name in a comment
 * field, the people of the document whose name holds it show under the field; Up and Down choose,
 * Enter, Tab or a click puts `@Name ` in place of what was typed, Escape closes the list and keeps
 * the text. The `@` button beside Send starts a mention. The frame draws it for a kit that gives
 * `people` and no `renderMentions` of its own. A comment field that lists the people itself (a
 * Tessera whose `CommentComposer` takes `people`) keeps its own list: the frame's then stays away.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, SuggestionList, type CommentPerson } from '@kition/tessera/ui'
import { useKitEditor } from './editor'

/** A mention being typed: where its `@` is, and what follows it up to the caret. */
export type TypedMention = { start: number; query: string }

/** `@` at the start of the text or after a space, then the name typed so far (no space, no `@`). */
const MENTION_QUERY = /(?:^|\s)@([^\s@]*)$/

/**
 * The mention typed before `caret`: an `@` at the start of the text or after a space (not inside
 * an address such as `ada@example.org`), and what follows it up to the caret, without a space.
 * Null when the caret is not in one.
 */
export function mentionAt(text: string, caret: number): TypedMention | null {
  const typed = MENTION_QUERY.exec(text.slice(0, caret))?.[1]
  return typed === undefined ? null : { start: caret - typed.length - 1, query: typed }
}

/** The people a typed mention finds: those whose name holds it, whatever the case, in the document's order. */
export function mentionSuggestions(people: readonly CommentPerson[], query: string): CommentPerson[] {
  const typed = query.toLowerCase()
  return people.filter((person) => person.name.toLowerCase().includes(typed))
}

/** Sets a React-held field's text as typing would, so its owner hears the change. */
function setFieldText(field: HTMLTextAreaElement, text: string, caret: number) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, text)
  field.dispatchEvent(new Event('input', { bubbles: true }))
  field.focus()
  field.setSelectionRange(caret, caret)
}

export type MentionPickerProps = {
  /** The document's people (CM-C11). */
  people: readonly CommentPerson[]
  /** What Tessera's comment field gives `renderMentions`: adds text at the end of the field. */
  insert: (text: string) => void
}

/**
 * The mention suggestions of one comment field, drawn beside its buttons (`renderMentions`): it
 * follows what is typed in the field it is drawn in.
 */
export function MentionPicker({ people, insert }: MentionPickerProps) {
  const { t, testId } = useKitEditor()
  const self = useRef<HTMLSpanElement>(null)
  const field = useRef<HTMLTextAreaElement | null>(null)
  const [typed, setTyped] = useState<TypedMention | null>(null)
  /** The `@` whose list Escape closed: it stays closed until another mention starts. */
  const dismissed = useRef<number | null>(null)

  /** The field lists the people itself (its `${testId}-people` list showed): the frame's list stays away. */
  const fieldLists = useRef(false)
  const read = useCallback(() => {
    const element = field.current
    if (!element || fieldLists.current || document.activeElement !== element) return setTyped(null)
    const found = mentionAt(element.value, element.selectionStart ?? element.value.length)
    if (!found) dismissed.current = null
    setTyped(found && found.start !== dismissed.current ? found : null)
  }, [])

  useEffect(() => {
    const element = self.current?.closest('.kui-comment-composer')?.querySelector('textarea') ?? null
    field.current = element
    if (!element) return undefined
    const close = () => setTyped(null)
    const moved = (event: KeyboardEvent) => {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) read()
    }
    element.addEventListener('input', read)
    element.addEventListener('click', read)
    element.addEventListener('keyup', moved)
    element.addEventListener('blur', close)
    return () => {
      element.removeEventListener('input', read)
      element.removeEventListener('click', read)
      element.removeEventListener('keyup', moved)
      element.removeEventListener('blur', close)
    }
  }, [read])

  /** Whether the field's own list of people shows; once it has, the frame's stays away. */
  const yieldToField = useCallback(() => {
    if (fieldLists.current) return
    const id = self.current?.closest('.kui-comment-composer')?.getAttribute('data-testid')
    if (id && [...document.querySelectorAll('[data-testid$="-people"]')].some((list) => list.getAttribute('data-testid') === `${id}-people`)) {
      fieldLists.current = true
      setTyped(null)
    }
  }, [])
  useLayoutEffect(yieldToField)
  // While the frame's list shows, the field's may appear on its own render.
  useEffect(() => {
    if (!typed || fieldLists.current) return undefined
    const observer = new MutationObserver(yieldToField)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [typed, yieldToField])

  const found = typed && !fieldLists.current ? mentionSuggestions(people, typed.query) : []
  const choose = (id: string) => {
    const element = field.current
    const person = people.find((item) => item.id === id)
    if (!element || !typed || !person) return
    const caret = typed.start + 1 + typed.query.length
    const mention = `@${person.name} `
    setTyped(null)
    setFieldText(element, element.value.slice(0, typed.start) + mention + element.value.slice(caret), typed.start + mention.length)
  }

  return (
    <span ref={self} className="kui-mention">
      <Button
        size="xs"
        variant="ghost"
        aria-label={t('commonMention')}
        title={t('commonMention')}
        onClick={() => {
          dismissed.current = null
          insert(/(^|\s)$/.test(field.current?.value ?? '') ? '@' : ' @')
          // The field takes the text on its next render: the list follows it then.
          setTimeout(() => {
            const element = field.current
            if (!element) return
            element.setSelectionRange(element.value.length, element.value.length)
            read()
          }, 0)
        }}
        data-testid={`${testId}-mention`}
      >
        @
      </Button>
      {typed && found.length && field.current ? (
        <SuggestionList
          label={t('commonMention')}
          rows={found.map((person) => ({ key: person.id, label: person.name, testId: `${testId}-mention-option` }))}
          onActivate={choose}
          onClose={() => {
            dismissed.current = typed.start
            setTyped(null)
          }}
          resetKey={typed.query}
          keysFrom={field}
          anchor={field}
          side="below"
          align="start"
          maxHeight={200}
          wrap
          tabActivates
          testId={`${testId}-mentions`}
        />
      ) : null}
    </span>
  )
}

/** `renderMentions` for Tessera's comment components: the frame's mention suggestions over `people`. */
export function mentionsFor(people: readonly CommentPerson[]) {
  return (insert: (text: string) => void) => <MentionPicker people={people} insert={insert} />
}
