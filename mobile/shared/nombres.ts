/**
 * Iniciales para los avatares: la primera letra del nombre y la del primer
 * apellido ("Camila Rojas" → "CR"). Con una sola palabra, solo su inicial.
 *
 * Antes se tomaban las dos primeras letras del nombre ("CA"), que no son las
 * iniciales de nadie y hacían que dos Camilas tuvieran el mismo avatar.
 */
export function iniciales(nombre: string | null | undefined, respaldo = "··"): string {
  const palabras = (nombre ?? "").trim().split(/\s+/).filter(Boolean);
  if (palabras.length === 0) return respaldo;
  return palabras
    .slice(0, 2)
    .map((p) => p[0])
    .join("")
    .toUpperCase();
}
