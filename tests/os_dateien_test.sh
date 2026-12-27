#!/bin/bash
# Amberwave OS: übernimmt das Gerät beim Update die Systemdateien aus dem All-in-One-Image? (os_dateien.sh, ohne systemctl)
# Aufruf: tests/os_dateien_test.sh <aio-image>
set -euo pipefail
BILD="$1"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
S=os/dateien/usr/local/lib/amberwave/os_dateien.sh
fail() { echo "::error title=OS-Dateien::$*"; exit 1; }

# 1) leeres Gerät: alles kommt an, ausführbar
AW_WURZEL="$W" AW_TROCKEN=1 bash "$S" "$BILD" | tee /tmp/os1.txt
[ -x "$W/usr/local/lib/amberwave/geraet.py" ] || fail "geraet.py fehlt oder nicht ausführbar"
[ -f "$W/etc/systemd/network/05-docker.network" ] || fail "05-docker.network fehlt"
[ -f "$W/etc/systemd/system/aw-geraet.service" ] || fail "aw-geraet.service fehlt"
grep -q "eingeschaltet: aw-installer" /tmp/os1.txt && fail "Stick-Dienst aw-installer würde eingeschaltet"
# 2) zweiter Lauf: nichts mehr zu tun
AW_WURZEL="$W" AW_TROCKEN=1 bash "$S" "$BILD" | tee /tmp/os2.txt
grep -q "alles aktuell" /tmp/os2.txt || fail "zweiter Lauf ändert noch etwas"
# 3) geänderter Gerätedienst wird ersetzt und neu gestartet
echo "# alt" >> "$W/usr/local/lib/amberwave/geraet.py"
AW_WURZEL="$W" AW_TROCKEN=1 bash "$S" "$BILD" | tee /tmp/os3.txt
grep -q "restart aw-geraet" /tmp/os3.txt || fail "Gerätedienst wird nach Änderung nicht neu gestartet"
cmp -s "$W/usr/local/lib/amberwave/geraet.py" os/dateien/usr/local/lib/amberwave/geraet.py || fail "geraet.py nicht ersetzt"
echo "::notice title=OS-Dateien::$(grep -c 'neu:' /tmp/os1.txt) Systemdateien aus dem Image übernommen, zweiter Lauf ohne Änderung, geänderter Gerätedienst ersetzt und neu gestartet"
