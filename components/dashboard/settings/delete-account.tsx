"use client"

import { useActionState, useId, useRef, useState } from "react"
import { Loader2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { dashboardCopy } from "@/lib/copy"
import { deleteAccountAction, type DeleteAccountState } from "@/app/app/settings/actions"

const { settings } = dashboardCopy
const initialState: DeleteAccountState = { status: "idle" }

/**
 * RL-16: "Delete account" opens a modal <dialog> (focus trap and Esc are native). The button of the dialog is active only when the typed
 * login equals the user's (case-insensitive); the server checks again.
 */
/** The form lives in its own component: a new `key` on close drops the typed text and the old error of the action. */
function DeleteForm({ login, onCancel }: { login: string; onCancel: () => void }) {
  const [typed, setTyped] = useState("")
  const [state, formAction, isPending] = useActionState(deleteAccountAction, initialState)
  const ids = { title: useId(), text: useId(), input: useId(), error: useId() }
  const matches = typed.trim().toLowerCase() === login.toLowerCase()
  const errorText = state.status === "mismatch" ? settings.deleteMismatch : state.status === "error" ? settings.deleteError : null

  return (
    <form action={formAction} className="flex flex-col gap-4 p-4">
      <h2 id={ids.title} className="text-h3 text-ink">
        {settings.deleteAccount}
      </h2>
      <div id={ids.text} className="flex flex-col gap-2 text-body-sm text-ink-muted">
        <p>{settings.deleteExplainer}</p>
        <p>{settings.deleteKeepCode}</p>
        <p>{settings.deleteRevoke}</p>
      </div>
      <label htmlFor={ids.input} className="flex flex-col gap-1">
        <span className="text-body-sm text-ink">{settings.deleteConfirm}</span>
        <input
          id={ids.input}
          name="login"
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          aria-invalid={state.status === "mismatch"}
          aria-describedby={errorText ? ids.error : undefined}
          className="h-8 w-full rounded-sm border border-border-control bg-surface-raised px-3 font-mono text-mono-sm text-ink"
        />
      </label>
      {errorText ? (
        <p id={ids.error} role="alert" className="flex items-center gap-2 text-body-sm text-danger">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          {errorText}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>
          {settings.deleteCancel}
        </Button>
        <Button type="submit" disabled={!matches || isPending} aria-disabled={!matches || isPending}>
          {isPending ? <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : null}
          {settings.deleteAccount}
        </Button>
      </div>
    </form>
  )
}

/**
 * RL-16: "Delete account" opens a modal <dialog> (focus trap and Esc are native). The button of the dialog is active only when the typed
 * login equals the user's (case-insensitive); the server checks again.
 */
export function DeleteAccount({ login }: { login: string }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const openerRef = useRef<HTMLButtonElement>(null)
  const [formKey, setFormKey] = useState(0)

  return (
    <>
      <div>
        <Button ref={openerRef} type="button" variant="secondary" aria-haspopup="dialog" onClick={() => dialogRef.current?.showModal()}>
          {settings.deleteAccount}
        </Button>
      </div>
      <dialog
        ref={dialogRef}
        aria-label={settings.deleteAccount}
        onClose={() => {
          setFormKey((k) => k + 1)
          openerRef.current?.focus()
        }}
        className="m-auto w-11/12 max-w-lg rounded-md border border-border bg-surface-raised p-0 text-ink shadow-popover backdrop:bg-bg/80"
      >
        <DeleteForm key={formKey} login={login} onCancel={() => dialogRef.current?.close()} />
      </dialog>
    </>
  )
}
