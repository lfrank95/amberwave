#!/bin/bash
# Amberwave OS auf eine interne Platte installieren (vom Installer im Browser gestartet).
# Aufteilung: aw-efi (512 MB, Start) · aw-system (8 GB, Debian + Amberwave-Dienste, jederzeit neu aufspielbar) ·
# aw-daten (Rest: Einstellungen, Datenbank, Cover, Docker-Images, auf Wunsch Musik).
# Eingaben als Umgebung: AW_PLATTE (z. B. nvme0n1), AW_BEHALTEN (1 = vorhandene Datenpartition behalten), dazu die
# Einstellungen AW_NAME, AW_KANAL, AW_ZEITZONE, AW_MUSIK_ART, AW_MUSIK_UUID, AW_NAS_PFAD, AW_NAS_BENUTZER, AW_NAS_PASSWORT.
set -euo pipefail
ST=/run/amberwave/installation.json; mkdir -p /run/amberwave
# Stand für die Seite: Schritt (Kennung, die Seite übersetzt), Prozent, fertig, Fehler, dazu MB bei Kopier-Schritten
stand() { printf '{"schritt":"%s","prozent":%s,"fertig":%s,"fehler":%s,"mb":%s,"mb_gesamt":%s}\n' "$1" "$2" "${3:-false}" "${4:-null}" "${MB:-0}" "${MB_GESAMT:-0}" > "$ST.neu"; mv "$ST.neu" "$ST"; echo "[installieren] $2 % $1 ${MB:+$MB/$MB_GESAMT MB}"; }
fehler() { stand "fehler" 0 false "\"$(echo "$1" | sed 's/"/\\"/g')\""; echo "fehler:$1" > /run/amberwave/stand; exit 1; }
trap 'fehler "Unerwarteter Fehler in Zeile $LINENO ($BASH_COMMAND)."' ERR

D="/dev/$AW_PLATTE"
[ -b "$D" ] || fehler "Die Platte $AW_PLATTE gibt es nicht."
teil() { case "$AW_PLATTE" in nvme*|mmcblk*|loop*) echo "${D}p$1" ;; *) echo "${D}$1" ;; esac; }
QUELLE=/run/live/rootfs/filesystem.squashfs
[ -d "$QUELLE/usr" ] || QUELLE=/
echo "Installation auf $D läuft …" > /run/amberwave/stand

stand vorbereiten 3
umount -R /mnt/aw 2>/dev/null || true
mkdir -p /mnt/aw
if [ "${AW_BEHALTEN:-0}" = 1 ] && [ "$(lsblk -no PARTLABEL "$(teil 3)" 2>/dev/null)" = aw-daten ]; then
  # Neu aufspielen: Start und System neu, Daten bleiben
  wipefs -qa "$(teil 1)" "$(teil 2)"
else
  wipefs -qa "$D" || true
  sgdisk -Z "$D" >/dev/null 2>&1 || true
  sgdisk -n 1:1M:+512M -t 1:ef00 -c 1:aw-efi -n 2:0:+8G -t 2:8300 -c 2:aw-system -n 3:0:0 -t 3:8300 -c 3:aw-daten "$D" >/dev/null
  partprobe "$D" 2>/dev/null || true; udevadm settle
  mkfs.ext4 -q -F -L aw-daten "$(teil 3)"
fi
udevadm settle
stand dateisysteme 8
mkfs.vfat -F 32 -n AW-EFI "$(teil 1)" >/dev/null
mkfs.ext4 -q -F -L aw-system "$(teil 2)"

stand system 10
mount "$(teil 2)" /mnt/aw
GESAMT=$(du -sxm "$QUELLE" 2>/dev/null | cut -f1 || true)
( rsync -aHAXx --exclude=/mnt/* --exclude=/media/* --exclude=/proc/* --exclude=/sys/* --exclude=/dev/* --exclude=/run/* --exclude=/tmp/* "$QUELLE/" /mnt/aw/ ) &
KOPIE=$!
while kill -0 $KOPIE 2>/dev/null; do
  sleep 2; JETZT=$(du -sxm /mnt/aw 2>/dev/null | cut -f1 || true); JETZT=${JETZT:-0}
  MB=$JETZT MB_GESAMT=${GESAMT:-0}
  [ "${GESAMT:-0}" -gt 0 ] && stand system $(( 10 + 70 * JETZT / GESAMT > 80 ? 80 : 10 + 70 * JETZT / GESAMT ))
done
wait $KOPIE
MB=; MB_GESAMT=

stand startmenue 84
mkdir -p /mnt/aw/boot/efi /mnt/aw/daten
mount "$(teil 1)" /mnt/aw/boot/efi
SYS_UUID=$(blkid -s PARTUUID -o value "$(teil 2)"); FS_UUID=$(blkid -s UUID -o value "$(teil 2)")
cat > /mnt/aw/etc/fstab <<F
# Amberwave OS
PARTUUID=$SYS_UUID  /          ext4  defaults,noatime,errors=remount-ro  0 1
PARTLABEL=aw-efi    /boot/efi  vfat  umask=0077                          0 2
PARTLABEL=aw-daten  /daten     ext4  defaults,noatime                    0 2
F
# Gerätename gleich ins System: so meldet es sich schon beim ersten Start mit diesem Namen beim Router
echo "${AW_NAME:-amberwave}" > /mnt/aw/etc/hostname
sed -i "s/^127\.0\.1\.1 .*/127.0.1.1 ${AW_NAME:-amberwave}/" /mnt/aw/etc/hosts
for x in dev proc sys run; do mount --rbind /$x /mnt/aw/$x; mount --make-rslave /mnt/aw/$x; done
# Startdateien wie auf dem Stick: shim → signierter GRUB → signierter Kernel (Secure Boot darf an bleiben)
E=/mnt/aw/boot/efi/EFI
mkdir -p "$E/BOOT" "$E/debian"
cp /mnt/aw/usr/lib/shim/shimx64.efi.signed "$E/BOOT/BOOTX64.EFI" || fehler "Startdateien fehlen im System."
cp /mnt/aw/usr/lib/grub/x86_64-efi-signed/grubx64.efi.signed "$E/BOOT/grubx64.efi"
cp /mnt/aw/usr/lib/shim/mmx64.efi.signed "$E/BOOT/mmx64.efi" 2>/dev/null || true
printf 'search --no-floppy --fs-uuid --set=root %s\nset prefix=($root)/boot/grub\nconfigfile ($root)/boot/grub/grub.cfg\n' "$FS_UUID" | tee "$E/BOOT/grub.cfg" > "$E/debian/grub.cfg"
mkdir -p /mnt/aw/boot/grub
cat > /mnt/aw/boot/grub/grub.cfg <<G
set timeout=2
set default=0
search --no-floppy --fs-uuid --set=root $FS_UUID
menuentry "Amberwave" {
  linux /vmlinuz root=PARTUUID=$SYS_UUID ro quiet console=tty1 console=ttyS0,115200n8
  initrd /initrd.img
}
menuentry "Amberwave (vorheriger Kernel)" {
  linux /vmlinuz.old root=PARTUUID=$SYS_UUID ro quiet console=tty1 console=ttyS0,115200n8
  initrd /initrd.img.old
}
G
# Starteintrag in der Firmware: alte Amberwave-Einträge weg, neuer an den Anfang der Startreihenfolge und als „nächster
# Start“ vorgemerkt – so startet das Gerät nach der Installation von der Platte, auch wenn der Stick noch steckt
if [ -d /sys/firmware/efi/efivars ]; then
  for alt in $(efibootmgr 2>/dev/null | sed -n 's/^Boot\([0-9A-Fa-f]\{4\}\)[* ] Amberwave.*/\1/p'); do efibootmgr -q -b "$alt" -B >/dev/null 2>&1 || true; done
  if efibootmgr -q -c -d "$D" -p 1 -L Amberwave -l '\EFI\BOOT\BOOTX64.EFI' >/dev/null 2>&1; then
    NR=$(efibootmgr 2>/dev/null | sed -n 's/^Boot\([0-9A-Fa-f]\{4\}\)[* ] Amberwave.*/\1/p' | head -1)
    if [ -n "$NR" ]; then
      REST=$(efibootmgr 2>/dev/null | sed -n 's/^BootOrder: //p' | tr ',' '\n' | grep -vi "^$NR$" | paste -sd, - || true)
      efibootmgr -q -o "$NR${REST:+,$REST}" >/dev/null 2>&1 || true
      efibootmgr -q -n "$NR" >/dev/null 2>&1 || true
      echo "Starteintrag Boot$NR angelegt, als nächster Start vorgemerkt"
    fi
  fi
fi
for x in run sys proc dev; do umount -R -l /mnt/aw/$x 2>/dev/null || true; done

stand einstellungen 92
mkdir -p /mnt/aw/daten
mount "$(teil 3)" /mnt/aw/daten
mkdir -p /mnt/aw/daten/system /mnt/aw/daten/appdata /mnt/aw/daten/musik
# Amberwave-Paket vom Stick (falls dabei): dann muss beim ersten Start nichts aus dem Internet geladen werden.
# Das Live-System läuft aus dem Arbeitsspeicher, der Stick ist also nicht eingehängt – kurz lesend einhängen.
STICK=""; for g in /dev/disk/by-partlabel/aw-stick /dev/disk/by-label/AMBERWAVE; do [ -e "$g" ] && STICK="$g" && break; done
if [ -n "$STICK" ] && [ "${AW_PAKET_LADEN:-1}" = 1 ]; then
  mkdir -p /run/amberwave/stick
  if mount -o ro "$STICK" /run/amberwave/stick 2>/dev/null; then
    if [ -f /run/amberwave/stick/amberwave/amberwave-aio.tar.zst ]; then
      Q=/run/amberwave/stick/amberwave/amberwave-aio.tar.zst; Z=/mnt/aw/daten/system/amberwave-aio.tar.zst
      MB_GESAMT=$(( $(stat -c %s "$Q") / 1048576 )) MB=0
      stand paket 93
      cp "$Q" "$Z.teil" & KOPIE=$!
      while kill -0 $KOPIE 2>/dev/null; do
        sleep 1; MB=$(( $(stat -c %s "$Z.teil" 2>/dev/null || echo 0) / 1048576 ))
        stand paket $(( 93 + 6 * MB / (MB_GESAMT > 0 ? MB_GESAMT : 1) ))
      done
      if wait $KOPIE; then mv "$Z.teil" "$Z"; else rm -f "$Z.teil"; fi
      MB=; MB_GESAMT=
    fi
    umount /run/amberwave/stick || umount -l /run/amberwave/stick
  fi
fi
{
  echo "# Amberwave OS – Einstellungen dieses Geräts (werden in der Weboberfläche geändert)"
  for k in AW_NAME AW_KANAL AW_ZEITZONE AW_MUSIK_ART AW_MUSIK_UUID AW_MUSIK_OPTIONEN AW_NAS_PFAD; do
    v="${!k:-}"; [ -n "$v" ] && printf '%s=%q\n' "$k" "$v"
  done
} > /mnt/aw/daten/system/einstellungen
if [ "${AW_MUSIK_ART:-}" = nas ]; then
  { set +x; } 2>/dev/null   # das Passwort nie ins Protokoll
  ( umask 077; printf 'username=%s\npassword=%s\n' "${AW_NAS_BENUTZER:-}" "${AW_NAS_PASSWORT:-}" > /mnt/aw/daten/system/nas.zugang )
fi
{ set +x; } 2>/dev/null   # der Einrichtungscode nie ins Protokoll
[ -n "${AW_CODE:-}" ] && ( umask 077; printf '%s' "$AW_CODE" > /mnt/aw/daten/system/einrichtungscode )
set -x
if [ -n "${AW_WLAN_SSID:-}" ]; then
  { set +x; } 2>/dev/null   # das WLAN-Passwort nie ins Protokoll
  ( umask 077; python3 -c 'import json, os, sys; json.dump({"ssid": os.environ["AW_WLAN_SSID"], "passwort": os.environ.get("AW_WLAN_PASSWORT", ""), **({"kompatibel": True} if os.environ.get("AW_WLAN_KOMPATIBEL") else {})}, open(sys.argv[1], "w"))' /mnt/aw/daten/system/wlan.json )
  set -x
fi
# Das WLAN-Passwort und der Einrichtungscode, die der USB-Ersteller auf den Stick geschrieben hat, stehen jetzt auf der Platte – auf dem Stick wird es
# überschrieben (an Ort und Stelle, gleiche Größe): der Stick wandert danach in eine Schublade oder zu Freunden.
(
  for g in /dev/disk/by-partlabel/aw-stick /dev/disk/by-label/AMBERWAVE; do
    [ -e "$g" ] || continue
    o=/run/amberwave/stick-rw; mkdir -p "$o"
    mount -o rw "$g" "$o" 2>/dev/null || continue
    f="$o/amberwave/wlan.txt"
    if [ -f "$f" ] && grep -Eq '^(psk_hex|code_hex)=' "$f" 2>/dev/null; then
      n="$(stat -c %s "$f")"
      head -c "$n" /dev/zero | tr '\0' '\n' | dd of="$f" conv=notrunc status=none && sync
    fi
    umount "$o" 2>/dev/null || umount -l "$o" 2>/dev/null
    break
  done
) || true
sync
umount -R /mnt/aw 2>/dev/null || { sleep 2; umount -R -l /mnt/aw; }
trap - ERR
stand fertig 100 true
echo "Fertig – Stick abziehen, das Gerät startet dann von selbst neu." > /run/amberwave/stand
