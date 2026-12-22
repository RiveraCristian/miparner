import { prisma } from "../../lib/prisma";
import { AppError } from "../../lib/http-error";
import { hashPassword } from "../../lib/password";
import { eliminarArchivo } from "../../lib/uploads";
import { evaluarGrupos } from "../documentos/documentos.catalogo";

export async function listarUsuarios(rol?: string) {
  return prisma.usuario.findMany({
    where: rol ? { usuarioRol: rol } : undefined,
    orderBy: { usuarioId: "desc" },
    take: 200,
    select: {
      usuarioId: true,
      usuarioCorreo: true,
      usuarioNombre: true,
      usuarioTelefono: true,
      usuarioRol: true,
      usuarioActivo: true,
      usuarioEstadoValidacion: true,
      usuarioFechaCreacion: true,
      voluntarioPerfil: { select: { voluntarioValidado: true } },
      deportistaPerfil: { select: { deportistaNivelAtletico: true } },
      _count: { select: { documentos: { where: { isDeleted: false } } } },
    },
  });
}

export async function setEstadoUsuario(id: number, activo: boolean) {
  const usuario = await prisma.usuario.findUnique({ where: { usuarioId: id } });
  if (!usuario) throw AppError.notFound("Usuario no encontrado");
  // Nunca se elimina físicamente: se activa/desactiva.
  return prisma.usuario.update({
    where: { usuarioId: id },
    data: {
      usuarioActivo: activo,
      usuarioFechaDesactivacion: activo ? null : new Date(),
    },
    select: { usuarioId: true, usuarioActivo: true },
  });
}

/**
 * Crea una cuenta desde el panel, con su perfil según el rol. Distinto del
 * registro público: lo hace un administrador, admite el rol "admin" y no emite
 * tokens de sesión.
 */
export async function crearUsuario(
  adminId: number,
  dto: {
    nombre: string;
    correo: string;
    password: string;
    telefono?: string;
    rol: "deportista" | "voluntario" | "admin";
  },
) {
  const existe = await prisma.usuario.findUnique({ where: { usuarioCorreo: dto.correo } });
  if (existe) throw AppError.conflict("El correo ya está registrado");

  const passwordHash = await hashPassword(dto.password);

  return prisma.$transaction(async (tx) => {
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
      await tx.deportistaPerfil.create({
        data: { deportistaUsuarioId: nuevo.usuarioId, deportistaNecesidades: [], createdBy: adminId },
      });
    } else if (dto.rol === "voluntario") {
      await tx.voluntarioPerfil.create({
        data: { voluntarioUsuarioId: nuevo.usuarioId, createdBy: adminId },
      });
    }

    return {
      usuarioId: nuevo.usuarioId,
      usuarioNombre: nuevo.usuarioNombre,
      usuarioCorreo: nuevo.usuarioCorreo,
      usuarioTelefono: nuevo.usuarioTelefono,
      usuarioRol: nuevo.usuarioRol,
      usuarioActivo: nuevo.usuarioActivo,
    };
  });
}

/**
 * Edita los datos de una cuenta desde el panel (nombre, correo, teléfono, rol).
 * Si cambia el rol, crea el perfil correspondiente si aún no existe, para que la
 * cuenta quede consistente. La cuenta nunca se elimina desde aquí.
 */
export async function actualizarUsuario(
  adminId: number,
  id: number,
  dto: {
    nombre?: string;
    correo?: string;
    telefono?: string | null;
    rol?: "deportista" | "voluntario" | "admin";
    nivelAtletico?: "principiante" | "intermedio" | "avanzado" | null;
  },
) {
  const usuario = await prisma.usuario.findUnique({ where: { usuarioId: id } });
  if (!usuario) throw AppError.notFound("Usuario no encontrado");

  if (dto.correo && dto.correo !== usuario.usuarioCorreo) {
    const existe = await prisma.usuario.findUnique({ where: { usuarioCorreo: dto.correo } });
    if (existe) throw AppError.conflict("El correo ya está registrado");
  }

  return prisma.$transaction(async (tx) => {
    const actualizado = await tx.usuario.update({
      where: { usuarioId: id },
      data: {
        ...(dto.nombre !== undefined ? { usuarioNombre: dto.nombre } : {}),
        ...(dto.correo !== undefined ? { usuarioCorreo: dto.correo } : {}),
        ...(dto.telefono !== undefined ? { usuarioTelefono: dto.telefono } : {}),
        ...(dto.rol !== undefined ? { usuarioRol: dto.rol } : {}),
      },
      select: {
        usuarioId: true,
        usuarioNombre: true,
        usuarioCorreo: true,
        usuarioTelefono: true,
        usuarioRol: true,
        usuarioActivo: true,
      },
    });

    // Al cambiar de rol, asegura que exista el perfil del nuevo rol.
    if (dto.rol && dto.rol !== usuario.usuarioRol) {
      if (dto.rol === "deportista") {
        const perfil = await tx.deportistaPerfil.findUnique({ where: { deportistaUsuarioId: id } });
        if (!perfil) {
          await tx.deportistaPerfil.create({
            data: { deportistaUsuarioId: id, deportistaNecesidades: [], createdBy: adminId },
          });
        }
      } else if (dto.rol === "voluntario") {
        const perfil = await tx.voluntarioPerfil.findUnique({ where: { voluntarioUsuarioId: id } });
        if (!perfil) {
          await tx.voluntarioPerfil.create({
            data: { voluntarioUsuarioId: id, createdBy: adminId },
          });
        }
      }
    }

    // Nivel atlético: solo tiene sentido en un deportista. updateMany evita
    // reventar si el perfil aún no existe (no pasa nada si no toca filas).
    if (dto.nivelAtletico !== undefined && (dto.rol ?? usuario.usuarioRol) === "deportista") {
      await tx.deportistaPerfil.updateMany({
        where: { deportistaUsuarioId: id },
        data: { deportistaNivelAtletico: dto.nivelAtletico, modifiedBy: adminId },
      });
    }

    return actualizado;
  });
}

/**
 * Elimina una cuenta de forma permanente.
 *
 * Reglas de seguridad:
 *  · No se puede eliminar la propia cuenta ni al último administrador activo.
 *  · Si la cuenta tiene historial compartido (acompañamientos o alertas), no se
 *    borra: se pide desactivarla para conservar los registros (un acompañamiento
 *    pertenece a dos personas). Las cuentas sin historial sí se eliminan, con
 *    todos sus datos propios.
 */
export async function eliminarUsuario(adminId: number, id: number) {
  if (id === adminId) throw AppError.badRequest("No puedes eliminar tu propia cuenta");

  const usuario = await prisma.usuario.findUnique({ where: { usuarioId: id } });
  if (!usuario) throw AppError.notFound("Usuario no encontrado");

  if (usuario.usuarioRol === "admin") {
    const admins = await prisma.usuario.count({
      where: { usuarioRol: "admin", usuarioActivo: true },
    });
    if (admins <= 1) throw AppError.badRequest("No puedes eliminar al único administrador");
  }

  const [viajes, panicos] = await Promise.all([
    prisma.viaje.count({ where: { OR: [{ viajeDeportistaId: id }, { viajeVoluntarioId: id }] } }),
    prisma.panicoAlerta.count({ where: { panicoUsuarioId: id } }),
  ]);
  if (viajes > 0 || panicos > 0) {
    throw AppError.badRequest(
      "Esta cuenta tiene historial de acompañamientos o alertas. Desactívala en vez de eliminarla para conservar los registros.",
    );
  }

  await prisma.$transaction(async (tx) => {
    // Suelta las referencias donde esta persona actuó sobre otras cuentas.
    await tx.usuario.updateMany({ where: { usuarioValidadoPor: id }, data: { usuarioValidadoPor: null } });
    await tx.usuarioDocumento.updateMany({
      where: { documentoRevisadoPor: id },
      data: { documentoRevisadoPor: null },
    });

    // Borra lo que le pertenece.
    await tx.mensaje.deleteMany({ where: { OR: [{ mensajeEmisorId: id }, { mensajeReceptorId: id }] } });
    await tx.usuarioDocumento.deleteMany({ where: { documentoUsuarioId: id } });
    await tx.canje.deleteMany({ where: { canjeUsuarioId: id } });
    await tx.usuarioInsignia.deleteMany({ where: { usuarioInsigniaUsuarioId: id } });
    await tx.otpCodigo.deleteMany({ where: { otpUsuarioId: id } });
    await tx.refreshToken.deleteMany({ where: { refreshTokenUsuarioId: id } });
    await tx.deportistaPerfil.deleteMany({ where: { deportistaUsuarioId: id } });
    await tx.voluntarioPerfil.deleteMany({ where: { voluntarioUsuarioId: id } });

    await tx.usuario.delete({ where: { usuarioId: id } });
  });

  return { ok: true, usuarioId: id };
}

export async function validarVoluntario(adminId: number, usuarioId: number, validado: boolean) {
  const perfil = await prisma.voluntarioPerfil.findUnique({ where: { voluntarioUsuarioId: usuarioId } });
  if (!perfil) throw AppError.notFound("Perfil de voluntario no encontrado");
  return prisma.voluntarioPerfil.update({
    where: { voluntarioUsuarioId: usuarioId },
    data: { voluntarioValidado: validado, modifiedBy: adminId },
    select: { voluntarioUsuarioId: true, voluntarioValidado: true },
  });
}

export async function auditarViajes() {
  return prisma.viaje.findMany({
    orderBy: { viajeId: "desc" },
    take: 100,
    select: {
      viajeId: true,
      viajeEstado: true,
      viajeOrigenTexto: true,
      viajeDestinoTexto: true,
      viajeComentario: true,
      viajeDeportistaId: true,
      viajeVoluntarioId: true,
      viajeSolicitadoAt: true,
      viajeFinAt: true,
      isDeleted: true,
      deportista: { select: { usuarioNombre: true } },
      voluntario: { select: { usuarioNombre: true } },
    },
  });
}

export async function logPanicos() {
  return prisma.panicoAlerta.findMany({
    orderBy: { panicoId: "desc" },
    take: 100,
    select: {
      panicoId: true,
      panicoEstado: true,
      panicoViajeId: true,
      createdAt: true,
      usuario: { select: { usuarioNombre: true, usuarioTelefono: true } },
    },
  });
}

export async function atenderPanico(adminId: number, id: number, estado: "atendida" | "falsa") {
  const panico = await prisma.panicoAlerta.findUnique({ where: { panicoId: id } });
  if (!panico) throw AppError.notFound("Alerta no encontrada");
  return prisma.panicoAlerta.update({
    where: { panicoId: id },
    data: { panicoEstado: estado, panicoAtendidoPor: adminId, modifiedBy: adminId },
    select: { panicoId: true, panicoEstado: true },
  });
}

// Métricas de flota para el panel
export async function metricas() {
  const [
    porEstado,
    porRol,
    voluntariosEnLinea,
    panicosActivos,
    totalViajes,
    validacionesPendientes,
    videollamadasPendientes,
  ] = await Promise.all([
    prisma.viaje.groupBy({ by: ["viajeEstado"], _count: { _all: true }, where: { isDeleted: false } }),
    prisma.usuario.groupBy({ by: ["usuarioRol"], _count: { _all: true } }),
    prisma.voluntarioPerfil.count({ where: { voluntarioEnLinea: true } }),
    prisma.panicoAlerta.count({ where: { panicoEstado: "activa" } }),
    prisma.viaje.count({ where: { isDeleted: false } }),
    prisma.usuario.count({
      where: { usuarioEstadoValidacion: "pendiente", usuarioRol: { not: "admin" } },
    }),
    prisma.usuario.count({
      where: { usuarioEstadoValidacion: "pendiente", usuarioVerificacionVia: "videollamada" },
    }),
  ]);

  return {
    totalViajes,
    voluntariosEnLinea,
    panicosActivos,
    validacionesPendientes,
    videollamadasPendientes,
    viajesPorEstado: Object.fromEntries(porEstado.map((e) => [e.viajeEstado, e._count._all])),
    usuariosPorRol: Object.fromEntries(porRol.map((r) => [r.usuarioRol, r._count._all])),
  };
}

// ============================================================
// Validación de cuentas
// ============================================================

const SELECT_DOCUMENTO = {
  documentoId: true,
  documentoTipo: true,
  documentoNombreOriginal: true,
  documentoMime: true,
  documentoTamano: true,
  documentoEstado: true,
  documentoObservacion: true,
  documentoRevisadoAt: true,
  createdAt: true,
} as const;

/**
 * Cola de validación: cuentas en el estado pedido, con los documentos que
 * subieron y qué les falta todavía. Las cuentas de administración no entran.
 */
export async function listarValidaciones(estado: string) {
  const usuarios = await prisma.usuario.findMany({
    where: { usuarioEstadoValidacion: estado, usuarioRol: { not: "admin" } },
    orderBy: { usuarioFechaCreacion: "asc" },
    take: 200,
    select: {
      usuarioId: true,
      usuarioNombre: true,
      usuarioCorreo: true,
      usuarioTelefono: true,
      usuarioRol: true,
      usuarioActivo: true,
      usuarioEstadoValidacion: true,
      usuarioMotivoRechazo: true,
      usuarioFechaCreacion: true,
      usuarioValidadoAt: true,
      usuarioVerificacionVia: true,
      usuarioVerificacionDisponibilidad: true,
      usuarioVerificacionNota: true,
      deportistaPerfil: {
        select: {
          deportistaDisciplina: true,
          deportistaNecesidades: true,
          deportistaComuna: true,
          deportistaRegion: true,
          deportistaFechaNacimiento: true,
          deportistaNivelAutonomia: true,
          deportistaNivelAtletico: true,
        },
      },
      voluntarioPerfil: {
        select: {
          voluntarioVehiculo: true,
          voluntarioPatente: true,
          voluntarioValidado: true,
          voluntarioInstitucionTipo: true,
          voluntarioInstitucionNombre: true,
        },
      },
      documentos: {
        where: { isDeleted: false },
        orderBy: { documentoId: "desc" },
        select: SELECT_DOCUMENTO,
      },
    },
  });

  return usuarios.map((u) => {
    const { grupos, faltantes, completo } = evaluarGrupos(
      u.usuarioRol,
      u.documentos.map((d) => d.documentoTipo),
      u.usuarioVerificacionVia,
    );
    // El panel muestra cada grupo con el documento que lo cubre (para verlo y
    // revisarlo); sin esto, un grupo acreditado se vería como "sin acreditar".
    const porTipo = new Map(u.documentos.map((d) => [d.documentoTipo, d]));
    return {
      ...u,
      grupos: grupos.map((g) => ({
        ...g,
        documento: g.tipoCubierto ? (porTipo.get(g.tipoCubierto) ?? null) : null,
      })),
      faltantes,
      // Quien pidió videollamada aparece en la cola aunque no suba papeles:
      // el equipo tiene que llamarle, no esperarle un documento que no tiene.
      esperaVideollamada: u.usuarioVerificacionVia === "videollamada",
      listaParaRevision: completo,
    };
  });
}

/**
 * Aprueba o rechaza una cuenta.
 *
 * Al aprobar, los documentos vigentes que seguían pendientes quedan aprobados
 * y, si es voluntario, se sincroniza `voluntario_validado` (lo usa el
 * matchmaking geoespacial). La cuenta no se elimina ni se desactiva aquí: el
 * rechazo solo bloquea la operación y explica por qué.
 */
export async function resolverValidacion(
  adminId: number,
  usuarioId: number,
  estado: "aprobado" | "rechazado",
  motivo?: string,
  nota?: string,
) {
  const usuario = await prisma.usuario.findUnique({
    where: { usuarioId },
    select: { usuarioId: true, usuarioRol: true, usuarioVerificacionVia: true },
  });
  if (!usuario) throw AppError.notFound("Usuario no encontrado");
  if (usuario.usuarioRol === "admin") {
    throw AppError.badRequest("Las cuentas de administración no se validan");
  }

  const aprobado = estado === "aprobado";

  if (aprobado) {
    const subidos = await prisma.usuarioDocumento.findMany({
      where: { documentoUsuarioId: usuarioId, isDeleted: false },
      select: { documentoTipo: true },
    });
    const { grupos, completo } = evaluarGrupos(
      usuario.usuarioRol,
      subidos.map((d) => d.documentoTipo),
      usuario.usuarioVerificacionVia,
    );
    if (!completo) {
      const nombres = grupos.filter((g) => !g.cubierto).map((g) => g.titulo);
      throw AppError.badRequest("Falta acreditar: " + nombres.join(", "));
    }
  }

  return prisma.$transaction(async (tx) => {
    const actualizado = await tx.usuario.update({
      where: { usuarioId },
      data: {
        usuarioEstadoValidacion: estado,
        usuarioValidadoPor: adminId,
        usuarioValidadoAt: new Date(),
        usuarioMotivoRechazo: aprobado ? null : (motivo ?? null),
        // Deja constancia de CÓMO se acreditó: si fue por videollamada, la nota
        // del administrador es la única prueba de que ocurrió.
        ...(aprobado
          ? { usuarioVerificacionAt: new Date(), ...(nota ? { usuarioVerificacionNota: nota } : {}) }
          : {}),
      },
      select: {
        usuarioId: true,
        usuarioEstadoValidacion: true,
        usuarioMotivoRechazo: true,
        usuarioVerificacionVia: true,
        usuarioVerificacionNota: true,
      },
    });

    await tx.usuarioDocumento.updateMany({
      where: { documentoUsuarioId: usuarioId, isDeleted: false, documentoEstado: "pendiente" },
      data: {
        documentoEstado: estado,
        documentoRevisadoPor: adminId,
        documentoRevisadoAt: new Date(),
        modifiedBy: adminId,
      },
    });

    if (usuario.usuarioRol === "voluntario") {
      await tx.voluntarioPerfil.updateMany({
        where: { voluntarioUsuarioId: usuarioId },
        data: {
          voluntarioValidado: aprobado,
          // Un voluntario rechazado deja de estar disponible para el matchmaking.
          ...(aprobado ? {} : { voluntarioEnLinea: false }),
          modifiedBy: adminId,
        },
      });
    }

    return actualizado;
  });
}

/** Revisión documento a documento: permite pedir de nuevo solo uno. */
export async function revisarDocumento(
  adminId: number,
  documentoId: number,
  estado: "aprobado" | "rechazado",
  observacion?: string,
) {
  const doc = await prisma.usuarioDocumento.findUnique({ where: { documentoId } });
  if (!doc || doc.isDeleted) throw AppError.notFound("Documento no encontrado");

  return prisma.usuarioDocumento.update({
    where: { documentoId },
    data: {
      documentoEstado: estado,
      documentoObservacion: observacion ?? null,
      documentoRevisadoPor: adminId,
      documentoRevisadoAt: new Date(),
      modifiedBy: adminId,
    },
    select: SELECT_DOCUMENTO,
  });
}

// --- Reportes de audio inapropiado ---

const SELECT_PERSONA = {
  usuarioId: true,
  usuarioNombre: true,
  usuarioRol: true,
} as const;

/**
 * Cola de reportes. Normaliza los orígenes a una ficha común:
 *  · "mensaje": un mensaje del chat, de voz o de texto.
 *  · "solicitud": la nota de voz de una solicitud.
 *  · "bloqueo": alguien bloqueó a la otra persona del acompañamiento.
 * Trae quién reportó, a quién, el texto o la URL protegida del audio, y si el
 * contenido sigue disponible (deja de estarlo cuando ya se retiró).
 */
export async function listarReportes(estado = "pendiente") {
  const reportes = await prisma.reporteAudio.findMany({
    where: { reporteEstado: estado },
    orderBy: { reporteId: "desc" },
    take: 200,
    select: {
      reporteId: true,
      reporteOrigen: true,
      reporteMensajeId: true,
      reporteViajeId: true,
      reporteMotivo: true,
      reporteEstado: true,
      reporteResolucion: true,
      reporteResueltoAt: true,
      createdAt: true,
      reportante: { select: SELECT_PERSONA },
      reportado: { select: SELECT_PERSONA },
      mensaje: {
        select: {
          mensajeTexto: true,
          mensajeAudioDuracion: true,
          mensajeAudioArchivo: true,
          mensajeModeradoAt: true,
          emisor: { select: SELECT_PERSONA },
        },
      },
      viaje: {
        select: {
          viajeComentarioAudioDuracion: true,
          viajeComentarioAudio: true,
          viajeComentarioModeradoAt: true,
          deportista: { select: SELECT_PERSONA },
        },
      },
    },
  });

  return reportes.map((r) => {
    const esMensaje = r.reporteOrigen === "mensaje";
    const esBloqueo = r.reporteOrigen === "bloqueo";
    // La duración queda aunque se retire el audio: es lo que distingue voz de texto.
    const esTexto = esMensaje && !r.mensaje?.mensajeAudioDuracion;
    const autor =
      r.reportado ?? (esMensaje ? r.mensaje?.emisor : esBloqueo ? null : r.viaje?.deportista);
    const duracion = esMensaje
      ? r.mensaje?.mensajeAudioDuracion
      : r.viaje?.viajeComentarioAudioDuracion;
    const disponible = esBloqueo
      ? false
      : esTexto
        ? !r.mensaje?.mensajeModeradoAt
        : esMensaje
          ? !!r.mensaje?.mensajeAudioArchivo
          : !!r.viaje?.viajeComentarioAudio;
    const moderadoAt = esMensaje
      ? r.mensaje?.mensajeModeradoAt
      : r.viaje?.viajeComentarioModeradoAt;
    // URL del endpoint protegido que el panel usa (con Bearer) para oír el audio.
    const audioUrl = esBloqueo || esTexto
      ? null
      : esMensaje && r.reporteViajeId && r.reporteMensajeId
        ? `/viajes/${r.reporteViajeId}/mensajes/${r.reporteMensajeId}/audio`
        : r.reporteViajeId
          ? `/viajes/${r.reporteViajeId}/comentario-voz`
          : null;

    return {
      reporteId: r.reporteId,
      origen: r.reporteOrigen,
      // voz | texto | solicitud | bloqueo: qué mostrar y qué acciones ofrecer.
      tipo: esBloqueo ? "bloqueo" : esTexto ? "texto" : esMensaje ? "voz" : "solicitud",
      texto: esTexto ? (r.mensaje?.mensajeTexto ?? null) : null,
      estado: r.reporteEstado,
      motivo: r.reporteMotivo,
      resolucion: r.reporteResolucion,
      resueltoAt: r.reporteResueltoAt,
      createdAt: r.createdAt,
      viajeId: r.reporteViajeId,
      reportante: r.reportante,
      autor: autor ?? null,
      duracion: duracion ?? null,
      audioUrl,
      audioDisponible: disponible,
      moderadoAt: moderadoAt ?? null,
    };
  });
}

/**
 * Resuelve un reporte pendiente. "desestimar" solo marca este reporte (en un
 * bloqueo, que ya se revisó); "retirar" quita el contenido: borra el binario
 * del audio si lo hay, sella el origen (mensaje o viaje) para
 * que la app muestre "audio retirado" y cierra de paso los demás reportes
 * pendientes sobre ese mismo audio.
 */
export async function resolverReporte(
  adminId: number,
  reporteId: number,
  accion: "retirar" | "desestimar",
  nota?: string,
) {
  const reporte = await prisma.reporteAudio.findUnique({
    where: { reporteId },
    select: {
      reporteEstado: true,
      reporteOrigen: true,
      reporteMensajeId: true,
      reporteViajeId: true,
    },
  });
  if (!reporte) throw AppError.notFound("Reporte no encontrado");
  if (reporte.reporteEstado !== "pendiente") {
    throw AppError.conflict("Este reporte ya fue resuelto");
  }
  if (reporte.reporteOrigen === "bloqueo" && accion === "retirar") {
    throw AppError.badRequest(
      "Un bloqueo no tiene contenido que retirar. Márcalo como revisado y, si corresponde, desactiva la cuenta desde Usuarios.",
    );
  }

  const ahora = new Date();
  const resolucion = {
    reporteResolucion: nota ?? null,
    reporteResueltoPor: adminId,
    reporteResueltoAt: ahora,
    modifiedBy: adminId,
  };

  if (accion === "desestimar") {
    await prisma.reporteAudio.update({
      where: { reporteId },
      data: { reporteEstado: "desestimado", ...resolucion },
    });
    return { reporteId, estado: "desestimado" as const };
  }

  // accion === "retirar": elimina el audio del origen correspondiente.
  if (reporte.reporteOrigen === "mensaje" && reporte.reporteMensajeId) {
    const mensajeId = reporte.reporteMensajeId;
    const mensaje = await prisma.mensaje.findUnique({
      where: { mensajeId },
      select: { mensajeAudioArchivo: true },
    });
    await prisma.$transaction([
      // Si era de texto, el texto queda en la base para el equipo; la app deja
      // de recibirlo en cuanto se sella mensajeModeradoAt.
      prisma.mensaje.update({
        where: { mensajeId },
        data: { mensajeAudioArchivo: null, mensajeModeradoAt: ahora, modifiedBy: adminId },
      }),
      prisma.reporteAudio.updateMany({
        where: { reporteMensajeId: mensajeId, reporteEstado: "pendiente" },
        data: { reporteEstado: "retirado", ...resolucion },
      }),
    ]);
    if (mensaje?.mensajeAudioArchivo) eliminarArchivo(mensaje.mensajeAudioArchivo);
  } else if (reporte.reporteViajeId) {
    const viajeId = reporte.reporteViajeId;
    const viaje = await prisma.viaje.findUnique({
      where: { viajeId },
      select: { viajeComentarioAudio: true },
    });
    await prisma.$transaction([
      prisma.viaje.update({
        where: { viajeId },
        data: {
          viajeComentarioAudio: null,
          viajeComentarioAudioDuracion: null,
          viajeComentarioAudioMime: null,
          viajeComentarioModeradoAt: ahora,
          modifiedBy: adminId,
        },
      }),
      prisma.reporteAudio.updateMany({
        where: { reporteOrigen: "solicitud", reporteViajeId: viajeId, reporteEstado: "pendiente" },
        data: { reporteEstado: "retirado", ...resolucion },
      }),
    ]);
    if (viaje?.viajeComentarioAudio) eliminarArchivo(viaje.viajeComentarioAudio);
  }

  return { reporteId, estado: "retirado" as const };
}
