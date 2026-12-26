import { useState } from 'react'
import { Button, Dialog } from '@kition/tessera/ui'
import type { KitPasswordQuestion } from './engine/useKitDocument'

type Labels = { title: string; hint: string; password: string; incorrect: string; cancel: string; open: string }

/**
 * Asks for the password of an encrypted file (Kit UI protocol UI-K12), before the editor has a
 * document. What is typed leaves with `onOpen` alone, and a press outside does not close it: only
 * Cancel and Escape say that the person gives none.
 */
export function PasswordDialog({ asked, labels, onOpen, onCancel }: { asked: KitPasswordQuestion; labels: Labels; onOpen: (password: string) => void; onCancel: () => void }) {
  const [password, setPassword] = useState('')
  const wrong = asked === 'incorrect' && password === ''
  const open = () => {
    if (password !== '') onOpen(password)
  }
  return (
    <Dialog
      title={labels.title}
      description={labels.hint}
      onClose={onCancel}
      dismissible={false}
      portal
      takeFocus
      testId="kit-password"
      actions={
        <>
          <Button onClick={onCancel} data-testid="kit-password-cancel">
            {labels.cancel}
          </Button>
          <Button variant="primary" disabled={password === ''} onClick={open} data-testid="kit-password-open">
            {labels.open}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          open()
        }}
      >
        <input
          data-shell-field=""
          data-dialog-initial-focus=""
          className="kui-field"
          style={{ width: '100%' }}
          type="password"
          autoComplete="off"
          aria-label={labels.password}
          aria-invalid={wrong || undefined}
          aria-describedby={wrong ? 'kit-password-incorrect' : undefined}
          placeholder={labels.password}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          data-testid="kit-password-field"
        />
        {wrong ? (
          <p id="kit-password-incorrect" role="alert" data-testid="kit-password-incorrect">
            {labels.incorrect}
          </p>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
