"use server"

import { revalidatePath } from "next/cache"
import { requireMediaContacto, getAuthContext } from "@/lib/auth/require-admin"
import {
  MEDIA_EMPRESA_CONTACTOS_READY,
  assertMediaInsumoPath,
  type AssetClienteOwnership,
  type MediaContactoLink,
} from "@/lib/media/media-contacto-auth"
import {
  MEDIA_INSUMOS_BUCKET,
  planDownloadMediaInsumo,
  planUploadMediaInsumo,
  rejectMediaContactoPrivilege,
  type MediaInsumoRow,
  type MediaInsumoTipo,
} from "@/lib/media/media-insumos"
import {
  assertMarcaPath,
  authorizeDownloadMarcaContacto,
  authorizeUploadMarcaContacto,
  isMissingTableError,
} from "@/lib/media/insumos-marca"
import { CONTENIDO_TEXTO_MAX } from "@/lib/media/portal-cliente"
import { notifySlackInsumoSubido } from "@/lib/notifications/slack"
import { createAdminClient } from "@/lib/supabase/admin"

export type ContactoInsumoActionState = {
  error: string | null
  success?: boolean
  storagePath?: string
  signedUrl?: string
}

const loadLinksForUser = async (
  userId: string,
): Promise<MediaContactoLink[]> => {
  const admin = createAdminClient()
  const { data, error } = await admin
    .from("media_cliente_contactos")
    .select("id, cliente_id, auth_user_id, activo")
    .eq("auth_user_id", userId)
  if (error) throw new Error(error.message)
  return (data ?? []).map((r) => ({
    contactoId: r.id as string,
    clienteId: r.cliente_id as string,
    authUserId: (r.auth_user_id as string | null) ?? null,
    activo: r.activo === true,
  }))
}

const loadOwnership = async (
  assetEjecutadoId: string,
): Promise<AssetClienteOwnership | null> => {
  const admin = createAdminClient()
  const { data: asset, error } = await admin
    .from("media_assets_ejecutados")
    .select("id, billing_cycle_id")
    .eq("id", assetEjecutadoId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!asset) return null

  const { data: cycle, error: cycleError } = await admin
    .from("media_billing_cycles")
    .select("id, cliente_id")
    .eq("id", asset.billing_cycle_id as string)
    .maybeSingle()
  if (cycleError) throw new Error(cycleError.message)

  return {
    assetEjecutadoId: asset.id as string,
    billingCycleId: asset.billing_cycle_id as string,
    clienteId: (cycle?.cliente_id as string | null) ?? null,
  }
}

const loadClienteNombre = async (clienteId: string): Promise<string | null> => {
  const admin = createAdminClient()
  const { data } = await admin
    .from("media_clientes")
    .select("nombre, empresa")
    .eq("id", clienteId)
    .maybeSingle()
  if (!data) return null
  return (
    (data.empresa as string | null)?.trim() ||
    (data.nombre as string | null)?.trim() ||
    null
  )
}

const loadAssetNombre = async (
  assetEjecutadoId: string,
): Promise<string | null> => {
  const admin = createAdminClient()
  const { data: asset } = await admin
    .from("media_assets_ejecutados")
    .select("asset_id")
    .eq("id", assetEjecutadoId)
    .maybeSingle()
  if (!asset?.asset_id) return null
  const { data: cat } = await admin
    .from("media_assets_catalogo")
    .select("nombre")
    .eq("id", asset.asset_id as string)
    .maybeSingle()
  return (cat?.nombre as string | null) ?? null
}

const isMediaInsumoTipo = (v: string | null | undefined): v is MediaInsumoTipo =>
  v === "imagen" || v === "texto" || v === "archivo"

/**
 * Insumo de una pieza: mismo flujo que eventos (prepare → uploadToSignedUrl
 * desde el navegador → finalize), sin pasar el archivo por la server action
 * (límite de 1 MB). No cambia el estado del asset.
 */
export async function prepararSubidaInsumoPieza(input: {
  clienteId: string
  assetEjecutadoId: string
  filename: string
  checklistItemId?: string | null
  tipo?: string | null
}): Promise<{ data: { path: string; token: string } | null; error: string | null }> {
  const { user } = await requireMediaContacto()
  if (!MEDIA_EMPRESA_CONTACTOS_READY) {
    return { data: null, error: "Flujo de insumos Media no activado." }
  }

  const links = await loadLinksForUser(user.id)
  const ownership = await loadOwnership(input.assetEjecutadoId)
  const plan = planUploadMediaInsumo({
    profile: { userId: user.id, rol: "media_contacto", activo: true },
    links,
    ownership,
    clienteId: input.clienteId,
    assetEjecutadoId: input.assetEjecutadoId,
    filename: input.filename,
    uuid: crypto.randomUUID(),
    checklistItemId: input.checklistItemId,
    tipo: isMediaInsumoTipo(input.tipo) ? input.tipo : null,
  })
  if (!plan.ok) return { data: null, error: plan.error }

  const admin = createAdminClient()
  const { data, error } = await admin.storage
    .from(MEDIA_INSUMOS_BUCKET)
    .createSignedUploadUrl(plan.storagePath)
  if (error) return { data: null, error: error.message }
  return { data: { path: data.path, token: data.token }, error: null }
}

export async function finalizarSubidaInsumoPieza(input: {
  clienteId: string
  assetEjecutadoId: string
  storagePath: string
  filename: string
  checklistItemId?: string | null
  tipo?: string | null
  itemLabel?: string | null
}): Promise<ContactoInsumoActionState> {
  const { user } = await requireMediaContacto()
  if (!MEDIA_EMPRESA_CONTACTOS_READY) {
    return { error: "Flujo de insumos Media no activado." }
  }

  const links = await loadLinksForUser(user.id)
  const ownership = await loadOwnership(input.assetEjecutadoId)
  const plan = planUploadMediaInsumo({
    profile: { userId: user.id, rol: "media_contacto", activo: true },
    links,
    ownership,
    clienteId: input.clienteId,
    assetEjecutadoId: input.assetEjecutadoId,
    filename: input.filename,
    uuid: "check",
    checklistItemId: input.checklistItemId,
    tipo: isMediaInsumoTipo(input.tipo) ? input.tipo : null,
  })
  if (!plan.ok) return { error: plan.error }
  const pathCheck = assertMediaInsumoPath({
    storagePath: input.storagePath,
    clienteId: input.clienteId,
    assetEjecutadoId: input.assetEjecutadoId,
  })
  if (!pathCheck.ok) return { error: pathCheck.error }

  const admin = createAdminClient()
  const { error: insertError } = await admin
    .from("media_asset_insumos")
    .insert({ ...plan.insert, storage_path: input.storagePath })
  if (insertError) {
    await admin.storage.from(MEDIA_INSUMOS_BUCKET).remove([input.storagePath])
    return { error: insertError.message }
  }

  const [clienteNombre, assetNombre] = await Promise.all([
    loadClienteNombre(input.clienteId),
    loadAssetNombre(input.assetEjecutadoId),
  ])
  void notifySlackInsumoSubido({
    kind: "pieza_archivo",
    clienteId: input.clienteId,
    clienteNombre,
    assetEjecutadoId: input.assetEjecutadoId,
    assetNombre,
    itemLabel: input.itemLabel,
    filename: input.filename,
  })

  revalidatePath("/portal/media")
  revalidatePath(`/admin/media/${input.clienteId}`)
  return { error: null, success: true, storagePath: input.storagePath }
}

/** Guarda texto inline para un ítem tipo texto (con o sin archivo aparte). */
export async function guardarTextoInsumoPieza(input: {
  clienteId: string
  assetEjecutadoId: string
  checklistItemId: string
  texto: string
  itemLabel?: string | null
}): Promise<ContactoInsumoActionState> {
  const { user } = await requireMediaContacto()
  if (!MEDIA_EMPRESA_CONTACTOS_READY) {
    return { error: "Flujo de insumos Media no activado." }
  }

  const texto = input.texto.replace(/\r\n/g, "\n").trim()
  if (!texto) return { error: "Escribe un texto antes de guardar." }
  if (texto.length > CONTENIDO_TEXTO_MAX) {
    return {
      error: `El texto no puede superar ${CONTENIDO_TEXTO_MAX} caracteres.`,
    }
  }
  if (!input.checklistItemId.trim()) {
    return { error: "Ítem de checklist inválido." }
  }

  const links = await loadLinksForUser(user.id)
  const ownership = await loadOwnership(input.assetEjecutadoId)
  const plan = planUploadMediaInsumo({
    profile: { userId: user.id, rol: "media_contacto", activo: true },
    links,
    ownership,
    clienteId: input.clienteId,
    assetEjecutadoId: input.assetEjecutadoId,
    filename: "texto.txt",
    uuid: "check",
    checklistItemId: input.checklistItemId,
    tipo: "texto",
  })
  if (!plan.ok) return { error: plan.error }

  const link = links.find(
    (l) =>
      l.activo &&
      l.authUserId === user.id &&
      l.clienteId === input.clienteId,
  )
  if (!link) return { error: "Contacto no vinculado a esta empresa." }

  const admin = createAdminClient()
  const { error: insertError } = await admin.from("media_asset_insumos").insert({
    asset_ejecutado_id: input.assetEjecutadoId,
    cliente_id: input.clienteId,
    contacto_id: link.contactoId,
    nombre_archivo: null,
    storage_path: null,
    subido_por: user.id,
    checklist_item_id: input.checklistItemId.trim(),
    tipo: "texto",
    contenido_texto: texto,
  })
  if (insertError) return { error: insertError.message }

  const [clienteNombre, assetNombre] = await Promise.all([
    loadClienteNombre(input.clienteId),
    loadAssetNombre(input.assetEjecutadoId),
  ])
  void notifySlackInsumoSubido({
    kind: "pieza_texto",
    clienteId: input.clienteId,
    clienteNombre,
    assetEjecutadoId: input.assetEjecutadoId,
    assetNombre,
    itemLabel: input.itemLabel,
    previewTexto: texto,
  })

  revalidatePath("/portal/media")
  revalidatePath(`/admin/media/${input.clienteId}`)
  return { error: null, success: true }
}

export async function firmarDescargaInsumoMediaContacto(input: {
  insumoId: string
  claimedClienteId?: string
  claimedPath?: string
}): Promise<ContactoInsumoActionState> {
  const { user } = await requireMediaContacto()

  if (!MEDIA_EMPRESA_CONTACTOS_READY) {
    return { error: "Flujo de insumos Media no activado." }
  }

  const admin = createAdminClient()
  const { data, error } = await admin
    .from("media_asset_insumos")
    .select(
      "id, asset_ejecutado_id, cliente_id, contacto_id, nombre_archivo, storage_path, subido_por, created_at, checklist_item_id, tipo, contenido_texto",
    )
    .eq("id", input.insumoId)
    .maybeSingle()

  if (error) return { error: error.message }

  const insumo: MediaInsumoRow | null = data
    ? {
        id: data.id as string,
        assetEjecutadoId: data.asset_ejecutado_id as string,
        clienteId: data.cliente_id as string,
        contactoId: (data.contacto_id as string | null) ?? null,
        nombreArchivo: (data.nombre_archivo as string | null) ?? null,
        storagePath: (data.storage_path as string | null) ?? null,
        subidoPor: (data.subido_por as string | null) ?? null,
        createdAt: data.created_at as string,
        checklistItemId: (data.checklist_item_id as string | null) ?? null,
        tipo: isMediaInsumoTipo(data.tipo as string | null)
          ? (data.tipo as MediaInsumoTipo)
          : null,
        contenidoTexto: (data.contenido_texto as string | null) ?? null,
      }
    : null

  const links = await loadLinksForUser(user.id)
  const plan = planDownloadMediaInsumo({
    profile: { userId: user.id, rol: "media_contacto", activo: true },
    links,
    insumo,
    claimedClienteId: input.claimedClienteId,
    claimedPath: input.claimedPath,
  })
  if (!plan.ok) return { error: plan.error }

  const { data: signed, error: signError } = await admin.storage
    .from(MEDIA_INSUMOS_BUCKET)
    .createSignedUrl(plan.storagePath, 60, {
      download: insumo?.nombreArchivo ?? undefined,
    })

  if (signError || !signed?.signedUrl) {
    return { error: signError?.message ?? "No se pudo firmar la URL." }
  }

  return {
    error: null,
    success: true,
    signedUrl: signed.signedUrl,
    storagePath: plan.storagePath,
  }
}

export async function prepararSubidaMarcaContacto(input: {
  clienteId: string
  tipo: string
  filename: string
}): Promise<{ data: { path: string; token: string } | null; error: string | null }> {
  const { user } = await requireMediaContacto()
  if (!MEDIA_EMPRESA_CONTACTOS_READY) {
    return { data: null, error: "Flujo de insumos Media no activado." }
  }
  const links = await loadLinksForUser(user.id)
  const plan = authorizeUploadMarcaContacto({
    profile: { userId: user.id, rol: "media_contacto", activo: true },
    links,
    clienteId: input.clienteId,
    tipo: input.tipo,
    filename: input.filename,
    uuid: crypto.randomUUID(),
  })
  if (!plan.ok) return { data: null, error: plan.error }

  const admin = createAdminClient()
  const { data, error } = await admin.storage
    .from(MEDIA_INSUMOS_BUCKET)
    .createSignedUploadUrl(plan.storagePath)
  if (error) return { data: null, error: error.message }
  return { data: { path: data.path, token: data.token }, error: null }
}

export async function finalizarSubidaMarcaContacto(input: {
  clienteId: string
  tipo: string
  storagePath: string
  filename: string
}): Promise<ContactoInsumoActionState> {
  const { user } = await requireMediaContacto()
  if (!MEDIA_EMPRESA_CONTACTOS_READY) {
    return { error: "Flujo de insumos Media no activado." }
  }
  const links = await loadLinksForUser(user.id)
  const plan = authorizeUploadMarcaContacto({
    profile: { userId: user.id, rol: "media_contacto", activo: true },
    links,
    clienteId: input.clienteId,
    tipo: input.tipo,
    filename: input.filename,
    uuid: "check",
  })
  if (!plan.ok) return { error: plan.error }
  const pathCheck = assertMarcaPath({
    storagePath: input.storagePath,
    clienteId: input.clienteId,
    tipo: input.tipo,
  })
  if (!pathCheck.ok) return { error: pathCheck.error }

  const admin = createAdminClient()
  const { error: insertError } = await admin
    .from("media_cliente_insumos_marca")
    .insert({ ...plan.insert, storage_path: input.storagePath })
  if (insertError) {
    await admin.storage.from(MEDIA_INSUMOS_BUCKET).remove([input.storagePath])
    if (isMissingTableError(insertError)) {
      return { error: "Los archivos de marca aún no están activos." }
    }
    return { error: insertError.message }
  }

  const clienteNombre = await loadClienteNombre(input.clienteId)
  void notifySlackInsumoSubido({
    kind: "marca",
    clienteId: input.clienteId,
    clienteNombre,
    itemLabel: input.tipo,
    filename: input.filename,
  })

  revalidatePath("/portal/media")
  revalidatePath(`/admin/media/${input.clienteId}`)
  return { error: null, success: true, storagePath: input.storagePath }
}

export async function firmarDescargaInsumoMarcaContacto(input: {
  archivoId: string
}): Promise<ContactoInsumoActionState> {
  const { user } = await requireMediaContacto()
  if (!MEDIA_EMPRESA_CONTACTOS_READY) {
    return { error: "Flujo de insumos Media no activado." }
  }

  const admin = createAdminClient()
  const { data, error } = await admin
    .from("media_cliente_insumos_marca")
    .select("id, cliente_id, nombre_archivo, storage_path")
    .eq("id", input.archivoId)
    .maybeSingle()
  if (error) return { error: error.message }

  const links = await loadLinksForUser(user.id)
  const plan = authorizeDownloadMarcaContacto({
    profile: { userId: user.id, rol: "media_contacto", activo: true },
    links,
    archivo: data
      ? {
          clienteId: data.cliente_id as string,
          storagePath: data.storage_path as string,
        }
      : null,
  })
  if (!plan.ok) return { error: plan.error }

  const { data: signed, error: signError } = await admin.storage
    .from(MEDIA_INSUMOS_BUCKET)
    .createSignedUrl(plan.storagePath, 60, {
      download: (data?.nombre_archivo as string | undefined) ?? undefined,
    })
  if (signError || !signed?.signedUrl) {
    return { error: signError?.message ?? "No se pudo firmar la URL." }
  }
  return { error: null, success: true, signedUrl: signed.signedUrl }
}

export async function rechazoPrivilegioMediaContacto(
  action:
    | "cambiar_creditos"
    | "cambiar_contrato"
    | "cambiar_estado_asset"
    | "aprobar_asset"
    | "gestionar_permisos"
    | "vincular_acceso",
): Promise<ContactoInsumoActionState> {
  const ctx = await getAuthContext()
  if (ctx.rol !== "media_contacto") {
    return { error: "Solo aplica a media_contacto." }
  }
  const rejected = rejectMediaContactoPrivilege(action)
  return { error: rejected.error }
}
