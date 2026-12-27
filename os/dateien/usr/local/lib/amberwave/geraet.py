#!/usr/bin/env python3
"""Amberwave OS – Gerätedienst (installiertes System, nur 127.0.0.1:7699).

Die Amberwave-App (Container, Netz des Geräts) fragt hier nach Zustand und Einstellungen des Geräts und ändert sie:
Name im Netz, Netzwerk, Musikquelle, Kanal, Sicherheitsupdates, SSH, Neustart/Ausschalten, Protokoll.
Jede Anfrage braucht den Schlüssel aus /daten/appdata/geraet.schluessel (die App liest ihn aus /appdata).
Alles, was bleiben soll, steht unter /daten/system – das System selbst kann jederzeit frisch aufgespielt werden.

  geraet.py               Dienst starten
  geraet.py --netz        Netzwerk-Datei aus den Einstellungen schreiben (beim Start, vor systemd-networkd)

Zum Ausprobieren ohne Gerät: AW_WURZEL=/tmp/x (alle Pfade darunter) und AW_TROCKEN=1 (Befehle nur protokollieren).
"""
import hmac, ipaddress, json, os, re, secrets, shlex, shutil, subprocess, sys, threading, time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from aw_gemeinsam import platten, kanal_standard, ips, nas_pruefen  # noqa: E402
import wlan  # noqa: E402

W = os.environ.get('AW_WURZEL', '')
TROCKEN = os.environ.get('AW_TROCKEN') == '1'
PORT = int(os.environ.get('AW_GERAET_PORT', '7699'))
P = lambda p: W + p  # noqa: E731
EINST = P('/daten/system/einstellungen')
NAS_ZUGANG = P('/daten/system/nas.zugang')
SSH_ORDNER = P('/daten/system/ssh')
SCHLUESSEL = P('/daten/appdata/geraet.schluessel')
KANAL_DATEI = P('/daten/appdata/geraet-kanal')
NETZ_DATEI = P('/etc/systemd/network/10-amberwave.network')
LIB = os.path.dirname(os.path.abspath(__file__))
sperre = threading.Lock()
netz_probe = {'timer': None, 'bis': 0, 'adresse': ''}
NAME_RE = r'^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$'


# ---------- Hilfen ----------
def tun(cmd, **kw):
    """Befehl, der etwas verändert (im Trockenlauf nur protokolliert)"""
    if TROCKEN:
        with open(P('/tmp-befehle.log'), 'a') as f:
            f.write(' '.join(cmd if isinstance(cmd, list) else [cmd]) + '\n')
        return subprocess.CompletedProcess(cmd, 0, '', '')
    return subprocess.run(cmd, capture_output=True, text=True, timeout=kw.get('timeout', 60))


def lesen(cmd, timeout=10, env=None):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env).stdout
    except Exception:
        return ''


def gelingt(cmd):
    try:
        return subprocess.run(cmd, capture_output=True, timeout=10).returncode == 0
    except Exception:
        return False


def datei(pfad, standard=''):
    try:
        with open(pfad, errors='replace') as f:
            return f.read()
    except OSError:
        return standard


def einstellungen():
    """Einstellungen des Geräts (Bash-Datei, von start.sh eingelesen) – mit Bash gelesen, damit jede Schreibweise stimmt"""
    if not os.path.exists(EINST):
        return {}
    roh = lesen(['bash', '-c', '. "$1"; for k in ${!AW_*}; do printf "%s\\0%s\\0" "$k" "${!k}"; done', '_', EINST],
                env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin'})   # ohne die eigene Umgebung (AW_… beim Ausprobieren)
    teile = roh.split('\0')
    return {teile[i]: teile[i + 1] for i in range(0, len(teile) - 1, 2)}


def einstellungen_schreiben(neu):
    e = einstellungen()
    e.update(neu)
    zeilen = ['# Amberwave OS – Einstellungen dieses Geräts (werden in der Weboberfläche geändert)']
    zeilen += [f'{k}={shlex.quote(str(v))}' for k, v in e.items() if v not in (None, '')]
    os.makedirs(os.path.dirname(EINST), exist_ok=True)
    with open(EINST + '.neu', 'w') as f:
        f.write('\n'.join(zeilen) + '\n')
    os.replace(EINST + '.neu', EINST)
    return e


def schluessel():
    s = datei(SCHLUESSEL).strip()
    if len(s) < 32:
        s = secrets.token_hex(24)
        os.makedirs(os.path.dirname(SCHLUESSEL), exist_ok=True)
        # Der Ordner gehört der App (Container): nie durch einen Link schreiben, den sie dort ablegen könnte – wir sind root.
        # Darum neu anlegen (O_EXCL, O_NOFOLLOW) statt eine vorhandene Datei zu öffnen.
        try:
            os.unlink(SCHLUESSEL)
        except OSError:
            pass
        fd = os.open(SCHLUESSEL, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
        with os.fdopen(fd, 'w') as f:
            f.write(s)
            os.fchmod(f.fileno(), 0o644)   # die App läuft im Container nicht als root
    return s


def nas_benutzer():
    m = re.search(r'^username=(.*)$', datei(NAS_ZUGANG), re.M)
    return m.group(1) if m else ''


def nas_passwort():
    m = re.search(r'^password=(.*)$', datei(NAS_ZUGANG), re.M)
    return m.group(1) if m else ''


def speicher(pfad):
    try:
        st = os.statvfs(P(pfad))
        return {'gesamt': st.f_blocks * st.f_frsize, 'belegt': (st.f_blocks - st.f_bfree) * st.f_frsize}
    except OSError:
        return None


_aufteilung = {'zeit': 0, 'daten': None}


def groesse_ordner(pfad):
    """Bytes eines Ordners (nur dieses Dateisystem); 0, wenn es ihn nicht gibt"""
    if not os.path.isdir(P(pfad)):
        return 0
    try:
        r = subprocess.run(['du', '-sxb', P(pfad)], capture_output=True, text=True, timeout=30)
        return int((r.stdout.split() or ['0'])[0])
    except (OSError, ValueError, subprocess.SubprocessError):
        return 0


def aufteilung(musik_intern):
    """Was belegt die Datenpartition: Amberwave selbst, Datenbank, Cover, Sicherungen – der Rest ist (bei interner
    Musik) die Musik. Die großen Musikordner werden nicht gezählt, sondern ergeben sich aus dem Rest (schnell).
    Zwischengespeichert für 5 Minuten."""
    if time.time() - _aufteilung['zeit'] < 300 and _aufteilung['daten'] is not None:
        return _aufteilung['daten']
    t = {
        'programm': groesse_ordner('/daten/docker') + groesse_ordner('/daten/system'),
        'datenbank': groesse_ordner('/daten/appdata/db'),
        'cover': groesse_ordner('/daten/appdata/cache'),
        'sicherungen': groesse_ordner('/daten/appdata/backups'),
    }
    d = speicher('/daten')
    rest = max(0, (d['belegt'] if d else 0) - sum(t.values()))
    t['musik' if musik_intern else 'sonstiges'] = rest
    _aufteilung.update(zeit=time.time(), daten=t)
    return t


def schnittstelle():
    """Kabel-Schnittstelle mit Standardroute (oder die erste mit Kabel)"""
    try:
        for r in json.loads(lesen(['ip', '-j', 'route', 'show', 'default']) or '[]'):
            if r.get('dev'):
                return r['dev'], r.get('gateway', '')
    except ValueError:
        pass
    for n in sorted(os.listdir('/sys/class/net')):
        if os.path.exists(f'/sys/class/net/{n}/device') and not os.path.exists(f'/sys/class/net/{n}/wireless'):
            return n, ''
    return '', ''


def hardware():
    cpu = re.search(r'^model name\s*:\s*(.+)$', datei('/proc/cpuinfo'), re.M)
    ram = re.search(r'^MemTotal:\s*(\d+)', datei('/proc/meminfo'), re.M)
    temps = {}
    for z in sorted(os.listdir('/sys/class/thermal')) if os.path.isdir('/sys/class/thermal') else []:
        wert = datei(f'/sys/class/thermal/{z}/temp').strip()
        if wert.lstrip('-').isdigit() and int(wert) > 0:
            temps.setdefault(datei(f'/sys/class/thermal/{z}/type').strip(), round(int(wert) / 1000))
    temp = temps.get('x86_pkg_temp', next(iter(temps.values()), None))
    laufzeit = float((datei('/proc/uptime') or '0').split()[0] or 0)
    return {'cpu': re.sub(r'\s+', ' ', cpu.group(1)).strip() if cpu else '', 'kerne': os.cpu_count() or 0,
            'ram': int(ram.group(1)) * 1024 if ram else 0, 'temperatur': temp, 'laufzeit': int(laufzeit)}


def netz():
    e = einstellungen()
    dev, router = schnittstelle()
    speed = datei(f'/sys/class/net/{dev}/speed').strip() if dev else ''
    dns = re.findall(r'^nameserver\s+(\S+)', datei('/run/systemd/resolve/resolv.conf'), re.M)
    adr = ''
    for z in lesen(['ip', '-4', '-o', 'addr', 'show', 'dev', dev]).splitlines() if dev else []:
        adr = z.split()[3]
        break
    return {'schnittstelle': dev, 'mac': datei(f'/sys/class/net/{dev}/address').strip() if dev else '',
            'verbunden': datei(f'/sys/class/net/{dev}/carrier').strip() == '1' if dev else False,
            'mbit': int(speed) if speed.lstrip('-').isdigit() and int(speed) > 0 else None,
            'adresse': adr, 'router': router, 'dns': dns[:3],
            'art': e.get('AW_NETZ_ART', 'auto'), 'fest': {'adresse': e.get('AW_NETZ_ADRESSE', ''), 'router': e.get('AW_NETZ_ROUTER', ''), 'dns': e.get('AW_NETZ_DNS', '')},
            'probe': {'bis': int(netz_probe['bis']), 'adresse': netz_probe['adresse']} if netz_probe['timer'] else None}


def system_info():
    os_rel = dict(re.findall(r'^(\w+)="?([^"\n]*)"?$', datei('/etc/os-release'), re.M))
    debian = datei('/etc/debian_version').strip()
    stempel = P('/var/lib/apt/periodic/unattended-upgrades-stamp')
    return {'debian': debian or os_rel.get('VERSION_ID', ''), 'name': os_rel.get('PRETTY_NAME', ''), 'kernel': os.uname().release,
            'geprueft': int(os.path.getmtime(stempel)) if os.path.exists(stempel) else None,
            'neustart_noetig': os.path.exists('/run/reboot-required')}


# ---------- WLAN ----------
wlan_wechsel = {}   # {'ssid', 'stand': laeuft|ok|fehler}


def wlan_karte():
    return os.environ.get('AW_TEST_WLAN', '') if TROCKEN else wlan.schnittstelle()


def wlan_info():
    dev = wlan_karte()
    if not dev:
        return None
    gespeichert = wlan.zugang_lesen(P(wlan.DATEN_DATEI))
    if TROCKEN:
        verb = {'ssid': gespeichert['ssid'], 'signal': -55} if gespeichert else None
        return {'karte': dev, 'verbindung': verb, 'gespeichert': gespeichert['ssid'] if gespeichert else None,
                'adresse': '192.168.178.43' if verb else '', 'wechsel': wlan_wechsel or None}
    return {'karte': dev, 'verbindung': wlan.verbindung(dev), 'gespeichert': gespeichert['ssid'] if gespeichert else None,
            'adresse': wlan.adresse(dev), 'wechsel': wlan_wechsel or None}


def wlan_suchen(_w):
    dev = wlan_karte()
    if not dev:
        return {'ok': False, 'fehler': 'keine_karte'}
    if TROCKEN:
        return {'ok': True, 'netze': [{'ssid': 'FRITZ!Box 7590 KL', 'signal': -48, 'sicher': True}, {'ssid': 'Nachbar', 'signal': -80, 'sicher': True}]}
    return {'ok': True, 'netze': wlan.scannen(dev)}


def wlan_setzen(w):
    """Ins gewählte WLAN wechseln – im Hintergrund (die Verbindung zur App kann dabei abreißen). Klappt es nicht
    innerhalb von 45 s, geht das Gerät zurück ins bisherige WLAN."""
    dev = wlan_karte()
    ssid = (w.get('ssid') or '').strip()
    pw = w.get('passwort') or ''
    if not dev:
        return {'ok': False, 'fehler': 'keine_karte'}
    if not ssid or len(ssid.encode()) > 32 or (pw and not 8 <= len(pw) <= 63):
        return {'ok': False, 'fehler': 'eingabe'}
    alt = wlan.zugang_lesen(P(wlan.DATEN_DATEI))
    if not pw and alt and alt['ssid'] == ssid:
        pw = alt.get('passwort', '')   # gleiches Netz, Passwort leer gelassen = unverändert
    wlan_wechsel.clear()
    wlan_wechsel.update(ssid=ssid, stand='laeuft')

    def lauf():
        time.sleep(1.5)
        if TROCKEN:
            wlan.zugang_speichern(P(wlan.DATEN_DATEI), ssid, pw)
            wlan_wechsel['stand'] = 'ok'
            return
        ok, grund, kompatibel = wlan.verbinden_und_warten(dev, ssid, pw)
        if ok and (wlan.verbindung(dev) or {}).get('ssid') == ssid:
            wlan.zugang_speichern(wlan.DATEN_DATEI, ssid, pw, kompatibel)
            wlan_wechsel['stand'] = 'ok'
            return
        wlan_wechsel['grund'] = grund or 'nicht_gefunden'
        if alt:
            wlan.verbinden(dev, alt['ssid'], alt.get('passwort', ''), bool(alt.get('kompatibel')))
            wlan.status('')
        else:
            wlan.trennen(dev)
        wlan_wechsel['stand'] = 'fehler'
    threading.Thread(target=lauf, daemon=True).start()
    return {'ok': True}


def wlan_vergessen(_w):
    dev = wlan_karte()
    try:
        os.unlink(P(wlan.DATEN_DATEI))
    except OSError:
        pass
    if dev and not TROCKEN:
        wlan.trennen(dev)
    wlan_wechsel.clear()
    return {'ok': True}


def info():
    e = einstellungen()
    _, musik_teile = platten()
    art = e.get('AW_MUSIK_ART', 'intern')
    eingebunden = gelingt(['mountpoint', '-q', P('/musik')])
    ssh_an = gelingt(['systemctl', 'is-active', '--quiet', 'ssh'])
    return {
        'version': datei('/etc/amberwave-version').strip(), 'name': e.get('AW_NAME', os.uname().nodename),
        'kanal': e.get('AW_KANAL', kanal_standard()), 'zeitzone': e.get('AW_ZEITZONE', 'Europe/Berlin'),
        'ips': ips('-4'), 'ips6': [a for a in ips('-6') if not a.startswith('fe80')][:2],
        'hardware': hardware(), 'netz': netz(),
        'musik': {'art': art, 'eingebunden': eingebunden, 'uuid': e.get('AW_MUSIK_UUID', ''), 'nur_lesen': e.get('AW_MUSIK_OPTIONEN') == 'ro',
                  'pfad': e.get('AW_NAS_PFAD', ''), 'benutzer': nas_benutzer() if art == 'nas' else '', 'platten': musik_teile},
        'speicher': {'system': speicher('/'), 'daten': speicher('/daten'), 'musik': speicher('/musik') if eingebunden and art != 'intern' else None,
                     'aufteilung': aufteilung(art == 'intern')},
        'system': system_info(), 'sicherheitsupdates': e.get('AW_SICHERHEITSUPDATES', '1') == '1',
        'wlan': wlan_info(),
        'ssh': {'an': ssh_an, 'liste': [z.strip() for z in datei(SSH_ORDNER + '/authorized_keys').splitlines() if z.strip() and not z.startswith('#')]},
    }


# ---------- Ändern ----------
def name_setzen(w):
    name = (w.get('name') or '').strip().lower()
    if not re.match(NAME_RE, name):
        return {'ok': False, 'fehler': 'name'}
    einstellungen_schreiben({'AW_NAME': name})
    name_anwenden(name)
    tun(['systemctl', 'restart', 'avahi-daemon'])
    # dem Router den neuen Namen sagen (DHCP) – sonst steht dort weiter der alte (z. B. amberwave.fritz.box)
    for dev in os.listdir('/sys/class/net') if os.path.isdir('/sys/class/net') else []:
        if dev != 'lo' and not re.match(r'^(docker|br-|veth)', dev):
            tun(['networkctl', 'renew', dev])
    return {'ok': True, 'name': name}


def name_frueh_setzen(e):
    """Beim Start, noch vor dem Netzwerk: Gerätename aus den Einstellungen – so meldet sich das Gerät schon bei der
    ersten DHCP-Anfrage mit dem richtigen Namen beim Router (FRITZ!Box & Co. zeigen ihn als Gerätename/Domain)"""
    name = e.get('AW_NAME', '')
    if re.match(NAME_RE, name):
        name_anwenden(name)


def name_anwenden(name):
    """Gerätename direkt setzen (Datei, /etc/hosts, laufendes System) – ohne hostnamectl, das D-Bus braucht"""
    with open(P('/etc/hostname'), 'w') as f:
        f.write(name + '\n')
    hosts = datei(P('/etc/hosts'))
    if re.search(r'^127\.0\.1\.1\s', hosts, re.M):
        hosts = re.sub(r'^127\.0\.1\.1\s.*$', f'127.0.1.1 {name}', hosts, flags=re.M)
    else:
        hosts += f'127.0.1.1 {name}\n'
    with open(P('/etc/hosts'), 'w') as f:
        f.write(hosts)
    tun(['hostname', name])


def netz_datei_schreiben(e=None):
    """10-amberwave.network aus den Einstellungen: feste Adresse für die Kabel-Schnittstelle, sonst weg (→ DHCP aus 20-kabel)"""
    e = e if e is not None else einstellungen()
    if e.get('AW_NETZ_ART') == 'fest' and e.get('AW_NETZ_ADRESSE'):
        dns = ''.join(f'DNS={d}\n' for d in (e.get('AW_NETZ_DNS') or e.get('AW_NETZ_ROUTER', '')).replace(',', ' ').split())
        inhalt = (f'# Amberwave OS: feste Adresse (Einstellungen › Amberwave OS)\n[Match]\nType=ether\n\n[Network]\n'
                  f'Address={e["AW_NETZ_ADRESSE"]}\nGateway={e.get("AW_NETZ_ROUTER", "")}\n{dns}MulticastDNS=no\nLinkLocalAddressing=ipv6\n')
        os.makedirs(os.path.dirname(NETZ_DATEI), exist_ok=True)
        with open(NETZ_DATEI, 'w') as f:
            f.write(inhalt)
    elif os.path.exists(NETZ_DATEI):
        os.unlink(NETZ_DATEI)


def netz_neu_laden():
    dev, _ = schnittstelle()
    tun(['networkctl', 'reload'])
    if dev:
        tun(['networkctl', 'reconfigure', dev])
    threading.Timer(4, lambda: tun(['systemctl', 'restart', 'avahi-daemon'])).start()


def netz_zurueck():
    """Probezeit abgelaufen, ohne dass jemand die neue Adresse bestätigt hat → zurück auf automatisch"""
    with sperre:
        netz_probe.update(timer=None, bis=0, adresse='')
        e = einstellungen_schreiben({'AW_NETZ_ART': 'auto', 'AW_NETZ_PROBE': ''})
        netz_datei_schreiben(e)
        netz_neu_laden()


def netz_setzen(w):
    if netz_probe['timer']:
        netz_probe['timer'].cancel()
        netz_probe.update(timer=None, bis=0, adresse='')
    if w.get('art') == 'auto':
        e = einstellungen_schreiben({'AW_NETZ_ART': 'auto', 'AW_NETZ_PROBE': ''})
        netz_datei_schreiben(e)
        netz_neu_laden()
        return {'ok': True}
    try:
        schnitt = ipaddress.ip_interface(f"{w.get('adresse', '').strip()}/{int(w.get('praefix') or 24)}")
        router = ipaddress.ip_address(w.get('router', '').strip())
        dns = [str(ipaddress.ip_address(d)) for d in re.split(r'[\s,]+', w.get('dns', '').strip()) if d]
    except ValueError:
        return {'ok': False, 'fehler': 'adresse'}
    if schnitt.version != 4 or router not in schnitt.network or schnitt.ip in (schnitt.network.network_address, schnitt.network.broadcast_address) or schnitt.ip == router:
        return {'ok': False, 'fehler': 'netz'}
    e = einstellungen_schreiben({'AW_NETZ_ART': 'fest', 'AW_NETZ_ADRESSE': str(schnitt), 'AW_NETZ_ROUTER': str(router), 'AW_NETZ_DNS': ' '.join(dns), 'AW_NETZ_PROBE': '1'})
    netz_datei_schreiben(e)
    # Probezeit: wer die neue Adresse nicht innerhalb von 3 Minuten bestätigt, bekommt die automatische zurück
    t = threading.Timer(180, netz_zurueck)
    t.daemon = True
    netz_probe.update(timer=t, bis=time.time() + 180, adresse=str(schnitt.ip))
    t.start()
    threading.Timer(1.5, netz_neu_laden).start()   # erst antworten, dann umstellen
    return {'ok': True, 'adresse': str(schnitt.ip), 'bis': int(netz_probe['bis'])}


def netz_bestaetigen(_w):
    if netz_probe['timer']:
        netz_probe['timer'].cancel()
    netz_probe.update(timer=None, bis=0, adresse='')
    einstellungen_schreiben({'AW_NETZ_PROBE': ''})
    return {'ok': True}


def amberwave_neu_starten():
    """Container neu starten (nimmt die neu eingebundene Musik mit) – im Hintergrund, die Antwort geht vorher raus"""
    def lauf():
        time.sleep(1.5)
        tun(['docker', 'restart', '-t', '30', 'amberwave'], timeout=120)
    threading.Thread(target=lauf, daemon=True).start()


def musik_setzen(w):
    art = w.get('art')
    neu = {'AW_MUSIK_ART': art, 'AW_MUSIK_UUID': '', 'AW_MUSIK_OPTIONEN': '', 'AW_NAS_PFAD': ''}
    if art == 'platte':
        _, teile = platten()
        t = next((x for x in teile if x['uuid'] == w.get('uuid')), None)
        if not t:
            return {'ok': False, 'fehler': 'platte'}
        neu.update(AW_MUSIK_UUID=t['uuid'], AW_MUSIK_OPTIONEN='ro' if w.get('nur_lesen') else 'defaults')
    elif art == 'nas':
        pfad = (w.get('pfad') or '').strip().replace('\\', '/')
        benutzer = w.get('benutzer', '') or ''
        passwort = w.get('passwort') if w.get('passwort') else nas_passwort()
        p = nas_pruefen(pfad, benutzer, passwort) if not TROCKEN else {'ok': True}
        if not p['ok']:
            return p
        neu['AW_NAS_PFAD'] = pfad
        alt = os.umask(0o077)
        try:
            with open(NAS_ZUGANG, 'w') as f:
                f.write(f'username={benutzer}\npassword={passwort}\n')
        finally:
            os.umask(alt)
    elif art != 'intern':
        return {'ok': False, 'fehler': 'art'}
    einstellungen_schreiben(neu)
    if gelingt(['mountpoint', '-q', P('/musik')]):
        tun(['umount', '-l', '/musik'])
    r = tun(['bash', '-c', f'. {LIB}/gemeinsam.sh; musik_einbinden'], timeout=150)
    if not TROCKEN and not gelingt(['mountpoint', '-q', '/musik']):
        return {'ok': False, 'fehler': 'einbinden', 'meldung': (r.stdout or '').strip().splitlines()[-1:]}
    amberwave_neu_starten()
    return {'ok': True}


def kanal_setzen(w):
    k = w.get('kanal')
    if k not in ('latest', 'beta'):
        return {'ok': False, 'fehler': 'kanal'}
    einstellungen_schreiben({'AW_KANAL': k})
    kanal_melden(k)
    try:   # die App fragt beim nächsten Blick neu bei GitHub nach – passend zum Kanal
        os.unlink(P('/daten/appdata/cache/update_stand.json'))
    except OSError:
        pass
    return {'ok': True}


def kanal_melden(k=None):
    with open(KANAL_DATEI, 'w') as f:
        f.write(k or einstellungen().get('AW_KANAL', kanal_standard()))
    os.chmod(KANAL_DATEI, 0o644)


def sicherheitsupdates_anwenden(an):
    with open(P('/etc/apt/apt.conf.d/20auto-upgrades'), 'w') as f:
        f.write(f'APT::Periodic::Update-Package-Lists "{1 if an else 0}";\nAPT::Periodic::Unattended-Upgrade "{1 if an else 0}";\n')


def sicherheitsupdates_setzen(w):
    an = bool(w.get('an'))
    einstellungen_schreiben({'AW_SICHERHEITSUPDATES': '1' if an else '0'})
    sicherheitsupdates_anwenden(an)
    return {'ok': True}


def ssh_anwenden(an):
    """SSH nur mit Schlüssel; Schlüssel und Kennung des Geräts liegen unter /daten (bleiben bei einer Neuinstallation)"""
    if an:
        os.makedirs(SSH_ORDNER, mode=0o700, exist_ok=True)
        hk = SSH_ORDNER + '/ssh_host_ed25519_key'
        if not os.path.exists(hk):
            tun(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'amberwave', '-f', hk])
        tun(['systemctl', 'enable', '--now', 'ssh'])
    else:
        tun(['systemctl', 'disable', '--now', 'ssh'])


def ssh_setzen(w):
    an = bool(w.get('an'))
    if 'schluessel' in w:
        zeilen = [z.strip() for z in (w.get('schluessel') or '').splitlines() if z.strip()]
        if any(not re.match(r'^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp\d+|sk-ssh-ed25519@openssh\.com) [A-Za-z0-9+/=]+( .*)?$', z) for z in zeilen):
            return {'ok': False, 'fehler': 'schluessel'}
        os.makedirs(SSH_ORDNER, mode=0o700, exist_ok=True)
        with open(SSH_ORDNER + '/authorized_keys', 'w') as f:
            f.write('\n'.join(zeilen) + ('\n' if zeilen else ''))
        os.chmod(SSH_ORDNER + '/authorized_keys', 0o600)
    if an and not datei(SSH_ORDNER + '/authorized_keys').strip():
        return {'ok': False, 'fehler': 'kein_schluessel'}
    einstellungen_schreiben({'AW_SSH': '1' if an else '0'})
    ssh_anwenden(an)
    return {'ok': True}


def strom(w):
    aktion = w.get('aktion')
    if aktion not in ('neustart', 'aus'):
        return {'ok': False, 'fehler': 'aktion'}
    def lauf():
        time.sleep(1.5)
        tun(['sync'])
        tun(['systemctl', 'reboot' if aktion == 'neustart' else 'poweroff'])
    threading.Thread(target=lauf, daemon=True).start()
    return {'ok': True}


def protokoll():
    """Alles für die Fehlersuche in einer Datei – ohne Passwörter"""
    teile = [('Amberwave OS', json.dumps({k: v for k, v in info().items() if k != 'musik'} | {'musik_art': einstellungen().get('AW_MUSIK_ART')}, indent=1, ensure_ascii=False)),
             ('Einstellungen', re.sub(r'(PASSWORT|PASSWORD)=.*', r'\1=***', datei(EINST))),
             ('Dienste', lesen(['systemctl', '--no-pager', '--failed'])),
             ('Container', lesen(['docker', 'ps', '-a', '--format', '{{.Names}}  {{.Image}}  {{.Status}}'])),
             ('Amberwave (letzte 400 Zeilen)', lesen(['docker', 'logs', '--tail', '400', 'amberwave'], 20)),
             *[(f'{n} (letzte 80 Zeilen)', lesen(['docker', 'logs', '--tail', '80', c], 20)) for n, c in (('SABnzbd', 'aw-sabnzbd'), ('Prowlarr', 'aw-prowlarr'))
               if einstellungen().get('AW_DOWNLOADS') == '1'],
             ('System (letzte 600 Zeilen seit dem Start)', lesen(['journalctl', '-b', '--no-pager', '-n', '600', '-o', 'short-iso'], 20)),
             ('Platten', lesen(['lsblk', '-o', 'NAME,SIZE,TYPE,FSTYPE,LABEL,PARTLABEL,MOUNTPOINT'])),
             ('Netz', lesen(['ip', 'addr']) + lesen(['ip', 'route']))]
    text = ''.join(f'===== {t} =====\n{x.rstrip()}\n\n' for t, x in teile)
    return re.sub(r'(?i)((?:password|apikey|api_key)=)[^\s&]+', r'\1***', text)


def beim_start():
    """Beim Start des Dienstes: Schlüssel, Kanal für die App, Sicherheitsupdates und SSH nach den Einstellungen"""
    schluessel()
    e = einstellungen()
    try:
        kanal_melden()
    except OSError:
        pass
    try:
        sicherheitsupdates_anwenden(e.get('AW_SICHERHEITSUPDATES', '1') == '1')
    except OSError:
        pass
    if e.get('AW_SSH') == '1':
        ssh_anwenden(True)


# ---------- USB-Stick: Musik übernehmen ----------
# Ein angesteckter USB-Stick (oder eine USB-Platte), der nicht die Musikquelle ist, wird kurz nur lesend eingehängt und
# gezählt. „Übernehmen“ kopiert seine Musik (samt Covern, CUE- und Log-Dateien neben der Musik) in den Musikordner –
# in die Bibliothek (Ordner, die schon Alben sind) oder in den Eingang des Sortier-Assistenten (Durcheinander). Die App
# liest danach ein und gleicht ab. Der Stick bleibt unverändert und ist danach sicher abzuziehen.
AUDIO = {'.flac', '.mp3', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wav', '.aif', '.aiff', '.wv', '.ape', '.dsf', '.dff', '.alac', '.wma', '.mka', '.mpc'}
BEIGABEN = {'.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.cue', '.log', '.lrc', '.txt', '.nfo', '.m3u', '.m3u8', '.pdf', '.accurip'}
USB_ORT = P('/run/amberwave/usb')
USB_SYSTEM = re.compile(r'^(\$RECYCLE\.BIN|System Volume Information|\.Trash.*|\.Trashes|\.Spotlight-V100|\.fseventsd|\.TemporaryItems|lost\+found|FOUND\.\d+)$', re.I)
usb_zaehl = {}        # uuid → (Größe der Partition, Ergebnis) – erneut gezählt wird nur ein neu angesteckter Stick
usb_kopie = {'stand': 'aus'}
usb_sperre = threading.Lock()


def _usb_musikquelle():
    e = einstellungen()
    return e.get('AW_MUSIK_UUID', '') if e.get('AW_MUSIK_ART') == 'platte' else ''


def _usb_teile():
    quelle = _usb_musikquelle()
    _, teile = platten()
    return [t for t in teile if t['art'] == 'usb' and t['uuid'] != quelle]


def _usb_einhaengen(t):
    """Nur lesend nach /run/amberwave/usb/<uuid>; (Ort, selbst eingehängt) oder (None, False)"""
    ort = f"{USB_ORT}/{t['uuid']}"
    os.makedirs(ort, exist_ok=True)
    if os.path.ismount(ort):
        return ort, False
    r = tun(['mount', '-o', 'ro,nosuid,nodev,noexec', f"UUID={t['uuid']}", ort], timeout=30)
    return (ort, True) if r.returncode == 0 else (None, False)


def _usb_aushaengen(ort):
    tun(['umount', ort], timeout=30)
    try:
        os.rmdir(ort)
    except OSError:
        pass


def _usb_dateien(wurzel, frist=None):
    """(Pfad relativ zum Stick, Größe, ist Musik) für Musik und Beigaben in Ordnern mit Musik; ohne System- und versteckte Ordner"""
    ende = time.time() + frist if frist else None
    for ordner, unter, namen in os.walk(wurzel):
        unter[:] = sorted(u for u in unter if not u.startswith('.') and not USB_SYSTEM.match(u))
        if ende and time.time() > ende:
            return
        dateien = [n for n in sorted(namen) if not n.startswith('._') and not n.startswith('.')]
        musik = [n for n in dateien if os.path.splitext(n)[1].lower() in AUDIO]
        if not musik:
            continue
        for n in dateien:
            ext = os.path.splitext(n)[1].lower()
            if ext in AUDIO or ext in BEIGABEN:
                pfad = os.path.join(ordner, n)
                try:
                    groesse = os.path.getsize(pfad)
                except OSError:
                    continue
                yield os.path.relpath(pfad, wurzel), groesse, ext in AUDIO


def _usb_zaehlen(t):
    ort, selbst = _usb_einhaengen(t)
    if not ort:
        return {'lesbar': False, 'dateien': 0, 'bytes': 0, 'ordner': 0}
    try:
        n = b = 0
        ordner = set()
        for rel, g, ist_musik in _usb_dateien(ort, frist=20):
            if ist_musik:
                n += 1
                ordner.add(os.path.dirname(rel))
            b += g
        return {'lesbar': True, 'dateien': n, 'bytes': b, 'ordner': len(ordner)}
    finally:
        if selbst and usb_kopie.get('uuid') != t['uuid']:
            _usb_aushaengen(ort)


def usb_liste():
    kopie = {k: v for k, v in usb_kopie.items() if k != 'abbrechen'}
    if TROCKEN:
        return {'sticks': [], 'kopie': kopie}
    aus = []
    da = set()
    for t in _usb_teile():
        da.add(t['uuid'])
        alt = usb_zaehl.get(t['uuid'])
        if not alt or alt[0] != t['groesse']:
            usb_zaehl[t['uuid']] = (t['groesse'], _usb_zaehlen(t))
        aus.append({'uuid': t['uuid'], 'label': t['label'], 'modell': t['modell'], 'groesse': t['groesse'], 'fstype': t['fstype'], **usb_zaehl[t['uuid']][1]})
    for u in list(usb_zaehl):
        if u not in da:
            del usb_zaehl[u]   # abgezogen: beim nächsten Anstecken neu zählen
    return {'sticks': aus, 'kopie': kopie}


def _usb_name(t):
    n = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', ' ', t['label'] or t['modell'] or 'USB-Stick').strip() or 'USB-Stick'
    return f"USB {n} {time.strftime('%Y-%m-%d %H-%M')}"


def usb_uebernehmen(w):
    uuid = str(w.get('uuid') or '')
    ziel_rel = '/'.join(x for x in str(w.get('ziel') or '').replace('\\', '/').split('/') if x not in ('', '.', '..'))
    if not ziel_rel:
        return {'ok': False, 'fehler': 'ziel'}
    with usb_sperre:
        if usb_kopie.get('stand') == 'laeuft':
            return {'ok': False, 'fehler': 'laeuft'}
        t = next((x for x in _usb_teile() if x['uuid'] == uuid), None)
        if not t:
            return {'ok': False, 'fehler': 'weg'}
        if not gelingt(['mountpoint', '-q', P('/musik')]) or not os.access(P('/musik'), os.W_OK) or einstellungen().get('AW_MUSIK_OPTIONEN') == 'ro':
            return {'ok': False, 'fehler': 'nur_lesen'}
        bedarf = (usb_zaehl.get(uuid, (0, {}))[1] or {}).get('bytes', 0)
        if bedarf and shutil.disk_usage(P('/musik')).free < bedarf * 1.02 + 512 * 1024**2:
            return {'ok': False, 'fehler': 'platz', 'bedarf': bedarf, 'frei': shutil.disk_usage(P('/musik')).free}
        usb_kopie.clear()
        usb_kopie.update(stand='laeuft', id=int(time.time()), uuid=uuid, label=t['label'] or t['modell'], art=str(w.get('art') or 'bibliothek'),
                         ordner=f"{ziel_rel}/{_usb_name(t)}", dateien=0, gesamt=0, bytes=0, bytes_gesamt=0, aktuell='', abbrechen=False, fehler='')
    threading.Thread(target=_usb_kopieren, args=(t,), daemon=True).start()
    return {'ok': True, 'kopie': {k: v for k, v in usb_kopie.items() if k != 'abbrechen'}}


def _usb_eigentum(pfad):
    try:
        os.chown(pfad, 99, 100)
    except OSError:
        pass


def _usb_kopieren(t):
    ort, selbst = _usb_einhaengen(t)
    try:
        if not ort:
            raise RuntimeError('lesen')
        liste = list(_usb_dateien(ort))
        usb_kopie.update(gesamt=sum(1 for x in liste if x[2]), bytes_gesamt=sum(x[1] for x in liste))
        basis = os.path.join(P('/musik'), usb_kopie['ordner'])
        os.makedirs(basis, exist_ok=True)
        # Ordner anlegen, die Amberwave (UID 99) gehören – so kann es später verschieben, taggen, aufräumen
        teil = P('/musik')
        for stueck in usb_kopie['ordner'].split('/'):
            teil = os.path.join(teil, stueck)
            if os.stat(teil).st_uid == 0:
                _usb_eigentum(teil)
        for rel, groesse, ist_musik in liste:
            if usb_kopie.get('abbrechen'):
                raise RuntimeError('abgebrochen')
            ziel = os.path.join(basis, rel)
            os.makedirs(os.path.dirname(ziel), exist_ok=True)
            d = os.path.dirname(ziel)
            while d.startswith(basis) and d != basis:
                _usb_eigentum(d)
                d = os.path.dirname(d)
            usb_kopie['aktuell'] = rel
            tmp = ziel + '.amberwave-kopie'
            with open(os.path.join(ort, rel), 'rb') as q, open(tmp, 'wb') as z:
                while True:
                    if usb_kopie.get('abbrechen'):
                        break
                    stueck = q.read(4 * 1024 * 1024)
                    if not stueck:
                        break
                    z.write(stueck)
                    usb_kopie['bytes'] += len(stueck)
            if usb_kopie.get('abbrechen'):
                os.unlink(tmp)
                raise RuntimeError('abgebrochen')
            os.replace(tmp, ziel)
            os.chmod(ziel, 0o664)
            _usb_eigentum(ziel)
            if ist_musik:
                usb_kopie['dateien'] += 1
        tun(['sync'], timeout=120)
        usb_kopie.update(stand='fertig', aktuell='')
    except Exception as x:
        grund = str(x)
        usb_kopie.update(stand='abgebrochen' if grund == 'abgebrochen' else 'fehler', fehler='' if grund == 'abgebrochen' else grund, aktuell='')
        if grund == 'abgebrochen':
            # Teilkopie wieder weg – sonst läge eine halbe Sammlung in der Bibliothek
            shutil.rmtree(os.path.join(P('/musik'), usb_kopie['ordner']), ignore_errors=True)
    finally:
        if ort and selbst:
            _usb_aushaengen(ort)
        usb_kopie['sicher_entfernen'] = True


def usb_abbrechen(_w):
    if usb_kopie.get('stand') == 'laeuft':
        usb_kopie['abbrechen'] = True
    return {'ok': True}


# ---------- Downloads: SABnzbd und Prowlarr auf dem Gerät ----------
# Wer keinen eigenen Server mit SABnzbd/Prowlarr hat, schaltet sie hier zu. Beide laufen als eigene Container (Images von
# linuxserver.io, beim Einschalten aus dem Internet geladen), nur am Gerät selbst erreichbar (127.0.0.1) – nicht im
# Heimnetz. Vorkonfiguriert: API-Schlüssel, Ordner, Kategorie „music“, Benutzer 99:100 wie Amberwave. Amberwave verbindet
# sich selbst damit; einzutragen sind nur noch Usenet-Zugang und Indexer (in Amberwave).
DL = {
    'sabnzbd': {'name': 'aw-sabnzbd', 'bild': 'lscr.io/linuxserver/sabnzbd:latest', 'port': 8090, 'innen': 8080},
    'prowlarr': {'name': 'aw-prowlarr', 'bild': 'lscr.io/linuxserver/prowlarr:latest', 'port': 9696, 'innen': 9696},
}
DL_ORT = P('/daten/appdata')
DL_ORDNER = P('/daten/appdata/downloads')     # in Amberwave: /appdata/downloads
dl_lauf = {'stand': 'aus', 'prozent': 0, 'fehler': ''}
dl_sperre = threading.Lock()


def _dl_schluessel_aus(pfad, muster):
    m = re.search(muster, datei(pfad))
    return m.group(1) if m else ''


def _dl_konfig():
    """Ordner und Grundkonfiguration anlegen (nur, was fehlt) → {'sab': Schlüssel, 'prowlarr': Schlüssel}"""
    for d in ('sabnzbd', 'prowlarr'):
        os.makedirs(f'{DL_ORT}/{d}', exist_ok=True)
    for d in ('', '/unfertig', '/fertig', '/fertig/musik'):
        os.makedirs(DL_ORDNER + d, exist_ok=True)
        try:
            os.chown(DL_ORDNER + d, 99, 100)
            os.chmod(DL_ORDNER + d, 0o775)
        except OSError:
            pass
    ini = f'{DL_ORT}/sabnzbd/sabnzbd.ini'
    if not os.path.exists(ini):
        k, n = secrets.token_hex(16), secrets.token_hex(16)
        with open(ini, 'w') as f:
            f.write(f"""[misc]
api_key = {k}
nzb_key = {n}
download_dir = /downloads/unfertig
complete_dir = /downloads/fertig
permissions = 775
check_new_rel = 0
auto_browser = 0
enable_https = 0
[servers]
[categories]
[[*]]
name = *
order = 0
pp = 3
script = None
dir = ""
newzbin = ""
priority = 0
[[music]]
name = music
order = 1
pp = 3
script = Default
dir = musik
newzbin = ""
priority = -100
""")
        os.chmod(ini, 0o600)
    xml = f'{DL_ORT}/prowlarr/config.xml'
    if not os.path.exists(xml):
        with open(xml, 'w') as f:
            f.write(f"""<Config>
  <BindAddress>*</BindAddress>
  <Port>9696</Port>
  <SslPort>6969</SslPort>
  <EnableSsl>False</EnableSsl>
  <LaunchBrowser>False</LaunchBrowser>
  <ApiKey>{secrets.token_hex(16)}</ApiKey>
  <AuthenticationMethod>External</AuthenticationMethod>
  <AuthenticationRequired>DisabledForLocalAddresses</AuthenticationRequired>
  <Branch>master</Branch>
  <LogLevel>info</LogLevel>
  <UrlBase></UrlBase>
  <InstanceName>Prowlarr</InstanceName>
  <UpdateMechanism>Docker</UpdateMechanism>
  <AnalyticsEnabled>False</AnalyticsEnabled>
</Config>
""")
        os.chmod(xml, 0o600)
    return {'sab': _dl_schluessel_aus(ini, r'(?m)^api_key\s*=\s*(\w+)'), 'prowlarr': _dl_schluessel_aus(xml, r'<ApiKey>(\w+)</ApiKey>')}


def _dl_container_da(art):
    return gelingt(['docker', 'inspect', DL[art]['name']])


def _dl_container_anlegen(art):
    c = DL[art]
    tz = einstellungen().get('AW_ZEITZONE') or 'Europe/Berlin'
    vol = ['-v', f'{DL_ORT}/{art}:/config'] + (['-v', f'{DL_ORDNER}:/downloads'] if art == 'sabnzbd' else [])
    # eigenes Docker-Netz (kein Host-Netz): nur der Port auf 127.0.0.1 ist veröffentlicht, im Heimnetz nicht zu sehen
    r = tun(['docker', 'run', '-d', '--name', c['name'], '--restart', 'unless-stopped', '-p', f"127.0.0.1:{c['port']}:{c['innen']}",
             '-e', 'PUID=99', '-e', 'PGID=100', '-e', 'UMASK=002', '-e', f'TZ={tz}', *vol, c['bild']], timeout=120)
    if r.returncode != 0:
        raise RuntimeError(f"{art}: {(r.stderr or '').strip()[-300:]}")


def _dl_laden(bild, anteil, basis):
    """docker pull mit Fortschritt (anteil: Anteil am Gesamtbalken, basis: Start in %)"""
    if TROCKEN:
        tun(['docker', 'pull', bild])
        return True
    p = subprocess.Popen(['docker', 'pull', bild], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    gesamt = fertig = 0
    for z in p.stdout:
        if 'Pulling fs layer' in z:
            gesamt += 1
        elif 'Pull complete' in z or 'Already exists' in z:
            fertig += 1
        if gesamt:
            dl_lauf['prozent'] = int(basis + anteil * min(1, fertig / gesamt))
    return p.wait() == 0


def _dl_einschalten():
    try:
        _dl_konfig()
        for i, art in enumerate(('sabnzbd', 'prowlarr')):
            if not _dl_container_da(art):
                dl_lauf.update(stand='laedt')
                if not _dl_laden(DL[art]['bild'], 45, i * 45):
                    raise RuntimeError('laden')
        dl_lauf.update(stand='startet', prozent=92)
        for art in ('sabnzbd', 'prowlarr'):
            if _dl_container_da(art):
                tun(['docker', 'start', DL[art]['name']], timeout=60)
            else:
                _dl_container_anlegen(art)
        einstellungen_schreiben({'AW_DOWNLOADS': '1'})
        ende = time.time() + 180
        while time.time() < ende and not all(_dl_antwortet(a) for a in DL):
            time.sleep(2)
        dl_lauf.update(stand='laeuft' if all(_dl_antwortet(a) for a in DL) else 'fehler', prozent=100,
                       fehler='' if all(_dl_antwortet(a) for a in DL) else 'antwortet_nicht')
    except Exception as x:
        dl_lauf.update(stand='fehler', fehler=str(x)[:300])


def _dl_antwortet(art):
    if TROCKEN:
        return True
    url = {'sabnzbd': f"http://127.0.0.1:{DL['sabnzbd']['port']}/api?mode=version&output=json",
           'prowlarr': f"http://127.0.0.1:{DL['prowlarr']['port']}/ping"}[art]
    try:
        import urllib.request
        with urllib.request.urlopen(url, timeout=3) as r:
            return r.status == 200
    except Exception:
        return False


def downloads_stand():
    an = einstellungen().get('AW_DOWNLOADS') == '1'
    aus = {'an': an, **{k: v for k, v in dl_lauf.items()}}
    if dl_lauf['stand'] in ('laedt', 'startet'):
        return aus
    if an:
        dienste = {a: _dl_antwortet(a) for a in DL}
        aus['stand'] = 'laeuft' if all(dienste.values()) else 'startet' if any(_dl_container_da(a) for a in DL) else 'fehler'
        aus['dienste'] = dienste
        aus['schluessel'] = _dl_konfig()
        aus['adressen'] = {a: f"http://127.0.0.1:{DL[a]['port']}" for a in DL}
        aus['ordner'] = 'fertig/musik'
    else:
        aus['stand'] = 'aus' if dl_lauf['stand'] != 'fehler' else 'fehler'
    return aus


def downloads_an(_w):
    with dl_sperre:
        if dl_lauf['stand'] in ('laedt', 'startet'):
            return {'ok': True}
        dl_lauf.update(stand='laedt', prozent=0, fehler='')
    threading.Thread(target=_dl_einschalten, daemon=True).start()
    return {'ok': True}


def downloads_aus(_w):
    """Container weg, Einstellungen, Schlüssel und Downloads bleiben (Wieder-Einschalten ist gleich wieder eingerichtet)"""
    for art in DL:
        tun(['docker', 'rm', '-f', DL[art]['name']], timeout=90)
    einstellungen_schreiben({'AW_DOWNLOADS': ''})
    dl_lauf.update(stand='aus', prozent=0, fehler='')
    return {'ok': True}


def downloads_aktualisieren():
    """Nach einem Amberwave-Update: neue Images holen, Container nur bei neuem Image neu anlegen"""
    if einstellungen().get('AW_DOWNLOADS') != '1':
        return
    for art, c in DL.items():
        if not _dl_container_da(art):
            continue
        alt = lesen(['docker', 'inspect', '-f', '{{.Image}}', c['name']]).strip()
        if gelingt(['docker', 'pull', c['bild']]) and lesen(['docker', 'image', 'inspect', '-f', '{{.Id}}', c['bild']]).strip() not in ('', alt):
            tun(['docker', 'rm', '-f', c['name']], timeout=90)
            _dl_container_anlegen(art)


AKTIONEN = {'/wlan': wlan_setzen, '/wlan/suchen': wlan_suchen, '/wlan/vergessen': wlan_vergessen, '/name': name_setzen, '/netz': netz_setzen, '/netz/bestaetigen': netz_bestaetigen, '/musik': musik_setzen,
            '/kanal': kanal_setzen, '/sicherheitsupdates': sicherheitsupdates_setzen, '/ssh': ssh_setzen, '/strom': strom,
            '/downloads/an': downloads_an, '/downloads/aus': downloads_aus,
            '/usb/uebernehmen': usb_uebernehmen, '/usb/abbrechen': usb_abbrechen,
            '/musik/pruefen': lambda w: nas_pruefen((w.get('pfad') or '').replace('\\', '/'), w.get('benutzer', ''), w.get('passwort') or nas_passwort())}


class Anfrage(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def senden(self, code, daten, typ='application/json'):
        roh = json.dumps(daten, ensure_ascii=False).encode() if typ == 'application/json' else daten.encode()
        self.send_response(code)
        self.send_header('Content-Type', typ + ('' if typ == 'application/json' else '; charset=utf-8'))
        self.send_header('Content-Length', str(len(roh)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(roh)

    def erlaubt(self):
        if hmac.compare_digest(self.headers.get('X-Amberwave-Geraet', ''), schluessel()):
            return True
        self.senden(403, {'ok': False, 'fehler': 'schluessel'})
        return False

    def do_GET(self):
        if not self.erlaubt():
            return
        p = self.path.split('?')[0]
        try:
            if p == '/info':
                return self.senden(200, info())
            if p == '/protokoll':
                return self.senden(200, protokoll(), 'text/plain')
            if p == '/downloads':
                return self.senden(200, downloads_stand())
            if p == '/usb':
                return self.senden(200, usb_liste())
        except Exception as x:
            return self.senden(500, {'ok': False, 'fehler': 'intern', 'meldung': str(x)})
        self.senden(404, {'ok': False, 'fehler': 'unbekannt'})

    def do_POST(self):
        if not self.erlaubt():
            return
        n = int(self.headers.get('Content-Length') or 0)
        try:
            w = json.loads(self.rfile.read(min(n, 65536)) or b'{}')
        except ValueError:
            return self.senden(400, {'ok': False, 'fehler': 'json'})
        f = AKTIONEN.get(self.path.split('?')[0])
        if not f:
            return self.senden(404, {'ok': False, 'fehler': 'unbekannt'})
        try:
            with sperre:
                return self.senden(200, f(w if isinstance(w, dict) else {}))
        except Exception as x:
            return self.senden(500, {'ok': False, 'fehler': 'intern', 'meldung': str(x)})


if __name__ == '__main__':
    if '--downloads-aktualisieren' in sys.argv:
        downloads_aktualisieren()
        sys.exit(0)
    if '--netz' in sys.argv:
        e = einstellungen()
        # Neustart, bevor jemand die neue feste Adresse bestätigt hat → sicherheitshalber wieder automatisch
        if e.get('AW_NETZ_PROBE') == '1':
            e = einstellungen_schreiben({'AW_NETZ_ART': 'auto', 'AW_NETZ_PROBE': ''})
        netz_datei_schreiben(e)
        name_frueh_setzen(e)
        sys.exit(0)
    beim_start()
    ThreadingHTTPServer(('127.0.0.1', PORT), Anfrage).serve_forever()
