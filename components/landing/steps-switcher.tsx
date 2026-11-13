"use client"

import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react"

import { cn } from "@/lib/utils"

const AUTO_MS = 5000

type Step = { title: string; text: string }

/**
 * Only switches which server-rendered panel is visible. Click or arrows pick a
 * step; every 5 s it advances unless the pointer or focus is inside the block
 * or the user prefers reduced motion. Before hydration step 1 is shown.
 */
export function StepsSwitcher({
  steps,
  panels,
  label,
}: {
  steps: readonly Step[]
  panels: readonly ReactNode[]
  label: string
}) {
  const uid = useId()
  const [active, setActive] = useState(0)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const paused = hovered || focused
  const [reduced, setReduced] = useState(true)

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)")
    const read = () => setReduced(query.matches)
    read()
    query.addEventListener("change", read)
    return () => query.removeEventListener("change", read)
  }, [])

  useEffect(() => {
    if (paused || reduced) return
    const id = setTimeout(() => {
      setActive((i) => (i + 1) % steps.length)
    }, AUTO_MS)
    return () => clearTimeout(id)
  }, [active, paused, reduced, steps.length])

  const select = (index: number) => {
    setActive(index)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const last = steps.length - 1
    const next =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? (active + 1) % steps.length
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? (active + last) % steps.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null
    if (next === null) return
    event.preventDefault()
    select(next)
    document.getElementById(`${uid}-tab-${next}`)?.focus()
  }

  return (
    <div
      className="grid gap-8 lg:grid-cols-2 lg:items-start"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
    >
      <div role="tablist" aria-label={label} className="flex flex-col gap-2">
        {steps.map((step, index) => {
          const selected = index === active
          return (
            <button
              key={step.title}
              id={`${uid}-tab-${index}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`${uid}-panel-${index}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => select(index)}
              onKeyDown={onKeyDown}
              className={cn(
                "flex flex-col gap-2 rounded-md border p-4 text-left transition-colors duration-200 motion-reduce:transition-none",
                selected
                  ? "border-border bg-surface"
                  : "border-transparent hover:bg-surface"
              )}
            >
              <span
                className={cn(
                  "text-mono-sm",
                  selected ? "text-primary" : "text-ink-muted"
                )}
              >
                {String(index + 1).padStart(2, "0")}
              </span>
              <span className="text-h3 text-ink">{step.title}</span>
              <span className="text-body text-ink-muted">{step.text}</span>
            </button>
          )
        })}
      </div>
      <div aria-live="off" className="grid">
        {panels.map((panel, index) => (
          <div
            key={index}
            id={`${uid}-panel-${index}`}
            role="tabpanel"
            aria-labelledby={`${uid}-tab-${index}`}
            aria-hidden={index !== active}
            inert={index !== active}
            tabIndex={index === active ? 0 : undefined}
            className={cn(
              "[grid-area:1/1] transition-[opacity,visibility] duration-200 motion-reduce:transition-none",
              index === active ? "visible opacity-100" : "invisible opacity-0"
            )}
          >
            {panel}
          </div>
        ))}
      </div>
    </div>
  )
}
