"use client"

import { Fragment, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { ChevronDown, ChevronRight } from "lucide-react"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { DatePicker } from "@/components/ui/date-picker"
import { AssetEstadoSelect } from "./asset-estado-select"
import { InstruccionesInsumosDialog } from "./instrucciones-insumos-dialog"
import { EditarNotasDialog } from "./editar-notas-dialog"
import { EliminarAssetButton } from "./eliminar-asset-button"
import {
  LABEL_TIPO_INSUMO,
  estadoFechaLimite,
  formatFechaCorta,
  parseChecklistItems,
  tieneInstrucciones,
  type ChecklistItemDef,
} from "@/lib/media/portal-cliente"
import { tipoMarcaDeItem } from "@/lib/media/insumos-marca"
import {
  actualizarFechasPieza,
  firmarDescargaInsumoAdmin,
} from "../actions"

type AssetEstado =
  | "pendiente_insumos"
  | "insumos_recibidos"
  | "en_ejecucion"
  | "entregado"
  | "aprobado"

export type AssetCicloInsumo = {
  id: string
  checklistItemId: string | null
  tipo: string | null
  nombreArchivo: string | null
  contenidoTexto: string | null
  createdAt: string
}

export type AssetCicloRow = {
  id: string
  assetId: string
  nombre: string
  numero: number
  costoCreditos: number
  estado: string
  notasCs: string | null
  evidenciasUrl: string | null
  entregadoAt: string | null
  insumosNotas: string | null
  insumosFormato: string | null
  insumosFechaLimite: string | null
  fechaPlaneada: string | null
  checklistDefecto: string | null
  insumos: AssetCicloInsumo[]
}

function formatDate(value: string | null | undefined) {
  if (!value) return "—"
  return new Date(value).toLocaleDateString("es-CO", { dateStyle: "medium" })
}

function effectiveItems(asset: AssetCicloRow): ChecklistItemDef[] {
  const texto = asset.insumosNotas?.trim()
    ? asset.insumosNotas
    : asset.checklistDefecto
  return parseChecklistItems(texto, {
    inferMarca: (label) => tipoMarcaDeItem(label),
  })
}

function insumosForItem(
  asset: AssetCicloRow,
  itemId: string,
): AssetCicloInsumo[] {
  return asset.insumos.filter((i) => i.checklistItemId === itemId)
}

function orphanInsumos(asset: AssetCicloRow, items: ChecklistItemDef[]) {
  const ids = new Set(items.map((i) => i.id))
  return asset.insumos.filter(
    (i) => !i.checklistItemId || !ids.has(i.checklistItemId),
  )
}

export function AssetsCicloTable({
  clienteId,
  assets,
  hoy,
}: {
  clienteId: string
  assets: AssetCicloRow[]
  hoy: string
}) {
  const [openIds, setOpenIds] = useState<Set<string>>(() => new Set())

  const handleToggle = (id: string) => {
    setOpenIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="mt-4 rounded-xl border border-border bg-white">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8" />
            <TableHead>Asset</TableHead>
            <TableHead>Costo</TableHead>
            <TableHead>Estado</TableHead>
            <TableHead>Fechas</TableHead>
            <TableHead>Evidencias</TableHead>
            <TableHead>Entregado</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {assets.map((a) => {
            const open = openIds.has(a.id)
            const items = effectiveItems(a)
            const insumosDefinidos = tieneInstrucciones({
              instrucciones: a.insumosNotas,
              formato: a.insumosFormato,
              fechaLimite: a.insumosFechaLimite,
            })
            const fechaLimite = formatFechaCorta(a.insumosFechaLimite)
            const entregas = a.insumos.length
            const sublabel = insumosDefinidos
              ? `Insumos definidos${fechaLimite ? ` · límite ${fechaLimite}` : ""}${
                  items.length ? ` · ${items.length} ítems` : ""
                }${entregas ? ` · ${entregas} entregas` : ""}`
              : a.checklistDefecto
                ? `Checklist del catálogo · ${items.length} ítems${
                    entregas ? ` · ${entregas} entregas` : ""
                  }`
                : "Sin instrucciones de insumos"

            return (
              <Fragment key={a.id}>
                <TableRow className={open ? "border-b-0" : undefined}>
                  <TableCell className="pr-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 w-8 p-0"
                      onClick={() => handleToggle(a.id)}
                      aria-expanded={open}
                      aria-label={
                        open
                          ? `Ocultar insumos de ${a.nombre}`
                          : `Ver insumos de ${a.nombre}`
                      }
                    >
                      {open ? (
                        <ChevronDown className="h-4 w-4" aria-hidden />
                      ) : (
                        <ChevronRight className="h-4 w-4" aria-hidden />
                      )}
                    </Button>
                  </TableCell>
                  <TableCell className="font-medium">
                    <span className="mr-1 text-muted-foreground">
                      #{a.numero}
                    </span>
                    {a.nombre}
                    <p className="text-xs font-normal text-muted-foreground">
                      {sublabel}
                    </p>
                  </TableCell>
                  <TableCell>{a.costoCreditos} cr.</TableCell>
                  <TableCell>
                    <AssetEstadoSelect
                      assetId={a.id}
                      estado={(a.estado as AssetEstado) ?? "pendiente_insumos"}
                      clienteId={clienteId}
                    />
                  </TableCell>
                  <TableCell className="text-xs">
                    <AssetFechasCell
                      assetId={a.id}
                      clienteId={clienteId}
                      fechaLimite={a.insumosFechaLimite}
                      fechaPlaneada={a.fechaPlaneada}
                      estado={a.estado}
                      hoy={hoy}
                    />
                  </TableCell>
                  <TableCell>
                    {a.evidenciasUrl ? (
                      <a
                        href={a.evidenciasUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sm text-secondary hover:underline"
                      >
                        Ver
                      </a>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell className="text-sm">
                    {formatDate(a.entregadoAt)}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <InstruccionesInsumosDialog
                        assetId={a.id}
                        assetNombre={a.nombre}
                        clienteId={clienteId}
                        definidas={insumosDefinidos}
                        initial={{
                          instrucciones:
                            a.insumosNotas ?? a.checklistDefecto ?? "",
                          formato: a.insumosFormato ?? "",
                          fechaLimite: a.insumosFechaLimite ?? "",
                          fechaPlaneada: a.fechaPlaneada ?? "",
                        }}
                      />
                      <EditarNotasDialog
                        assetId={a.id}
                        assetNombre={a.nombre}
                        notasCs={a.notasCs ?? ""}
                        evidenciasUrl={a.evidenciasUrl ?? ""}
                        clienteId={clienteId}
                        estado={(a.estado as AssetEstado) ?? "pendiente_insumos"}
                      />
                      <EliminarAssetButton
                        assetId={a.id}
                        assetNombre={a.nombre}
                        clienteId={clienteId}
                      />
                    </div>
                  </TableCell>
                </TableRow>
                {open ? (
                  <TableRow className="bg-muted/30 hover:bg-muted/30">
                    <TableCell colSpan={8} className="px-4 py-4">
                      <AssetInsumosPanel asset={a} items={items} />
                    </TableCell>
                  </TableRow>
                ) : null}
              </Fragment>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}

function AssetFechasCell({
  assetId,
  clienteId,
  fechaLimite,
  fechaPlaneada,
  estado,
  hoy,
}: {
  assetId: string
  clienteId: string
  fechaLimite: string | null
  fechaPlaneada: string | null
  estado: string
  hoy: string
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const limiteEstado = estadoFechaLimite(fechaLimite, hoy)
  const vencida =
    limiteEstado === "vencida" && estado === "pendiente_insumos"

  const save = (next: {
    fechaLimite: string | null
    fechaPlaneada: string | null
  }) => {
    setError(null)
    startTransition(async () => {
      const result = await actualizarFechasPieza(assetId, clienteId, next)
      if (result.error) {
        setError(result.error)
        return
      }
      router.refresh()
    })
  }

  return (
    <div className="min-w-[11rem] space-y-1.5">
      <div className="flex flex-col gap-0.5">
        <span
          className={
            vencida
              ? "text-[0.65rem] font-medium uppercase tracking-wide text-amber-700"
              : "text-[0.65rem] font-medium uppercase tracking-wide text-muted-foreground"
          }
        >
          Insumos{vencida ? " · vencida" : ""}
        </span>
        <DatePicker
          size="sm"
          value={fechaLimite}
          disabled={pending}
          placeholder="Sin fecha"
          aria-label="Fecha límite de entrega de insumos"
          onChange={(next) =>
            save({ fechaLimite: next, fechaPlaneada })
          }
        />
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="text-[0.65rem] font-medium uppercase tracking-wide text-muted-foreground">
          Planeada
        </span>
        <DatePicker
          size="sm"
          value={fechaPlaneada}
          disabled={pending}
          placeholder="Sin fecha"
          aria-label="Fecha planeada de publicación"
          onChange={(next) =>
            save({ fechaLimite, fechaPlaneada: next })
          }
        />
      </div>
      {error ? (
        <p className="text-[0.7rem] text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function AssetInsumosPanel({
  asset,
  items,
}: {
  asset: AssetCicloRow
  items: ChecklistItemDef[]
}) {
  const orphans = orphanInsumos(asset, items)

  if (items.length === 0 && asset.insumos.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Sin checklist ni entregas. Define los insumos con «Insumos y fechas».
      </p>
    )
  }

  return (
    <div className="space-y-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Insumos de la pieza
      </p>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Sin ítems tipados. Las entregas aparecen abajo.
        </p>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => {
            if (item.tipo === "marca") {
              return (
                <li
                  key={item.id}
                  className="rounded-lg border border-border bg-white px-3 py-2"
                >
                  <p className="text-sm font-medium">{item.label}</p>
                  <p className="text-xs text-muted-foreground">
                    {LABEL_TIPO_INSUMO.marca}
                    {item.marcaTipo ? ` · ${item.marcaTipo}` : ""} — ver panel
                    de marca de la empresa
                  </p>
                </li>
              )
            }
            const entregas = insumosForItem(asset, item.id)
            return (
              <li
                key={item.id}
                className="rounded-lg border border-border bg-white px-3 py-2"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-medium">{item.label}</p>
                  <span className="text-xs text-muted-foreground">
                    {LABEL_TIPO_INSUMO[item.tipo]}
                    {entregas.length
                      ? ` · ${entregas.length} entrega${entregas.length === 1 ? "" : "s"}`
                      : " · pendiente"}
                  </span>
                </div>
                {entregas.length === 0 ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Aún no hay entregas para este ítem.
                  </p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {entregas.map((e) => (
                      <InsumoEntregaRow key={e.id} entrega={e} />
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {orphans.length > 0 ? (
        <div>
          <p className="text-xs font-medium text-muted-foreground">
            Entregas sin ítem vinculado
          </p>
          <ul className="mt-2 space-y-2">
            {orphans.map((e) => (
              <InsumoEntregaRow key={e.id} entrega={e} />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

function InsumoEntregaRow({ entrega }: { entrega: AssetCicloInsumo }) {
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  const handleDownload = () => {
    setError(null)
    startTransition(async () => {
      const result = await firmarDescargaInsumoAdmin(entrega.id)
      if (result.error || !result.signedUrl) {
        setError(result.error ?? "No se pudo descargar.")
        return
      }
      window.open(result.signedUrl, "_blank", "noopener,noreferrer")
    })
  }

  return (
    <li className="rounded-md bg-muted/40 px-2 py-2 text-sm">
      {entrega.contenidoTexto ? (
        <div>
          <p className="whitespace-pre-wrap text-sm">{entrega.contenidoTexto}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Texto · {formatDate(entrega.createdAt)}
          </p>
        </div>
      ) : null}
      {entrega.nombreArchivo ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {entrega.nombreArchivo}
            <span className="text-xs text-muted-foreground">
              {" "}
              · {formatDate(entrega.createdAt)}
            </span>
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={handleDownload}
            aria-label={`Descargar ${entrega.nombreArchivo}`}
          >
            {pending ? "…" : "Descargar"}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p className="mt-1 text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  )
}
