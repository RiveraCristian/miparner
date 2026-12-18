/**
 * Pedir un acompañamiento.
 *
 * Miparner no es una app de transporte: no se pide "un auto de A a B", se pide
 * compañía para ir a entrenar. Por eso la pantalla parte por el entrenamiento
 * y no por un mapa con "Desde" y "Hasta":
 *
 *  1. ¿A qué entrenamiento vas? Los próximos de "Mi plan" aparecen listos para
 *     elegir: traen día, hora y lugar, así que casi no hay que escribir. Si no
 *     está en la agenda, "Otro entrenamiento" pide el lugar y el cuándo.
 *  2. ¿Qué apoyo necesitas? Parte con los apoyos del perfil.
 *  3. Dónde nos encontramos. Por defecto, donde está la persona; se cambia solo
 *     si hace falta.
 *  4. El mapa queda al final, para confirmar y ajustar el punto exacto.
 *
 * El lugar de un entrenamiento de la agenda se guarda como texto, sin
 * coordenadas. Si coincide con un lugar donde ya entrenó, se usa ese; si no, el
 * buscador lo busca solo y basta un toque para confirmar la sugerencia.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { CalendarDays, Check, LocateFixed, MapPin, Plus, Send } from "lucide-react-native";
import { colors, font, fuente, radius, TOQUE_MIN } from "../../../../shared/theme";
import { api, apiUpload } from "../../../../shared/api";
import { GrabadorVoz, type GrabacionVoz } from "../../../../shared/GrabadorVoz";
import { archivoVoz } from "../../../../shared/voz";
import { Mapa } from "../../../../shared/Mapa";
import { MAPA_CENTRO_DEFECTO } from "../../../../shared/config";
import { useMiUbicacion } from "../../../../shared/ubicacion";
import { BuscadorDireccion, type Lugar } from "../../../../shared/BuscadorDireccion";
import { CuandoLoQuiero, type Cuando } from "../../../../shared/CuandoLoQuiero";
import { anunciar } from "../../../../shared/anuncios";
import { tituloApoyo, useCatalogo } from "../../../../shared/catalogos";
import { Card, Etiqueta, Pill, PrimaryButton, Screen } from "../../../../shared/ui";
import type {
  BloqueEntrenamiento,
  DestinoFrecuente,
  LatLng,
  PlanMensual,
  PuntoElegido,
  Viaje,
} from "../../../../shared/types";
import type { RootStackParams } from "../../navigation";

/** Si el GPS no responde (permiso denegado, interior sin señal), se parte de aquí. */
const ORIGEN_RESPALDO = { ...MAPA_CENTRO_DEFECTO, texto: "Centro de Santiago" };

/**
 * Apoyos que se ofrecen siempre, además de los del perfil. Son claves del
 * catálogo del backend, igual que las del perfil, para que el voluntario las
 * lea con el mismo nombre.
 */
const APOYOS_COMUNES = ["silla_ruedas_manual", "guia_visual", "rampa", "acompanante"];

const MAX_COMENTARIO = 1000;

/** Cuántos días hacia adelante se miran en la agenda (lo mismo que se puede agendar). */
const DIAS_AGENDA = 14;
/** Cuántos entrenamientos de la agenda se ofrecen como máximo. */
const MAX_ENTRENAMIENTOS = 4;
/** Cuánto antes del entrenamiento se propone que pasen a buscarte. */
const ANTICIPACION_MIN = 30;
/** Nadie puede acompañarte dentro de menos de esto (igual que en CuandoLoQuiero). */
const MARGEN_MIN = 45;

const DIAS_SEMANA = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

type Punto = PuntoElegido;
/** Qué entrenamiento se eligió: uno de la agenda, otro, o todavía ninguno. */
type Eleccion = { tipo: "agenda"; bloque: BloqueEntrenamiento } | { tipo: "otro" } | null;

/** Fecha y hora de inicio de un entrenamiento de la agenda, en hora local. */
function inicioDe(b: BloqueEntrenamiento): Date {
  const [a, m, d] = b.fecha.split("-").map(Number);
  const [h, min] = b.horaInicio.split(":").map(Number);
  return new Date(a, m - 1, d, h, min, 0, 0);
}

/** Hora propuesta para que te pasen a buscar: media hora antes, en un hueco de :00 o :30. */
function recogidaPara(inicio: Date): Date {
  const t = new Date(inicio.getTime() - ANTICIPACION_MIN * 60 * 1000);
  t.setMinutes(t.getMinutes() < 30 ? 0 : 30, 0, 0);
  const minimo = new Date(Date.now() + MARGEN_MIN * 60 * 1000);
  return t < minimo ? minimo : t;
}

function hhmm(d: Date) {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function normalizar(s: string) {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function SolicitarScreen() {
  const nav = useNavigation<NativeStackNavigationProp<RootStackParams>>();
  /*
   * Un lugar frecuente del inicio llega aquí ya elegido: se trata como "otro
   * entrenamiento" con ese lugar puesto.
   */
  const destinoInicial = useRoute<RouteProp<RootStackParams, "Solicitar">>().params?.destino;
  const [eleccion, setEleccion] = useState<Eleccion>(destinoInicial ? { tipo: "otro" } : null);
  const [destino, setDestino] = useState<Punto | null>(destinoInicial ?? null);
  /** Lugar de la agenda que el buscador debe proponer (no trae coordenadas). */
  const [lugarASugerir, setLugarASugerir] = useState<string | null>(null);

  const [agenda, setAgenda] = useState<BloqueEntrenamiento[] | null>(null);
  const [frecuentes, setFrecuentes] = useState<DestinoFrecuente[]>([]);

  /*
   * La solicitud parte con los apoyos que la persona declaró en su perfil.
   * Antes venía marcada "Silla de ruedas" para todos, y quien tiene otra
   * discapacidad (o no la ve en pantalla) la enviaba sin darse cuenta.
   */
  const [necesidades, setNecesidades] = useState<string[]>([]);
  const [apoyosPerfil, setApoyosPerfil] = useState<string[]>([]);
  /** Si ya tocó algún apoyo, el perfil que llegue tarde no le pisa la elección. */
  const eligioApoyos = useRef(false);
  const { catalogo } = useCatalogo();
  const [comentario, setComentario] = useState("");
  const [notaVoz, setNotaVoz] = useState<GrabacionVoz | null>(null);
  const [cuando, setCuando] = useState<Cuando>(null);
  const [busy, setBusy] = useState(false);

  /** Punto de encuentro elegido a mano; mientras sea null, manda el GPS. */
  const [origenManual, setOrigenManual] = useState<Punto | null>(null);
  const [cambiandoOrigen, setCambiandoOrigen] = useState(false);
  /** Qué mueve el próximo toque en el mapa. */
  const [moviendo, setMoviendo] = useState<"origen" | "destino">("destino");

  const { punto: gps, error: errorGps } = useMiUbicacion(true, 25);

  const origen: Punto = origenManual ?? (gps
    ? { lat: gps.lat, lng: gps.lng, texto: "Tu ubicación actual" }
    : ORIGEN_RESPALDO);

  // Si la pantalla ya estaba abierta y llega otro lugar por parámetro, manda
  // el nuevo. Se anuncia porque quien no ve la pantalla no sabría que viene puesto.
  useEffect(() => {
    if (!destinoInicial) return;
    setEleccion({ tipo: "otro" });
    setDestino(destinoInicial);
    void anunciar(`Lugar elegido: ${destinoInicial.texto}.`);
    // Solo cuando cambia el lugar recibido, no su identidad de objeto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destinoInicial?.lat, destinoInicial?.lng, destinoInicial?.texto]);

  useEffect(() => {
    api<{ deportistaPerfil?: { deportistaNecesidades?: string[] } | null }>("/auth/me")
      .then((me) => {
        const propios = me.deportistaPerfil?.deportistaNecesidades ?? [];
        setApoyosPerfil(propios);
        if (!eligioApoyos.current) setNecesidades(propios);
      })
      .catch(() => {});

    api<DestinoFrecuente[]>("/viajes/destinos-frecuentes")
      .then(setFrecuentes)
      .catch(() => {});

    // Los próximos 14 días pueden caer en dos meses: se piden los dos.
    const hoy = new Date();
    const siguiente = new Date(hoy.getFullYear(), hoy.getMonth() + 1, 1);
    const meses = [
      [hoy.getFullYear(), hoy.getMonth() + 1],
      [siguiente.getFullYear(), siguiente.getMonth() + 1],
    ];
    Promise.all(
      meses.map(([a, m]) => api<PlanMensual>(`/planificacion/${a}/${m}`).catch(() => null)),
    ).then((planes) => {
      const desde = Date.now() + MARGEN_MIN * 60 * 1000;
      const hasta = Date.now() + DIAS_AGENDA * 24 * 60 * 60 * 1000;
      const proximos = planes
        .flatMap((p) => p?.bloques ?? [])
        .filter((b) => b.estado === "planificado")
        .filter((b) => {
          const t = inicioDe(b).getTime();
          return t >= desde && t <= hasta;
        })
        .sort((a, b) => inicioDe(a).getTime() - inicioDe(b).getTime())
        .slice(0, MAX_ENTRENAMIENTOS);
      setAgenda(proximos);
      // Sin nada en la agenda, se va directo a "otro entrenamiento".
      if (!proximos.length) setEleccion((e) => e ?? { tipo: "otro" });
    });
  }, []);

  /** Primero los del perfil, después los comunes que no estén ya. */
  const opcionesApoyo = [...new Set([...apoyosPerfil, ...APOYOS_COMUNES])];

  const toggle = (k: string) => {
    eligioApoyos.current = true;
    setNecesidades((s) => (s.includes(k) ? s.filter((x) => x !== k) : [...s, k]));
  };

  function elegirEntrenamiento(b: BloqueEntrenamiento) {
    setEleccion({ tipo: "agenda", bloque: b });
    const inicio = inicioDe(b);
    setCuando(recogidaPara(inicio));

    // ¿El lugar coincide con uno donde ya entrenó? Entonces ya tiene coordenadas.
    const lugar = b.lugar?.trim() ?? "";
    const conocido = lugar
      ? frecuentes.find((f) => {
          const a = normalizar(f.nombre);
          const z = normalizar(lugar);
          return a === z || a.includes(z) || z.includes(a);
        })
      : undefined;
    if (conocido) {
      setDestino({ lat: conocido.lat, lng: conocido.lng, texto: conocido.nombre, direccion: conocido.direccion });
      setLugarASugerir(null);
    } else {
      setDestino(null);
      setLugarASugerir(lugar || null);
    }
    void anunciar(
      `Elegiste ${b.disciplina ?? "entrenamiento"} a las ${b.horaInicio}.` +
        (conocido ? ` Lugar: ${conocido.nombre}.` : lugar ? " Confirma el lugar en la lista." : " Falta el lugar."),
    );
  }

  function elegirOtro() {
    setEleccion({ tipo: "otro" });
    setLugarASugerir(null);
    setCuando(null);
  }

  function elegirEnMapa(p: LatLng) {
    const punto = { ...p, texto: "Punto marcado en el mapa" };
    if (moviendo === "origen") {
      setOrigenManual(punto);
      void anunciar("Punto de encuentro marcado en el mapa.");
    } else {
      setDestino(punto);
      void anunciar("Lugar del entrenamiento marcado en el mapa.");
    }
  }

  function elegirDestinoBuscado(l: Lugar) {
    setDestino({ lat: l.lat, lng: l.lng, texto: l.nombre, direccion: l.direccion || null });
    setLugarASugerir(null);
  }

  function elegirFrecuente(f: DestinoFrecuente) {
    setDestino({ lat: f.lat, lng: f.lng, texto: f.nombre, direccion: f.direccion });
    setLugarASugerir(null);
    void anunciar(`Lugar elegido: ${f.nombre}.`);
  }

  function elegirOrigenBuscado(l: Lugar) {
    setOrigenManual({ lat: l.lat, lng: l.lng, texto: l.nombre });
    setCambiandoOrigen(false);
  }

  const puedePedir = !!destino && !busy;

  async function solicitar() {
    if (!destino) return;
    setBusy(true);
    try {
      const bloque = eleccion?.tipo === "agenda" ? eleccion.bloque : null;
      // El voluntario lee el comentario antes de aceptar: que sepa a qué va.
      const contexto = bloque
        ? `Voy a mi entrenamiento${bloque.disciplina ? ` de ${bloque.disciplina}` : ""}, que empieza a las ${bloque.horaInicio}.`
        : "";
      const texto = [contexto, comentario.trim()].filter(Boolean).join("\n");
      const viaje = await api<Viaje>("/viajes", {
        method: "POST",
        body: {
          origen: { lat: origen.lat, lng: origen.lng },
          destino: { lat: destino.lat, lng: destino.lng },
          origenTexto: origen.texto,
          destinoTexto: destino.texto,
          // Se guarda para reconocer el lugar después en los lugares frecuentes.
          destinoDireccion: destino.direccion || undefined,
          necesidades,
          comentario: texto ? texto.slice(0, MAX_COMENTARIO) : undefined,
          // Ausente significa "lo antes posible".
          programadoAt: cuando ? cuando.toISOString() : undefined,
        },
      });
      // La nota de voz es opcional y va aparte: el viaje ya existe, así que si
      // la subida falla la solicitud igual queda hecha (con su texto).
      if (notaVoz) {
        try {
          await apiUpload(
            `/viajes/${viaje.viajeId}/comentario-voz`,
            archivoVoz(notaVoz.uri),
            { duracion: String(notaVoz.duracion) },
            "audio",
          );
        } catch {
          /* la solicitud ya está creada; la nota de voz es un extra */
        }
      }
      nav.replace("EnViaje", { viajeId: viaje.viajeId });
    } catch (e) {
      Alert.alert("No se pudo solicitar", e instanceof Error ? e.message : "");
    } finally {
      setBusy(false);
    }
  }

  const bloqueElegido = eleccion?.tipo === "agenda" ? eleccion.bloque : null;
  const inicioElegido = useMemo(() => (bloqueElegido ? inicioDe(bloqueElegido) : null), [bloqueElegido]);
  /** Lugares frecuentes que no son el ya elegido, como atajo para "otro entrenamiento". */
  const atajos = frecuentes.filter((f) => !destino || f.nombre !== destino.texto).slice(0, 3);

  return (
    <Screen>
      {/* --------------------------------------------- 1. El entrenamiento */}
      <Text style={font.h2}>¿A qué entrenamiento vas?</Text>
      <Text style={[font.muted, { marginTop: 4, marginBottom: 14 }]}>
        Elige uno de tu agenda o cuéntanos de otro.
      </Text>

      <View style={{ gap: 10 }}>
        {(agenda ?? []).map((b) => {
          const inicio = inicioDe(b);
          const activo = bloqueElegido?.bloqueId === b.bloqueId;
          const titulo = b.disciplina || "Entrenamiento";
          const cuandoTexto = `${DIAS_SEMANA[inicio.getDay()]} ${inicio.getDate()} · ${b.horaInicio}`;
          return (
            <Opcion
              key={b.bloqueId}
              activo={activo}
              onPress={() => elegirEntrenamiento(b)}
              icono={<CalendarDays color={activo ? colors.white : colors.indigo} size={19} />}
              titulo={titulo}
              detalle={[cuandoTexto, b.lugar].filter(Boolean).join(" · ")}
              etiqueta={`${titulo}, ${cuandoTexto}${b.lugar ? `, en ${b.lugar}` : ""}`}
            />
          );
        })}
        <Opcion
          activo={eleccion?.tipo === "otro"}
          onPress={elegirOtro}
          icono={<Plus color={eleccion?.tipo === "otro" ? colors.white : colors.indigo} size={19} />}
          titulo="Otro entrenamiento"
          detalle={agenda && agenda.length ? "Uno que no está en tu agenda" : "Tu agenda no tiene entrenamientos en los próximos días"}
          etiqueta="Otro entrenamiento"
        />
      </View>

      {eleccion && (
        <>
          {/* ---------------------------------------- Lugar del entrenamiento */}
          <Card style={{ marginTop: 16, gap: 12 }}>
            <View style={styles.cabecera}>
              <View style={[styles.puntoIcono, { backgroundColor: colors.coralBg }]}>
                <MapPin color={colors.coral} size={19} />
              </View>
              <View style={{ flex: 1 }}>
                <Etiqueta>Dónde es el entrenamiento</Etiqueta>
                <Text style={[font.body, { fontFamily: fuente.fuerte, marginTop: 2 }]}>
                  {destino?.texto ?? (lugarASugerir ? `${lugarASugerir}: confírmalo abajo` : "Todavía sin elegir")}
                </Text>
                {destino?.direccion ? (
                  <Text style={font.tiny} numberOfLines={2}>
                    {destino.direccion}
                  </Text>
                ) : null}
              </View>
            </View>

            {atajos.length > 0 && eleccion.tipo === "otro" && (
              <View style={{ gap: 8 }}>
                <Text style={font.tiny}>Donde ya entrenaste:</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {atajos.map((f) => (
                    <Pill key={`${f.nombre}|${f.lat}|${f.lng}`} label={f.nombre} active={false} onPress={() => elegirFrecuente(f)} />
                  ))}
                </View>
              </View>
            )}

            <BuscadorDireccion
              label={destino ? "¿Es en otro lugar?" : "Busca el lugar"}
              ayuda="El nombre del recinto, o la calle y el número."
              valor={destino?.texto ?? ""}
              onElegir={elegirDestinoBuscado}
              cerca={gps}
              sugerir={lugarASugerir}
            />
          </Card>

          {/* ------------------------------------------------------- Cuándo */}
          <View style={{ marginTop: 22 }}>
            {inicioElegido && cuando ? (
              <Text style={[font.muted, { marginBottom: 10 }]}>
                Tu entrenamiento empieza a las {hhmm(inicioElegido)}. Te proponemos que te pasen a
                buscar a las {hhmm(cuando)}; puedes cambiarlo.
              </Text>
            ) : null}
            <CuandoLoQuiero valor={cuando} onCambiar={setCuando} />
          </View>
        </>
      )}

      {/* --------------------------------------------------- 2. El apoyo */}
      <Text style={[font.h3, { marginTop: 26, marginBottom: 10 }]}>¿Qué apoyo necesitas?</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {opcionesApoyo.map((k) => (
          <Pill key={k} label={tituloApoyo(catalogo, k)} active={necesidades.includes(k)} onPress={() => toggle(k)} />
        ))}
      </View>

      {/*
        Las etiquetas de arriba nunca cubren todos los casos. Este campo libre
        es lo que el voluntario lee antes de aceptar, así que va con la
        solicitud y no en un mensaje posterior.
      */}
      <Etiqueta style={{ marginTop: 18, marginBottom: 8 }}>Cuéntanos algo más</Etiqueta>
      <TextInput
        style={styles.comentario}
        value={comentario}
        onChangeText={setComentario}
        placeholder="Por ejemplo: voy con silla plegable y necesito ayuda para subirla al auto. El portón de mi edificio es el de Los Leones."
        placeholderTextColor={colors.ink3}
        multiline
        maxLength={MAX_COMENTARIO}
        accessibilityLabel="Comentario sobre lo que necesitas"
      />
      <Text style={[font.tiny, { marginTop: 6 }]}>
        Opcional. Lo lee el voluntario antes de aceptar. {comentario.length}/{MAX_COMENTARIO}
      </Text>

      {/* Alternativa a escribir: contarlo con la voz. El voluntario la escucha
          antes de aceptar, igual que el texto. */}
      <Text style={[font.tiny, { marginTop: 14, marginBottom: 8 }]}>
        O cuéntalo con tu voz:
      </Text>
      <GrabadorVoz value={notaVoz} onChange={setNotaVoz} disabled={busy} />

      {/* ---------------------------------------- 3. Dónde nos encontramos */}
      <Card style={{ marginTop: 24, gap: 12 }}>
        <View style={styles.cabecera}>
          <View style={[styles.puntoIcono, { backgroundColor: colors.lavanda }]}>
            {origenManual ? (
              <MapPin color={colors.indigo} size={19} />
            ) : (
              <LocateFixed color={colors.indigo} size={19} />
            )}
          </View>
          <View style={{ flex: 1 }}>
            <Etiqueta>Nos encontramos en</Etiqueta>
            <Text style={[font.body, { fontFamily: fuente.fuerte, marginTop: 2 }]}>
              {origen.texto}
            </Text>
            {origenManual ? (
              <Text
                style={[font.tiny, { color: colors.indigo }]}
                onPress={() => setOrigenManual(null)}
                accessibilityRole="button"
                accessibilityLabel="Volver a mi ubicación actual"
              >
                Volver a mi ubicación actual
              </Text>
            ) : errorGps ? (
              <Text style={font.tiny}>{errorGps}</Text>
            ) : !gps ? (
              <Text style={font.tiny}>Buscando tu ubicación…</Text>
            ) : null}
          </View>
          {!cambiandoOrigen && (
            <Pressable
              onPress={() => setCambiandoOrigen(true)}
              accessibilityRole="button"
              accessibilityLabel="Cambiar el punto de encuentro"
              style={styles.cambiar}
            >
              <Text style={[font.body, { color: colors.indigo, fontFamily: fuente.fuerte }]}>Cambiar</Text>
            </Pressable>
          )}
        </View>

        {cambiandoOrigen && (
          <BuscadorDireccion
            label="¿Dónde te pasan a buscar?"
            valor={origenManual?.texto ?? ""}
            onElegir={elegirOrigenBuscado}
            cerca={gps}
          />
        )}
      </Card>

      {/* ------------------------------------------------ 4. Para confirmar */}
      {destino && (
        <>
          <Etiqueta style={{ marginTop: 22, marginBottom: 8 }}>Así queda</Etiqueta>
          <Mapa
            alto={190}
            origen={origen}
            destino={destino}
            miUbicacion
            interactivo
            onElegirPunto={elegirEnMapa}
            descripcion={`Te pasan a buscar en ${origen.texto} para ir a ${destino.texto}.`}
          />
          {/* Qué mueve el toque en el mapa: sin esto, el gesto es ambiguo. */}
          <Text style={[font.tiny, { marginTop: 10, marginBottom: 8 }]}>
            ¿El punto no es exacto? Elige cuál mover y toca el mapa:
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Pill label="Punto de encuentro" active={moviendo === "origen"} onPress={() => setMoviendo("origen")} />
            <Pill label="Entrenamiento" active={moviendo === "destino"} onPress={() => setMoviendo("destino")} />
          </View>
        </>
      )}

      <View style={{ height: 28 }} />
      {!destino && (
        <Text style={[font.muted, { marginBottom: 10 }]}>
          {eleccion
            ? "Falta el lugar del entrenamiento: búscalo arriba."
            : "Elige a qué entrenamiento vas para continuar."}
        </Text>
      )}
      <PrimaryButton
        title={busy ? "Enviando tu solicitud…" : cuando ? "Agendar acompañamiento" : "Buscar voluntario ahora"}
        icon={<Send color={colors.white} size={18} />}
        disabled={!puedePedir}
        onPress={solicitar}
      />
      <View style={{ height: 16 }} />
    </Screen>
  );
}

/** Tarjeta elegible (como un botón de radio grande, fácil de tocar y de leer). */
function Opcion({
  activo,
  onPress,
  icono,
  titulo,
  detalle,
  etiqueta,
}: {
  activo: boolean;
  onPress: () => void;
  icono: React.ReactNode;
  titulo: string;
  detalle: string;
  etiqueta: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: activo }}
      accessibilityLabel={etiqueta}
      style={({ pressed }) => [
        styles.opcion,
        activo && { borderColor: colors.indigo, backgroundColor: colors.lavanda },
        pressed && !activo && { backgroundColor: colors.lavanda },
      ]}
    >
      <View style={[styles.opcionIcono, activo && { backgroundColor: colors.indigo }]}>{icono}</View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[font.body, { fontFamily: fuente.fuerte }]}>{titulo}</Text>
        <Text style={font.tiny} numberOfLines={2}>
          {detalle}
        </Text>
      </View>
      {activo ? <Check color={colors.indigo} size={20} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  cabecera: { flexDirection: "row", alignItems: "center", gap: 12 },
  puntoIcono: { width: 38, height: 38, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  cambiar: { minHeight: TOQUE_MIN, minWidth: TOQUE_MIN, justifyContent: "center", paddingHorizontal: 4 },
  opcion: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    minHeight: TOQUE_MIN + 16,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  opcionIcono: {
    width: 38,
    height: 38,
    borderRadius: 11,
    backgroundColor: colors.lavanda,
    alignItems: "center",
    justifyContent: "center",
  },
  comentario: {
    minHeight: 104,
    textAlignVertical: "top",
    borderWidth: 1.5,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    lineHeight: 23,
    color: colors.ink,
  },
});
