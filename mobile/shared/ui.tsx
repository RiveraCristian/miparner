/**
 * Piezas de interfaz compartidas por las dos apps.
 *
 * Reglas del manual aplicadas aquí:
 *  · Coral = forma (iconos, barras, puntos). El texto encima va en tinta, nunca
 *    en blanco pequeño: blanco sobre coral solo llega a 3.7:1.
 *  · Ningún estado se comunica solo con color: todos llevan icono además del texto.
 *  · Área táctil mínima de 44 × 44 px en cualquier control.
 *  · Cuerpo de texto desde 16 px, en Outfit.
 *  · Las sombras son profundidad de interfaz, muy suaves y teñidas de tinta.
 *    Nunca se aplican al logotipo: el manual lo prohíbe.
 */
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Animated,
  Easing,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { HeaderHeightContext } from "@react-navigation/elements";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import {
  CheckCircle2,
  CircleAlert,
  Check,
  CircleDot,
  Info,
  MinusCircle,
  type LucideIcon,
} from "lucide-react-native";
import { TOQUE_MIN, colors, elevacion, font, fuente, radius } from "./theme";
import { Logo as LogoMarca } from "./brand/Logo";

/* ------------------------------------------------------------------ Contenedor */

/**
 * Que el teclado no tape el campo en el que se escribe.
 *
 * La pantalla no se encoge sola al abrirse el teclado: en Android 15 la app
 * dibuja bajo el teclado (edge-to-edge) y `adjustResize` ya no actúa, y en iOS
 * un ScrollView nunca lo hizo. Por eso se deja espacio debajo del contenido del
 * alto del teclado y, si el campo activo quedó detrás, se desplaza lo justo
 * para verlo. Sin esto, en "¿A dónde vas?" se escribía a ciegas.
 */
/** Sitio que se deja libre bajo el campo activo, p. ej. para las sugerencias de direcciones. */
const ESPACIO_BAJO_CAMPO = 220;

function useTecladoEnScroll(activo: boolean) {
  const ref = useRef<ScrollView>(null);
  const desplazado = useRef(0);
  const [alto, setAlto] = useState(0);

  useEffect(() => {
    if (!activo) return;
    const ios = Platform.OS === "ios";
    const mostrar = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", (e) => {
      setAlto(e.endCoordinates.height);
      const bordeTeclado = e.endCoordinates.screenY;
      // Se espera a que exista el espacio de abajo antes de desplazar.
      setTimeout(() => {
        const campo = TextInput.State.currentlyFocusedInput() as unknown as View | null;
        const scroll = ref.current;
        const interior = (scroll as unknown as { getInnerViewRef?: () => View | null } | null)?.getInnerViewRef?.();
        if (!campo || !scroll || !interior) return;
        // Las pantallas de atrás siguen montadas y también oyen el teclado:
        // solo se mueve la que contiene el campo (si no, measureLayout falla).
        campo.measureLayout(
          interior,
          () => {
            (scroll as unknown as View).measureInWindow((_sx, yScroll) => {
              campo.measureInWindow((_x, y, _ancho, altoCampo) => {
                // En Android la medida no cuenta la barra de estado; el teclado sí.
                const barra = ios ? 0 : (StatusBar.currentHeight ?? 0);
                const arriba = y + barra;
                const abajo = arriba + altoCampo;
                // Debajo del campo se deja sitio para lo que aparece al escribir
                // (las sugerencias del buscador), sin subir el campo más allá
                // del borde superior de la pantalla.
                const falta = abajo + ESPACIO_BAJO_CAMPO - bordeTeclado;
                const tope = arriba - (yScroll + barra) - 16;
                const mover = Math.min(falta, tope);
                if (mover > 0) scroll.scrollTo({ y: desplazado.current + mover, animated: true });
              });
            });
          },
          () => {},
        );
      }, ios ? 260 : 60);
    });
    const ocultar = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setAlto(0));
    return () => {
      mostrar.remove();
      ocultar.remove();
    };
  }, [activo]);

  return {
    ref,
    alto,
    onScroll: (e: { nativeEvent: { contentOffset: { y: number } } }) => {
      desplazado.current = e.nativeEvent.contentOffset.y;
    },
  };
}

export function Screen({
  children,
  scroll = true,
  bg = colors.bg,
}: {
  children: ReactNode;
  scroll?: boolean;
  bg?: string;
}) {
  const teclado = useTecladoEnScroll(scroll);
  // Bajo una cabecera de navegación, la cabecera ya cubre la barra de estado:
  // sumar ese margen otra vez dejaba una franja vacía sobre el contenido.
  const conCabecera = (useContext(HeaderHeightContext) ?? 0) > 0;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: bg }} edges={conCabecera ? [] : ["top"]}>
      {/* La barra de estado toma el color del fondo: sin franja gris arriba. */}
      <StatusBar translucent backgroundColor="transparent" barStyle="dark-content" />
      {scroll ? (
        <ScrollView
          ref={teclado.ref}
          onScroll={teclado.onScroll}
          scrollEventThrottle={64}
          // Con el teclado abierto, el primer toque en un botón o una sugerencia
          // tiene que hacer lo que dice. Con el valor por defecto solo cerraba
          // el teclado, la pantalla se movía y el segundo toque caía en otro sitio.
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 20, paddingBottom: 40 + teclado.alto }}
          showsVerticalScrollIndicator={false}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }}>{children}</View>
      )}
    </SafeAreaView>
  );
}

/** Barra de estado clara y translúcida, para las pantallas con cabecera índigo
 *  a sangre: el índigo sube hasta el borde superior de la pantalla. */
export function BarraSobreIndigo() {
  return <StatusBar translucent backgroundColor="transparent" barStyle="light-content" />;
}

/* ---------------------------------------------------------------- Tipografía */

export function Titulo({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  // role="header" permite al lector de pantalla saltar de título en título
  // en vez de recorrer la pantalla elemento a elemento.
  return (
    <Text accessibilityRole="header" style={[font.h1, style]}>
      {children}
    </Text>
  );
}
export function Subtitulo({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return (
    <Text accessibilityRole="header" style={[font.h2, style]}>
      {children}
    </Text>
  );
}
export function Cuerpo({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[font.body, style]}>{children}</Text>;
}
export function Sutil({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[font.muted, style]}>{children}</Text>;
}
export function Etiqueta({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[font.etiqueta, style]}>{children}</Text>;
}

/** Etiqueta de sección con barra índigo, como el eyebrow de la web. */
export function Eyebrow({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 8 }, style]}>
      <View style={{ width: 20, height: 3, borderRadius: 2, backgroundColor: colors.indigo }} />
      <Text style={font.etiqueta}>{children}</Text>
    </View>
  );
}

/* --------------------------------------------------------------- Superficies */

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

/** Bloque destacado en lavanda. Índigo sobre lavanda mide 9.6:1 (AAA). */
export function CardLavanda({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, styles.cardLavanda, style]}>{children}</View>;
}

/** Panel de marca: índigo plano con contenido en blanco. */
export function PanelIndigo({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.panelIndigo, style]}>{children}</View>;
}

/* ------------------------------------------------------------------- Botones */

type BtnProps = {
  title: string;
  onPress?: () => void;
  disabled?: boolean;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
};

/** Hundimiento al pulsar: reacción física, sin tocar el color de marca. */
function usePulsacion() {
  const escala = useRef(new Animated.Value(1)).current;
  const a = (v: number) =>
    Animated.spring(escala, { toValue: v, useNativeDriver: true, speed: 40, bounciness: 0 }).start();
  return { escala, entra: () => a(0.97), sale: () => a(1) };
}

/** Blanco sobre índigo · 11.4:1 AAA. */
export function PrimaryButton({ title, onPress, disabled, icon, style }: BtnProps) {
  const { escala, entra, sale } = usePulsacion();
  return (
    <Animated.View style={{ transform: [{ scale: escala }] }}>
      <Pressable
        onPress={onPress}
        onPressIn={entra}
        onPressOut={sale}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ disabled: !!disabled }}
        style={({ pressed }) => [
          styles.btn,
          !disabled && elevacion.suave,
          disabled
            ? { backgroundColor: colors.surface2 }
            : { backgroundColor: pressed ? colors.tinta : colors.indigo },
          style,
        ]}
      >
        {icon}
        <Text numberOfLines={1} style={[styles.btnTextoClaro, disabled && { color: colors.ink3 }]}>{title}</Text>
      </Pressable>
    </Animated.View>
  );
}

/** Índigo sobre blanco · 11.4:1 AAA. */
export function GhostButton({ title, onPress, disabled, icon, style }: BtnProps) {
  const { escala, entra, sale } = usePulsacion();
  return (
    <Animated.View style={{ transform: [{ scale: escala }] }}>
      <Pressable
        onPress={onPress}
        onPressIn={entra}
        onPressOut={sale}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ disabled: !!disabled }}
        style={({ pressed }) => [
          styles.btn,
          styles.btnFantasma,
          { backgroundColor: pressed ? colors.lavanda : colors.surface, opacity: disabled ? 0.6 : 1 },
          style,
        ]}
      >
        {icon}
        <Text numberOfLines={1} style={styles.btnTextoIndigo}>{title}</Text>
      </Pressable>
    </Animated.View>
  );
}

/**
 * Acción crítica. El coral es el borde y el icono; el texto va en tinta
 * (15.1:1 AAA). Nunca texto blanco pequeño sobre coral.
 */
export function DangerButton({ title, onPress, disabled, icon, style }: BtnProps) {
  const { escala, entra, sale } = usePulsacion();
  return (
    <Animated.View style={{ transform: [{ scale: escala }] }}>
      <Pressable
        onPress={onPress}
        onPressIn={entra}
        onPressOut={sale}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ disabled: !!disabled }}
        style={({ pressed }) => [
          styles.btn,
          styles.btnCritico,
          { backgroundColor: pressed ? colors.coral : colors.coralBg, opacity: disabled ? 0.6 : 1 },
          style,
        ]}
      >
        {icon}
        <Text numberOfLines={1} style={styles.btnTextoTinta}>{title}</Text>
      </Pressable>
    </Animated.View>
  );
}

/* ------------------------------------------------------------------- Estados */

export type TipoEstado = "indigo" | "exito" | "critico" | "atencion" | "neutro";

const estilosEstado: Record<TipoEstado, { bg: string; fg: string; forma: string; icono: LucideIcon }> = {
  indigo: { bg: colors.lavanda, fg: colors.indigo, forma: colors.indigo, icono: Info },
  exito: { bg: colors.exitoBg, fg: colors.exito, forma: colors.exito, icono: CheckCircle2 },
  critico: { bg: colors.coralBg, fg: colors.ink, forma: colors.coral, icono: CircleAlert },
  atencion: { bg: colors.coralBg, fg: colors.ink2, forma: colors.coral, icono: CircleDot },
  neutro: { bg: colors.surface2, fg: colors.ink2, forma: colors.ink3, icono: MinusCircle },
};

/** Indicador de estado: siempre icono + texto. El color solo acompaña. */
export function Estado({ text, tipo = "indigo" }: { text: string; tipo?: TipoEstado }) {
  const e = estilosEstado[tipo];
  const Icono = e.icono;
  return (
    <View style={[styles.estado, { backgroundColor: e.bg }]}>
      <Icono size={13} color={e.forma} />
      <Text style={{ color: e.fg, fontSize: 13, fontFamily: fuente.fuerte }}>{text}</Text>
    </View>
  );
}

/** Alias heredado: las pantallas ya escritas llaman a <Badge>. */
const tonoLegado: Record<string, TipoEstado> = {
  brand: "indigo",
  gold: "atencion",
  success: "exito",
  danger: "critico",
  neutral: "neutro",
};
export function Badge({ text, tone = "brand" }: { text: string; tone?: keyof typeof tonoLegado }) {
  return <Estado text={text} tipo={tonoLegado[tone] ?? "indigo"} />;
}

/* ------------------------------------------------------------------ Métricas */

export function StatCard({
  value,
  label,
  icon: Icono,
  onPress,
}: {
  value: string;
  label: string;
  icon?: LucideIcon;
  onPress?: () => void;
}) {
  const inner = (
    <>
      {Icono ? (
        <View style={styles.statIcono}>
          <Icono size={16} color={colors.white} />
        </View>
      ) : null}
      <Text style={styles.statValor}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </>
  );
  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value}`}
        style={({ pressed }) => [styles.stat, pressed && { opacity: 0.85 }]}
      >
        {inner}
      </Pressable>
    );
  }
  return <View style={styles.stat}>{inner}</View>;
}

/** Fila etiqueta / valor. */
export function FilaDato({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fila}>
      <Text style={[font.body, { flex: 1 }]}>{label}</Text>
      <Text style={[font.body, { fontFamily: fuente.fuerte }]}>{value}</Text>
    </View>
  );
}

/* --------------------------------------------------------------------- Pills */

export function Pill({ label, active, onPress }: { label: string; active?: boolean; onPress?: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
      style={({ pressed }) => [
        styles.pill,
        active && { backgroundColor: colors.indigo, borderColor: colors.indigo },
        active && elevacion.suave,
        pressed && !active && { backgroundColor: colors.lavanda, borderColor: colors.lav300 },
      ]}
    >
      <Text
        style={{ fontSize: 15, fontFamily: fuente.fuerte, color: active ? colors.white : colors.ink2 }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Barra de progreso. El coral funciona aquí porque es forma, no texto.
 * Lleva `accessibilityValue` para no depender de lo visual, y crece con una
 * animación corta en vez de aparecer de golpe.
 */
export function ProgressBar({
  pct,
  color = colors.coral,
  sobreOscuro = false,
}: {
  pct: number;
  color?: string;
  sobreOscuro?: boolean;
}) {
  const v = Math.max(0, Math.min(100, pct));
  const ancho = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(ancho, {
      toValue: v,
      duration: 650,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [v, ancho]);
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(v) }}
      style={[
        styles.progresoPista,
        { backgroundColor: sobreOscuro ? "rgba(255,255,255,0.26)" : colors.surface2 },
      ]}
    >
      <Animated.View
        style={{
          width: ancho.interpolate({ inputRange: [0, 100], outputRange: ["0%", "100%"] }),
          height: "100%",
          backgroundColor: color,
          borderRadius: radius.pill,
        }}
      />
    </View>
  );
}

/* ----------------------------------------------------------------- Vacío/carga */

export function Vacio({ icon: Icono, titulo, detalle }: { icon: LucideIcon; titulo: string; detalle?: string }) {
  return (
    <View style={{ alignItems: "center", paddingVertical: 40, paddingHorizontal: 20, gap: 8 }}>
      <View style={styles.vacioIcono}>
        <Icono size={24} color={colors.indigo} />
      </View>
      <Text style={[font.h3, { textAlign: "center" }]}>{titulo}</Text>
      {detalle ? <Text style={[font.muted, { textAlign: "center" }]}>{detalle}</Text> : null}
    </View>
  );
}

/** Bloque que late mientras llega el dato. Adelanta la forma de lo que va a
 *  aparecer y evita el salto de layout de un spinner. */
export function Esqueleto({
  alto = 16,
  ancho = "100%",
  radio = radius.sm,
  style,
}: {
  alto?: number;
  ancho?: number | `${number}%`;
  radio?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const brillo = useRef(new Animated.Value(0.45)).current;
  useEffect(() => {
    const bucle = Animated.loop(
      Animated.sequence([
        Animated.timing(brillo, { toValue: 1, duration: 750, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(brillo, { toValue: 0.45, duration: 750, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    bucle.start();
    return () => bucle.stop();
  }, [brillo]);
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        { height: alto, width: ancho, borderRadius: radio, backgroundColor: colors.surface2, opacity: brillo },
        style,
      ]}
    />
  );
}

/** Esqueleto con forma de tarjeta, para listas. */
export function EsqueletoTarjeta() {
  return (
    <View style={[styles.card, { gap: 12, marginBottom: 14 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Esqueleto alto={46} ancho={46} radio={23} />
        <View style={{ flex: 1, gap: 7 }}>
          <Esqueleto alto={17} ancho="60%" />
          <Esqueleto alto={13} ancho="35%" />
        </View>
      </View>
      <Esqueleto alto={13} ancho="85%" />
      <Esqueleto alto={TOQUE_MIN} radio={radius.md} />
    </View>
  );
}

export function Loading({ texto = "Cargando…" }: { texto?: string }) {
  return (
    <View style={{ padding: 40, alignItems: "center", gap: 12 }} accessibilityRole="progressbar">
      <ActivityIndicator color={colors.indigo} />
      <Text style={font.tiny}>{texto}</Text>
    </View>
  );
}

/* --------------------------------------------------------------------- Mapa */

/**
 * Mapa provisional, dibujado en vectorial, hasta integrar react-native-maps.
 * Manzanas, parque, avenida y la ruta trazada entre los dos puntos: da la
 * lectura de un mapa sin fingir datos reales. Es decoración: se oculta a los
 * lectores de pantalla y la información del viaje va siempre en texto al lado.
 */
export function MapPlaceholder({ height = 200, children }: { height?: number; children?: ReactNode }) {
  const MANZANAS: [number, number, number, number][] = [
    [8, 10, 92, 54], [112, 10, 86, 54], [210, 10, 100, 54],
    [8, 78, 92, 46], [210, 78, 100, 46],
    [8, 136, 92, 56], [112, 136, 86, 56], [210, 136, 100, 56],
  ];
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[styles.mapa, { height }]}
    >
      <Svg width="100%" height="100%" viewBox="0 0 320 200" preserveAspectRatio="xMidYMid slice">
        <Rect x="0" y="0" width="320" height="200" fill={colors.lavanda} />
        {MANZANAS.map(([x, y, w, h], i) => (
          <Rect key={i} x={x} y={y} width={w} height={h} rx="5" fill={colors.surface} opacity={0.62} />
        ))}
        {/* parque */}
        <Rect x="112" y="78" width="86" height="46" rx="6" fill={colors.exitoBg} opacity={0.85} />
        {/* avenida */}
        <Rect x="0" y="126" width="320" height="7" fill={colors.lav300} opacity={0.5} />
        {/* ruta entre origen y destino */}
        <Path
          d="M60 158 L60 129 Q60 122 68 122 L150 122 Q158 122 158 114 L158 44 Q158 37 166 37 L246 37"
          stroke={colors.indigo}
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
          opacity={0.9}
        />
        <Circle cx="60" cy="158" r="13" fill={colors.indigo} opacity={0.14} />
      </Svg>
      {children}
    </View>
  );
}

/** Punto de mapa. Aro blanco para que se lea sobre cualquier fondo. */
export function PuntoMapa({
  left,
  top,
  color = colors.indigo,
  size = 16,
}: {
  left: string;
  top: string;
  color?: string;
  size?: number;
}) {
  return (
    <View
      style={[
        elevacion.suave,
        {
          position: "absolute",
          left: left as never,
          top: top as never,
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
          borderWidth: 3,
          borderColor: colors.white,
        },
      ]}
    />
  );
}

/* -------------------------------------------------------------------- Estilos */

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: 18,
    // Borde fino como las tarjetas del dashboard web, con sombra muy suave.
    borderWidth: 1,
    borderColor: colors.line,
    ...elevacion.suave,
  },
  cardLavanda: { backgroundColor: colors.lavanda, borderColor: "transparent", shadowOpacity: 0, elevation: 0 },
  panelIndigo: {
    backgroundColor: colors.indigo,
    borderRadius: radius.lg,
    padding: 22,
    ...elevacion.media,
  },
  mapa: {
    borderRadius: radius.lg,
    overflow: "hidden",
    backgroundColor: colors.lavanda,
    ...elevacion.suave,
  },

  btn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    minHeight: TOQUE_MIN + 6,
    borderRadius: radius.md,
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderWidth: 1.5,
    borderColor: "transparent",
  },
  btnFantasma: { borderColor: colors.indigo },
  btnCritico: { borderColor: colors.coral },
  // flexShrink evita que un texto largo desborde el botón en filas estrechas.
  btnTextoClaro: { color: colors.white, fontFamily: fuente.fuerte, fontSize: 16, flexShrink: 1, textAlign: "center" },
  btnTextoIndigo: { color: colors.indigo, fontFamily: fuente.fuerte, fontSize: 16, flexShrink: 1, textAlign: "center" },
  btnTextoTinta: { color: colors.ink, fontFamily: fuente.fuerte, fontSize: 16, flexShrink: 1, textAlign: "center" },

  estado: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    alignSelf: "flex-start",
    paddingVertical: 5,
    paddingHorizontal: 11,
    borderRadius: radius.pill,
  },

  stat: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.line,
    ...elevacion.suave,
  },
  statIcono: {
    width: 30,
    height: 30,
    borderRadius: radius.sm,
    backgroundColor: colors.indigo,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  statValor: { fontSize: 26, fontFamily: fuente.fuerte, color: colors.ink, letterSpacing: -0.5 },
  statLabel: { fontSize: 13, fontFamily: fuente.normal, color: colors.ink2, marginTop: 2 },

  fila: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.line2,
  },

  pill: {
    minHeight: TOQUE_MIN,
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingHorizontal: 18,
  },

  progresoPista: { height: 10, borderRadius: radius.pill, overflow: "hidden" },

  campoEtiqueta: { fontSize: 14, fontFamily: fuente.fuerte, color: colors.ink2, marginBottom: 7 },
  campoInput: {
    minHeight: TOQUE_MIN + 4,
    borderWidth: 1.5,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    fontFamily: fuente.normal,
    color: colors.ink,
  },
  casilla: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    minHeight: TOQUE_MIN,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1.5,
    borderColor: colors.line,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  casillaCaja: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: colors.ink4,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
  },
  cabeceraMarca: {
    backgroundColor: colors.indigo,
    borderRadius: radius.lg,
    padding: 20,
    gap: 6,
    marginBottom: 16,
    ...elevacion.media,
  },
  cabeceraTitulo: {
    color: colors.white,
    fontSize: 22,
    fontFamily: fuente.fuerte,
    letterSpacing: -0.3,
    marginTop: 6,
  },
  cabeceraBajada: { color: colors.lav200, fontSize: 15, lineHeight: 22 },

  vacioIcono: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.lavanda,
    alignItems: "center",
    justifyContent: "center",
  },
});

/* ------------------------------------------------------------ Formularios */

/**
 * Campo de texto con etiqueta VISIBLE.
 *
 * La etiqueta no es un placeholder: el placeholder desaparece al escribir y
 * deja a la persona sin saber qué iba en ese campo. Quien usa lector de
 * pantalla o tiene una discapacidad cognitiva lo necesita presente.
 */
export function CampoTexto({
  label,
  ayuda,
  error,
  obligatorio,
  refEntrada,
  ...props
}: {
  label: string;
  ayuda?: string;
  error?: string;
  obligatorio?: boolean;
  /**
   * Referencia al TextInput de dentro, para encadenar campos con "Siguiente"
   * en el teclado. Va como prop y no con forwardRef para no cambiar la firma
   * del componente ni a quien ya lo usa.
   */
  refEntrada?: React.Ref<TextInput>;
} & React.ComponentProps<typeof TextInput>) {
  return (
    <View style={{ marginBottom: 16 }}>
      <Text style={styles.campoEtiqueta}>
        {label}
        {obligatorio ? " *" : ""}
      </Text>
      {ayuda ? <Text style={[font.tiny, { marginBottom: 6 }]}>{ayuda}</Text> : null}
      <TextInput
        ref={refEntrada}
        style={[styles.campoInput, error ? { borderColor: colors.coral } : null, props.multiline ? { minHeight: 96, textAlignVertical: "top" } : null]}
        placeholderTextColor={colors.ink3}
        accessibilityLabel={label}
        accessibilityHint={ayuda}
        {...props}
      />
      {error ? (
        <Text style={[font.tiny, { color: colors.ink, marginTop: 6 }]} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Casilla de consentimiento.
 *
 * Área táctil completa (toda la fila, no solo el cuadrito), estado anunciado a
 * los lectores de pantalla y marca de verificación además del color: el color
 * por sí solo no comunica que algo está aceptado.
 */
export function Casilla({
  valor,
  onCambiar,
  titulo,
  texto,
  obligatorio,
  destacado,
}: {
  valor: boolean;
  onCambiar: (v: boolean) => void;
  titulo: string;
  texto?: string;
  obligatorio?: boolean;
  destacado?: boolean;
}) {
  return (
    <Pressable
      onPress={() => onCambiar(!valor)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: valor }}
      accessibilityLabel={titulo}
      accessibilityHint={texto}
      style={({ pressed }) => [
        styles.casilla,
        destacado && { borderColor: colors.indigo, backgroundColor: colors.lavanda },
        pressed && { backgroundColor: colors.surface2 },
      ]}
    >
      <View style={[styles.casillaCaja, valor && { backgroundColor: colors.indigo, borderColor: colors.indigo }]}>
        {valor ? <Check size={15} color={colors.white} strokeWidth={3} /> : null}
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={[font.body, { fontFamily: fuente.fuerte }]}>
          {titulo}
          {obligatorio ? " *" : ""}
        </Text>
        {texto ? <Text style={font.muted}>{texto}</Text> : null}
      </View>
    </Pressable>
  );
}

/* ----------------------------------------------------------------- Marca */

/**
 * Cabecera con el logotipo, para las pantallas de dentro de la app.
 *
 * El logo estaba solo en el acceso: una vez dentro, nada recordaba dónde
 * estabas. Sobre índigo va en blanco, como manda el manual.
 */
export function CabeceraMarca({
  titulo,
  bajada,
  children,
}: {
  titulo?: string;
  bajada?: string;
  children?: ReactNode;
}) {
  return (
    <View style={styles.cabeceraMarca}>
      <LogoMarca alto={26} version="blanco" alt="Miparner" />
      {titulo ? <Text style={styles.cabeceraTitulo}>{titulo}</Text> : null}
      {bajada ? <Text style={styles.cabeceraBajada}>{bajada}</Text> : null}
      {children}
    </View>
  );
}
