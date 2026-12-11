/**
 * Bloqueo entre usuarios.
 *
 * Lo piden las normas de la App Store para cualquier app donde las personas se
 * escriben (1.2): quien recibe un trato abusivo tiene que poder cortar el
 * contacto sin esperar a nadie. Un bloqueo, hecho por cualquiera de los dos,
 * vale en las dos direcciones:
 *
 *  · No pueden escribirse más (ni texto ni voz).
 *  · No vuelven a coincidir: el voluntario deja de ver las solicitudes de esa
 *    persona y no puede aceptarlas.
 *  · Si el acompañamiento en el que se bloquea sigue activo, se cancela.
 *  · El equipo recibe un aviso en la cola de reportes para revisar lo ocurrido.
 *
 * Quien bloquea deja de ver los mensajes de la otra persona en esa conversación.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../lib/http-error";
import { cambiarEstado } from "../viajes/viajes.service";

interface Actor {
  usuarioId: number;
  rol: string;
}

/** Estados en los que el acompañamiento sigue vivo y se cancela al bloquear. */
const ACTIVOS = ["asignado", "en_camino", "en_accion"];

/** Cómo está el bloqueo entre `yo` y `otro`, mirado desde `yo`. */
export async function estadoBloqueo(yo: number, otro: number) {
  const filas = await prisma.bloqueo.findMany({
    where: {
      OR: [
        { bloqueoUsuarioId: yo, bloqueoBloqueadoId: otro },
        { bloqueoUsuarioId: otro, bloqueoBloqueadoId: yo },
      ],
    },
    select: { bloqueoUsuarioId: true },
  });
  return {
    bloqueada: filas.length > 0,
    bloqueadaPorMi: filas.some((f) => f.bloqueoUsuarioId === yo),
  };
}

/** Si hay un bloqueo entre dos personas, en cualquier dirección. */
export async function hayBloqueo(a: number, b: number) {
  return (await estadoBloqueo(a, b)).bloqueada;
}

/**
 * Bloquea a la contraparte de un acompañamiento. Idempotente: bloquear dos
 * veces no duplica nada ni falla.
 */
export async function bloquearContraparte(viajeId: number, actor: Actor, motivo?: string) {
  const viaje = await prisma.viaje.findUnique({
    where: { viajeId },
    select: {
      viajeEstado: true,
      viajeDeportistaId: true,
      viajeVoluntarioId: true,
      isDeleted: true,
    },
  });
  if (!viaje || viaje.isDeleted) throw AppError.notFound("Acompañamiento no encontrado");

  const esDeportista = viaje.viajeDeportistaId === actor.usuarioId;
  const esVoluntario = viaje.viajeVoluntarioId === actor.usuarioId;
  if (!esDeportista && !esVoluntario) {
    throw AppError.forbidden("No participas en este acompañamiento");
  }
  const otroId = esDeportista ? viaje.viajeVoluntarioId : viaje.viajeDeportistaId;
  if (!otroId) throw AppError.conflict("Todavía no hay a quién bloquear en este acompañamiento");

  const motivoLimpio = motivo?.trim() || null;
  const previo = await prisma.bloqueo.findFirst({
    where: { bloqueoUsuarioId: actor.usuarioId, bloqueoBloqueadoId: otroId },
    select: { bloqueoId: true },
  });
  let nuevo = !previo;
  if (nuevo) {
    try {
      await prisma.bloqueo.create({
        data: {
          bloqueoUsuarioId: actor.usuarioId,
          bloqueoBloqueadoId: otroId,
          bloqueoViajeId: viajeId,
          bloqueoMotivo: motivoLimpio,
          createdBy: actor.usuarioId,
        },
      });
    } catch (e) {
      // Dos toques casi simultáneos: el segundo choca con el índice único y se
      // responde igual, sin otro aviso al equipo.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") nuevo = false;
      else throw e;
    }
  }

  if (nuevo) {
    await prisma.reporteAudio.create({
      data: {
        reporteOrigen: "bloqueo",
        reporteViajeId: viajeId,
        reporteReportanteId: actor.usuarioId,
        reporteReportadoId: otroId,
        reporteMotivo: motivoLimpio,
        createdBy: actor.usuarioId,
      },
    });
  }

  let viajeCancelado = false;
  if (ACTIVOS.includes(viaje.viajeEstado)) {
    await cambiarEstado(viajeId, actor, "cancelado");
    viajeCancelado = true;
  }

  return { bloqueada: true, viajeCancelado };
}

/**
 * Deshace el bloqueo que quien mira hizo a la contraparte de un acompañamiento.
 * Solo quita el suyo: si la otra persona también lo bloqueó, eso sigue. El
 * acompañamiento cancelado al bloquear no se reabre, y el aviso que recibió el
 * equipo queda en la cola como historial.
 */
export async function desbloquearContraparte(viajeId: number, actor: Actor) {
  const viaje = await prisma.viaje.findUnique({
    where: { viajeId },
    select: { viajeDeportistaId: true, viajeVoluntarioId: true, isDeleted: true },
  });
  if (!viaje || viaje.isDeleted) throw AppError.notFound("Acompañamiento no encontrado");
  const esDeportista = viaje.viajeDeportistaId === actor.usuarioId;
  const esVoluntario = viaje.viajeVoluntarioId === actor.usuarioId;
  if (!esDeportista && !esVoluntario) {
    throw AppError.forbidden("No participas en este acompañamiento");
  }
  const otroId = esDeportista ? viaje.viajeVoluntarioId : viaje.viajeDeportistaId;
  if (!otroId) throw AppError.conflict("No hay a quién desbloquear en este acompañamiento");

  await prisma.bloqueo.deleteMany({
    where: { bloqueoUsuarioId: actor.usuarioId, bloqueoBloqueadoId: otroId },
  });
  return estadoBloqueo(actor.usuarioId, otroId);
}
