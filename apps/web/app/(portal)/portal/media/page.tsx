import { redirect } from "next/navigation"
import { getAuthContext, requireSponsor } from "@/lib/auth/require-admin"
import { getMediaContactoContext } from "@/lib/portal/media-contacto"
import { getSponsorContext } from "@/lib/portal/sponsor"
import { createAdminClient } from "@/lib/supabase/admin"
import {
  isMissingTableError,
  isTipoMarca,
  type ArchivoMarca,
} from "@/lib/media/insumos-marca"
import {
  estadoFechaLimite,
  fechaPlaneadaVisible,
  formatFechaCorta,
  formatPeriodoCiclo,
  hoyBogota,
  instruccionesEfectivas,
  numerarPiezas,
  resumenSaldo,
} from "@/lib/media/portal-cliente"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { AprobarAssetButton } from "./aprobar-asset-button"
import {
  ContactoMediaView,
  type ContactoMediaCycle,
} from "./contacto-media-view"

type AssetEstado =
  | "pendiente_insumos"
  | "insumos_recibidos"
  | "en_ejecucion"
  | "entregado"
  | "aprobado"

const ESTADO_LABELS: Record<AssetEstado, string> = {
  pendiente_insumos: "Pendiente insumos",
  insumos_recibidos: "Insumos recibidos",
  en_ejecucion: "En ejecución",
  entregado: "Entregado",
  aprobado: "Aprobado",
}

function formatPeriodo(periodo: string) {
  const d = new Date(`${periodo}T00:00:00`)
  return d.toLocaleDateString("es-CO", { month: "long", year: "numeric" })
}

function formatDate(value: string | null | undefined) {
  if (!value) return null
  return new Date(value).toLocaleDateString("es-CO", { dateStyle: "medium" })
}

async function PortalMediaContactoPage() {
  const media = await getMediaContactoContext()
  if (!media.ready || media.clienteIds.length === 0) {
    return (
      <ContactoMediaView ready={media.ready} empresas={media.empresas} cycles={[]} />
    )
  }

  const admin = createAdminClient()
  const cyclesResult = await admin
    .from("media_billing_cycles")
    .select(
      "id, cliente_id, plan_id, periodo, creditos_asignados, creditos_extra, creditos_rollover, fecha_inicio, fecha_fin, tarifa_credito_usd, monto_contratado_usd",
    )
    .in("cliente_id", media.clienteIds)
    .order("periodo", { ascending: false })
    .limit(12)

  if (cyclesResult.error) throw new Error(cyclesResult.error.message)
  const cycles = cyclesResult.data ?? []
  const cycleIds = cycles.map((c) => c.id as string)

  const planIds = [
    ...new Set(cycles.map((c) => c.plan_id as string | null).filter(Boolean)),
  ] as string[]

  const [assetsResult, planesResult] = await Promise.all([
    cycleIds.length > 0
      ? admin
          .from("media_assets_ejecutados")
          .select(
            "id, billing_cycle_id, asset_id, costo_creditos, estado, created_at, entregado_at, insumos_notas, insumos_formato, insumos_fecha_limite, fecha_planeada",
          )
          .in("billing_cycle_id", cycleIds)
      : Promise.resolve({ data: [], error: null }),
    planIds.length > 0
      ? admin
          .from("media_planes")
          .select("id, nombre, tarifa_credito_usd")
          .in("id", planIds)
      : Promise.resolve({ data: [], error: null }),
  ])
  if (assetsResult.error) throw new Error(assetsResult.error.message)
  const assets = assetsResult.data ?? []
  const planMap = new Map(
    (planesResult.data ?? []).map((p) => [
      p.id as string,
      {
        nombre: p.nombre as string,
        tarifa: toNumberOrNull(p.tarifa_credito_usd),
      },
    ]),
  )

  type InsumoRowDb = {
    id: string
    asset_ejecutado_id: string
    nombre_archivo: string | null
    created_at: string
    cliente_id: string
    checklist_item_id: string | null
    tipo: string | null
    contenido_texto: string | null
  }
  let insumosRows: InsumoRowDb[] = []
  if (assets.length > 0) {
    const insumosResult = await admin
      .from("media_asset_insumos")
      .select(
        "id, asset_ejecutado_id, nombre_archivo, created_at, cliente_id, checklist_item_id, tipo, contenido_texto",
      )
      .in(
        "asset_ejecutado_id",
        assets.map((a) => a.id as string),
      )
      .in("cliente_id", media.clienteIds)
      .order("created_at", { ascending: true })
    if (insumosResult.error?.code === "42703") {
      const legacy = await admin
        .from("media_asset_insumos")
        .select("id, asset_ejecutado_id, nombre_archivo, created_at, cliente_id")
        .in(
          "asset_ejecutado_id",
          assets.map((a) => a.id as string),
        )
        .in("cliente_id", media.clienteIds)
        .order("created_at", { ascending: true })
      if (legacy.error) throw new Error(legacy.error.message)
      insumosRows = (legacy.data ?? []).map((r) => ({
        id: r.id as string,
        asset_ejecutado_id: r.asset_ejecutado_id as string,
        nombre_archivo: (r.nombre_archivo as string | null) ?? null,
        created_at: r.created_at as string,
        cliente_id: r.cliente_id as string,
        checklist_item_id: null,
        tipo: null,
        contenido_texto: null,
      }))
    } else if (insumosResult.error) {
      throw new Error(insumosResult.error.message)
    } else {
      insumosRows = (insumosResult.data ?? []).map((r) => ({
        id: r.id as string,
        asset_ejecutado_id: r.asset_ejecutado_id as string,
        nombre_archivo: (r.nombre_archivo as string | null) ?? null,
        created_at: r.created_at as string,
        cliente_id: r.cliente_id as string,
        checklist_item_id: (r.checklist_item_id as string | null) ?? null,
        tipo: (r.tipo as string | null) ?? null,
        contenido_texto: (r.contenido_texto as string | null) ?? null,
      }))
    }
  }

  // Insumos de marca por empresa (reutilizables). Si la tabla aún no existe
  // (migración 0027 sin aplicar), el portal sigue igual que antes.
  const marcaResult = await admin
    .from("media_cliente_insumos_marca")
    .select("id, cliente_id, tipo, nombre_archivo, storage_path, created_at")
    .in("cliente_id", media.clienteIds)
    .order("created_at", { ascending: false })
  let marcaReady = true
  if (marcaResult.error) {
    if (!isMissingTableError(marcaResult.error)) {
      throw new Error(marcaResult.error.message)
    }
    marcaReady = false
  }
  const marcaPorCliente: Record<string, ArchivoMarca[]> = {}
  for (const row of marcaReady ? (marcaResult.data ?? []) : []) {
    const tipo = row.tipo as string
    if (!isTipoMarca(tipo)) continue
    const cid = row.cliente_id as string
    ;(marcaPorCliente[cid] ??= []).push({
      id: row.id as string,
      clienteId: cid,
      tipo,
      nombreArchivo: row.nombre_archivo as string,
      storagePath: row.storage_path as string,
      createdAt: row.created_at as string,
    })
  }

  const assetIds = [
    ...new Set(assets.map((a) => a.asset_id as string).filter(Boolean)),
  ]
  const catalogResult =
    assetIds.length > 0
      ? await admin
          .from("media_assets_catalogo")
          .select("id, nombre, insumos_checklist")
          .in("id", assetIds)
      : { data: [], error: null }
  const catalogMap = new Map(
    (catalogResult.data ?? []).map((a) => [a.id as string, a.nombre as string]),
  )
  const checklistMap = new Map(
    (catalogResult.data ?? []).map((a) => [
      a.id as string,
      ((a as { insumos_checklist?: string | null }).insumos_checklist ?? null),
    ]),
  )

  const insumosByAsset = new Map<
    string,
    {
      id: string
      nombreArchivo: string | null
      createdAt: string
      checklistItemId: string | null
      tipo: string | null
      contenidoTexto: string | null
    }[]
  >()
  for (const row of insumosRows) {
    const aid = row.asset_ejecutado_id
    const list = insumosByAsset.get(aid) ?? []
    list.push({
      id: row.id,
      nombreArchivo: row.nombre_archivo,
      createdAt: row.created_at,
      checklistItemId: row.checklist_item_id,
      tipo: row.tipo,
      contenidoTexto: row.contenido_texto,
    })
    insumosByAsset.set(aid, list)
  }

  const viewCycles: ContactoMediaCycle[] = cycles.map((c, idx) => {
    const cid = c.id as string
    const clienteId = c.cliente_id as string
    const cycleAssets = assets.filter(
      (a) => (a.billing_cycle_id as string) === cid,
    )
    const saldo = resumenSaldo({
      asignados: c.creditos_asignados as number,
      extra: (c.creditos_extra as number | null) ?? 0,
      rollover: (c.creditos_rollover as number | null) ?? 0,
      piezas: cycleAssets.map((a) => ({
        costoCreditos: a.costo_creditos as number,
        estado: a.estado as string,
      })),
    })
    const plan = planMap.get(c.plan_id as string) ?? null
    const periodo = formatPeriodoCiclo({
      periodo: c.periodo as string,
      fechaInicio: (c.fecha_inicio as string | null) ?? null,
      fechaFin: (c.fecha_fin as string | null) ?? null,
    })

    const numeradas = numerarPiezas(
      cycleAssets.map((a) => ({
        id: a.id as string,
        createdAt: (a.created_at as string | null) ?? null,
        row: a,
      })),
    )

    return {
      id: cid,
      esActual: idx === 0,
      periodoLabel: periodo.label,
      periodoEsRango: periodo.esRango,
      saldo,
      plan: {
        nombre: plan?.nombre ?? null,
        // Snapshot del ciclo primero; si no, tarifa del catálogo. Nunca se inventa.
        tarifaCreditoUsd:
          toNumberOrNull(c.tarifa_credito_usd) ?? plan?.tarifa ?? null,
        montoContratadoUsd: toNumberOrNull(c.monto_contratado_usd),
      },
      assets: numeradas.map(({ numero, row: a }) => ({
        id: a.id as string,
        numero,
        nombre: catalogMap.get(a.asset_id as string) ?? "Pieza",
        estado: ((a.estado as string) ?? "pendiente_insumos") as AssetEstado,
        costoCreditos: Number(a.costo_creditos) || 0,
        clienteId,
        creadaEl: (a.created_at as string | null) ?? null,
        entregadaEl: (a.entregado_at as string | null) ?? null,
        instrucciones: instruccionesEfectivas(
          a.insumos_notas as string | null,
          checklistMap.get(a.asset_id as string),
        ).texto,
        formato: (a.insumos_formato as string | null) ?? null,
        fechaLimite: (a.insumos_fecha_limite as string | null) ?? null,
        fechaPlaneada: (a.fecha_planeada as string | null) ?? null,
        insumos: insumosByAsset.get(a.id as string) ?? [],
      })),
    }
  })

  return (
    <ContactoMediaView
      ready={media.ready}
      empresas={media.empresas}
      cycles={viewCycles}
      marcaReady={marcaReady}
      marcaPorCliente={marcaPorCliente}
      hoy={hoyBogota()}
    />
  )
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}


async function PortalMediaSponsorPage() {
  const [{ supabase }, sponsor] = await Promise.all([
    requireSponsor(),
    getSponsorContext(),
  ])

  if (!sponsor.ctMedia) {
    redirect("/portal/dashboard")
  }

  const cyclesResult = await supabase
    .from("media_billing_cycles")
    .select("id, plan_id, periodo, creditos_asignados, creditos_rollover")
    .eq("sponsor_id", sponsor.sponsorId)
    .order("periodo", { ascending: false })
    .limit(6)

  if (cyclesResult.error) throw new Error(cyclesResult.error.message)

  const cycles = cyclesResult.data ?? []
  const currentCycle = cycles[0] ?? null
  const currentCycleId = currentCycle?.id as string | undefined

  const allCycleIds = cycles.map((c) => c.id as string)
  const assetsResult =
    allCycleIds.length > 0
      ? await supabase
          .from("media_assets_ejecutados")
          .select(
            "id, billing_cycle_id, asset_id, costo_creditos, estado, evidencias_url, entregado_at, insumos_fecha_limite, fecha_planeada",
          )
          .in("billing_cycle_id", allCycleIds)
          .order("created_at", { ascending: false })
      : { data: [], error: null }

  if (assetsResult.error) throw new Error(assetsResult.error.message)
  const allAssets = assetsResult.data ?? []

  // Fetch plan and catalog names via separate queries (no FK joins)
  const planIds = [...new Set(cycles.map((c) => c.plan_id as string).filter(Boolean))]
  const assetIds = [...new Set(allAssets.map((a) => a.asset_id as string).filter(Boolean))]

  const [planesResult, catalogResult] = await Promise.all([
    planIds.length > 0
      ? supabase.from("media_planes").select("id, nombre").in("id", planIds)
      : { data: [] as { id: unknown; nombre: unknown }[], error: null },
    assetIds.length > 0
      ? supabase.from("media_assets_catalogo").select("id, nombre").in("id", assetIds)
      : { data: [] as { id: unknown; nombre: unknown }[], error: null },
  ])

  const planMap = new Map(
    (planesResult.data ?? []).map((p) => [p.id as string, p.nombre as string]),
  )
  const catalogMap = new Map(
    (catalogResult.data ?? []).map((a) => [a.id as string, a.nombre as string]),
  )

  const usadosPorCiclo = new Map<string, number>()
  for (const a of allAssets) {
    const cid = a.billing_cycle_id as string
    usadosPorCiclo.set(
      cid,
      (usadosPorCiclo.get(cid) ?? 0) + (a.costo_creditos as number),
    )
  }

  const currentAssets = allAssets.filter(
    (a) => (a.billing_cycle_id as string) === currentCycleId,
  )

  const currentAsignados = currentCycle
    ? (currentCycle.creditos_asignados as number)
    : 0
  const currentRollover = currentCycle
    ? (currentCycle.creditos_rollover as number)
    : 0
  const currentUsados = currentCycleId
    ? (usadosPorCiclo.get(currentCycleId) ?? 0)
    : 0
  const currentDisponibles = currentAsignados + currentRollover - currentUsados
  const pct = Math.round(
    (currentUsados / (currentAsignados + currentRollover || 1)) * 100,
  )
  const reporteUrl = currentCycleId
    ? `/api/media/reporte/${currentCycleId}`
    : null

  return (
    <main className="mx-auto max-w-4xl space-y-10 px-6 py-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Media</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Créditos y assets de contenido CT Media
          </p>
        </div>
        {reporteUrl ? (
          <Button asChild variant="outline">
            <a href={reporteUrl} target="_blank" rel="noreferrer">
              Descargar reporte
            </a>
          </Button>
        ) : null}
      </div>

      {!currentCycle ? (
        <div className="rounded-xl border border-dashed border-border bg-white px-6 py-14 text-center">
          <p className="font-medium">Media no activado</p>
          <p className="mt-1 text-sm text-muted-foreground">
            El equipo de ColombiaTech configurará tu plan de créditos.
          </p>
        </div>
      ) : (
        <>
          {/* Balance */}
          <section className="rounded-xl border border-border bg-white p-6">
            <p className="text-5xl font-bold">{currentDisponibles}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              créditos disponibles de {currentAsignados} del plan
              {currentRollover > 0 ? ` + ${currentRollover} de rollover` : ""}
            </p>
            <div className="mt-4 h-3 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-[#42B3F3] transition-all"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              {pct}% asignado a piezas ·{" "}
              <span className="font-medium">1 crédito = $1 USD</span>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Tus créditos se recargan el 1 de cada mes
            </p>
          </section>

          {/* Assets activos */}
          {currentAssets.length > 0 ? (
            <section>
              <h2 className="text-xl font-semibold">
                Assets activos —{" "}
                <span className="capitalize text-muted-foreground">
                  {formatPeriodo(currentCycle.periodo as string)}
                </span>
              </h2>
              <div className="mt-4 space-y-3">
                {currentAssets.map((a) => {
                  const estado =
                    (a.estado as AssetEstado) ?? "pendiente_insumos"
                  const nombre = catalogMap.get(a.asset_id as string) ?? "Asset"
                  const deliveredAt = formatDate(
                    a.entregado_at as string | null,
                  )
                  const hoy = hoyBogota()
                  const fechaLimiteRaw =
                    (a.insumos_fecha_limite as string | null) ?? null
                  const fechaLimite = formatFechaCorta(fechaLimiteRaw)
                  const limiteEstado = estadoFechaLimite(fechaLimiteRaw, hoy)
                  const planeada = formatFechaCorta(
                    fechaPlaneadaVisible(
                      (a.fecha_planeada as string | null) ?? null,
                      hoy,
                    ),
                  )
                  const limiteVencida =
                    limiteEstado === "vencida" && estado === "pendiente_insumos"
                  return (
                    <div
                      key={a.id as string}
                      className="flex items-start justify-between gap-3 rounded-xl border border-border bg-white px-4 py-3"
                    >
                      <div>
                        <p className="font-medium">{nombre}</p>
                        {fechaLimite ? (
                          <p
                            className={
                              limiteVencida
                                ? "mt-0.5 text-xs font-medium text-amber-700"
                                : "mt-0.5 text-xs text-muted-foreground"
                            }
                          >
                            Entrega de insumos: {fechaLimite}
                            {limiteVencida ? " (vencida)" : ""}
                            {limiteEstado === "hoy" && !limiteVencida
                              ? " (hoy)"
                              : ""}
                          </p>
                        ) : null}
                        {planeada && !deliveredAt ? (
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            Publicación prevista: {planeada}
                          </p>
                        ) : null}
                        {deliveredAt ? (
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            Entregado: {deliveredAt}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {a.evidencias_url ? (
                          <a
                            href={a.evidencias_url as string}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs text-secondary hover:underline"
                          >
                            Ver entregable
                          </a>
                        ) : null}
                        <Badge>{ESTADO_LABELS[estado]}</Badge>
                        {estado === "entregado" ? (
                          <AprobarAssetButton assetId={a.id as string} />
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          ) : null}

          {/* Timeline */}
          <section>
            <h2 className="text-xl font-semibold">Historial de créditos</h2>
            <div className="mt-4 space-y-2">
              {cycles.map((c, idx) => {
                const cid = c.id as string
                const asignados = c.creditos_asignados as number
                const rollover = c.creditos_rollover as number
                const usados = usadosPorCiclo.get(cid) ?? 0
                const disponibles = asignados + rollover - usados
                const planNombre = planMap.get(c.plan_id as string) ?? "—"
                return (
                  <div
                    key={cid}
                    className="flex flex-wrap items-center gap-4 rounded-lg border border-border bg-white px-4 py-3 text-sm"
                  >
                    <span className="min-w-24 font-medium capitalize">
                      {formatPeriodo(c.periodo as string)}
                    </span>
                    <span className="text-muted-foreground">{planNombre}</span>
                    <span className="ml-auto flex gap-4 text-right text-xs text-muted-foreground">
                      <span>Plan {asignados}</span>
                      {rollover > 0 ? (
                        <span>Roll. +{rollover}</span>
                      ) : null}
                      <span>En piezas {usados}</span>
                      <span className="font-semibold text-foreground">
                        Disp. {disponibles}
                      </span>
                    </span>
                    {idx === 0 ? (
                      <Badge variant="secondary">Activo</Badge>
                    ) : (
                      <Badge variant="outline">Cerrado</Badge>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        </>
      )}
    </main>
  )
}


export default async function PortalMediaPage() {
  const auth = await getAuthContext()
  if (auth.rol === "media_contacto") {
    return PortalMediaContactoPage()
  }
  return PortalMediaSponsorPage()
}
