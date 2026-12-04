"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth/require-admin";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  hasCicloOwner,
  isCierreMensualCompatible,
  snapshotTarifaCredito,
  validateAcuerdoCampos,
  validateEdicionCreditos,
} from "@/lib/media/acuerdo";
import {
  assertMarcaPath,
  isMissingTableError,
  planUploadMarcaAdmin,
  tipoMarcaDeItem,
} from "@/lib/media/insumos-marca";
import { MEDIA_INSUMOS_BUCKET } from "@/lib/media/media-insumos";
import {
  checklistItemsToText,
  normalizeInstruccionesInsumos,
  parseChecklistItems,
  type InstruccionesInsumosInput,
} from "@/lib/media/portal-cliente";
import { notifySlackInsumoSubido } from "@/lib/notifications/slack";

export type MediaActionState = { error: string | null; success?: boolean };
export type MediaActionStateWithId = MediaActionState & { clienteId?: string };

export type AcuerdoMediaInput = {
  planId: string;
  creditosAsignados: number;
  /** null = histórico sin registrar (solo edición; activación exige valor). */
  montoContratadoUsd: number | null;
  fechaInicio: string | null;
  fechaFin: string | null;
};

type AssetEstado =
  | "pendiente_insumos"
  | "insumos_recibidos"
  | "en_ejecucion"
  | "entregado"
  | "aprobado";

function firstOfMonth(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-01`;
}

function revalidateMedia(clienteId?: string) {
  revalidatePath("/admin/media");
  if (clienteId) revalidatePath(`/admin/media/${clienteId}`);
  revalidatePath("/portal/media");
  revalidatePath("/portal/dashboard");
}

async function sumCreditosConsumidos(
  admin: ReturnType<typeof createAdminClient>,
  billingCycleId: string,
): Promise<{ total: number; error: string | null }> {
  const { data, error } = await admin
    .from("media_assets_ejecutados")
    .select("costo_creditos, estado")
    .eq("billing_cycle_id", billingCycleId);

  if (error) return { total: 0, error: error.message };

  const total = (data ?? [])
    .filter((a) => a.estado !== "cancelado")
    .reduce((s, a) => s + (Number(a.costo_creditos) || 0), 0);

  return { total, error: null };
}

// ── Clientes ────────────────────────────────────────────────────────────────

export async function crearClienteMedia(
  formData: FormData,
): Promise<MediaActionStateWithId> {
  await requireAdmin();
  const admin = createAdminClient();

  const nombre = (formData.get("nombre") as string | null)?.trim() ?? "";
  const empresa = (formData.get("empresa") as string | null)?.trim() || null;
  const emailContacto =
    (formData.get("email_contacto") as string | null)?.trim() || null;
  const telefono =
    (formData.get("telefono") as string | null)?.trim() || null;
  const notas = (formData.get("notas") as string | null)?.trim() || null;
  const sponsorId =
    (formData.get("sponsor_id") as string | null)?.trim() || null;

  if (!nombre) return { error: "El nombre es requerido." };

  const { data, error } = await admin
    .from("media_clientes")
    .insert({
      nombre,
      empresa,
      email_contacto: emailContacto,
      telefono,
      notas,
      sponsor_id: sponsorId,
    })
    .select("id")
    .single();

  if (error) return { error: error.message };

  revalidateMedia();
  return { error: null, clienteId: (data as { id: string }).id };
}

export async function toggleClienteMedia(
  clienteId: string,
  activo: boolean,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const { error } = await admin
    .from("media_clientes")
    .update({ activo })
    .eq("id", clienteId);

  if (error) return { error: error.message };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

export async function eliminarClienteMedia(
  clienteId: string,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const { data: cycles, error: cyclesError } = await admin
    .from("media_billing_cycles")
    .select("id")
    .eq("cliente_id", clienteId);

  if (cyclesError) return { error: cyclesError.message };

  const cycleIds = (cycles ?? []).map((c) => c.id as string);

  if (cycleIds.length > 0) {
    const { error: assetsError } = await admin
      .from("media_assets_ejecutados")
      .delete()
      .in("billing_cycle_id", cycleIds);
    if (assetsError) return { error: assetsError.message };

    const { error: topupsError } = await admin
      .from("media_ciclo_topups")
      .delete()
      .in("ciclo_id", cycleIds);
    if (topupsError) return { error: topupsError.message };

    const { error: deleteCyclesError } = await admin
      .from("media_billing_cycles")
      .delete()
      .eq("cliente_id", clienteId);
    if (deleteCyclesError) return { error: deleteCyclesError.message };
  }

  const { error } = await admin
    .from("media_clientes")
    .delete()
    .eq("id", clienteId);

  if (error) return { error: error.message };

  revalidatePath("/admin/media");
  return { error: null, success: true };
}

// ── Ciclos ───────────────────────────────────────────────────────────────────

export async function activarMediaCliente(
  clienteId: string,
  acuerdo: AcuerdoMediaInput,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const validationError = validateAcuerdoCampos({
    montoContratadoUsd: acuerdo.montoContratadoUsd,
    creditosAsignados: acuerdo.creditosAsignados,
    fechaInicio: acuerdo.fechaInicio,
    fechaFin: acuerdo.fechaFin,
    requireContratoFields: true,
  });
  if (validationError) return { error: validationError };
  if (
    acuerdo.montoContratadoUsd === null ||
    !acuerdo.fechaInicio ||
    !acuerdo.fechaFin
  ) {
    return { error: "Monto y fechas del acuerdo son obligatorios al activar." };
  }

  const [planResult, clienteResult] = await Promise.all([
    admin
      .from("media_planes")
      .select("id, creditos_mensuales, tarifa_credito_usd")
      .eq("id", acuerdo.planId)
      .eq("activo", true)
      .maybeSingle(),
    admin
      .from("media_clientes")
      .select("sponsor_id")
      .eq("id", clienteId)
      .maybeSingle(),
  ]);

  if (planResult.error) return { error: planResult.error.message };
  if (!planResult.data) return { error: "Plan no encontrado." };
  if (clienteResult.error) return { error: clienteResult.error.message };
  if (!clienteResult.data) return { error: "Cliente no encontrado." };

  const sponsorId = (clienteResult.data.sponsor_id as string | null) ?? null;
  // CRM puede activar sin sponsor: dueño = cliente_id. Portal solo ve ciclos
  // con sponsor_id (RLS legacy). No inventar sponsors ficticios.
  if (!hasCicloOwner({ sponsorId, clienteId })) {
    return { error: "El ciclo requiere cliente o sponsor como dueño." };
  }

  const tarifaSnapshot = snapshotTarifaCredito(
    planResult.data.tarifa_credito_usd === null ||
      planResult.data.tarifa_credito_usd === undefined
      ? null
      : Number(planResult.data.tarifa_credito_usd),
  );

  const insert: Record<string, unknown> = {
    cliente_id: clienteId,
    plan_id: acuerdo.planId,
    periodo: acuerdo.fechaInicio,
    creditos_asignados: Math.round(acuerdo.creditosAsignados),
    creditos_rollover: 0,
    monto_contratado_usd: acuerdo.montoContratadoUsd,
    fecha_inicio: acuerdo.fechaInicio,
    fecha_fin: acuerdo.fechaFin,
    tarifa_credito_usd: tarifaSnapshot,
  };
  if (sponsorId) insert.sponsor_id = sponsorId;

  const { error } = await admin.from("media_billing_cycles").insert(insert);
  if (error) return { error: error.message };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

export async function actualizarCreditosCiclo(
  billingCycleId: string,
  creditosAsignados: number,
  clienteId: string,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const { data: cycle, error: cycleError } = await admin
    .from("media_billing_cycles")
    .select("id, creditos_extra, creditos_rollover")
    .eq("id", billingCycleId)
    .maybeSingle();

  if (cycleError) return { error: cycleError.message };
  if (!cycle) return { error: "Ciclo no encontrado." };

  const consumidosResult = await sumCreditosConsumidos(admin, billingCycleId);
  if (consumidosResult.error) return { error: consumidosResult.error };

  const asignados = Math.round(creditosAsignados);
  const saldoError = validateEdicionCreditos({
    creditosAsignados: asignados,
    creditosExtra: (cycle.creditos_extra as number | null) ?? 0,
    creditosRollover: (cycle.creditos_rollover as number) || 0,
    creditosConsumidos: consumidosResult.total,
  });
  if (saldoError) return { error: saldoError };

  const { error } = await admin
    .from("media_billing_cycles")
    .update({ creditos_asignados: asignados })
    .eq("id", billingCycleId);

  if (error) return { error: error.message };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

export async function cerrarCicloCliente(
  billingCycleId: string,
  nuevoPlanId: string,
  clienteId: string,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const { data: cycle, error: cycleError } = await admin
    .from("media_billing_cycles")
    .select(
      "id, cliente_id, sponsor_id, periodo, creditos_asignados, creditos_extra, creditos_rollover, fecha_inicio, fecha_fin",
    )
    .eq("id", billingCycleId)
    .maybeSingle();

  if (cycleError) return { error: cycleError.message };
  if (!cycle) return { error: "Ciclo no encontrado." };

  if (
    !isCierreMensualCompatible({
      fechaInicio: (cycle.fecha_inicio as string | null) ?? null,
      fechaFin: (cycle.fecha_fin as string | null) ?? null,
    })
  ) {
    return {
      error:
        "Este acuerdo usa un período libre. El cierre mensual automático no aplica: no se inventa el siguiente período ni el destino del saldo. Configura el próximo acuerdo manualmente cuando corresponda.",
    };
  }

  const [usadosResult, planResult] = await Promise.all([
    admin
      .from("media_assets_ejecutados")
      .select("costo_creditos, estado")
      .eq("billing_cycle_id", billingCycleId),
    admin
      .from("media_planes")
      .select("id, creditos_mensuales")
      .eq("id", nuevoPlanId)
      .maybeSingle(),
  ]);

  if (usadosResult.error) return { error: usadosResult.error.message };
  if (planResult.error) return { error: planResult.error.message };
  if (!planResult.data) return { error: "Plan nuevo no encontrado." };

  const creditosUsados = (usadosResult.data ?? [])
    .filter((a) => a.estado !== "cancelado")
    .reduce((s: number, a) => s + (Number(a.costo_creditos) || 0), 0);

  const asignados = (cycle.creditos_asignados as number) || 0;
  const extra = (cycle.creditos_extra as number | null) ?? 0;
  const rollover = (cycle.creditos_rollover as number) || 0;
  const disponibles = asignados + extra + rollover - creditosUsados;

  const nuevoRollover = Math.min(
    Math.max(disponibles, 0),
    planResult.data.creditos_mensuales as number,
  );

  const periodoActual = new Date(`${cycle.periodo as string}T00:00:00`);
  const nuevoPeriodo = firstOfMonth(
    new Date(
      periodoActual.getFullYear(),
      periodoActual.getMonth() + 1,
      1,
    ),
  );

  // No inventar monto, fechas ni tarifa de contrato en el ciclo del cierre.
  const insert: Record<string, unknown> = {
    cliente_id: cycle.cliente_id,
    plan_id: nuevoPlanId,
    periodo: nuevoPeriodo,
    creditos_asignados: planResult.data.creditos_mensuales,
    creditos_rollover: nuevoRollover,
  };
  if (cycle.sponsor_id) insert.sponsor_id = cycle.sponsor_id;

  const { error } = await admin.from("media_billing_cycles").insert(insert);
  if (error) return { error: error.message };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

// ── Top-ups ──────────────────────────────────────────────────────────────────

export async function agregarTopup(
  cicloId: string,
  creditos: number,
  motivo: string,
  clienteId: string,
): Promise<MediaActionState> {
  const { user } = await requireAdmin();
  const admin = createAdminClient();

  const { data: cycle, error: cycleError } = await admin
    .from("media_billing_cycles")
    .select("id, creditos_extra")
    .eq("id", cicloId)
    .maybeSingle();

  if (cycleError) return { error: cycleError.message };
  if (!cycle) return { error: "Ciclo no encontrado." };

  const currentExtra = (cycle.creditos_extra as number | null) ?? 0;

  const [topupResult, updateResult] = await Promise.all([
    admin.from("media_ciclo_topups").insert({
      ciclo_id: cicloId,
      creditos,
      motivo,
      creado_por: user.email,
    }),
    admin
      .from("media_billing_cycles")
      .update({ creditos_extra: currentExtra + creditos })
      .eq("id", cicloId),
  ]);

  if (topupResult.error) return { error: topupResult.error.message };
  if (updateResult.error) return { error: updateResult.error.message };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

export async function editarTopup(
  topupId: string,
  creditos: number,
  motivo: string,
  clienteId: string,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  if (!Number.isFinite(creditos) || creditos <= 0) {
    return { error: "Los créditos deben ser un número mayor a 0." };
  }
  if (!motivo.trim()) return { error: "El motivo es requerido." };

  const { data: topup, error: topupError } = await admin
    .from("media_ciclo_topups")
    .select("id, ciclo_id, creditos")
    .eq("id", topupId)
    .maybeSingle();

  if (topupError) return { error: topupError.message };
  if (!topup) return { error: "Top-up no encontrado." };

  const { data: cycle, error: cycleError } = await admin
    .from("media_billing_cycles")
    .select("id, creditos_extra")
    .eq("id", topup.ciclo_id as string)
    .maybeSingle();

  if (cycleError) return { error: cycleError.message };
  if (!cycle) return { error: "Ciclo no encontrado." };

  const prev = (topup.creditos as number) || 0;
  const next = Math.round(creditos);
  const currentExtra = (cycle.creditos_extra as number | null) ?? 0;
  const newExtra = currentExtra - prev + next;
  if (newExtra < 0) {
    return { error: "El ajuste dejaría el top-up total en negativo." };
  }

  const [updateTopup, updateCycle] = await Promise.all([
    admin
      .from("media_ciclo_topups")
      .update({ creditos: next, motivo: motivo.trim() })
      .eq("id", topupId),
    admin
      .from("media_billing_cycles")
      .update({ creditos_extra: newExtra })
      .eq("id", cycle.id as string),
  ]);

  if (updateTopup.error) return { error: updateTopup.error.message };
  if (updateCycle.error) return { error: updateCycle.error.message };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

export async function eliminarTopup(
  topupId: string,
  clienteId: string,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const { data: topup, error: topupError } = await admin
    .from("media_ciclo_topups")
    .select("id, ciclo_id, creditos")
    .eq("id", topupId)
    .maybeSingle();

  if (topupError) return { error: topupError.message };
  if (!topup) return { error: "Top-up no encontrado." };

  const { data: cycle, error: cycleError } = await admin
    .from("media_billing_cycles")
    .select("id, creditos_extra")
    .eq("id", topup.ciclo_id as string)
    .maybeSingle();

  if (cycleError) return { error: cycleError.message };
  if (!cycle) return { error: "Ciclo no encontrado." };

  const prev = (topup.creditos as number) || 0;
  const currentExtra = (cycle.creditos_extra as number | null) ?? 0;
  const newExtra = Math.max(0, currentExtra - prev);

  const { error: deleteError } = await admin
    .from("media_ciclo_topups")
    .delete()
    .eq("id", topupId);
  if (deleteError) return { error: deleteError.message };

  const { error: updateError } = await admin
    .from("media_billing_cycles")
    .update({ creditos_extra: newExtra })
    .eq("id", cycle.id as string);
  if (updateError) return { error: updateError.message };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

// ── Assets ejecutados ────────────────────────────────────────────────────────

export async function activarAssetCliente(
  billingCycleId: string,
  assetId: string,
  clienteId: string,
  eventoId?: string,
  instrucciones?: InstruccionesInsumosInput,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const instruccionesPatch = instrucciones
    ? normalizeInstruccionesInsumos(instrucciones)
    : null;
  if (instruccionesPatch && !instruccionesPatch.ok) {
    return { error: instruccionesPatch.error };
  }

  const [cycleResult, assetResult] = await Promise.all([
    admin
      .from("media_billing_cycles")
      .select("id, cliente_id, sponsor_id, creditos_asignados, creditos_extra, creditos_rollover")
      .eq("id", billingCycleId)
      .maybeSingle(),
    admin
      .from("media_assets_catalogo")
      .select("id, costo_creditos")
      .eq("id", assetId)
      .eq("activo", true)
      .maybeSingle(),
  ]);

  if (cycleResult.error) return { error: cycleResult.error.message };
  if (!cycleResult.data) return { error: "Ciclo no encontrado." };
  if (assetResult.error) return { error: assetResult.error.message };
  if (!assetResult.data) return { error: "Asset no encontrado." };

  const { data: usados, error: usadosError } = await admin
    .from("media_assets_ejecutados")
    .select("costo_creditos, estado")
    .eq("billing_cycle_id", billingCycleId);

  if (usadosError) return { error: usadosError.message };

  const creditosUsados = (usados ?? [])
    .filter((a) => a.estado !== "cancelado")
    .reduce((s: number, a) => s + (Number(a.costo_creditos) || 0), 0);

  const cycle = cycleResult.data;
  const asignados = (cycle.creditos_asignados as number) || 0;
  const extra = (cycle.creditos_extra as number | null) ?? 0;
  const rollover = (cycle.creditos_rollover as number) || 0;
  const disponibles = asignados + extra + rollover - creditosUsados;
  const costo = assetResult.data.costo_creditos as number;

  if (costo > disponibles) {
    return {
      error: `Saldo insuficiente. Disponibles: ${disponibles} cr., costo: ${costo}.`,
    };
  }

  const insert: Record<string, unknown> = {
    billing_cycle_id: billingCycleId,
    asset_id: assetId,
    costo_creditos: costo,
  };
  if (cycle.sponsor_id) insert.sponsor_id = cycle.sponsor_id;
  if (eventoId) insert.evento_id = eventoId;
  if (instruccionesPatch?.ok) Object.assign(insert, instruccionesPatch.patch);

  const { error } = await admin.from("media_assets_ejecutados").insert(insert);
  if (error) return { error: error.message };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

export async function actualizarEstadoAsset(
  assetId: string,
  estado: AssetEstado,
  clienteId: string,
  notas_cs?: string | null,
  evidencias_url?: string | null,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const patch: Record<string, unknown> = { estado };
  if (notas_cs !== undefined) patch.notas_cs = notas_cs;
  if (evidencias_url !== undefined) patch.evidencias_url = evidencias_url;
  if (estado === "entregado") patch.entregado_at = new Date().toISOString();
  if (estado === "aprobado") patch.aprobado_at = new Date().toISOString();

  const { error } = await admin
    .from("media_assets_ejecutados")
    .update(patch)
    .eq("id", assetId);

  if (error) return { error: error.message };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

/** Crea o edita las instrucciones de insumos que ve el cliente en la pieza. */
export async function actualizarInstruccionesInsumos(
  assetEjecutadoId: string,
  clienteId: string,
  input: InstruccionesInsumosInput,
): Promise<MediaActionState> {
  await requireAdmin();
  const normalized = normalizeInstruccionesInsumos(input);
  if (!normalized.ok) return { error: normalized.error };

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("media_assets_ejecutados")
    .update(normalized.patch)
    .eq("id", assetEjecutadoId)
    .select("id");

  if (error) return { error: error.message };
  if (!data || data.length === 0) return { error: "Pieza no encontrada." };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

/**
 * Actualiza solo las fechas de la pieza (límite de insumos / planeada).
 * El cliente las ve en /portal/media.
 */
export async function actualizarFechasPieza(
  assetEjecutadoId: string,
  clienteId: string,
  input: { fechaLimite: string | null; fechaPlaneada: string | null },
): Promise<MediaActionState> {
  await requireAdmin();
  const normalized = normalizeInstruccionesInsumos({
    fechaLimite: input.fechaLimite,
    fechaPlaneada: input.fechaPlaneada,
  });
  if (!normalized.ok) return { error: normalized.error };

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("media_assets_ejecutados")
    .update({
      insumos_fecha_limite: normalized.patch.insumos_fecha_limite,
      fecha_planeada: normalized.patch.fecha_planeada ?? null,
    })
    .eq("id", assetEjecutadoId)
    .select("id");

  if (error) return { error: error.message };
  if (!data || data.length === 0) return { error: "Pieza no encontrada." };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

export async function eliminarAssetEjecutado(
  assetId: string,
  clienteId: string,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const { error } = await admin
    .from("media_assets_ejecutados")
    .delete()
    .eq("id", assetId);

  if (error) return { error: error.message };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

// ── Catálogo (global) ────────────────────────────────────────────────────────

export async function createCatalogAsset(
  nombre: string,
  descripcion: string | null,
  costoCreditos: number,
  insumosChecklist?: string | null,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const insert: Record<string, unknown> = {
    nombre,
    descripcion,
    costo_creditos: costoCreditos,
  };
  if (insumosChecklist !== undefined) {
    insert.insumos_checklist = checklistItemsToText(
      parseChecklistItems(insumosChecklist, {
        inferMarca: (label) => tipoMarcaDeItem(label),
      }),
    );
  }
  const { error } = await admin.from("media_assets_catalogo").insert(insert);

  if (error) return { error: error.message };
  revalidatePath("/admin/media/catalogo");
  return { error: null, success: true };
}

export async function updateCatalogAsset(
  id: string,
  nombre: string,
  descripcion: string | null,
  costoCreditos: number,
  insumosChecklist?: string | null,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const patch: Record<string, unknown> = {
    nombre,
    descripcion,
    costo_creditos: costoCreditos,
  };
  if (insumosChecklist !== undefined) {
    patch.insumos_checklist = checklistItemsToText(
      parseChecklistItems(insumosChecklist, {
        inferMarca: (label) => tipoMarcaDeItem(label),
      }),
    );
  }
  const { error } = await admin
    .from("media_assets_catalogo")
    .update(patch)
    .eq("id", id);

  if (error) return { error: error.message };
  revalidatePath("/admin/media/catalogo");
  return { error: null, success: true };
}

export async function toggleCatalogAsset(
  id: string,
  activo: boolean,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const { error } = await admin
    .from("media_assets_catalogo")
    .update({ activo })
    .eq("id", id);

  if (error) return { error: error.message };
  revalidatePath("/admin/media/catalogo");
  return { error: null, success: true };
}

// ── Planes ───────────────────────────────────────────────────────────────────

export async function crearPlan(
  nombre: string,
  creditosMensuales: number,
  precioUsd: number,
  tarifaCreditoUsd: number | null = null,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const { error } = await admin.from("media_planes").insert({
    nombre,
    creditos_mensuales: creditosMensuales,
    precio_usd: precioUsd,
    tarifa_credito_usd: tarifaCreditoUsd,
  });

  if (error) return { error: error.message };
  revalidatePath("/admin/media/planes");
  return { error: null, success: true };
}

export async function actualizarPlan(
  id: string,
  nombre: string,
  creditosMensuales: number,
  precioUsd: number,
  tarifaCreditoUsd: number | null = null,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const { error } = await admin
    .from("media_planes")
    .update({
      nombre,
      creditos_mensuales: creditosMensuales,
      precio_usd: precioUsd,
      tarifa_credito_usd: tarifaCreditoUsd,
    })
    .eq("id", id);

  if (error) return { error: error.message };
  revalidatePath("/admin/media/planes");
  return { error: null, success: true };
}

export async function togglePlan(
  id: string,
  activo: boolean,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const { error } = await admin
    .from("media_planes")
    .update({ activo })
    .eq("id", id);

  if (error) return { error: error.message };
  revalidatePath("/admin/media/planes");
  return { error: null, success: true };
}

export async function actualizarAcuerdoCiclo(
  billingCycleId: string,
  clienteId: string,
  acuerdo: AcuerdoMediaInput,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const validationError = validateAcuerdoCampos({
    montoContratadoUsd: acuerdo.montoContratadoUsd,
    creditosAsignados: acuerdo.creditosAsignados,
    fechaInicio: acuerdo.fechaInicio,
    fechaFin: acuerdo.fechaFin,
    requireContratoFields: false,
  });
  if (validationError) return { error: validationError };

  const { data: cycle, error: cycleError } = await admin
    .from("media_billing_cycles")
    .select("id, creditos_extra, creditos_rollover, periodo")
    .eq("id", billingCycleId)
    .maybeSingle();

  if (cycleError) return { error: cycleError.message };
  if (!cycle) return { error: "Ciclo no encontrado." };

  const { data: plan, error: planError } = await admin
    .from("media_planes")
    .select("id, tarifa_credito_usd")
    .eq("id", acuerdo.planId)
    .eq("activo", true)
    .maybeSingle();

  if (planError) return { error: planError.message };
  if (!plan) return { error: "Plan no encontrado." };

  const consumidosResult = await sumCreditosConsumidos(admin, billingCycleId);
  if (consumidosResult.error) return { error: consumidosResult.error };

  const asignados = Math.round(acuerdo.creditosAsignados);
  const saldoError = validateEdicionCreditos({
    creditosAsignados: asignados,
    creditosExtra: (cycle.creditos_extra as number | null) ?? 0,
    creditosRollover: (cycle.creditos_rollover as number) || 0,
    creditosConsumidos: consumidosResult.total,
  });
  if (saldoError) return { error: saldoError };

  const tarifaSnapshot = snapshotTarifaCredito(
    plan.tarifa_credito_usd === null || plan.tarifa_credito_usd === undefined
      ? null
      : Number(plan.tarifa_credito_usd),
  );

  const fechaInicio = acuerdo.fechaInicio?.trim() || null;
  const fechaFin = acuerdo.fechaFin?.trim() || null;

  const { error } = await admin
    .from("media_billing_cycles")
    .update({
      plan_id: acuerdo.planId,
      creditos_asignados: asignados,
      monto_contratado_usd: acuerdo.montoContratadoUsd,
      fecha_inicio: fechaInicio,
      fecha_fin: fechaFin,
      // Conserva período histórico si las fechas siguen Sin registrar.
      periodo: fechaInicio ?? (cycle.periodo as string),
      tarifa_credito_usd: tarifaSnapshot,
    })
    .eq("id", billingCycleId);

  if (error) return { error: error.message };

  revalidateMedia(clienteId);
  return { error: null, success: true };
}

/** @deprecated Prefer actualizarAcuerdoCiclo; kept for callers that only change plan+créditos. */
export async function cambiarPlanCiclo(
  billingCycleId: string,
  nuevoPlanId: string,
  clienteId: string,
  creditosAsignados?: number,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();

  const { data: cycle, error: cycleError } = await admin
    .from("media_billing_cycles")
    .select(
      "id, creditos_asignados, creditos_extra, creditos_rollover, monto_contratado_usd, fecha_inicio, fecha_fin",
    )
    .eq("id", billingCycleId)
    .maybeSingle();

  if (cycleError) return { error: cycleError.message };
  if (!cycle) return { error: "Ciclo no encontrado." };

  const fechaInicio = (cycle.fecha_inicio as string | null) ?? null;
  const fechaFin = (cycle.fecha_fin as string | null) ?? null;
  const monto =
    cycle.monto_contratado_usd === null ||
    cycle.monto_contratado_usd === undefined
      ? null
      : Number(cycle.monto_contratado_usd);

  if (
    !fechaInicio ||
    !fechaFin ||
    monto === null ||
    !Number.isFinite(monto)
  ) {
    return {
      error:
        "Completa monto y fechas del acuerdo antes de cambiar solo el plan. Usa la configuración del acuerdo.",
    };
  }

  return actualizarAcuerdoCiclo(billingCycleId, clienteId, {
    planId: nuevoPlanId,
    creditosAsignados:
      typeof creditosAsignados === "number" &&
      Number.isFinite(creditosAsignados) &&
      creditosAsignados > 0
        ? Math.round(creditosAsignados)
        : (cycle.creditos_asignados as number),
    montoContratadoUsd: monto,
    fechaInicio,
    fechaFin,
  });
}

// ── Insumos de marca por empresa (reutilizables en todas sus piezas) ─────────
// Mismo flujo que eventos: prepare → uploadToSignedUrl → finalize.

export async function prepararSubidaMarcaAdmin(
  clienteId: string,
  tipo: string,
  filename: string,
): Promise<{ data: { path: string; token: string } | null; error: string | null }> {
  const { user } = await requireAdmin();
  const plan = planUploadMarcaAdmin({
    clienteId,
    tipo,
    filename,
    uuid: crypto.randomUUID(),
    userId: user.id,
  });
  if (!plan.ok) return { data: null, error: plan.error };
  const admin = createAdminClient();
  const { data, error } = await admin.storage
    .from(MEDIA_INSUMOS_BUCKET)
    .createSignedUploadUrl(plan.storagePath);
  if (error) return { data: null, error: error.message };
  return { data: { path: data.path, token: data.token }, error: null };
}

export async function finalizarSubidaMarcaAdmin(
  clienteId: string,
  tipo: string,
  storagePath: string,
  filename: string,
): Promise<MediaActionState> {
  const { user } = await requireAdmin();
  const plan = planUploadMarcaAdmin({
    clienteId,
    tipo,
    filename,
    uuid: "check",
    userId: user.id,
  });
  if (!plan.ok) return { error: plan.error };
  const pathCheck = assertMarcaPath({ storagePath, clienteId, tipo });
  if (!pathCheck.ok) return { error: pathCheck.error };

  const admin = createAdminClient();
  const { error } = await admin
    .from("media_cliente_insumos_marca")
    .insert({ ...plan.insert, storage_path: storagePath });
  if (error) {
    await admin.storage.from(MEDIA_INSUMOS_BUCKET).remove([storagePath]);
    if (isMissingTableError(error)) {
      return { error: "Falta aplicar la migración 0027 (archivos de marca)." };
    }
    return { error: error.message };
  }
  const { data: cli } = await admin
    .from("media_clientes")
    .select("nombre, empresa")
    .eq("id", clienteId)
    .maybeSingle();
  void notifySlackInsumoSubido({
    kind: "marca",
    clienteId,
    clienteNombre:
      (cli?.empresa as string | null)?.trim() ||
      (cli?.nombre as string | null)?.trim() ||
      null,
    itemLabel: tipo,
    filename,
  });
  revalidateMedia(clienteId);
  return { error: null, success: true };
}

export async function eliminarInsumoMarcaAdmin(
  archivoId: string,
  clienteId: string,
): Promise<MediaActionState> {
  await requireAdmin();
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("media_cliente_insumos_marca")
    .delete()
    .eq("id", archivoId)
    .eq("cliente_id", clienteId)
    .select("storage_path");
  if (error) return { error: error.message };
  const path = data?.[0]?.storage_path as string | undefined;
  if (!path) return { error: "Archivo no encontrado." };

  const { count } = await admin
    .from("media_cliente_insumos_marca")
    .select("id", { count: "exact", head: true })
    .eq("storage_path", path);
  if (!count) {
    await admin.storage.from(MEDIA_INSUMOS_BUCKET).remove([path]);
  }
  revalidateMedia(clienteId);
  return { error: null, success: true };
}

/** Descarga firmada de un insumo de pieza (archivo). */
export async function firmarDescargaInsumoAdmin(
  insumoId: string,
): Promise<{ error: string | null; signedUrl?: string }> {
  await requireAdmin();
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("media_asset_insumos")
    .select("id, nombre_archivo, storage_path")
    .eq("id", insumoId)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data?.storage_path) {
    return { error: "Esta entrega no tiene archivo descargable." };
  }
  const { data: signed, error: signError } = await admin.storage
    .from(MEDIA_INSUMOS_BUCKET)
    .createSignedUrl(data.storage_path as string, 60, {
      download: (data.nombre_archivo as string | null) ?? undefined,
    });
  if (signError || !signed?.signedUrl) {
    return { error: signError?.message ?? "No se pudo firmar la URL." };
  }
  return { error: null, signedUrl: signed.signedUrl };
}
