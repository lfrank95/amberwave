#!/bin/bash
# Amberwave OS: die eigenen Systemdateien (Gerätedienst, Skripte, Dienste, Netz-Einstellungen) aus dem neuen Amberwave-Paket
# übernehmen – so kommen Neuerungen am Gerät (z. B. SABnzbd/Prowlarr, USB-Sticks) mit dem normalen Update, ohne Neuinstallation.
# Aufgerufen von aktualisieren.sh, nachdem der neue Container läuft. Das Paket bringt sie unter /opt/amberwave-os mit
# (Dockerfile.aio: COPY os/dateien). Debian-Pakete und der Kernel kommen weiter über die automatischen Sicherheitsupdates.
#
#   os_dateien.sh <bild>        – aus dem Docker-Image
#   os_dateien.sh --ordner <d>  – aus einem Ordner (Test)
# AW_WURZEL=<ordner> schreibt in einen Testbaum statt nach /, AW_TROCKEN=1 ruft systemctl & Co. nicht auf.
set -u
W="${AW_WURZEL:-}"
LISTE="$W/var/lib/amberwave/os-dateien.liste"
NIE_EINSCHALTEN=" aw-installer.service aw-test-wlan.service "   # gibt es nur auf dem Stick bzw. im Test
log() { echo "[os-dateien] $*"; }
tun() { if [ "${AW_TROCKEN:-}" = 1 ]; then echo "[trocken] $*"; else "$@"; fi; }

T="$(mktemp -d /tmp/aw-osdateien.XXXXXX)" || exit 1
trap 'rm -rf "$T"' EXIT
if [ "${1:-}" = "--ordner" ]; then
  cp -a "$2/." "$T/" || exit 1
else
  c="aw-osdateien-$$"
  docker create --name "$c" "$1" true >/dev/null 2>&1 || { log "Paket nicht lesbar"; exit 1; }
  if ! docker cp "$c:/opt/amberwave-os/." "$T/" >/dev/null 2>&1; then
    docker rm -f "$c" >/dev/null 2>&1
    log "Paket bringt keine Systemdateien mit (älter) – nichts zu tun"; exit 0
  fi
  docker rm -f "$c" >/dev/null 2>&1
fi
# nur, was zu Amberwave OS gehört (nie /etc/passwd o. Ä., auch wenn ein Paket es mitbrächte)
erlaubt() {
  case "$1" in
    /usr/local/lib/amberwave/*|/usr/local/share/amberwave/*|/etc/systemd/system/aw-*|/etc/systemd/system/*.d/amberwave.conf|\
    /etc/systemd/network/*.network|/etc/docker/daemon.json|/etc/apt/apt.conf.d/52amberwave-unattended|/etc/ssh/sshd_config.d/amberwave.conf) return 0 ;;
  esac
  return 1
}

geaendert=(); neu_einheiten=()
neue_liste="$(mktemp)"
while IFS= read -r -d '' q; do
  p="${q#"$T"}"
  erlaubt "$p" || { log "übersprungen (nicht erlaubt): $p"; continue; }
  echo "$p" >> "$neue_liste"
  z="$W$p"
  cmp -s "$q" "$z" 2>/dev/null && [ "$(stat -c %a "$q")" = "$(stat -c %a "$z" 2>/dev/null)" ] && continue
  [ -e "$z" ] || case "$p" in /etc/systemd/system/aw-*.service|/etc/systemd/system/aw-*.path) neu_einheiten+=("${p##*/}") ;; esac
  mkdir -p "$(dirname "$z")"
  # neue Datei daneben, dann umbenennen: ein gerade laufendes Skript (auch dieses) behält seine alte Fassung
  install -m "$(stat -c %a "$q")" -o root -g root "$q" "$z.aw-neu" 2>/dev/null || install -m "$(stat -c %a "$q")" "$q" "$z.aw-neu" || continue
  mv -f "$z.aw-neu" "$z"
  geaendert+=("$p")
done < <(find "$T" -type f -print0)
# was das neue Paket nicht mehr mitbringt, entfernen – nur Dateien, die frühere Updates selbst angelegt haben
if [ -f "$LISTE" ]; then
  while IFS= read -r p; do
    [ -n "$p" ] && erlaubt "$p" && ! grep -qxF "$p" "$neue_liste" && [ -e "$W$p" ] && { rm -f "$W$p"; geaendert+=("$p (entfernt)"); }
  done < "$LISTE"
fi
mkdir -p "$(dirname "$LISTE")" && sort -u "$neue_liste" > "$LISTE"; rm -f "$neue_liste"

[ ${#geaendert[@]} -eq 0 ] && { log "alles aktuell"; exit 0; }
printf '[os-dateien] neu: %s\n' "${geaendert[@]}"
hat() { printf '%s\n' "${geaendert[@]}" | grep -q "$1"; }
hat '^/etc/systemd/system/' && tun systemctl daemon-reload
for e in "${neu_einheiten[@]}"; do
  case "$NIE_EINSCHALTEN" in *" $e "*) ;; *) tun systemctl enable "$e" >/dev/null 2>&1 && log "eingeschaltet: $e" ;; esac
done
hat '^/etc/systemd/network/' && tun networkctl reload
hat '^/etc/ssh/' && { tun systemctl try-reload-or-restart ssh 2>/dev/null || true; }
hat '^/etc/docker/daemon.json' && log "Docker-Einstellungen gelten ab dem nächsten Neustart des Geräts"
# Gerätedienst und Anzeige neu starten, wenn sich ihr Code geändert hat (der Gerätedienst ist in 1–2 s wieder da)
hat '^/usr/local/lib/amberwave/\(geraet\|aw_gemeinsam\|wlan\)\.py\|aw-geraet' && tun systemctl restart aw-geraet
hat '^/usr/local/lib/amberwave/anzeige\|aw-anzeige' && { tun systemctl try-restart aw-anzeige || true; }
exit 0
