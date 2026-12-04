"use client"

import * as React from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

const WEEKDAYS = ["lu", "ma", "mi", "ju", "vi", "sá", "do"] as const

const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const

/** Parsea AAAA-MM-DD como fecha local (sin corrimiento UTC). */
export function parseLocalIsoDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.slice(0, 10))
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const date = new Date(y, mo - 1, d)
  if (
    date.getFullYear() !== y ||
    date.getMonth() !== mo - 1 ||
    date.getDate() !== d
  ) {
    return null
  }
  return date
}

/** Formatea Date local a AAAA-MM-DD. */
export function toLocalIsoDate(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

function sameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function buildMonthGrid(month: Date): (Date | null)[] {
  const first = startOfMonth(month)
  // Lunes = 0 … Domingo = 6
  const mondayOffset = (first.getDay() + 6) % 7
  const daysInMonth = new Date(
    month.getFullYear(),
    month.getMonth() + 1,
    0,
  ).getDate()
  const cells: (Date | null)[] = []
  for (let i = 0; i < mondayOffset; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(new Date(month.getFullYear(), month.getMonth(), d))
  }
  while (cells.length % 7 !== 0) cells.push(null)
  return cells
}

export type CalendarProps = {
  selected?: string | null
  onSelect?: (iso: string) => void
  month?: Date
  onMonthChange?: (month: Date) => void
  className?: string
}

export function Calendar({
  selected,
  onSelect,
  month: controlledMonth,
  onMonthChange,
  className,
}: CalendarProps) {
  const selectedDate = parseLocalIsoDate(selected)
  const [internalMonth, setInternalMonth] = React.useState(() =>
    startOfMonth(selectedDate ?? new Date()),
  )

  React.useEffect(() => {
    if (!controlledMonth && selected) {
      const parsed = parseLocalIsoDate(selected)
      if (parsed) setInternalMonth(startOfMonth(parsed))
    }
  }, [selected, controlledMonth])

  const month = controlledMonth ? startOfMonth(controlledMonth) : internalMonth
  const setMonth = (next: Date) => {
    const normalized = startOfMonth(next)
    onMonthChange?.(normalized)
    if (!controlledMonth) setInternalMonth(normalized)
  }

  const today = new Date()
  const cells = buildMonthGrid(month)

  return (
    <div className={cn("w-[280px] select-none p-1", className)}>
      <div className="mb-2 flex items-center justify-between gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Mes anterior"
          onClick={() =>
            setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))
          }
        >
          <ChevronLeft />
        </Button>
        <p className="text-sm font-medium capitalize">
          {MONTHS[month.getMonth()]} {month.getFullYear()}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Mes siguiente"
          onClick={() =>
            setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))
          }
        >
          <ChevronRight />
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center text-[0.7rem] text-muted-foreground">
        {WEEKDAYS.map((d) => (
          <div key={d} className="py-1 font-medium uppercase">
            {d}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-0.5">
        {cells.map((day, idx) => {
          if (!day) {
            return <div key={`empty-${idx}`} className="h-8" />
          }
          const iso = toLocalIsoDate(day)
          const isSelected = selectedDate ? sameDay(day, selectedDate) : false
          const isToday = sameDay(day, today)
          return (
            <button
              key={iso}
              type="button"
              onClick={() => onSelect?.(iso)}
              className={cn(
                "flex h-8 items-center justify-center rounded-md text-sm transition-colors",
                "hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                isSelected &&
                  "bg-primary text-primary-foreground hover:bg-primary/90",
                !isSelected && isToday && "border border-border font-medium",
              )}
              aria-label={iso}
              aria-pressed={isSelected}
            >
              {day.getDate()}
            </button>
          )
        })}
      </div>
    </div>
  )
}
