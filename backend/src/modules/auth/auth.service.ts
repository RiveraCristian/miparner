import { createHash, randomUUID } from "node:crypto";
import type { Usuario } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../lib/http-error";
import { hashPassword, verifyPassword } from "../../lib/password";
import { signAccessToken, signRefreshToken, verifyRefreshToken } from "../../lib/jwt";
import { env } from "../../config/env";
import { estadoValidacion } from "../documentos/documentos.service";
import * as consentimientos from "../consentimientos/consentimientos.service";
import type {
  ActualizarPerfilDto,
  InstitucionVoluntarioDto,
  LoginDto,
  PerfilDeportistaDto,
  RefreshDto,
  RegisterDto,
} from "./auth.schemas";

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function ttlToDate(ttl: string): Date {
  // Convierte "30d" / "15m" / "24h" a una fecha futura.
  const match = /^(\d+)([smhd])$/.exec(ttl.trim());
  const now = Date.now();
  if (!match) return new Date(now + 30 * 24 * 60 * 60 * 1000);
  const value = Number(match[1]);
  const unit = match[2];
  const mult = unit === "s" ? 1e3 : unit === "m" ? 6e4 : unit === "h" ? 36e5 : 864e5;
  return new Date(now + value * mult);
}

export function toPublicUser(u: Usuario) {
  return {
    usuarioId: u.usuarioId,
    correo: u.usuarioCorreo,
    nombre: u.usuarioNombre,
    telefono: u.usuarioTelefono,
    rol: u.usuarioRol,
    activo: u.usuarioActivo,
    // La cuenta nace activa pero pendiente de validación por el panel: las
    // apps lo necesitan para decidir qué pueden mostrar.
    estadoValidacion: u.usuarioEstadoValidacion,
    motivoRechazo: u.usuarioMotivoRechazo,
  };
}

async function issueTokens(usuario: Usuario) {
  const accessToken = signAccessToken({ sub: usuario.usuarioId, rol: usuario.usuarioRol });
  const jti = randomUUID();
  const refreshToken = signRefreshToken({ sub: usuario.usuarioId, jti });

  await prisma.refreshToken.create({
    data: {
      refreshTokenUsuarioId: usuario.usuarioId,
      refreshTokenHash: hashToken(refreshToken),
      refreshTokenExpiraAt: ttlToDate(env.JWT_REFRESH_TTL),
      createdBy: usuario.usuarioId,
    },
  });

  return { accessToken, refreshToken };
}

export async function register(dto: RegisterDto, ctx: { canal?: string; ip?: string } = {}) {
  const existe = await prisma.usuario.findUnique({ where: { usuarioCorreo: dto.correo } });
  if (existe) throw AppError.conflict("El correo ya está registrado");

  // Sin las finalidades obligatorias no hay base legal para tratar los datos,
  // así que la cuenta no llega a crearse.
  const faltan = consentimientos.faltanObligatorias(dto.rol, dto.consentimientos ?? []);
  if (faltan.length) {
    throw AppError.badRequest(
      "Faltan autorizaciones obligatorias para crear la cuenta",
      { finalidadesFaltantes: faltan },
    );
  }

  const passwordHash = await hashPassword(dto.password);

  const usuario = await prisma.$transaction(async (tx) => {
    const nuevo = await tx.usuario.create({
      data: {
        usuarioCorreo: dto.correo,
        usuarioNombre: dto.nombre,
        usuarioTelefono: dto.telefono ?? null,
        usuarioPassword: passwordHash,
        usuarioRol: dto.rol,
        usuarioProveedorAuth: "local",
      },
    });

    if (dto.rol === "deportista") {
      const p = dto.perfil ?? {};
      await tx.deportistaPerfil.create({
        data: {
          deportistaUsuarioId: nuevo.usuarioId,
          deportistaDisciplina: p.disciplina ?? dto.disciplina ?? null,
          // Apoyos del trayecto. `necesidades` es el nombre antiguo del campo.
          deportistaNecesidades: p.apoyos ?? dto.necesidades ?? [],
          deportistaFechaNacimiento: p.fechaNacimiento ? new Date(`${p.fechaNacimiento}T00:00:00Z`) : null,
          deportistaGenero: p.genero ?? null,
          deportistaRegion: p.region ?? null,
          deportistaComuna: p.comuna ?? null,
          deportistaDireccion: p.direccion ?? null,
          deportistaTiposDiscapacidad: p.tiposDiscapacidad ?? [],
          deportistaNivelAutonomia: p.nivelAutonomia ?? null,
          deportistaNivelAtletico: p.nivelAtletico ?? null,
          deportistaComunicacion: p.comunicacion ?? null,
          deportistaObservaciones: p.observaciones ?? null,
          deportistaEmergenciaNombre: p.emergenciaNombre ?? null,
          deportistaEmergenciaTelefono: p.emergenciaTelefono ?? null,
          deportistaEmergenciaRelacion: p.emergenciaRelacion ?? null,
          createdBy: nuevo.usuarioId,
        },
      });
    } else {
      await tx.voluntarioPerfil.create({
        data: {
          voluntarioUsuarioId: nuevo.usuarioId,
          voluntarioVehiculo: dto.vehiculo ?? null,
          voluntarioPatente: dto.patente ?? null,
          voluntarioInstitucionTipo: dto.institucionTipo ?? null,
          voluntarioInstitucionNombre: dto.institucionNombre ?? null,
          createdBy: nuevo.usuarioId,
        },
      });
    }

    return nuevo;
  });

  // Las decisiones quedan registradas con su texto y su versión, ya con el
  // usuario creado para poder asociarlas.
  await consentimientos.registrar(usuario.usuarioId, dto.consentimientos ?? [], ctx);

  const tokens = await issueTokens(usuario);
  return {
    usuario: toPublicUser(usuario),
    ...tokens,
    // Guía para la app: qué tiene que acreditar ahora para que lo validen.
    validacion: await estadoValidacion(usuario.usuarioId),
  };
}

/**
 * Actualiza la caracterización del deportista.
 *
 * El tipo de discapacidad y las observaciones de salud son datos sensibles: si
 * la persona revocó ese consentimiento, se ignoran en vez de guardarse.
 */
export async function actualizarPerfilDeportista(usuarioId: number, dto: PerfilDeportistaDto) {
  const perfil = await prisma.deportistaPerfil.findUnique({
    where: { deportistaUsuarioId: usuarioId },
  });
  if (!perfil) throw AppError.notFound("Perfil de deportista no encontrado");

  const { finalidades } = await consentimientos.vigentes(usuarioId);
  const puedeSensibles =
    finalidades.find((f) => f.clave === "datos_sensibles_salud")?.otorgado ?? false;

  const actualizado = await prisma.deportistaPerfil.update({
    where: { deportistaUsuarioId: usuarioId },
    data: {
      ...(dto.disciplina !== undefined ? { deportistaDisciplina: dto.disciplina } : {}),
      ...(dto.apoyos !== undefined ? { deportistaNecesidades: dto.apoyos } : {}),
      ...(dto.fechaNacimiento !== undefined
        ? { deportistaFechaNacimiento: new Date(`${dto.fechaNacimiento}T00:00:00Z`) }
        : {}),
      ...(dto.genero !== undefined ? { deportistaGenero: dto.genero } : {}),
      ...(dto.region !== undefined ? { deportistaRegion: dto.region } : {}),
      ...(dto.comuna !== undefined ? { deportistaComuna: dto.comuna } : {}),
      ...(dto.direccion !== undefined ? { deportistaDireccion: dto.direccion } : {}),
      ...(dto.nivelAutonomia !== undefined ? { deportistaNivelAutonomia: dto.nivelAutonomia } : {}),
      ...(dto.nivelAtletico !== undefined ? { deportistaNivelAtletico: dto.nivelAtletico } : {}),
      ...(dto.comunicacion !== undefined ? { deportistaComunicacion: dto.comunicacion } : {}),
      ...(dto.emergenciaNombre !== undefined ? { deportistaEmergenciaNombre: dto.emergenciaNombre } : {}),
      ...(dto.emergenciaTelefono !== undefined ? { deportistaEmergenciaTelefono: dto.emergenciaTelefono } : {}),
      ...(dto.emergenciaRelacion !== undefined ? { deportistaEmergenciaRelacion: dto.emergenciaRelacion } : {}),
      // Datos sensibles: solo si el consentimiento sigue vigente.
      ...(puedeSensibles && dto.tiposDiscapacidad !== undefined
        ? { deportistaTiposDiscapacidad: dto.tiposDiscapacidad }
        : {}),
      ...(puedeSensibles && dto.observaciones !== undefined
        ? { deportistaObservaciones: dto.observaciones }
        : {}),
      modifiedBy: usuarioId,
    },
  });

  return { perfil: actualizado, datosSensiblesGuardados: puedeSensibles };
}

export async function login(dto: LoginDto) {
  const usuario = await prisma.usuario.findUnique({ where: { usuarioCorreo: dto.correo } });
  if (!usuario || !usuario.usuarioActivo || !usuario.usuarioPassword) {
    throw AppError.unauthorized("Credenciales inválidas");
  }

  const ok = await verifyPassword(dto.password, usuario.usuarioPassword);
  if (!ok) throw AppError.unauthorized("Credenciales inválidas");

  const tokens = await issueTokens(usuario);
  return { usuario: toPublicUser(usuario), ...tokens };
}

export async function refresh(dto: RefreshDto) {
  let payload: { sub: number };
  try {
    payload = verifyRefreshToken(dto.refreshToken);
  } catch {
    throw AppError.unauthorized("Refresh token inválido o expirado");
  }

  const hash = hashToken(dto.refreshToken);
  const registro = await prisma.refreshToken.findFirst({
    where: {
      refreshTokenHash: hash,
      refreshTokenUsuarioId: payload.sub,
      refreshTokenRevocado: false,
      refreshTokenExpiraAt: { gt: new Date() },
    },
  });
  if (!registro) throw AppError.unauthorized("Sesión no válida");

  const usuario = await prisma.usuario.findUnique({ where: { usuarioId: payload.sub } });
  if (!usuario || !usuario.usuarioActivo) throw AppError.unauthorized();

  // Rotación: revoca el token usado y emite uno nuevo.
  await prisma.refreshToken.update({
    where: { refreshTokenId: registro.refreshTokenId },
    data: { refreshTokenRevocado: true, modifiedBy: usuario.usuarioId },
  });

  const tokens = await issueTokens(usuario);
  return { usuario: toPublicUser(usuario), ...tokens };
}

/**
 * Revoca un token de renovación. Siempre responde ok: un token inválido,
 * vencido o ya revocado no tiene nada que revocar, y responder distinto solo
 * daría pistas a quien pruebe tokens.
 */
export async function logout(dto: RefreshDto) {
  let payload: { sub: number };
  try {
    payload = verifyRefreshToken(dto.refreshToken);
  } catch {
    return { ok: true };
  }

  await prisma.refreshToken.updateMany({
    where: {
      refreshTokenHash: hashToken(dto.refreshToken),
      refreshTokenUsuarioId: payload.sub,
      refreshTokenRevocado: false,
    },
    data: { refreshTokenRevocado: true, modifiedBy: payload.sub },
  });
  return { ok: true };
}

/** Edita la propia cuenta (nombre, correo, teléfono). */
export async function actualizarPerfil(usuarioId: number, dto: ActualizarPerfilDto) {
  if (dto.correo) {
    const existe = await prisma.usuario.findFirst({
      where: { usuarioCorreo: dto.correo, usuarioId: { not: usuarioId } },
    });
    if (existe) throw AppError.conflict("El correo ya está registrado");
  }

  const usuario = await prisma.usuario.update({
    where: { usuarioId },
    data: {
      ...(dto.nombre !== undefined ? { usuarioNombre: dto.nombre } : {}),
      ...(dto.correo !== undefined ? { usuarioCorreo: dto.correo } : {}),
      ...(dto.telefono !== undefined ? { usuarioTelefono: dto.telefono } : {}),
    },
  });
  return toPublicUser(usuario);
}

/** Guarda la universidad o institución del voluntario, escrita por él. */
export async function actualizarInstitucion(usuarioId: number, dto: InstitucionVoluntarioDto) {
  const perfil = await prisma.voluntarioPerfil.findUnique({
    where: { voluntarioUsuarioId: usuarioId },
    select: { voluntarioPerfilId: true },
  });
  if (!perfil) throw AppError.notFound("Perfil de voluntario no encontrado");

  const actualizado = await prisma.voluntarioPerfil.update({
    where: { voluntarioUsuarioId: usuarioId },
    data: {
      voluntarioInstitucionTipo: dto.tipo,
      voluntarioInstitucionNombre: dto.nombre,
      modifiedBy: usuarioId,
    },
    select: { voluntarioInstitucionTipo: true, voluntarioInstitucionNombre: true },
  });
  return actualizado;
}

/** Cambia la contraseña tras verificar la actual. */
export async function cambiarPassword(usuarioId: number, actual: string, nueva: string) {
  const usuario = await prisma.usuario.findUnique({ where: { usuarioId } });
  if (!usuario || !usuario.usuarioPassword) {
    throw AppError.notFound("Usuario no encontrado");
  }
  const ok = await verifyPassword(actual, usuario.usuarioPassword);
  if (!ok) throw AppError.unauthorized("La contraseña actual no es correcta");

  await prisma.usuario.update({
    where: { usuarioId },
    data: { usuarioPassword: await hashPassword(nueva) },
  });
  return { ok: true };
}

export async function me(usuarioId: number) {
  const usuario = await prisma.usuario.findUnique({
    where: { usuarioId },
    include: { deportistaPerfil: true, voluntarioPerfil: true },
  });
  if (!usuario) throw AppError.notFound("Usuario no encontrado");

  // El perfil del voluntario guarda la ubicación en una columna geography que
  // el cliente Prisma no sabe serializar: se omite del JSON.
  const voluntarioPerfil = usuario.voluntarioPerfil
    ? (() => {
        const { voluntarioUbicacion: _omit, ...resto } = usuario.voluntarioPerfil as
          typeof usuario.voluntarioPerfil & { voluntarioUbicacion?: unknown };
        return resto;
      })()
    : null;

  return {
    ...toPublicUser(usuario),
    deportistaPerfil: usuario.deportistaPerfil,
    voluntarioPerfil,
    // Qué documentos le piden, cuáles subió y en qué va su validación.
    validacion: await estadoValidacion(usuarioId),
  };
}
