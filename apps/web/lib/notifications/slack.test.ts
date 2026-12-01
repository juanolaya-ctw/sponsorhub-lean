import { describe, expect, it } from "vitest"
import { buildSlackInsumoMessage } from "./slack"

describe("buildSlackInsumoMessage", () => {
  it("archivo de pieza", () => {
    expect(
      buildSlackInsumoMessage({
        kind: "pieza_archivo",
        clienteId: "c1",
        clienteNombre: "Acme",
        assetNombre: "Historias",
        itemLabel: "Fotos",
        filename: "a.png",
      }),
    ).toBe("📎 Archivo de insumo — Acme · Historias · «Fotos» (a.png)")
  })
  it("texto con preview truncado", () => {
    const long = "x".repeat(200)
    const msg = buildSlackInsumoMessage({
      kind: "pieza_texto",
      clienteId: "c1",
      clienteNombre: "Acme",
      previewTexto: long,
    })
    expect(msg.startsWith("📝 Texto de insumo — Acme")).toBe(true)
    expect(msg).toContain("…")
  })
  it("marca", () => {
    expect(
      buildSlackInsumoMessage({
        kind: "marca",
        clienteId: "c1",
        itemLabel: "logo_original",
        filename: "logo.png",
      }),
    ).toContain("📦 Insumo de marca")
  })
})
