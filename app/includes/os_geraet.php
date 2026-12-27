<?php
declare(strict_types=1);
// Amberwave OS: Einstellungen des Geräts (Name im Netz, Netzwerk, Musikquelle, Updates, SSH, Strom) – die App selbst
// läuft im Container und spricht dafür mit dem Gerätedienst auf dem Gerät (os/…/geraet.py, nur 127.0.0.1).
// Den Schlüssel legt der Gerätedienst in /appdata ab. Außerhalb von Amberwave OS gibt es diesen Bereich nicht.
require_once __DIR__ . '/api.php';

function os_geraet_aktiv(): bool
{
    return getenv('AMBERWAVE_OS') === '1';
}

function os_geraet_url(): string
{
    return rtrim((string) (getenv('AMBERWAVE_GERAET_URL') ?: 'http://127.0.0.1:7699'), '/');
}

function os_geraet_schluessel(): string
{
    return trim((string) @file_get_contents((string) (getenv('AMBERWAVE_GERAET_SCHLUESSEL') ?: '/appdata/geraet.schluessel')));
}

/** Kanal des Geräts (latest | beta), wie ihn der Gerätedienst ablegt – null außerhalb von Amberwave OS */
function os_geraet_kanal(): ?string
{
    if (!os_geraet_aktiv()) {
        return null;
    }
    $k = trim((string) @file_get_contents((string) (getenv('AMBERWAVE_GERAET_KANAL') ?: '/appdata/geraet-kanal')));
    return in_array($k, ['latest', 'beta'], true) ? $k : null;
}

/** Anfrage an den Gerätedienst; JSON-Antwort als Array (bzw. Text bei $text) */
function os_geraet_anfrage(string $methode, string $pfad, ?array $daten = null, bool $text = false, int $zeit = 30): array|string
{
    if (!os_geraet_aktiv()) {
        throw new ApiFehler(t('Nur bei Amberwave OS.'), 404);
    }
    $ch = curl_init(os_geraet_url() . $pfad);
    $kopf = ['X-Amberwave-Geraet: ' . os_geraet_schluessel()];
    if ($methode === 'POST') {
        $kopf[] = 'Content-Type: application/json';
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($daten ?? new stdClass(), JSON_UNESCAPED_UNICODE));
    }
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => $zeit, CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_HTTPHEADER => $kopf,
        CURLOPT_CUSTOMREQUEST => $methode]);
    $roh = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    if ($roh === false || $status === 0) {
        throw new ApiFehler(t('Der Gerätedienst antwortet nicht. Hilft ein Neustart des Geräts?'), 503);
    }
    if ($status === 403) {
        throw new ApiFehler(t('Der Gerätedienst hat die Anfrage abgelehnt (Schlüssel passt nicht).'), 503);
    }
    if ($text) {
        return (string) $roh;
    }
    $d = json_decode((string) $roh, true);
    if (!is_array($d)) {
        throw new ApiFehler(t('Unerwartete Antwort vom Gerätedienst.'), 502);
    }
    if ($status >= 500) {
        throw new ApiFehler(t('Fehler im Gerätedienst: {meldung}', ['meldung' => (string) ($d['meldung'] ?? '')]), 500);
    }
    return $d;
}

/** GET /admin/geraet */
function api_admin_os_geraet(): array
{
    require_once __DIR__ . '/updatecheck.php';
    $i = os_geraet_anfrage('GET', '/info');
    $i['app_version'] = app_version();
    $i['update'] = update_hinweis(false);
    $i['update_gesucht'] = update_zuletzt_gesucht() ? iso(date('Y-m-d H:i:s', update_zuletzt_gesucht())) : null;
    return $i;
}

/** POST /admin/geraet/{aktion} */
function api_admin_os_geraet_aktion(array $admin, string $aktion): array
{
    $erlaubt = ['name' => ['name'], 'netz' => ['art', 'adresse', 'praefix', 'router', 'dns'], 'netz-bestaetigen' => [],
        'musik' => ['art', 'uuid', 'nur_lesen', 'pfad', 'benutzer', 'passwort'], 'musik-pruefen' => ['pfad', 'benutzer', 'passwort'],
        'kanal' => ['kanal'], 'wlan' => ['ssid', 'passwort'], 'wlan-suchen' => [], 'wlan-vergessen' => [], 'sicherheitsupdates' => ['an'], 'ssh' => ['an', 'schluessel'], 'strom' => ['aktion']];
    if ($aktion === 'usb-uebernehmen') {
        return os_usb_uebernehmen($admin, (string) api_wert('uuid'), (string) api_wert('art'));
    }
    if (str_starts_with($aktion, 'downloads-')) {
        require_once __DIR__ . '/os_downloads.php';
        return osdl_aktion($admin, $aktion);
    }
    if ($aktion === 'usb-abbrechen') {
        return os_geraet_anfrage('POST', '/usb/abbrechen', []);
    }
    if (!isset($erlaubt[$aktion])) {
        throw new ApiFehler(t('Unbekannte Aktion.'), 404);
    }
    $daten = [];
    foreach ($erlaubt[$aktion] as $k) {
        if (array_key_exists($k, api_eingabe())) {
            $daten[$k] = api_wert($k);
        }
    }
    if ($aktion === 'ssh' && !empty($daten['an'])) {
        // Zugang zum Gerät selbst: nur mit dem Passwort des Admins (eine offene Sitzung allein reicht nicht)
        require_once __DIR__ . '/einrichtung.php';
        datenbank_admin_bestaetigen($admin);
    }
    $r = os_geraet_anfrage('POST', '/' . str_replace('-', '/', $aktion), $daten, false, $aktion === 'musik' ? 170 : ($aktion === 'wlan-suchen' ? 60 : 30));
    if (!empty($r['ok']) && in_array($aktion, ['name', 'netz', 'musik', 'kanal', 'sicherheitsupdates', 'ssh', 'strom', 'wlan', 'wlan-vergessen'], true)) {
        $was = match ($aktion) {
            'name' => (string) ($r['name'] ?? ''),
            'netz' => (string) ($daten['art'] ?? '') . ' ' . (string) ($daten['adresse'] ?? ''),
            'musik' => (string) ($daten['art'] ?? '') . ' ' . (string) ($daten['pfad'] ?? ''),
            'kanal' => (string) ($daten['kanal'] ?? ''),
            'wlan' => (string) ($daten['ssid'] ?? ''),
            'wlan-vergessen' => '',
            'strom' => (string) ($daten['aktion'] ?? ''),
            default => !empty($daten['an']) ? 'an' : 'aus',
        };
        log_sicherheitsereignis((int) $admin['id'], 'geraet_' . $aktion, trim($was));
    }
    if (!empty($r['ok']) && $aktion === 'kanal') {
        @unlink(rtrim((string) konfig()['pfade']['cache'], '/') . '/update_stand.json');
    }
    return $r;
}

/** GET /admin/geraet/protokoll – Datei für die Fehlersuche */
function api_admin_os_geraet_protokoll(): void
{
    $text = (string) os_geraet_anfrage('GET', '/protokoll', null, true, 40);
    header('Content-Type: text/plain; charset=utf-8');
    header('Content-Disposition: attachment; filename="amberwave-os-protokoll-' . date('Y-m-d-His') . '.txt"');
    header('Cache-Control: no-store');
    echo $text;
    exit;
}

// ---------- USB-Stick: Musik übernehmen ----------
// Der Gerätedienst zählt angesteckte USB-Sticks und kopiert ihre Musik in den Musikordner. Danach liest die App ein:
// „bibliothek“ → Ordner USB-Import/…, Einlesen + Erkennung (Tags, ohne Anhaltspunkt AcoustID) + was die Automatik sonst
// macht; „sortieren“ → Eingang des Sortier-Assistenten, dort startet gleich die Analyse am Klang.

const OS_USB_ORDNER = 'USB-Import';

/** GET /admin/geraet/usb – Sticks und Stand der Kopie; schließt eine fertige Kopie ab (Einlesen/Analyse anstoßen) */
function os_usb_stand(): array
{
    if (!os_geraet_aktiv()) {
        return ['sticks' => [], 'kopie' => ['stand' => 'aus'], 'os' => false];
    }
    $r = os_geraet_anfrage('GET', '/usb', null, false, 40);
    $k = is_array($r['kopie'] ?? null) ? $r['kopie'] : ['stand' => 'aus'];
    if (($k['stand'] ?? '') === 'fertig' && (string) ($k['id'] ?? '') !== '' && einstellung('usb_kopie_erledigt') !== (string) $k['id']) {
        einstellung_setzen('usb_kopie_erledigt', (string) $k['id']);
        einstellung_setzen('usb_kopie_laeuft', '0');
        $k['danach'] = os_usb_danach($k);
        einstellung_setzen('usb_kopie_danach', $k['danach']);
    } elseif (($k['stand'] ?? '') === 'fertig') {
        $k['danach'] = einstellung('usb_kopie_danach'); // schon abgeschlossen (z. B. vom Zeitplan) – nur anzeigen
    } elseif (in_array($k['stand'] ?? '', ['fehler', 'abgebrochen', 'aus'], true)) {
        einstellung_setzen('usb_kopie_laeuft', '0');
    }
    $r['kopie'] = $k;
    $r['os'] = true;
    $r['erkennung'] = os_usb_erkennung_bereit();
    return $r;
}

function os_usb_erkennung_bereit(): bool
{
    require_once __DIR__ . '/erkennung.php';
    return erk_bereit();
}

/** Nach der Kopie: einlesen bzw. Sortier-Analyse starten; liefert, was angestoßen wurde */
function os_usb_danach(array $k): string
{
    if (($k['art'] ?? '') === 'sortieren') {
        require_once __DIR__ . '/sortieren.php';
        try {
            srt_analyse_starten();
            return 'analyse';
        } catch (Throwable $e) {
            // ohne AcoustID-Schlüssel oder während des Einsortierens: die Dateien liegen im Eingang, Analyse von Hand
            return 'eingang';
        }
    }
    require_once __DIR__ . '/scanner.php';
    if (scan_laufend()) {
        einstellung_setzen('download_scan_noetig', '1'); // der Zeitplan liest ein, sobald der laufende Scan fertig ist
        return 'scan_spaeter';
    }
    scan_starten(false, null);
    return 'scan';
}

function os_usb_uebernehmen(array $admin, string $uuid, string $art): array
{
    $art = $art === 'sortieren' ? 'sortieren' : 'bibliothek';
    if ($art === 'sortieren') {
        require_once __DIR__ . '/sortieren.php';
        $ziel = srt_eingang();
    } else {
        $ziel = OS_USB_ORDNER;
    }
    $r = os_geraet_anfrage('POST', '/usb/uebernehmen', ['uuid' => $uuid, 'ziel' => $ziel, 'art' => $art], false, 60);
    if (empty($r['ok'])) {
        $f = (string) ($r['fehler'] ?? '');
        throw new ApiFehler(match ($f) {
            'weg' => t('Der USB-Stick ist nicht mehr da.'),
            'laeuft' => t('Es wird schon ein Stick kopiert.'),
            'nur_lesen' => t('Der Musikordner ist nur lesbar eingebunden – dorthin kann nichts kopiert werden.'),
            'platz' => t('Im Musikordner ist nicht genug Platz frei ({frei} frei, {bedarf} nötig).', ['frei' => os_usb_gb((int) ($r['frei'] ?? 0)), 'bedarf' => os_usb_gb((int) ($r['bedarf'] ?? 0))]),
            default => t('Kopieren konnte nicht starten ({grund}).', ['grund' => $f]),
        }, 409);
    }
    einstellung_setzen('usb_kopie_laeuft', '1');
    log_sicherheitsereignis((int) $admin['id'], 'geraet_usb_uebernehmen', $art . ' ' . (string) ($r['kopie']['label'] ?? ''));
    return $r;
}

function os_usb_gb(int $b): string
{
    return number_format($b / 1e9, 1, ',', '.') . ' GB';
}

