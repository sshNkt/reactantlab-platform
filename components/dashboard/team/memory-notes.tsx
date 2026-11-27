"use client"

import { useEffect, useRef, useState } from "react"
import { deleteMemoryNoteAction } from "@/app/app/team/actions"
import { Button } from "@/components/ui/button"
import { dashboardCopy } from "@/lib/copy"
import { formatShortDate } from "@/lib/dashboard/format-date"
import type { MemoryNote } from "@/lib/dashboard/types"
import { noRemovals, removeNote, restoreNote, visibleNotes, type RemovalState } from "@/lib/memory/removal"
import { cn } from "@/lib/utils"

const { team } = dashboardCopy

const DOT = { strength: "bg-success", "work-on": "bg-warning" } as const

/**
 * Notes a teammate remembers. The list comes from the props on every render (a page that stays open shows new notes); the state holds only
 * what was done in this tab. Delete asks for confirmation, removes the note at once and puts it back (with an error text) if the server refuses.
 */
export function MemoryNotes({ notes: fromServer }: { notes: ReadonlyArray<MemoryNote> }) {
  const [removal, setRemoval] = useState<RemovalState>(noRemovals)
  const [confirming, setConfirming] = useState<string | null>(null)
  const notes = visibleNotes(fromServer, removal)
  const failed = removal.failed

  const deleteButtons = useRef(new Map<string, HTMLButtonElement>())
  const emptyRef = useRef<HTMLParagraphElement>(null)
  // Note id whose Delete button gets focus after the next render; "empty" = the empty-state text.
  const focusAfter = useRef<string | null>(null)

  useEffect(() => {
    const target = focusAfter.current
    if (!target) return
    focusAfter.current = null
    if (target === "empty") emptyRef.current?.focus()
    else deleteButtons.current.get(target)?.focus()
  }, [removal, confirming])

  const restore = (id: string) => {
    focusAfter.current = id
    setRemoval((state) => restoreNote(state, id))
  }

  const remove = (id: string) => {
    const index = notes.findIndex((note) => note.id === id)
    const rest = notes.filter((note) => note.id !== id)
    focusAfter.current = (rest[index] ?? rest[index - 1])?.id ?? "empty"
    setRemoval((state) => removeNote(state, id))
    setConfirming(null)
    // Optimistic: the note is put back where it was if the server did not delete it.
    void deleteMemoryNoteAction(id).then(
      (result) => result.ok || restore(id),
      () => restore(id),
    )
  }

  if (notes.length === 0) {
    return (
      <p ref={emptyRef} tabIndex={-1} className="text-body-sm text-ink-subtle">
        {team.empty}
      </p>
    )
  }

  return (
    <ul className="flex flex-col gap-3">
      {notes.map((note) => (
        <li key={note.id} className="flex flex-col gap-2 rounded-md border border-border bg-bg p-3">
          {failed === note.id ? (
            <p role="alert" className="text-body-sm text-danger">
              {team.deleteError}
            </p>
          ) : null}
          <div className="flex items-start gap-2">
            <span aria-hidden="true" className={cn("mt-2 size-2 shrink-0 rounded-full", DOT[note.kind])} />
            <div className="flex min-w-0 flex-col">
              <span className="text-caption text-ink-muted">{team.kinds[note.kind]}</span>
              <p className="text-body-sm text-ink">{note.text}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-mono text-mono-sm text-ink-muted">
              {note.ticket ? `${note.ticket} · ` : ""}
              {formatShortDate(note.date)}
            </p>
            {confirming === note.id ? (
              <div role="group" aria-label={team.confirmDelete} className="flex flex-wrap items-center gap-2">
                <span className="text-body-sm text-ink">{team.confirmDelete}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => remove(note.id)}
                >
                  {team.delete}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  autoFocus
                  onClick={() => {
                    focusAfter.current = note.id
                    setConfirming(null)
                  }}
                >
                  {team.cancel}
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                ref={(node: HTMLButtonElement | null) => {
                  if (node) deleteButtons.current.set(note.id, node)
                  else deleteButtons.current.delete(note.id)
                }}
                onClick={() => setConfirming(note.id)}
              >
                {team.delete}
              </Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  )
}
