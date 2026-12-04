"use client"

import * as React from "react"
import { CalendarDays, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Calendar, parseLocalIsoDate } from "@/components/ui/calendar"
import { formatFechaCorta } from "@/lib/media/portal-cliente"

export type DatePickerProps = {
  value: string | null | undefined
  onChange: (iso: string | null) => void
  id?: string
  placeholder?: string
  disabled?: boolean
  allowClear?: boolean
  className?: string
  /** Compacto para celdas de tabla. */
  size?: "default" | "sm"
  "aria-label"?: string
}

export function DatePicker({
  value,
  onChange,
  id,
  placeholder = "Elegir fecha",
  disabled,
  allowClear = true,
  className,
  size = "default",
  "aria-label": ariaLabel,
}: DatePickerProps) {
  const [open, setOpen] = React.useState(false)
  const iso = value?.slice(0, 10) || null
  const label = formatFechaCorta(iso) ?? placeholder
  const hasValue = Boolean(parseLocalIsoDate(iso))

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className={cn("inline-flex max-w-full items-center gap-0.5", className)}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            size={size === "sm" ? "sm" : "default"}
            disabled={disabled}
            aria-label={ariaLabel ?? (hasValue ? `Fecha ${label}` : placeholder)}
            className={cn(
              "justify-start font-normal",
              size === "sm" ? "h-7 px-2 text-xs" : "h-8 px-2.5",
              !hasValue && "text-muted-foreground",
            )}
          >
            <CalendarDays className="opacity-70" aria-hidden />
            <span className="truncate">{label}</span>
          </Button>
        </PopoverTrigger>
        {allowClear && hasValue && !disabled ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Quitar fecha"
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onChange(null)
            }}
          >
            <X aria-hidden />
          </Button>
        ) : null}
      </div>
      <PopoverContent className="w-auto p-2" align="start">
        <Calendar
          selected={iso}
          onSelect={(next) => {
            onChange(next)
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
