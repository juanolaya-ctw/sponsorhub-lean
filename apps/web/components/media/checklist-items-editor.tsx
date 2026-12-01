"use client"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  CHECKLIST_ITEM_LABEL_MAX,
  LABEL_TIPO_INSUMO,
  TIPOS_INSUMO_CHECKLIST,
  newChecklistItemId,
  type ChecklistItemDef,
  type TipoInsumoChecklist,
} from "@/lib/media/portal-cliente"

const MARCA_OPTIONS = [
  { value: "logo_original", label: "Logo original" },
  { value: "logo_bn", label: "Logo blanco / negro" },
  { value: "manual_marca", label: "Manual de marca" },
] as const

export function ChecklistItemsEditor({
  items,
  onChange,
  idPrefix,
}: {
  items: ChecklistItemDef[]
  onChange: (next: ChecklistItemDef[]) => void
  idPrefix: string
}) {
  const handleAdd = () => {
    onChange([
      ...items,
      {
        id: newChecklistItemId(),
        label: "",
        tipo: "archivo",
      },
    ])
  }

  const handleUpdate = (index: number, patch: Partial<ChecklistItemDef>) => {
    onChange(
      items.map((item, i) => {
        if (i !== index) return item
        const next = { ...item, ...patch }
        if (next.tipo !== "marca") {
          delete next.marcaTipo
        } else if (!next.marcaTipo) {
          next.marcaTipo = "logo_original"
        }
        return next
      }),
    )
  }

  const handleRemove = (index: number) => {
    onChange(items.filter((_, i) => i !== index))
  }

  const handleMove = (index: number, dir: -1 | 1) => {
    const target = index + dir
    if (target < 0 || target >= items.length) return
    const next = [...items]
    const tmp = next[index]!
    next[index] = next[target]!
    next[target] = tmp
    onChange(next)
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Label>Insumos que debe entregar el cliente</Label>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleAdd}
          aria-label="Agregar insumo"
        >
          + Agregar
        </Button>
      </div>

      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Sin ítems. Agrega fotos, textos, archivos o insumos de marca.
        </p>
      ) : (
        <ul className="space-y-3">
          {items.map((item, index) => (
            <li
              key={item.id}
              className="rounded-lg border border-border bg-muted/20 p-3"
            >
              <div className="grid gap-2 sm:grid-cols-[1fr_10rem]">
                <div>
                  <Label htmlFor={`${idPrefix}-label-${item.id}`} className="sr-only">
                    Descripción del insumo
                  </Label>
                  <Input
                    id={`${idPrefix}-label-${item.id}`}
                    value={item.label}
                    maxLength={CHECKLIST_ITEM_LABEL_MAX}
                    placeholder="Ej.: Fotos del producto (3)"
                    onChange={(e) =>
                      handleUpdate(index, { label: e.target.value })
                    }
                    aria-label={`Descripción del insumo ${index + 1}`}
                  />
                </div>
                <div>
                  <Label htmlFor={`${idPrefix}-tipo-${item.id}`} className="sr-only">
                    Tipo de insumo
                  </Label>
                  <select
                    id={`${idPrefix}-tipo-${item.id}`}
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm"
                    value={item.tipo}
                    onChange={(e) =>
                      handleUpdate(index, {
                        tipo: e.target.value as TipoInsumoChecklist,
                      })
                    }
                    aria-label={`Tipo del insumo ${index + 1}`}
                  >
                    {TIPOS_INSUMO_CHECKLIST.map((t) => (
                      <option key={t} value={t}>
                        {LABEL_TIPO_INSUMO[t]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {item.tipo === "marca" ? (
                <div className="mt-2">
                  <Label htmlFor={`${idPrefix}-marca-${item.id}`}>
                    Tipo de marca
                  </Label>
                  <select
                    id={`${idPrefix}-marca-${item.id}`}
                    className="mt-1 flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm sm:max-w-xs"
                    value={item.marcaTipo ?? "logo_original"}
                    onChange={(e) =>
                      handleUpdate(index, {
                        marcaTipo: e.target.value as ChecklistItemDef["marcaTipo"],
                      })
                    }
                  >
                    {MARCA_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              <div className="mt-2 flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={index === 0}
                  onClick={() => handleMove(index, -1)}
                  aria-label={`Subir ítem ${index + 1}`}
                >
                  ↑
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={index === items.length - 1}
                  onClick={() => handleMove(index, 1)}
                  aria-label={`Bajar ítem ${index + 1}`}
                >
                  ↓
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  onClick={() => handleRemove(index)}
                  aria-label={`Eliminar ítem ${index + 1}`}
                >
                  Eliminar
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        Imagen = subida de fotos. Texto = campo para escribir y/o subir .txt,
        .md, .docx. Archivo = cualquier archivo. Marca = logo/manual reutilizable
        en todas las piezas de la empresa.
      </p>
    </div>
  )
}
