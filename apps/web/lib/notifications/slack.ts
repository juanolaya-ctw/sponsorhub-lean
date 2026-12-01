/**
 * Notificaciones Slack vía Incoming Webhook.
 * Fire-and-forget: nunca falla la operación de negocio si Slack cae.
 */

export type SlackInsumoNotifyInput = {
  kind: "pieza_archivo" | "pieza_texto" | "marca"
  clienteNombre?: string | null
  clienteId: string
  assetNombre?: string | null
  assetEjecutadoId?: string | null
  itemLabel?: string | null
  filename?: string | null
  previewTexto?: string | null
}

const webhookUrl = (): string | null => {
  const url = process.env.SLACK_MEDIA_INSUMOS_WEBHOOK_URL?.trim()
  return url && url.startsWith("https://") ? url : null
}

export function buildSlackInsumoMessage(input: SlackInsumoNotifyInput): string {
  const empresa = input.clienteNombre?.trim() || input.clienteId
  const pieza = input.assetNombre?.trim()
    ? ` · ${input.assetNombre.trim()}`
    : input.assetEjecutadoId
      ? ` · pieza ${input.assetEjecutadoId.slice(0, 8)}`
      : ""
  const item = input.itemLabel?.trim() ? ` · «${input.itemLabel.trim()}»` : ""

  if (input.kind === "marca") {
    return `📦 Insumo de marca subido — ${empresa}${item}${
      input.filename ? ` (${input.filename})` : ""
    }`
  }
  if (input.kind === "pieza_texto") {
    const preview = input.previewTexto?.trim()
    const snippet =
      preview && preview.length > 120 ? `${preview.slice(0, 117)}…` : preview
    return `📝 Texto de insumo — ${empresa}${pieza}${item}${
      snippet ? `\n> ${snippet}` : ""
    }`
  }
  return `📎 Archivo de insumo — ${empresa}${pieza}${item}${
    input.filename ? ` (${input.filename})` : ""
  }`
}

/** Envía a Slack si hay webhook configurado. Nunca lanza. */
export async function notifySlackInsumoSubido(
  input: SlackInsumoNotifyInput,
): Promise<{ sent: boolean; skipped?: string; error?: string }> {
  const url = webhookUrl()
  if (!url) return { sent: false, skipped: "SLACK_MEDIA_INSUMOS_WEBHOOK_URL no configurada" }

  const text = buildSlackInsumoMessage(input)
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    })
    if (!res.ok) {
      return { sent: false, error: `Slack HTTP ${res.status}` }
    }
    return { sent: true }
  } catch (e) {
    return {
      sent: false,
      error: e instanceof Error ? e.message : "Error de red Slack",
    }
  }
}
