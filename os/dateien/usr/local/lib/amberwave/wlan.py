#!/usr/bin/env python3
"""Amberwave OS – WLAN: ins Heimnetz einbuchen, Netze suchen und (nur bei der Einrichtung) ein eigener Hotspot.

Zugangsdaten kommen
  • vom USB-Stick (/run/live/medium/amberwave/wlan.txt – der USB-Ersteller trägt dort das WLAN des PCs ein),
  • aus der Einrichtung (Hotspot → Netz wählen) bzw. später aus Einstellungen › Amberwave OS,
  • im installierten System aus /daten/system/wlan.json (bleibt bei jeder Neuinstallation).
Der Hotspot „Amberwave-Setup“ ist offen und lenkt jede Adresse auf die Einrichtungsseite (wie bei Smart-Home-
Geräten springt sie am Handy von selbst auf). Er läuft nur im Live-System und nur, solange es kein Netz gibt.

  wlan.py --verbinden     installiertes System, beim Start: mit dem gespeicherten WLAN verbinden
"""
import binascii, hashlib, json, os, re, secrets, socket, subprocess, threading, time

HOTSPOT_SSID = 'Amberwave-Setup'
HOTSPOT_IP = '10.42.0.1'
LAND = os.environ.get('AW_WLAN_LAND', 'DE')
STICK_DATEI = '/run/live/medium/amberwave/wlan.txt'
DATEN_DATEI = '/daten/system/wlan.json'
LIVE_DATEI = '/run/amberwave/wlan.json'
NETZ_DATEI = '/etc/systemd/network/25-wlan.network'
HOTSPOT_NETZ = '/run/systemd/network/05-aw-hotspot.network'
STATUS_DATEI = '/run/amberwave/wlan-status'   # eine Zeile für den Bildschirm des Geräts (leer/fehlt: nichts zu sagen)


def _aus(cmd, timeout=20):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout).stdout
    except Exception:
        return ''


def _tun(cmd, timeout=30):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout).returncode == 0
    except Exception:
        return False


def live():
    try:
        return 'boot=live' in open('/proc/cmdline').read().split()
    except OSError:
        return False


def schnittstelle():
    """Erste WLAN-Schnittstelle (oder '') – im Test lassen sich weitere simulierte Karten mit aw.wlan=<name> festlegen"""
    try:
        wahl = re.search(r'\baw\.wlan=(\S+)', open('/proc/cmdline').read())
        if wahl and os.path.isdir(f'/sys/class/net/{wahl.group(1)}'):
            return wahl.group(1)
    except OSError:
        pass
    for n in sorted(os.listdir('/sys/class/net')) if os.path.isdir('/sys/class/net') else []:
        if os.path.isdir(f'/sys/class/net/{n}/wireless') or os.path.exists(f'/sys/class/net/{n}/phy80211'):
            return n
    return ''


def status(text):
    """Zeile für den Bildschirm (anzeige.sh): was das WLAN gerade tut oder woran es scheitert"""
    try:
        if text:
            os.makedirs(os.path.dirname(STATUS_DATEI), exist_ok=True)
            with open(STATUS_DATEI + '.neu', 'w') as f:
                f.write(text)
            os.replace(STATUS_DATEI + '.neu', STATUS_DATEI)
        elif os.path.exists(STATUS_DATEI):
            os.unlink(STATUS_DATEI)
    except OSError:
        pass


def schnittstelle_abwarten(sekunden=40):
    """WLAN-Karte abwarten: an echter Hardware lädt der Treiber seine Firmware erst nach dem Start, und udev benennt die
    Schnittstelle danach noch um (wlan0 → wlp0s20f3). Fertig, wenn ein Name zwei Sekunden lang stehen bleibt."""
    _tun(['udevadm', 'settle', '-t', '15'], 20)
    ende = time.time() + sekunden
    letzte, seit = '', time.time()
    while True:
        dev = schnittstelle()
        if dev != letzte:
            letzte, seit = dev, time.time()
        elif dev and time.time() - seit >= 2:
            return dev
        if time.time() > ende:
            return dev
        time.sleep(0.5)


def hotspot_moeglich(dev):
    """Kann die Karte einen Zugangspunkt aufmachen? („AP“ unter den unterstützten Betriebsarten)"""
    try:
        phy = open(f'/sys/class/net/{dev}/phy80211/name').read().strip()
    except OSError:
        return False
    zeilen = _aus(['iw', 'phy', phy, 'info']).splitlines()
    for i, z in enumerate(zeilen):
        if 'Supported interface modes:' in z:
            for w in zeilen[i + 1:]:
                m = re.match(r'^\s*\*\s*(\S+)\s*$', w)
                if not m:
                    break
                if m.group(1) == 'AP':
                    return True
    return False


def _ssid_lesen(roh):
    """SSID aus der Ausgabe von iw (\\xNN-Schreibweise für Sonderzeichen)"""
    try:
        return re.sub(rb'\\x([0-9a-fA-F]{2})', lambda m: bytes([int(m.group(1), 16)]), roh.encode('latin-1', 'replace')).decode('utf-8', 'replace')
    except Exception:
        return roh


def scannen(dev):
    """Netze in der Umgebung, stärkstes zuerst: [{ssid, signal (dBm), sicher}]"""
    _tun(['ip', 'link', 'set', dev, 'up'])
    netze = {}
    for _ in range(3):
        roh = _aus(['iw', 'dev', dev, 'scan'], 30)
        for block in re.split(r'^BSS ', roh, flags=re.M)[1:]:
            m = re.search(r'^\s*SSID: (.*)$', block, re.M)
            if not m or not m.group(1).strip():
                continue
            ssid = _ssid_lesen(m.group(1).strip())
            s = re.search(r'signal: (-?[\d.]+) dBm', block)
            signal = float(s.group(1)) if s else -100.0
            sicher = bool(re.search(r'^\s*(RSN|WPA):', block, re.M))
            if ssid not in netze or netze[ssid]['signal'] < signal:
                netze[ssid] = {'ssid': ssid, 'signal': round(signal), 'sicher': sicher}
        if netze:
            break
        time.sleep(1.5)
    return sorted(netze.values(), key=lambda n: -n['signal'])


def _psk(ssid, passwort):
    if re.fullmatch(r'[0-9a-fA-F]{64}', passwort):   # schon der fertige Schlüssel (so speichert ihn Windows manchmal)
        return passwort.lower()
    return hashlib.pbkdf2_hmac('sha1', passwort.encode(), ssid.encode(), 4096, 32).hex()


def verbinden(dev, ssid, passwort, kompatibel=False):
    """WLAN-Zugang einrichten (wpa_supplicant + DHCP über systemd-networkd) und Verbindung starten.
    kompatibel: nur klassisches WPA2 (ohne WPA3 und ohne geschützte Verwaltungsrahmen) – manche Treiber und Router kommen mit
    der vollen Liste nicht zurecht."""
    zeilen = [f'ctrl_interface=/run/wpa_supplicant', 'update_config=0', f'country={LAND}', '', 'network={',
              f'  ssid={binascii.hexlify(ssid.encode()).decode()}', '  scan_ssid=1']
    if passwort and kompatibel:
        zeilen += ['  key_mgmt=WPA-PSK', f'  psk={_psk(ssid, passwort)}']
    elif passwort:
        zeilen += ['  key_mgmt=WPA-PSK WPA-PSK-SHA256 SAE', f'  psk={_psk(ssid, passwort)}', '  ieee80211w=1']
        if '"' not in passwort and '\n' not in passwort and len(passwort) < 64:
            zeilen.append(f'  sae_password="{passwort}"')   # WPA3 braucht das Passwort selbst
    else:
        zeilen.append('  key_mgmt=NONE')
    zeilen.append('}')
    os.makedirs('/etc/wpa_supplicant', exist_ok=True)
    pfad = f'/etc/wpa_supplicant/wpa_supplicant-{dev}.conf'
    alt = os.umask(0o077)
    try:
        with open(pfad, 'w') as f:
            f.write('\n'.join(zeilen) + '\n')
    finally:
        os.umask(alt)
    if not os.path.exists(NETZ_DATEI):
        with open(NETZ_DATEI, 'w') as f:
            f.write('# Amberwave OS: WLAN holt sich seine Adresse per DHCP (Kabel hat Vorrang)\n[Match]\nType=wlan\n\n[Network]\n'
                    'DHCP=yes\nMulticastDNS=no\nLinkLocalAddressing=ipv6\nIgnoreCarrierLoss=3s\n\n[DHCPv4]\nUseHostname=no\nRouteMetric=600\n\n[IPv6AcceptRA]\nRouteMetric=600\n')
    _tun(['networkctl', 'reload'])
    _tun(['systemctl', 'restart', f'wpa_supplicant@{dev}'])
    _tun(['networkctl', 'reconfigure', dev])


def wpa_zustand(dev):
    """Zustand von wpa_supplicant: SCANNING, ASSOCIATING, 4WAY_HANDSHAKE, COMPLETED … ('' = unbekannt)"""
    m = re.search(r'^wpa_state=(\S+)', _aus(['wpa_cli', '-p', '/run/wpa_supplicant', '-i', dev, 'status'], 5), re.M)
    return m.group(1) if m else ''


def _versuch(dev, ssid, passwort, sekunden, kompatibel):
    """Ein Verbindungsversuch: (True, '') oder (False, Grund) – passwort / nicht_gefunden / keine_adresse"""
    verbinden(dev, ssid, passwort, kompatibel)
    ende = time.time() + sekunden
    gesehen = set()
    while time.time() < ende:
        if adresse(dev):
            return True, ''
        z = wpa_zustand(dev)
        if z:
            gesehen.add(z)
        time.sleep(1)
    if 'COMPLETED' in gesehen:
        return False, 'keine_adresse'
    if gesehen & {'ASSOCIATING', 'ASSOCIATED', '4WAY_HANDSHAKE', 'GROUP_HANDSHAKE', 'AUTHENTICATING'}:
        return False, 'passwort'
    return False, 'nicht_gefunden'


def verbinden_und_warten(dev, ssid, passwort, sekunden=45, kompatibel=False):
    """Verbinden und auf eine Adresse warten; klappt es nicht, noch einmal in der anderen Art (nur klassisches WPA2 bzw. voll).
    kompatibel: zuerst nur WPA2 (hat beim letzten Mal so geklappt). Ergebnis: (True, '', kompatibel) oder (False, Grund, False).
    Schreibt den Stand auch für den Bildschirm."""
    status(f'WLAN „{ssid}“: verbinde …')
    ok, grund = _versuch(dev, ssid, passwort, sekunden, kompatibel)
    if not ok and passwort:
        kompatibel = not kompatibel
        status(f'WLAN „{ssid}“: zweiter Versuch …')
        ok, grund2 = _versuch(dev, ssid, passwort, 30, kompatibel)
        grund = grund2 if grund2 != 'nicht_gefunden' else grund
    if ok:
        status('')
        return True, '', kompatibel
    status({'passwort': f'WLAN „{ssid}“: Passwort abgelehnt',
            'keine_adresse': f'WLAN „{ssid}“: verbunden, aber keine Adresse vom Router',
            'nicht_gefunden': f'WLAN „{ssid}“: nicht gefunden (Name richtig? in Reichweite?)'}.get(grund, f'WLAN „{ssid}“: keine Verbindung'))
    return False, grund, False


def trennen(dev):
    _tun(['systemctl', 'stop', f'wpa_supplicant@{dev}'])
    try:
        os.unlink(f'/etc/wpa_supplicant/wpa_supplicant-{dev}.conf')
    except OSError:
        pass


def adresse(dev):
    for z in _aus(['ip', '-4', '-o', 'addr', 'show', 'dev', dev, 'scope', 'global']).splitlines():
        a = z.split()[3].split('/')[0]
        if a != HOTSPOT_IP:
            return a
    return ''


def warten_auf_adresse(dev, sekunden):
    ende = time.time() + sekunden
    while time.time() < ende:
        if adresse(dev):
            return True
        time.sleep(1)
    return False


def irgendein_netz(ohne=()):
    """Hat das Gerät schon eine Adresse (Kabel oder WLAN)? ohne: Schnittstellen, die nicht zählen"""
    for z in _aus(['ip', '-4', '-o', 'addr', 'show', 'scope', 'global']).splitlines():
        teile = z.split()
        if len(teile) > 3 and teile[1] not in ohne and not re.match(r'^(docker|br-|veth)', teile[1]) and teile[3].split('/')[0] != HOTSPOT_IP:
            return True
    return False


def verbindung(dev):
    """Aktuelle WLAN-Verbindung: {ssid, signal} oder None"""
    roh = _aus(['iw', 'dev', dev, 'link'])
    m = re.search(r'^\s*SSID: (.*)$', roh, re.M)
    if not m:
        return None
    s = re.search(r'signal: (-?\d+) dBm', roh)
    return {'ssid': _ssid_lesen(m.group(1).strip()), 'signal': int(s.group(1)) if s else None}


# ---------- Zugangsdaten ----------
def _stick_datei_lesen():
    """wlan.txt vom Stick: das Live-System läuft mit „toram“ aus dem Arbeitsspeicher, der Stick ist also nicht
    eingehängt – kurz nur lesend einhängen, lesen, wieder aushängen"""
    try:
        return open(STICK_DATEI, errors='replace').read()
    except OSError:
        pass
    for geraet in ('/dev/disk/by-partlabel/aw-stick', '/dev/disk/by-label/AMBERWAVE'):
        if not os.path.exists(geraet):
            continue
        ort = '/run/amberwave/stick'
        os.makedirs(ort, exist_ok=True)
        if not _tun(['mount', '-o', 'ro', geraet, ort]):
            continue
        try:
            return open(os.path.join(ort, 'amberwave', 'wlan.txt'), errors='replace').read()
        except OSError:
            return ''
        finally:
            _tun(['umount', ort])
    return ''


def stick_zugang():
    """Vom USB-Ersteller eingetragen: ssid_hex=…, psk_hex=… (Hex, damit jedes Zeichen sicher ankommt)"""
    roh = _stick_datei_lesen()
    w = dict(re.findall(r'^(\w+)=([0-9a-fA-F]*)\s*$', roh, re.M))
    try:
        ssid = bytes.fromhex(w.get('ssid_hex', '')).decode('utf-8')
        pw = bytes.fromhex(w.get('psk_hex', '')).decode('utf-8')
    except ValueError:
        return None
    return {'ssid': ssid, 'passwort': pw} if ssid else None


# ---------- Einrichtungscode ----------
# Acht Zeichen, die nur kennt, wer den Stick erstellt hat (der USB-Ersteller zeigt den Code und schreibt ihn auf den Stick)
# oder vor dem Gerät steht (Bildschirm). Er ist das Passwort des Einrichtungs-WLANs, die Einrichtungsseite verlangt ihn aus
# dem Heimnetz, und später das erste Admin-Konto. Ohne Ersteller (Image anders geschrieben) wird er hier ausgewürfelt.
CODE_DATEI = '/run/amberwave/einrichtungscode'
CODE_ZEICHEN = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'


def code_gueltig(c):
    return len(c) == 8 and all(z in CODE_ZEICHEN for z in c)


def einrichtungscode():
    try:
        with open(CODE_DATEI) as f:
            c = f.read().strip()
    except OSError:
        c = ''
    if code_gueltig(c):
        return c
    c = ''
    m = re.search(r'^code_hex=([0-9a-fA-F]{16})\s*$', _stick_datei_lesen(), re.M)
    if m:
        try:
            c = bytes.fromhex(m.group(1)).decode('ascii').upper()
        except ValueError:
            c = ''
    if not code_gueltig(c):
        c = ''.join(secrets.choice(CODE_ZEICHEN) for _ in range(8))
    os.makedirs(os.path.dirname(CODE_DATEI), exist_ok=True)
    alt = os.umask(0o077)
    try:
        with open(CODE_DATEI, 'w') as f:
            f.write(c)
    finally:
        os.umask(alt)
    return c


def zugang_lesen(pfad):
    try:
        z = json.load(open(pfad))
        return z if z.get('ssid') else None
    except (OSError, ValueError):
        return None


def zugang_speichern(pfad, ssid, passwort, kompatibel=False):
    os.makedirs(os.path.dirname(pfad), exist_ok=True)
    alt = os.umask(0o077)
    try:
        with open(pfad + '.neu', 'w') as f:
            json.dump({'ssid': ssid, 'passwort': passwort, **({'kompatibel': True} if kompatibel else {})}, f)
        os.replace(pfad + '.neu', pfad)
    finally:
        os.umask(alt)


# ---------- Hotspot (nur Einrichtung) ----------
class Hotspot:
    """WLAN „Amberwave-Setup“ (WPA2, Passwort = Einrichtungscode) mit DHCP (systemd-networkd) und einem DNS, das jede Frage mit der eigenen
    Adresse beantwortet – so landet das Handy auf der Einrichtungsseite (Captive Portal)."""

    def __init__(self, dev):
        self.dev = dev
        self.hostapd = None
        self.dns = None
        self.an = False

    def starten(self):
        trennen(self.dev)
        os.makedirs(os.path.dirname(HOTSPOT_NETZ), exist_ok=True)
        with open(HOTSPOT_NETZ, 'w') as f:
            f.write(f'[Match]\nName={self.dev}\n\n[Network]\nAddress={HOTSPOT_IP}/24\nDHCPServer=yes\nLinkLocalAddressing=no\nIPv6AcceptRA=no\n\n'
                    f'[DHCPServer]\nPoolOffset=20\nPoolSize=100\nEmitDNS=yes\nDNS={HOTSPOT_IP}\nEmitRouter=yes\nDefaultLeaseTimeSec=600\n')
        conf = '/run/amberwave/hostapd.conf'
        os.makedirs('/run/amberwave', exist_ok=True)
        with open(conf, 'w') as f:
            f.write(f'interface={self.dev}\ndriver=nl80211\nssid={HOTSPOT_SSID}\ncountry_code={LAND}\nieee80211d=1\n'
                    'hw_mode=g\nchannel=6\nieee80211n=1\nwmm_enabled=1\nauth_algs=1\nignore_broadcast_ssid=0\n'
                    # nicht mehr offen: WPA2 mit dem Einrichtungscode als Passwort
                    f'wpa=2\nwpa_key_mgmt=WPA-PSK\nrsn_pairwise=CCMP\nwpa_passphrase={einrichtungscode()}\n')
        os.chmod(conf, 0o600)
        _tun(['ip', 'link', 'set', self.dev, 'down'])
        self.hostapd = subprocess.Popen(['hostapd', conf], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(2)
        if self.hostapd.poll() is not None:
            self.aufraeumen()
            return False
        _tun(['networkctl', 'reload'])
        _tun(['networkctl', 'reconfigure', self.dev])
        self.an = True
        with open('/run/amberwave/hotspot', 'w') as f:   # für die Anzeige am Bildschirm
            f.write(HOTSPOT_SSID)
        self.dns = threading.Thread(target=self._dns, daemon=True)
        self.dns.start()
        return True

    def _dns(self):
        s = None
        while self.an and s is None:   # die Adresse ist erst da, wenn networkd die Schnittstelle eingerichtet hat
            try:
                s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                s.bind((HOTSPOT_IP, 53))
            except OSError:
                s = None
                time.sleep(1)
        if s is None:
            return
        s.settimeout(1)
        ip = socket.inet_aton(HOTSPOT_IP)
        while self.an:
            try:
                frage, von = s.recvfrom(512)
            except socket.timeout:
                continue
            except OSError:
                break
            antwort = dns_antwort(frage, ip)
            if antwort:
                try:
                    s.sendto(antwort, von)
                except OSError:
                    pass
        s.close()

    def stoppen(self):
        self.an = False
        self.aufraeumen()

    def aufraeumen(self):
        try:
            os.unlink('/run/amberwave/hotspot')
        except OSError:
            pass
        if self.hostapd and self.hostapd.poll() is None:
            self.hostapd.terminate()
            try:
                self.hostapd.wait(5)
            except subprocess.TimeoutExpired:
                self.hostapd.kill()
        self.hostapd = None
        try:
            os.unlink(HOTSPOT_NETZ)
        except OSError:
            pass
        _tun(['ip', 'addr', 'flush', 'dev', self.dev])
        _tun(['networkctl', 'reload'])


def dns_antwort(frage, ip):
    """Antwort auf eine DNS-Frage: A → unsere Adresse, alles andere → leer (aber ohne Fehler)"""
    if len(frage) < 12:
        return None
    pos = 12
    while pos < len(frage) and frage[pos] != 0:
        pos += frage[pos] + 1
    pos += 1
    if pos + 4 > len(frage):
        return None
    qtyp = int.from_bytes(frage[pos:pos + 2], 'big')
    fragen_teil = frage[12:pos + 4]
    a = qtyp == 1
    kopf = frage[:2] + b'\x81\x80' + b'\x00\x01' + (b'\x00\x01' if a else b'\x00\x00') + b'\x00\x00\x00\x00'
    rumpf = fragen_teil + ((b'\xc0\x0c' + b'\x00\x01\x00\x01' + (30).to_bytes(4, 'big') + b'\x00\x04' + ip) if a else b'')
    return kopf + rumpf


# ---------- installiertes System ----------
def beim_start():
    """Installiertes System: mit dem gespeicherten WLAN verbinden (wenn es eine Karte und Zugangsdaten gibt)"""
    z = zugang_lesen(DATEN_DATEI)
    if not z:
        return
    dev = schnittstelle_abwarten(40)
    if not dev:
        status('Keine WLAN-Karte erkannt')
        return
    ok, _grund, kompatibel = verbinden_und_warten(dev, z['ssid'], z.get('passwort', ''), kompatibel=bool(z.get('kompatibel')))
    if ok and kompatibel != bool(z.get('kompatibel')):
        zugang_speichern(DATEN_DATEI, z['ssid'], z.get('passwort', ''), kompatibel)


if __name__ == '__main__':
    import sys
    if '--verbinden' in sys.argv:
        beim_start()
