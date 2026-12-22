/** Input types that take no typed text: keys pressed on them are the editor's shortcuts. */
const KEYLESS_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'])

/**
 * Whether the target is a field that keeps its own keys, any input that takes typed text, select
 * or text area but the text sink, so the editor's shortcuts leave its keys alone.
 */
export function isField(target: EventTarget | null) {
  if (target instanceof HTMLInputElement) return !KEYLESS_INPUTS.has(target.type)
  return target instanceof HTMLSelectElement || (target instanceof HTMLTextAreaElement && !target.classList.contains('kui-text-sink'))
}
