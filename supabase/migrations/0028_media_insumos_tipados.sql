-- =============================================================================
-- 0028_media_insumos_tipados.sql
-- Extiende media_asset_insumos para vincular entregas a ítems tipados del
-- checklist (imagen / texto / archivo) y permitir texto inline sin archivo.
--
-- Aditiva: ADD COLUMN IF NOT EXISTS, DROP NOT NULL solo si aplica, CHECK nuevo.
-- El checklist tipado se serializa como JSON en insumos_notas / insumos_checklist
-- (app-side); legacy multilínea sigue parseándose como ítems tipo archivo.
-- =============================================================================

BEGIN;

-- Tabla puede no existir aún si el draft 0024 no se aplicó; CREATE IF NOT EXISTS
-- mínimo para que las ALTER no fallen en entornos que ya tienen el portal.
CREATE TABLE IF NOT EXISTS sponsorhub.media_asset_insumos (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_ejecutado_id uuid NOT NULL
    REFERENCES sponsorhub.media_assets_ejecutados(id) ON DELETE CASCADE,
  cliente_id         uuid NOT NULL
    REFERENCES sponsorhub.media_clientes(id) ON DELETE CASCADE,
  contacto_id        uuid
    REFERENCES sponsorhub.media_cliente_contactos(id) ON DELETE SET NULL,
  nombre_archivo     text,
  storage_path       text,
  subido_por         uuid REFERENCES sponsorhub.sponsor_usuarios(id) ON DELETE SET NULL,
  created_at         timestamptz DEFAULT now()
);

ALTER TABLE sponsorhub.media_asset_insumos
  ADD COLUMN IF NOT EXISTS checklist_item_id text;

ALTER TABLE sponsorhub.media_asset_insumos
  ADD COLUMN IF NOT EXISTS tipo text;

ALTER TABLE sponsorhub.media_asset_insumos
  ADD COLUMN IF NOT EXISTS contenido_texto text;

-- Texto inline: sin archivo. Relajar NOT NULL si venía del draft 0024.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'sponsorhub'
      AND table_name = 'media_asset_insumos'
      AND column_name = 'storage_path'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE sponsorhub.media_asset_insumos
      ALTER COLUMN storage_path DROP NOT NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'sponsorhub'
      AND table_name = 'media_asset_insumos'
      AND column_name = 'nombre_archivo'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE sponsorhub.media_asset_insumos
      ALTER COLUMN nombre_archivo DROP NOT NULL;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'media_asset_insumos_tipo_check'
      AND conrelid = 'sponsorhub.media_asset_insumos'::regclass
  ) THEN
    ALTER TABLE sponsorhub.media_asset_insumos
      ADD CONSTRAINT media_asset_insumos_tipo_check
      CHECK (tipo IS NULL OR tipo IN ('imagen', 'texto', 'archivo'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'media_asset_insumos_entrega_check'
      AND conrelid = 'sponsorhub.media_asset_insumos'::regclass
  ) THEN
    ALTER TABLE sponsorhub.media_asset_insumos
      ADD CONSTRAINT media_asset_insumos_entrega_check
      CHECK (
        (contenido_texto IS NOT NULL AND length(trim(contenido_texto)) > 0)
        OR (storage_path IS NOT NULL AND nombre_archivo IS NOT NULL)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS media_asset_insumos_checklist_item_idx
  ON sponsorhub.media_asset_insumos (asset_ejecutado_id, checklist_item_id)
  WHERE checklist_item_id IS NOT NULL;

COMMENT ON COLUMN sponsorhub.media_asset_insumos.checklist_item_id IS
  'Id estable del ítem del checklist tipado al que pertenece esta entrega.';
COMMENT ON COLUMN sponsorhub.media_asset_insumos.tipo IS
  'Tipo de entrega: imagen | texto | archivo. NULL = legacy sin tipar.';
COMMENT ON COLUMN sponsorhub.media_asset_insumos.contenido_texto IS
  'Texto escrito en el portal (ítems tipo texto). Alternativa o complemento al archivo.';

COMMIT;
