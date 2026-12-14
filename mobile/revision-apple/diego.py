"""Hace de voluntario (Diego) mientras se graba el video para App Review.

  python diego.py acompanar   Espera a que Camila pida un acompañamiento, lo
                              acepta, se acerca en el mapa y le escribe. Termina
                              cuando el viaje se cancela (al bloquear) o finaliza.
  python diego.py limpiar     Deja las cuentas de revisión como estaban: quita el
                              bloqueo, cancela cualquier viaje activo entre ellas,
                              desconecta a Diego y borra la cuenta de prueba si
                              el recorrido no alcanzó a borrarla.

Lee las cuentas de variables de entorno (secretos del repositorio en CI):
REVISION_CORREO_DEPORTISTA, REVISION_CORREO_VOLUNTARIO, REVISION_CLAVE y,
para limpiar, CORREO_PRUEBA y CLAVE_PRUEBA.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

API = "https://miparner.com/api/v1"
CUENTAS = {
    "deportista": os.environ["REVISION_CORREO_DEPORTISTA"],
    "voluntario": os.environ["REVISION_CORREO_VOLUNTARIO"],
}
CLAVE = os.environ["REVISION_CLAVE"]
ARCHIVO_VIAJE = os.path.join(os.environ.get("RUNNER_TEMP", "."), "viaje-video.txt")
ACTIVOS = ("solicitado", "asignado", "en_camino", "en_accion")
tok = {}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def pedir(metodo, ruta, cuerpo=None, token=None):
    cab = {"Content-Type": "application/json"}
    if token:
        cab["Authorization"] = "Bearer " + token
    req = urllib.request.Request(
        API + ruta,
        method=metodo,
        data=json.dumps(cuerpo).encode() if cuerpo is not None else None,
        headers=cab,
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read() or b"null")


def login(quien):
    tok[quien] = pedir("POST", "/auth/login", {"correo": CUENTAS[quien], "password": CLAVE})["accessToken"]


def llamar(quien, metodo, ruta, cuerpo=None, reintento=True):
    try:
        return pedir(metodo, ruta, cuerpo, tok[quien])
    except urllib.error.HTTPError as e:
        if e.code == 401 and reintento:
            login(quien)
            return llamar(quien, metodo, ruta, cuerpo, False)
        raise


def estado(v):
    return v.get("estado") or v.get("viajeEstado")


def viajes_camila():
    return [v for v in (llamar("deportista", "GET", "/viajes") or []) if isinstance(v, dict) and "viajeId" in v]


def acompanar():
    login("deportista")
    login("voluntario")
    previos = {v["viajeId"] for v in viajes_camila()}
    log("esperando una solicitud nueva de Camila")

    viaje = None
    fin = time.time() + 60 * 60
    while time.time() < fin and not viaje:
        viaje = next((v for v in viajes_camila() if v["viajeId"] not in previos and estado(v) == "solicitado"), None)
        if not viaje:
            time.sleep(3)
    if not viaje:
        log("no llegó ninguna solicitud en una hora")
        return

    vid = viaje["viajeId"]
    with open(ARCHIVO_VIAJE, "w") as f:
        f.write(str(vid))
    det = llamar("deportista", "GET", f"/viajes/{vid}")
    o = det.get("origen") or {"lat": det.get("viajeOrigenLat") or det.get("origenLat"), "lng": det.get("viajeOrigenLng") or det.get("origenLng")}
    olat, olng = float(o["lat"]), float(o["lng"])
    log("solicitud", vid)

    # Diego parte ~900 m al norte del origen y llega en unos 3 minutos.
    dlat0 = olat + 900 / 111_000
    llamar("voluntario", "PATCH", "/voluntarios/me/estado", {"enLinea": True})
    llamar("voluntario", "PATCH", "/voluntarios/me/ubicacion", {"lat": dlat0, "lng": olng})
    time.sleep(4)
    llamar("voluntario", "POST", f"/viajes/{vid}/aceptar")
    log("aceptado")
    time.sleep(4)
    llamar("voluntario", "POST", f"/viajes/{vid}/mensajes", {"texto": "Hola Camila, soy Diego. Ya voy en camino, llego en unos 8 minutos."})
    llamar("voluntario", "PATCH", f"/viajes/{vid}/estado", {"estado": "en_camino"})
    log("en camino")

    mensajes = {
        3: "Voy en un Toyota Yaris gris, patente RT-PZ21. Te espero en la puerta principal.",
        20: "Estoy a un par de cuadras.",
    }
    paso = 0
    limite = time.time() + 20 * 60
    while time.time() < limite:
        e = estado(llamar("deportista", "GET", f"/viajes/{vid}"))
        if e in ("cancelado", "finalizado"):
            log("viaje", e)
            break
        lat = dlat0 + (olat - dlat0) * min(1.0, paso / 60)
        try:
            llamar("voluntario", "POST", f"/viajes/{vid}/posicion", {"lat": lat, "lng": olng})
            if paso in mensajes:
                llamar("voluntario", "POST", f"/viajes/{vid}/mensajes", {"texto": mensajes[paso]})
        except urllib.error.HTTPError as err:
            # Después del bloqueo el servidor rechaza a Diego: es lo esperado.
            log("aviso", err.code)
        paso += 1
        time.sleep(3)

    llamar("voluntario", "PATCH", "/voluntarios/me/estado", {"enLinea": False})
    log("listo; Diego desconectado")


def intentar(nombre, fn):
    try:
        fn()
        log("ok:", nombre)
    except Exception as e:  # la limpieza sigue aunque un paso falle
        log("no se pudo:", nombre, getattr(e, "code", type(e).__name__))


def limpiar():
    login("deportista")
    login("voluntario")
    if os.path.exists(ARCHIVO_VIAJE):
        vid = open(ARCHIVO_VIAJE).read().strip()
        intentar(f"quitar el bloqueo del viaje {vid}", lambda: llamar("deportista", "DELETE", f"/viajes/{vid}/mensajes/bloquear"))
    for v in viajes_camila():
        if estado(v) in ACTIVOS:
            intentar(f"cancelar el viaje {v['viajeId']}", lambda v=v: llamar("deportista", "PATCH", f"/viajes/{v['viajeId']}/estado", {"estado": "cancelado"}))
    intentar("desconectar a Diego", lambda: llamar("voluntario", "PATCH", "/voluntarios/me/estado", {"enLinea": False}))

    correo, clave = os.environ.get("CORREO_PRUEBA"), os.environ.get("CLAVE_PRUEBA")
    if correo and clave:
        try:
            t = pedir("POST", "/auth/login", {"correo": correo, "password": clave})["accessToken"]
        except urllib.error.HTTPError:
            log("la cuenta de prueba ya no existe (el recorrido la borró)")
        else:
            intentar("borrar la cuenta de prueba", lambda: pedir("DELETE", "/auth/me", {"password": clave, "confirmacion": "ELIMINAR"}, t))


if __name__ == "__main__":
    {"acompanar": acompanar, "limpiar": limpiar}[sys.argv[1]]()
