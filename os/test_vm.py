#!/usr/bin/env python3
"""Amberwave OS in einer virtuellen Maschine durchspielen (GitHub Actions, QEMU mit KVM):
Stick starten → Einrichtung im Browser per API → auf die leere virtuelle SSD installieren → Stick „abziehen“ →
Neustart von der SSD → Amberwave antwortet → Konto anlegen → USB-Stick mit Musik einstecken und übernehmen. Bildschirmfotos der Konsole landen in <ausgabe>.
  test_vm.py <image> <ausgabe> [kanal]"""
import http.cookiejar, json, math, os, re, socket, struct, subprocess, sys, time, urllib.error, urllib.parse, urllib.request, wave

IMG, AUS = sys.argv[1], sys.argv[2]
KANAL = sys.argv[3] if len(sys.argv) > 3 else 'main'
os.makedirs(AUS, exist_ok=True)
QMP = os.path.join(AUS, 'qmp.sock')
BASIS = 'http://127.0.0.1:8080'
ergebnis = []


def melden(art, titel, text):
    print(f'::{art} title={titel}::{text}', flush=True)
    ergebnis.append(f'{titel}: {text}')


CODE = 'TEST2345'   # Einrichtungscode: wie vom USB-Ersteller auf den Stick geschrieben


def holen(pfad, daten=None, zeit=10, code=CODE):
    req = urllib.request.Request(BASIS + pfad, data=json.dumps(daten).encode() if daten is not None else None,
                                 headers={'Content-Type': 'application/json', 'X-Amberwave-Code': code} if daten is not None else {})
    try:
        with urllib.request.urlopen(req, timeout=zeit) as r:
            return json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        if e.code == 403:   # abgelehnt (Code fehlt/falsch): die Antwort sagt, warum
            return json.loads(e.read() or b'{}')
        raise


class Qmp:
    def __init__(self):
        for _ in range(50):
            try:
                self.s = socket.socket(socket.AF_UNIX); self.s.connect(QMP); break
            except OSError:
                time.sleep(0.2)
        self.f = self.s.makefile('rw')
        self.f.readline(); self.rufen('qmp_capabilities')

    def rufen(self, befehl, **arg):
        self.f.write(json.dumps({'execute': befehl, 'arguments': arg} if arg else {'execute': befehl}) + '\n'); self.f.flush()
        while True:
            z = json.loads(self.f.readline())
            if 'return' in z or 'error' in z:
                return z


def foto(q, name):
    q.rufen('screendump', filename=os.path.join(AUS, name + '.png'), format='png')


def warten(bedingung, sekunden, was):
    ende = time.time() + sekunden
    while time.time() < ende:
        try:
            r = bedingung()
            if r:
                return r
        except RuntimeError:
            raise
        except Exception:
            pass
        time.sleep(3)
    raise TimeoutError(was)


subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'wlan_einsetzen.py'), IMG, '--code', CODE], check=True)
subprocess.run(['qemu-img', 'create', '-f', 'qcow2', os.path.join(AUS, 'ssd.qcow2'), '32G'], check=True, capture_output=True)
# Secure Boot an, mit den Microsoft-Schlüsseln wie auf einem gewöhnlichen PC
subprocess.run(['cp', '/usr/share/OVMF/OVMF_VARS_4M.ms.fd', os.path.join(AUS, 'vars.fd')], check=True)
def musikstick():
    """FAT-Stick mit einem kleinen Album (zwei WAV-Dateien mit Tags im Ordnernamen), Cover und Windows-Systemordner"""
    img = os.path.join(AUS, 'musikstick.img')
    subprocess.run(['truncate', '-s', '64M', img], check=True)
    subprocess.run(['mkfs.vfat', '-n', 'MUSIKSTICK', img], check=True, capture_output=True)
    tmp = os.path.join(AUS, 'stick-inhalt'); os.makedirs(tmp, exist_ok=True)
    for i, (name, hz) in enumerate((('01 Eins.wav', 440), ('02 Zwei.wav', 660)), 1):
        with wave.open(os.path.join(tmp, name), 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(22050)
            w.writeframes(b''.join(struct.pack('<h', int(8000 * math.sin(2 * math.pi * hz * n / 22050))) for n in range(22050 * 4)))
    open(os.path.join(tmp, 'cover.jpg'), 'wb').write(b'\xff\xd8\xff\xe0' + os.urandom(2000))
    open(os.path.join(tmp, 'muell.mp3'), 'wb').write(os.urandom(500))
    m = lambda *a: subprocess.run(['mmd' if a[0] == 'mmd' else 'mcopy', '-i', img, *a[1:]], check=True, capture_output=True)
    m('mmd', '::/Testband - Testalbum'); m('mmd', '::/System Volume Information')
    for n in ('01 Eins.wav', '02 Zwei.wav', 'cover.jpg'):
        m('mcopy', os.path.join(tmp, n), '::/Testband - Testalbum/' + n)
    m('mcopy', os.path.join(tmp, 'muell.mp3'), '::/System Volume Information/muell.mp3')
    return img


def usb_test(q):
    """Konto über die Einrichtungsseite anlegen, Musik-Stick einstecken, „In die Bibliothek übernehmen“, eingelesen?"""
    jar = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    seite = op.open(BASIS + '/einrichtung.php', timeout=20).read().decode('utf-8', 'replace')
    csrf = re.search(r'data-csrf="([^"]+)"', seite).group(1)
    konto = {'code': CODE, 'vorname': 'Test', 'nachname': 'Admin', 'benutzername': 'testadmin', 'email': 'test@example.org',
             'passwort': 'Test-Passwort-2026', 'passwort2': 'Test-Passwort-2026', 'servername': 'wohnzimmer', 'sprache': 'de', 'land': 'DE',
             'zeitzone': 'Europe/Berlin', 'waehrung': 'EUR', 'zeitformat': 'auto', 'datumsformat': 'auto', 'einheiten': 'auto', 'musik_schreiben': '1'}
    for schritt in ('pruefen', 'db', 'tabellen', 'admin', 'abschluss'):
        req = urllib.request.Request(f'{BASIS}/einrichtung.php?schritt={schritt}', data=json.dumps(konto).encode(),
                                     headers={'Content-Type': 'application/json', 'X-CSRF-Token': csrf})
        try:
            a = json.loads(op.open(req, timeout=180).read() or b'{}')
        except urllib.error.HTTPError as e:
            a = json.loads(e.read() or b'{}')
        if not a.get('ok'):
            raise RuntimeError(f'Einrichtung, Schritt {schritt}: {json.dumps(a)[:300]}')
    melden('notice', 'Konto', 'Admin über die Einrichtungsseite mit dem Code vom Stick angelegt')
    tok = holen('/api/v1/auth/token', {'benutzername': 'testadmin', 'passwort': 'Test-Passwort-2026', 'geraet_name': 'CI'}).get('token')
    if not tok:
        raise RuntimeError('Anmeldung mit dem neuen Konto schlägt fehl')

    def api(pfad, daten=None, zeit=60):
        req = urllib.request.Request(BASIS + '/api/v1' + pfad, data=json.dumps(daten).encode() if daten is not None else None,
                                     headers={'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=zeit) as r:
                return json.loads(r.read() or b'{}')
        except urllib.error.HTTPError as e:
            if e.code >= 500:
                raise   # vorübergehend (warten() versucht es weiter)
            raise RuntimeError(f'{pfad}: HTTP {e.code} {e.read()[:300]!r}')

    try:
        vorher = api('/admin/geraet/usb')
    except RuntimeError as e:
        if 'HTTP 404' in str(e) or 'HTTP 405' in str(e):   # Amberwave-Paket auf dem Stick ist älter als dieses Image (vor beta.37)
            melden('warning', 'USB-Stick', 'übersprungen – das Amberwave-Paket auf dem Stick kennt „Vom Stick übernehmen“ noch nicht')
            return
        raise
    if vorher.get('sticks'):
        raise RuntimeError('Ohne Musik-Stick meldet das Gerät schon einen: ' + json.dumps(vorher)[:300])
    img = musikstick()
    r = q.rufen('blockdev-add', **{'driver': 'raw', 'node-name': 'musikstick', 'file': {'driver': 'file', 'filename': img}})
    r2 = q.rufen('device_add', driver='usb-storage', drive='musikstick', id='musikgeraet', bus='xhci.0')
    if 'error' in r or 'error' in r2:
        raise RuntimeError(f'Stick einstecken (QMP): {r} {r2}')
    stick = warten(lambda: next((s for s in api('/admin/geraet/usb').get('sticks', []) if s.get('dateien')), None), 90, 'Der eingesteckte Musik-Stick wird nicht erkannt')
    if stick['dateien'] != 2 or stick['label'] != 'MUSIKSTICK':
        raise RuntimeError('Stick falsch gezählt (erwartet 2 Musikdateien, Systemordner nicht): ' + json.dumps(stick))
    melden('notice', 'USB-Stick', f"erkannt: „{stick['label']}“, {stick['dateien']} Musikdateien, {stick['bytes']} Bytes")
    foto(q, '4-musikstick')
    api('/admin/geraet/usb-uebernehmen', {'uuid': stick['uuid'], 'art': 'bibliothek'})
    def kopiert():
        k = api('/admin/geraet/usb').get('kopie', {})
        if k.get('stand') in ('fehler', 'abgebrochen'):
            raise RuntimeError('Kopieren: ' + json.dumps(k))
        return k if k.get('stand') == 'fertig' else None
    k = warten(kopiert, 120, 'Die Kopie vom Stick wird nicht fertig')
    if k.get('dateien') != 2 or k.get('danach') not in ('scan', 'scan_spaeter'):
        raise RuntimeError('Kopie unvollständig oder Einlesen nicht angestoßen: ' + json.dumps(k))
    melden('notice', 'Übernehmen', f"{k['dateien']} Musikdateien nach „{k['ordner']}“ kopiert, Einlesen angestoßen ({k['danach']})")
    a = warten(lambda: (api('/suche?q=' + urllib.parse.quote('Eins')).get('tracks') or None), 240, 'Die Musik vom Stick taucht nach dem Einlesen nicht in der Bibliothek auf')
    melden('notice', 'Bibliothek', f"eingelesen: {len(a)} Treffer für „Eins“")
    api.tok = tok
    downloads_test(api)


def downloads_test(api):
    """SABnzbd und Prowlarr zuschalten (aus dem Internet), Amberwave verknüpft sich selbst; Zugang und Indexer werden
    wirklich an SABnzbd bzw. Prowlarr geprüft (beide gibt es hier nicht → abgelehnt mit deren Meldung)"""
    api('/admin/geraet/downloads-an', {})
    t0 = time.time()
    letzter = {}
    def laeuft():
        try:
            d = api('/admin/geraet/downloads')
        except Exception as e:
            letzter['d'] = repr(e)[:300]
            raise
        letzter['d'] = d
        if d.get('stand') == 'fehler':
            raise RuntimeError('Downloads einschalten: ' + json.dumps(d)[:400])
        return d if d.get('stand') == 'laeuft' else None
    try:
        d = warten(laeuft, 900, 'SABnzbd/Prowlarr laufen nach 15 Minuten nicht')
    except TimeoutError:
        print('Letzter Stand:', json.dumps(letzter.get('d'), ensure_ascii=False)[:600])
        try:
            req = urllib.request.Request(BASIS + '/api/v1/admin/geraet/protokoll', headers={'Authorization': 'Bearer ' + api.tok})
            text = urllib.request.urlopen(req, timeout=60).read().decode('utf-8', 'replace')
            for teil in text.split('===== ')[1:]:
                if teil.startswith(('Container', 'SABnzbd', 'Prowlarr', 'System')):
                    print('===== ' + teil[-6000:])
        except Exception as e:
            print('Protokoll nicht lesbar:', e)
        raise
    if not d.get('verknuepft') or d.get('server') != [] or d.get('indexer') != []:
        raise RuntimeError('Nicht verknüpft oder API-Schlüssel passen nicht: ' + json.dumps(d)[:400])
    melden('notice', 'Downloads', f'SABnzbd und Prowlarr laufen nach {time.time() - t0:.0f} s, Amberwave hat sich selbst verbunden')
    def abgelehnt(pfad, daten, erwartet):
        try:
            api(pfad, daten, 120)
        except RuntimeError as e:
            if 'HTTP 422' in str(e) and erwartet in str(e):
                return str(e)
            raise
        raise RuntimeError(f'{pfad}: hätte abgelehnt werden müssen')
    m = abgelehnt('/admin/geraet/downloads-server', {'host': 'news.amberwave-test.invalid', 'port': 563, 'ssl': True, 'benutzer': 'x', 'passwort': 'y', 'verbindungen': 8},
                  'Verbindung zum Usenet-Server')
    melden('notice', 'Usenet-Zugang', 'SABnzbd prüft und lehnt einen falschen Server ab: ' + m[m.find('klappt'):][:120])
    v = api('/admin/geraet/downloads/vorlagen', None, 120).get('vorlagen', [])
    bekannt = next((x for x in v if not x['allgemein'] and [f['name'] for f in x['felder']] == ['apiKey']), None)
    if len(v) < 10 or not bekannt or not any(x['allgemein'] for x in v):
        raise RuntimeError(f'Indexer-Liste von Prowlarr unvollständig ({len(v)}): ' + ' | '.join(f"{x['name']} {x['url']} {[f['name'] for f in x['felder']]}" for x in v)[:1500])
    tm = next((x for x in v if x['name'] == 'Treasure Maps'), None)
    if not tm or tm['url'] != 'https://treasure-maps.com' or [f['name'] for f in tm['felder']] != ['apiKey']:
        raise RuntimeError('Treasure Maps fehlt oder ist nicht vorausgefüllt: ' + json.dumps(tm))
    m = abgelehnt('/admin/geraet/downloads-indexer', {'vorlage': bekannt['schluessel'], 'werte': {'apiKey': 'falsch'}}, 'Prowlarr')
    melden('notice', 'Indexer', f"{len(v)} Usenet-Indexer aus Prowlarr; „{bekannt['name']}“ mit falschem Schlüssel abgelehnt: " + m[m.find('Prowlarr'):][:120])
    api('/admin/geraet/downloads-aus', {}, 120)
    if api('/admin/geraet/downloads').get('stand') != 'aus':
        raise RuntimeError('Ausschalten hat nicht geklappt')


vm = subprocess.Popen(['qemu-system-x86_64', '-machine', 'q35,accel=kvm,smm=on', '-global', 'driver=cfi.pflash01,property=secure,value=on', '-cpu', 'host', '-m', '4096', '-smp', '2',
    '-drive', 'if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd', '-drive', f'if=pflash,format=raw,file={AUS}/vars.fd',
    '-drive', f'if=none,id=ssd,file={AUS}/ssd.qcow2,format=qcow2', '-device', 'virtio-blk-pci,drive=ssd,bootindex=2',
    '-device', 'qemu-xhci,id=xhci', '-drive', f'if=none,id=stick,file={IMG},format=raw,snapshot=on', '-device', 'usb-storage,drive=stick,id=stickgeraet,bootindex=1',
    '-netdev', 'user,id=netz,hostfwd=tcp::8080-:80', '-device', 'virtio-net-pci,netdev=netz',
    '-display', 'none', '-vga', 'std', '-serial', f'file:{AUS}/seriell.log', '-qmp', f'unix:{QMP},server,nowait'])
q = Qmp()
t0 = time.time()
try:
    info = warten(lambda: holen('/api/info'), 300, 'Einrichtung antwortet nicht')
    if not info.get('secure_boot'):
        raise RuntimeError('Secure Boot ist im Live-System nicht aktiv')
    melden('notice', 'Live-System', f'Einrichtung nach {int(time.time() - t0)} s erreichbar, Secure Boot an · Platten: ' + ', '.join(f"{p['name']} {p['groesse'] // 2**30} GB {p['art']}" for p in info['platten']))
    time.sleep(3); foto(q, '1-live-konsole')
    ziel = next(p for p in info['platten'] if p['name'].startswith('vd'))
    # ohne und mit falschem Einrichtungscode darf nichts passieren
    for falsch in ('', 'AAAA2222'):
        r = holen('/api/installieren', {'platte': ziel['name'], 'name': 'wohnzimmer', 'kanal': KANAL, 'musik': {'art': 'intern'}, 'zeitzone': 'Europe/Berlin'}, code=falsch)
        if r.get('ok') or r.get('fehler') != 'code':
            raise RuntimeError(f'Installation ohne gültigen Einrichtungscode nicht abgelehnt: {json.dumps(r)}')
    melden('notice', 'Einrichtungscode', 'ohne und mit falschem Code abgelehnt')
    r = holen('/api/installieren', {'platte': ziel['name'], 'name': 'wohnzimmer', 'kanal': KANAL, 'musik': {'art': 'intern'}, 'zeitzone': 'Europe/Berlin'})
    if not r.get('ok'):
        raise RuntimeError('Installation abgelehnt: ' + json.dumps(r))
    t1 = time.time()
    def fertig():
        s = holen('/api/stand')
        if s.get('fehler'):
            raise SystemExit('Installation fehlgeschlagen: ' + s['fehler'])
        return s if s.get('fertig') else None
    try:
        warten(fertig, 900, 'Installation wird nicht fertig')
    except SystemExit as e:
        melden('error', 'Installation', str(e))
        try:
            z = holen('/api/protokoll').get('zeilen', [])[-25:]
            print('::error title=Protokoll der Installation::' + '%0A'.join(x.replace('%', '%25')[:200] for x in z), flush=True)
        except Exception:
            pass
        raise
    melden('notice', 'Installation', f'fertig nach {int(time.time() - t1)} s')
    foto(q, '2-installiert')
    # „Jetzt neu starten“ mit noch steckendem Stick: die Firmware muss trotzdem von der SSD starten (BootNext)
    holen('/api/neustart', {})
    t2 = time.time()
    def weg():
        try:
            holen('/api/info', zeit=3); return None
        except Exception:
            return True
    warten(weg, 120, 'Das Gerät startet nach dem Abziehen des Sticks nicht neu')
    melden('notice', 'Neustart', f'{int(time.time() - t2)} s nach „Jetzt neu starten“ (Stick steckt noch)')
    status_gesehen = []
    def bereit():
        log = open(os.path.join(AUS, 'seriell.log'), errors='replace').read()
        if log.count('Docker startet') > 120:
            raise RuntimeError('Docker kommt nicht hoch')
        x = holen('/api/v1/ping')
        if x.get('einrichtung'):
            raise RuntimeError('Nach dem Neustart läuft wieder die Einrichtung vom Stick – die Firmware hat nicht von der SSD gestartet')
        if x.get('app') == 'amberwave-os' and not status_gesehen:
            status_gesehen.append(int(time.time() - t2))
            if x.get('name') != 'wohnzimmer':
                raise RuntimeError(f"Das Gerät heißt nach der Installation „{x.get('name')}“ statt „wohnzimmer“")
        return x if x.get('app') == 'amberwave' else None
    j = warten(bereit, 1500, 'Amberwave antwortet nach dem Neustart nicht')
    melden('notice', 'Erster Start', f"Amberwave {j.get('version')} antwortet {int(time.time() - t2)} s nach dem Neustart (inkl. Laden des Containers)"
           + (f", Statusseite auf Port 80 schon nach {status_gesehen[0]} s, Gerätename „wohnzimmer“ übernommen" if status_gesehen else ', Statusseite nicht gesehen'))
    log = open(os.path.join(AUS, 'seriell.log'), errors='replace').read()
    if 'Paket vom Stick geladen' in log:
        melden('notice', 'Amberwave-Paket', 'vom Stick ausgepackt – nach der Installation nichts aus dem Internet geladen')
    else:
        raise RuntimeError('Amberwave wurde nicht aus dem Paket vom Stick geladen' + (' (stattdessen aus dem Internet)' if 'wird geladen' in log else ''))
    time.sleep(5); foto(q, '3-amberwave-laeuft')
    with urllib.request.urlopen(BASIS + '/', timeout=10) as r:
        melden('notice', 'Weboberfläche', f'{r.status} {r.geturl().replace(BASIS, "")}')
    usb_test(q)
except Exception as e:
    melden('error', 'VM-Test', f'{type(e).__name__}: {e}')
    try:   # die letzten Zeilen der seriellen Konsole als Anmerkung (Logs des Laufs sind sonst nur im Browser zu sehen)
        alle = [z for z in open(os.path.join(AUS, 'seriell.log'), errors='replace').read().replace('\r', '').splitlines() if z.strip()]
        wichtig = [z for z in alle if 'Docker startet' not in z and any(w in z for w in ('docker', 'Docker', 'containerd', 'FAILED', 'level=', 'error', 'Error', 'amberwave]', 'start.sh['))]
        zeilen = (wichtig[-60:] or alle[-45:])
        print('::error title=Konsole des Geräts::' + '%0A'.join(z.replace('%', '%25')[:180] for z in zeilen), flush=True)
    except Exception:
        pass
    try: foto(q, '9-fehler')
    except Exception: pass
    vm.kill()
    sys.exit(1)
finally:
    try: q.rufen('quit')
    except Exception: pass
    vm.wait(timeout=30)
