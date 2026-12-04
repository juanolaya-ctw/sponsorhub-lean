"use client"

import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { DatePicker } from "@/components/ui/date-picker"
import { ChecklistItemsEditor } from "@/components/media/checklist-items-editor"
import {
  FORMATO_MAX,
  checklistItemsToText,
  parseChecklistItems,
  type ChecklistItemDef,
} from "@/lib/media/portal-cliente"
import { tipoMarcaDeItem } from "@/lib/media/insumos-marca"

export type InstruccionesInsumosValue = {
  instrucciones: string
  formato: string
  fechaLimite: string
  fechaPlaneada: string
}

export const EMPTY_INSTRUCCIONES: InstruccionesInsumosValue = {
  instrucciones: "",
  formato: "",
  fechaLimite: "",
  fechaPlaneada: "",
}

export function itemsFromInstrucciones(
  instrucciones: string,
): ChecklistItemDef[] {
  return parseChecklistItems(instrucciones, {
    inferMarca: (label) => tipoMarcaDeItem(label),
  })
}

export function InstruccionesInsumosFields({
  value,
  onChange,
  idPrefix,
}: {
  value: InstruccionesInsumosValue
  onChange: (next: InstruccionesInsumosValue) => void
  idPrefix: string
}) {
  const items = itemsFromInstrucciones(value.instrucciones)

  const handleItemsChange = (next: ChecklistItemDef[]) => {
    onChange({
      ...value,
      instrucciones: checklistItemsToText(next) ?? "",
    })
  }

  return (
    <div className="grid gap-3">
      <ChecklistItemsEditor
        items={items}
        onChange={handleItemsChange}
        idPrefix={idPrefix}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${idPrefix}-fecha`}>
            Fecha límite de entrega de insumos
          </Label>
          <div className="mt-1">
            <DatePicker
              id={`${idPrefix}-fecha`}
              value={value.fechaLimite || null}
              onChange={(next) =>
                onChange({ ...value, fechaLimite: next ?? "" })
              }
              placeholder="Sin fecha"
              aria-label="Fecha límite de entrega de insumos"
            />
          </div>
        </div>
        <div>
          <Label htmlFor={`${idPrefix}-planeada`}>
            Fecha planeada de publicación
          </Label>
          <div className="mt-1">
            <DatePicker
              id={`${idPrefix}-planeada`}
              value={value.fechaPlaneada || null}
              onChange={(next) =>
                onChange({ ...value, fechaPlaneada: next ?? "" })
              }
              placeholder="Sin fecha"
              aria-label="Fecha planeada de publicación"
            />
          </div>
        </div>
      </div>
      <div>
        <Label htmlFor={`${idPrefix}-formato`}>Formato aceptado (nota)</Label>
        <Input
          id={`${idPrefix}-formato`}
          value={value.formato}
          onChange={(e) => onChange({ ...value, formato: e.target.value })}
          className="mt-1"
          maxLength={FORMATO_MAX}
          placeholder="Ej.: PDF, PNG o JPG — opcional, refuerzo al tipo de cada ítem"
        />
      </div>
      <p className="text-xs text-muted-foreground">
        El cliente ve cada ítem con el control adecuado (imágenes, texto o
        archivo) y la fecha límite destacada. La fecha planeada solo se le
        muestra si es futura.
      </p>
    </div>
  )
}
