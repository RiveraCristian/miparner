-- ==========================================================================
-- Miparner — 0011
-- Institución del voluntario.
--
-- El voluntariado ya no es solo para universitarios: puede venir de una
-- universidad o de otra institución (bomberos, una fundación, una empresa con
-- convenio). Al registrarse indica cuál, con el nombre escrito por él, y el
-- certificado que sube acredita que pertenece a ella.
--
-- Nulas en las cuentas creadas antes de que se preguntara. Solo se agregan
-- columnas a voluntario_perfil, que ya tiene su trigger de modified_at.
-- ==========================================================================

ALTER TABLE "voluntario_perfil"
  ADD COLUMN "voluntario_institucion_tipo"   VARCHAR(20),
  ADD COLUMN "voluntario_institucion_nombre" VARCHAR(150),
  ADD CONSTRAINT "voluntario_institucion_tipo_valido"
    CHECK ("voluntario_institucion_tipo" IS NULL
           OR "voluntario_institucion_tipo" IN ('universidad', 'otra'));
