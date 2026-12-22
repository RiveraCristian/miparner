import { useCallback, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { Building2, Car, LogOut, ShieldCheck, Trash2 } from "lucide-react-native";
import { colors, font, fuente } from "../../../../shared/theme";
import { api, esMensajeParaLaPersona } from "../../../../shared/api";
import { anunciar } from "../../../../shared/anuncios";
import { useAuth } from "../../../../shared/auth";
import { FondoConstelacion } from "../../../../shared/FondoConstelacion";
import {
  CampoTexto,
  Card,
  Estado,
  Etiqueta,
  GhostButton,
  PanelIndigo,
  Pill,
  PrimaryButton,
  Screen,
} from "../../../../shared/ui";
import type { RootStackParams } from "../../navigation";
import { iniciales } from "../../../../shared/nombres";

interface Me {
  voluntarioPerfil?: {
    voluntarioValidado: boolean;
    voluntarioVehiculo: string | null;
    voluntarioPatente: string | null;
    voluntarioInstitucionTipo: string | null;
    voluntarioInstitucionNombre: string | null;
  } | null;
}

type TipoInstitucion = "universidad" | "otra";

/** Cómo se lee cada estado de validación en el perfil. */
const ESTADO_CUENTA: Record<string, { texto: string; tipo: "exito" | "atencion" | "critico" }> = {
  aprobado: { texto: "Voluntario validado", tipo: "exito" },
  pendiente: { texto: "En revisión por el equipo", tipo: "atencion" },
  rechazado: { texto: "Falta corregir tu documentación", tipo: "critico" },
};

export function PerfilScreen() {
  const { user, logout, validacion } = useAuth();
  const nav = useNavigation<NativeStackNavigationProp<RootStackParams>>();
  const [me, setMe] = useState<Me | null>(null);

  useFocusEffect(useCallback(() => { api<Me>("/auth/me").then(setMe).catch(() => {}); }, []));
  const perfil = me?.voluntarioPerfil;
  const estadoCuenta = validacion?.estadoValidacion ?? user?.estadoValidacion ?? "pendiente";
  const cuenta = ESTADO_CUENTA[estadoCuenta] ?? ESTADO_CUENTA.pendiente;

  return (
    <Screen>
      {/* Hero de marca: avatar + identidad sobre fondo azul con constelación. */}
      <PanelIndigo style={{ alignItems: "center", marginBottom: 16, overflow: "hidden" }}>
        <FondoConstelacion />
        <View style={styles.avatar}>
          <Text style={styles.avatarTexto}>{iniciales(user?.nombre)}</Text>
        </View>
        <Text style={styles.heroNombre}>{user?.nombre}</Text>
        <Text style={styles.heroCorreo}>{user?.correo}</Text>
        <View style={{ marginTop: 12 }}>
          <Estado text={cuenta.texto} tipo={cuenta.tipo} />
        </View>
      </PanelIndigo>

      <TarjetaInstitucion
        tipo={(perfil?.voluntarioInstitucionTipo as TipoInstitucion | null) ?? null}
        nombre={perfil?.voluntarioInstitucionNombre ?? null}
        cargado={!!me}
        onGuardado={(tipo, nombre) =>
          setMe((m) =>
            m?.voluntarioPerfil
              ? {
                  ...m,
                  voluntarioPerfil: {
                    ...m.voluntarioPerfil,
                    voluntarioInstitucionTipo: tipo,
                    voluntarioInstitucionNombre: nombre,
                  },
                }
              : m,
          )
        }
      />

      <Card style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={[styles.icono, { backgroundColor: colors.indigo }]}>
          <Car color={colors.white} size={20} />
        </View>
        <View style={{ flex: 1 }}>
          <Etiqueta>Vehículo</Etiqueta>
          <Text style={[font.body, { fontFamily: fuente.fuerte, marginTop: 2 }]}>
            {perfil?.voluntarioVehiculo ?? "Sin registrar"}
            {perfil?.voluntarioPatente ? ` · ${perfil.voluntarioPatente}` : ""}
          </Text>
        </View>
      </Card>

      <Card style={{ marginTop: 12, gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <View
            style={[
              styles.icono,
              { backgroundColor: cuenta.tipo === "exito" ? colors.exitoBg : colors.coralBg },
            ]}
          >
            <ShieldCheck color={cuenta.tipo === "exito" ? colors.exito : colors.coral} size={20} />
          </View>
          <View style={{ flex: 1 }}>
            <Etiqueta>Estado de la cuenta</Etiqueta>
            <Text style={[font.body, { fontFamily: fuente.fuerte, marginTop: 2 }]}>{cuenta.texto}</Text>
            <Text style={font.tiny}>
              {estadoCuenta === "aprobado"
                ? "Puedes ponerte en línea y aceptar acompañamientos."
                : "Necesitamos tu cédula y un certificado de tu institución antes del primer acompañamiento."}
            </Text>
          </View>
        </View>
        <GhostButton
          title={estadoCuenta === "aprobado" ? "Ver mis documentos" : "Subir mis documentos"}
          onPress={() => nav.navigate("Documentos")}
        />
      </Card>

      <View style={{ height: 28 }} />
      {/* Ley 21.719: los derechos del titular tienen que poder ejercerse
          desde la propia app, no solo escribiendo un correo. */}
      <GhostButton
        title="Mis datos y privacidad"
        icon={<ShieldCheck color={colors.indigo} size={18} />}
        onPress={() => nav.navigate("Privacidad")}
      />
      <View style={{ height: 12 }} />
      {/* Apple exige poder borrar la cuenta desde dentro de la app
          (directriz 5.1.1), y la Ley 21.719 reconoce ese derecho. */}
      <GhostButton
        title="Borrar mi cuenta"
        icon={<Trash2 color={colors.indigo} size={18} />}
        onPress={() => nav.navigate("BorrarCuenta")}
      />
      <View style={{ height: 12 }} />
      <GhostButton title="Cerrar sesión" icon={<LogOut color={colors.indigo} size={18} />} onPress={logout} />
      <View style={{ height: 18 }} />
      <Text style={[font.tiny, { textAlign: "center" }]}>Miparner Voluntario · versión 1.1</Text>
    </Screen>
  );
}

/**
 * Institución del voluntario, con edición en el mismo lugar. Quienes se
 * registraron antes de que el registro la preguntara la completan aquí; el
 * equipo revisa el certificado contra ella.
 */
function TarjetaInstitucion({
  tipo,
  nombre,
  cargado,
  onGuardado,
}: {
  tipo: TipoInstitucion | null;
  nombre: string | null;
  cargado: boolean;
  onGuardado: (tipo: TipoInstitucion, nombre: string) => void;
}) {
  const [editando, setEditando] = useState(false);
  const [nuevoTipo, setNuevoTipo] = useState<TipoInstitucion | null>(null);
  const [nuevoNombre, setNuevoNombre] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");

  const falta = cargado && !nombre;

  function abrir() {
    setNuevoTipo(tipo);
    setNuevoNombre(nombre ?? "");
    setError("");
    setEditando(true);
  }

  async function guardar() {
    if (!nuevoTipo) return;
    const limpio = nuevoNombre.trim();
    setGuardando(true);
    setError("");
    try {
      await api("/auth/me/institucion", { method: "PATCH", body: { tipo: nuevoTipo, nombre: limpio } });
      onGuardado(nuevoTipo, limpio);
      setEditando(false);
      void anunciar("Institución guardada.");
    } catch (e) {
      setError(esMensajeParaLaPersona(e) ? e.message : "No pudimos guardarla. Vuelve a intentar.");
    } finally {
      setGuardando(false);
    }
  }

  const listo = !!nuevoTipo && nuevoNombre.trim().length >= 2;

  return (
    <Card style={{ marginBottom: 12, gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={[styles.icono, { backgroundColor: colors.indigo }]}>
          <Building2 color={colors.white} size={20} />
        </View>
        <View style={{ flex: 1 }}>
          <Etiqueta>{tipo === "universidad" ? "Universidad" : "Institución"}</Etiqueta>
          <Text style={[font.body, { fontFamily: fuente.fuerte, marginTop: 2 }]}>
            {nombre ?? (cargado ? "Sin registrar" : "…")}
          </Text>
          {falta && !editando ? (
            <Text style={font.tiny}>Cuéntanos de qué universidad o institución vienes.</Text>
          ) : null}
        </View>
        {cargado && !editando && (
          <Pressable
            onPress={abrir}
            accessibilityRole="button"
            accessibilityLabel={falta ? "Agregar tu institución" : "Cambiar tu institución"}
            hitSlop={10}
          >
            <Text style={[font.body, { color: colors.indigo, fontFamily: fuente.fuerte }]}>
              {falta ? "Agregar" : "Cambiar"}
            </Text>
          </Pressable>
        )}
      </View>

      {editando && (
        <View>
          <Etiqueta style={{ marginBottom: 10 }}>¿De dónde vienes?</Etiqueta>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
            <Pill label="Universidad" active={nuevoTipo === "universidad"} onPress={() => setNuevoTipo("universidad")} />
            <Pill label="Otra institución" active={nuevoTipo === "otra"} onPress={() => setNuevoTipo("otra")} />
          </View>
          {nuevoTipo && (
            <CampoTexto
              label={nuevoTipo === "universidad" ? "¿En qué universidad estudias?" : "¿Qué institución?"}
              ayuda={
                nuevoTipo === "universidad"
                  ? "Escríbela con su nombre completo."
                  : "Por ejemplo, Bomberos de Ñuñoa, una fundación o tu empresa."
              }
              value={nuevoNombre}
              onChangeText={setNuevoNombre}
              maxLength={150}
              obligatorio
              returnKeyType="done"
              onSubmitEditing={() => listo && void guardar()}
            />
          )}
          {error ? (
            <Text style={[font.tiny, { color: colors.coral, marginBottom: 10 }]} accessibilityRole="alert">
              {error}
            </Text>
          ) : null}
          <PrimaryButton
            title={guardando ? "Guardando…" : "Guardar"}
            disabled={!listo || guardando}
            onPress={() => void guardar()}
          />
          <View style={{ height: 10 }} />
          <GhostButton title="Cancelar" onPress={() => setEditando(false)} disabled={guardando} />
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  avatar: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: colors.white,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarTexto: { color: colors.indigo, fontSize: 26, fontFamily: fuente.fuerte },
  heroNombre: { color: colors.white, fontSize: 22, fontFamily: fuente.fuerte, letterSpacing: -0.3, marginTop: 12 },
  heroCorreo: { color: colors.lav200, fontSize: 15, fontFamily: fuente.normal, marginTop: 3 },
  icono: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
});
