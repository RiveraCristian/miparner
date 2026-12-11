-- ==========================================================================
-- Miparner — 0010
-- Bloqueo entre usuarios y reporte de cualquier mensaje del chat.
--
-- Las normas de la App Store (1.2) piden, para apps con contenido entre
-- usuarios, poder reportar ese contenido y bloquear a quien abusa. Hasta ahora
-- solo se reportaban audios y no había bloqueo.
--
-- Un bloqueo es de una persona hacia otra y vale en las dos direcciones: no
-- vuelven a escribirse ni a coincidir en un acompañamiento. Queda la fila del
-- acompañamiento donde ocurrió, como contexto para el equipo.
--
-- reportes_audio pasa a guardar también reportes de mensajes de texto y los
-- avisos de bloqueo (origen 'bloqueo'). Para estos últimos no hay mensaje que
-- apunte al autor, así que se agrega a quién se reporta.
-- ==========================================================================

CREATE TABLE "bloqueos" (
  "bloqueo_id"           SERIAL       NOT NULL,
  "bloqueo_usuario_id"   INTEGER      NOT NULL,
  "bloqueo_bloqueado_id" INTEGER      NOT NULL,
  "bloqueo_viaje_id"     INTEGER,
  "bloqueo_motivo"       VARCHAR(500),
  "created_by"           INTEGER      NOT NULL,
  "created_at"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "modified_by"          INTEGER,
  "modified_at"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bloqueos_pkey" PRIMARY KEY ("bloqueo_id"),
  CONSTRAINT "bloqueos_no_a_si_mismo" CHECK ("bloqueo_usuario_id" <> "bloqueo_bloqueado_id")
);

CREATE UNIQUE INDEX "bloqueos_usuario_bloqueado_key"
  ON "bloqueos"("bloqueo_usuario_id", "bloqueo_bloqueado_id");
CREATE INDEX "bloqueos_bloqueo_bloqueado_id_idx" ON "bloqueos"("bloqueo_bloqueado_id");

ALTER TABLE "bloqueos"
  ADD CONSTRAINT "bloqueos_bloqueo_usuario_id_fkey"
  FOREIGN KEY ("bloqueo_usuario_id") REFERENCES "usuarios"("usuario_id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bloqueos"
  ADD CONSTRAINT "bloqueos_bloqueo_bloqueado_id_fkey"
  FOREIGN KEY ("bloqueo_bloqueado_id") REFERENCES "usuarios"("usuario_id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bloqueos"
  ADD CONSTRAINT "bloqueos_bloqueo_viaje_id_fkey"
  FOREIGN KEY ("bloqueo_viaje_id") REFERENCES "viajes"("viaje_id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TRIGGER trg_set_modified_at_bloqueos
BEFORE UPDATE ON "bloqueos"
FOR EACH ROW EXECUTE FUNCTION set_modified_at();

-- A quién se reporta (autor del mensaje o persona bloqueada).
ALTER TABLE "reportes_audio"
  ADD COLUMN "reporte_reportado_id" INTEGER;

ALTER TABLE "reportes_audio"
  ADD CONSTRAINT "reportes_audio_reporte_reportado_id_fkey"
  FOREIGN KEY ("reporte_reportado_id") REFERENCES "usuarios"("usuario_id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- Los reportes de audio ya existentes: el autor es el emisor del mensaje o el
-- deportista de la solicitud.
UPDATE "reportes_audio" r
   SET "reporte_reportado_id" = m."mensaje_emisor_id"
  FROM "mensajes" m
 WHERE r."reporte_origen" = 'mensaje' AND m."mensaje_id" = r."reporte_mensaje_id";

UPDATE "reportes_audio" r
   SET "reporte_reportado_id" = v."viaje_deportista_id"
  FROM "viajes" v
 WHERE r."reporte_origen" = 'solicitud' AND v."viaje_id" = r."reporte_viaje_id";
