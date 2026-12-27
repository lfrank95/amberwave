<?php
declare(strict_types=1);

/**
 * Amberwave OS: SABnzbd und Prowlarr auf dem Gerät (Einstellungen › Usenet & Indexer).
 *
 * Der Gerätedienst lädt und startet beide Container (nur am Gerät erreichbar, 127.0.0.1) und vergibt die API-Schlüssel.
 * Amberwave trägt sich selbst als Standard-Downloadclient und -Suchanbieter ein. Einzutragen bleibt nur:
 *  - der Usenet-Zugang (geht über die SABnzbd-API an SABnzbd; vorher wird die Verbindung getestet)
 *  - die Indexer (aus der Liste von Prowlarr gewählt, nur API-Schlüssel o. Ä.; vorher von Prowlarr getestet)
 * Schlüssel und Passwörter gehen nie zurück an den Browser.
 */

require_once __DIR__ . '/os_geraet.php';
require_once __DIR__ . '/downloads.php';

const OSDL_VERBINDUNGEN = 8;

/**
 * Newznab-Indexer, die Prowlarr (noch) nicht kennt – erscheinen in der Liste wie die eingebauten, nur mit API-Schlüssel
 * auszufüllen (gebaut aus Prowlarrs „Generic Newznab“). Fällt weg, sobald Prowlarr die Adresse selbst mitbringt.
 */
const OSDL_EIGENE_INDEXER = [
    ['name' => 'Treasure Maps', 'url' => 'https://treasure-maps.com', 'api' => '/api'],   // ehemals SceneNZBs, deutschsprachig
];

/** Stand vom Gerätedienst (mit Schlüsseln – nur für den Server) */
function osdl_geraet(): array
{
    static $s = null;
    return $s ??= os_geraet_anfrage('GET', '/downloads', null, false, 20);
}

/** GET /admin/geraet/downloads */
function osdl_stand(): array
{
    if (!os_geraet_aktiv()) {
        return ['os' => false];
    }
    $s = osdl_geraet();
    if (($s['fehler'] ?? '') === 'unbekannt') {
        return ['os' => true, 'stand' => 'veraltet'];   // Gerätedienst vor beta.37: kennt /downloads noch nicht
    }
    $aus = ['os' => true, 'an' => !empty($s['an']), 'stand' => (string) ($s['stand'] ?? 'aus'), 'prozent' => (int) ($s['prozent'] ?? 0),
        'fehler' => (string) ($s['fehler'] ?? ''), 'dienste' => $s['dienste'] ?? null, 'verknuepft' => false, 'server' => null, 'indexer' => null];
    if ($aus['stand'] !== 'laeuft') {
        return $aus;
    }
    $aus['verknuepft'] = osdl_verknuepfen($s);
    try {
        $aus['server'] = osdl_server_liste();
    } catch (Throwable $e) {
        $aus['server_fehler'] = $e->getMessage();
    }
    try {
        $aus['indexer'] = osdl_indexer_liste();
    } catch (Throwable $e) {
        $aus['indexer_fehler'] = $e->getMessage();
    }
    return $aus;
}

/**
 * Amberwave als Standard-Client/-Suchanbieter auf die Dienste des Geräts stellen – einmal je Schlüsselpaar
 * (wer danach etwas umstellt oder Usenet ausschaltet, bekommt es nicht bei jedem Blick zurückgedreht).
 * true, wenn der Standard gerade auf das Gerät zeigt.
 */
function osdl_verknuepfen(array $s): bool
{
    $k = $s['schluessel'] ?? [];
    $a = $s['adressen'] ?? [];
    if (empty($k['sab']) || empty($k['prowlarr']) || empty($a['sabnzbd']) || empty($a['prowlarr'])) {
        return false;
    }
    $marke = hash('sha256', $k['sab'] . '|' . $k['prowlarr']);
    if (einstellung('os_downloads_verknuepft') !== $marke) {
        foreach ([
            'sabnzbd_url' => $a['sabnzbd'], 'sabnzbd_api_key' => $k['sab'], 'sabnzbd_api_pfad' => '/api', 'sabnzbd_kategorie' => 'music',
            'sabnzbd_import_ordner' => (string) ($s['ordner'] ?? 'fertig/musik'), 'sabnzbd_name' => 'SABnzbd',
            'prowlarr_url' => $a['prowlarr'], 'prowlarr_api_key' => $k['prowlarr'], 'prowlarr_name' => 'Prowlarr', 'prowlarr_aktiv' => '1',
            'prowlarr_client' => '0', 'usenet_aktiv' => '1',
        ] as $n => $w) {
            einstellung_setzen($n, $w);
        }
        einstellung_setzen('os_downloads_verknuepft', $marke);
    }
    return rtrim(einstellung('sabnzbd_url'), '/') === $a['sabnzbd'] && rtrim(einstellung('prowlarr_url'), '/') === $a['prowlarr'];
}

function osdl_bereit(): array
{
    $s = osdl_geraet();
    if (($s['stand'] ?? '') !== 'laeuft' || empty($s['schluessel']['sab'])) {
        throw new ApiFehler(t('SABnzbd und Prowlarr laufen auf diesem Gerät noch nicht.'), 409);
    }
    return $s;
}

/** SABnzbd des Geräts direkt (unabhängig davon, worauf der Standard-Client gerade zeigt) */
function osdl_sab(array $param, int $zeit = 20): array
{
    $s = osdl_bereit();
    $url = $s['adressen']['sabnzbd'] . '/api?' . http_build_query(['output' => 'json', 'apikey' => $s['schluessel']['sab']] + $param);
    $r = dl_http_viele([['url' => $url, 'timeout' => $zeit]])[0];
    if (isset($r['fehler'])) {
        throw new ApiFehler('SABnzbd: ' . $r['fehler'], 502);
    }
    $j = json_decode((string) $r['body'], true);
    if (!is_array($j)) {
        throw new ApiFehler(t('SABnzbd antwortet unerwartet (HTTP {status}).', ['status' => $r['status']]), 502);
    }
    if (isset($j['error']) && is_string($j['error']) && $j['error'] !== '') {
        throw new ApiFehler('SABnzbd: ' . $j['error'], 502);
    }
    return $j;
}

/** Prowlarr des Geräts: [Status, JSON] */
function osdl_prowlarr(string $methode, string $pfad, ?array $daten = null, int $zeit = 30): array
{
    $s = osdl_bereit();
    $ch = curl_init($s['adressen']['prowlarr'] . $pfad);
    $kopf = ['X-Api-Key: ' . $s['schluessel']['prowlarr'], 'Accept: application/json'];
    if ($daten !== null) {
        $kopf[] = 'Content-Type: application/json';
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($daten, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    }
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => $zeit, CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_HTTPHEADER => $kopf, CURLOPT_CUSTOMREQUEST => $methode]);
    $roh = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    if ($roh === false || $status === 0) {
        throw new ApiFehler(t('Prowlarr antwortet nicht – startet es noch?'), 502);
    }
    return [$status, json_decode((string) $roh, true)];
}

// ---------- Usenet-Zugang (SABnzbd) ----------

function osdl_server_liste(): array
{
    $j = osdl_sab(['mode' => 'get_config', 'section' => 'servers']);
    $aus = [];
    foreach ((array) ($j['config']['servers'] ?? []) as $sv) {
        $aus[] = ['name' => (string) ($sv['name'] ?? ''), 'host' => (string) ($sv['host'] ?? ''), 'port' => (int) ($sv['port'] ?? 0),
            'ssl' => !empty($sv['ssl']), 'benutzer' => (string) ($sv['username'] ?? ''), 'verbindungen' => (int) ($sv['connections'] ?? 0),
            'an' => !empty($sv['enable'])];
    }
    return $aus;
}

/** Usenet-Zugang testen und speichern. Leeres Passwort beim Bearbeiten = gespeichertes bleibt. */
function osdl_server_speichern(array $admin): array
{
    $host = strtolower(trim((string) api_wert('host')));
    $port = (int) api_wert('port', 563);
    $ssl = (bool) api_wert('ssl', true);
    $benutzer = trim((string) api_wert('benutzer'));
    $passwort = (string) api_wert('passwort');
    $verb = max(1, min(100, (int) api_wert('verbindungen', OSDL_VERBINDUNGEN)));
    $alt = trim((string) api_wert('alt'));   // Name des bearbeiteten Eintrags
    if (!preg_match('/^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/', $host)) {
        throw new ApiFehler(t('Bitte die Serveradresse des Usenet-Anbieters angeben, z. B. news.anbieter.de.'), 422);
    }
    if ($port < 1 || $port > 65535) {
        throw new ApiFehler(t('Ungültiger Port.'), 422);
    }
    $vorhanden = $alt !== '' && in_array($alt, array_column(osdl_server_liste(), 'name'), true);
    if ($passwort === '' && !$vorhanden) {
        throw new ApiFehler(t('Bitte Benutzername und Passwort des Usenet-Zugangs angeben.'), 422);
    }
    $param = ['host' => $host, 'port' => $port, 'ssl' => $ssl ? 1 : 0, 'username' => $benutzer, 'connections' => $verb];
    // erst testen (blockiert, bis der Server geantwortet hat); „*****“ = gespeichertes Passwort des Eintrags $alt
    $test = osdl_sab(['mode' => 'config', 'name' => 'test_server', 'password' => $passwort !== '' ? $passwort : '*****', 'server' => $vorhanden ? $alt : ''] + $param, 60);
    $ok = $test['value']['result'] ?? false;
    if ($ok !== true) {
        throw new ApiFehler(t('Verbindung zum Usenet-Server klappt nicht: {meldung}', ['meldung' => strip_tags((string) ($test['value']['message'] ?? '?'))]), 422);
    }
    $speichern = ['mode' => 'set_config', 'section' => 'servers', 'keyword' => $vorhanden ? $alt : $host, 'enable' => 1, 'displayname' => $host] + $param;
    if ($passwort !== '') {
        $speichern['password'] = $passwort;
    }
    osdl_sab($speichern);
    log_sicherheitsereignis((int) $admin['id'], 'geraet_usenet_server', $host);
    return ['ok' => true, 'meldung' => strip_tags((string) ($test['value']['message'] ?? '')), 'server' => osdl_server_liste()];
}

function osdl_server_weg(array $admin): array
{
    $name = (string) api_wert('name');
    if (!in_array($name, array_column(osdl_server_liste(), 'name'), true)) {
        throw new ApiFehler(t('Diesen Zugang gibt es nicht.'), 404);
    }
    osdl_sab(['mode' => 'del_config', 'section' => 'servers', 'keyword' => $name]);
    log_sicherheitsereignis((int) $admin['id'], 'geraet_usenet_server_weg', $name);
    return ['ok' => true, 'server' => osdl_server_liste()];
}

// ---------- Indexer (Prowlarr) ----------

function osdl_indexer_liste(): array
{
    [$st, $j] = osdl_prowlarr('GET', '/api/v1/indexer');
    if ($st !== 200 || !is_array($j)) {
        throw new ApiFehler(t('Prowlarr antwortet unerwartet (HTTP {status}).', ['status' => $st]), 502);
    }
    $aus = [];
    foreach ($j as $i) {
        if (($i['protocol'] ?? '') !== 'usenet') {
            continue;
        }
        $url = '';
        foreach ((array) ($i['fields'] ?? []) as $f) {
            if (($f['name'] ?? '') === 'baseUrl') {
                $url = (string) ($f['value'] ?? '');
            }
        }
        $aus[] = ['id' => (int) $i['id'], 'name' => (string) ($i['name'] ?? ''), 'an' => !empty($i['enable']), 'url' => $url];
    }
    return $aus;
}

/** Usenet-Indexer, die Prowlarr kennt (Vorlagen samt Voreinstellungen), flach – zwischengespeichert für einen Tag */
function osdl_vorlagen_roh(): array
{
    $datei = konfig()['pfade']['cache'] . '/prowlarr-vorlagen-3.json';
    $c = @json_decode((string) @file_get_contents($datei), true);
    if (is_array($c) && ($c['zeit'] ?? 0) > time() - 86400 && !empty($c['liste'])) {
        return $c['liste'];
    }
    [$st, $j] = osdl_prowlarr('GET', '/api/v1/indexer/schema', null, 60);
    if ($st !== 200 || !is_array($j)) {
        throw new ApiFehler(t('Prowlarr antwortet unerwartet (HTTP {status}).', ['status' => $st]), 502);
    }
    $liste = [];
    foreach ($j as $v) {
        if (($v['protocol'] ?? '') !== 'usenet') {
            continue;
        }
        $presets = $v['presets'] ?? [];
        unset($v['presets']);
        $liste[] = $v;   // die Vorlage selbst (bei Newznab: „eigene Adresse“ für Indexer, die Prowlarr nicht kennt)
        foreach ($presets as $p) {
            $p = array_replace($v, $p);
            unset($p['presets']);
            $liste[] = $p;
        }
    }
    $liste = array_merge($liste, osdl_eigene_vorlagen($liste));
    @file_put_contents($datei, json_encode(['zeit' => time(), 'liste' => $liste], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    return $liste;
}

/** OSDL_EIGENE_INDEXER als Prowlarr-Vorlagen: Kopie von „Generic Newznab“ mit fester Adresse */
function osdl_eigene_vorlagen(array $liste): array
{
    $basis = null;
    $bekannt = [];
    foreach ($liste as $v) {
        foreach ((array) ($v['fields'] ?? []) as $f) {
            if (($f['name'] ?? '') === 'baseUrl' && trim((string) ($f['value'] ?? '')) !== '') {
                $bekannt[] = strtolower(rtrim(preg_replace('#^https?://(www\.|api\.)?#i', '', (string) $f['value']), '/'));
            }
        }
        if (($v['implementation'] ?? '') === 'Newznab' && !$basis && osdl_ist_allgemein($v)) {
            $basis = $v;
        }
    }
    if (!$basis) {
        return [];
    }
    $aus = [];
    foreach (OSDL_EIGENE_INDEXER as $e) {
        if (in_array(strtolower(preg_replace('#^https?://(www\.|api\.)?#i', '', $e['url'])), $bekannt, true)) {
            continue;   // Prowlarr kennt ihn inzwischen selbst
        }
        $v = $basis;
        $v['name'] = $e['name'];
        $v['indexerUrls'] = [$e['url']];
        foreach ($v['fields'] as &$f) {
            if (($f['name'] ?? '') === 'baseUrl') {
                $f['value'] = $e['url'];
            } elseif (($f['name'] ?? '') === 'apiPath') {
                $f['value'] = $e['api'];
            }
        }
        unset($f);
        $aus[] = $v;
    }
    return $aus;
}

function osdl_ist_allgemein(array $v): bool
{
    foreach ((array) ($v['fields'] ?? []) as $f) {
        if (($f['name'] ?? '') === 'baseUrl' && trim((string) ($f['value'] ?? '')) !== '') {
            return false;
        }
    }
    return array_filter((array) ($v['indexerUrls'] ?? []), 'strlen') === [];
}

/** Was der Nutzer ausfüllen muss: Zugangsdaten und (bei allgemeinen Vorlagen) die Adresse */
function osdl_felder(array $v): array
{
    $aus = [];
    foreach ((array) ($v['fields'] ?? []) as $f) {
        $priv = (string) ($f['privacy'] ?? 'normal');
        $name = (string) ($f['name'] ?? '');
        if (($f['hidden'] ?? 'visible') === 'hidden') {
            continue;
        }
        $zugang = in_array($priv, ['apiKey', 'password', 'userName'], true);
        $adresse = $name === 'baseUrl' && trim((string) ($f['value'] ?? '')) === '';
        if ($zugang || $adresse) {
            $aus[] = ['name' => $name, 'label' => (string) ($f['label'] ?? $name), 'hilfe' => strip_tags((string) ($f['helpText'] ?? '')),
                'geheim' => in_array($priv, ['apiKey', 'password'], true), 'adresse' => $adresse];
        }
    }
    return $aus;
}

function osdl_vorlage_schluessel(array $v): string
{
    return substr(hash('sha256', ($v['implementation'] ?? '') . '|' . ($v['definitionName'] ?? '') . '|' . ($v['name'] ?? '')), 0, 16);
}

/** GET /admin/geraet/downloads/vorlagen */
function osdl_vorlagen(): array
{
    $aus = [];
    foreach (osdl_vorlagen_roh() as $v) {
        $url = '';
        foreach ((array) ($v['fields'] ?? []) as $f) {
            if (($f['name'] ?? '') === 'baseUrl') {
                $url = (string) ($f['value'] ?? '');
            }
        }
        $url = $url ?: (string) (array_values(array_filter((array) ($v['indexerUrls'] ?? []), 'strlen'))[0] ?? '');
        // ohne Adresse = allgemeine Vorlage („Generic Newznab“): Adresse trägt man selbst ein
        $aus[] = ['schluessel' => osdl_vorlage_schluessel($v), 'name' => (string) ($v['name'] ?? ''), 'url' => $url,
            'privat' => (string) ($v['privacy'] ?? ''), 'allgemein' => $url === '', 'felder' => osdl_felder($v)];
    }
    // bekannte Indexer alphabetisch, die allgemeinen Vorlagen (eigene Adresse) ans Ende
    usort($aus, static fn($a, $b) => ($a['allgemein'] <=> $b['allgemein']) ?: strnatcasecmp($a['name'], $b['name']));
    return ['vorlagen' => $aus];
}

function osdl_indexer_anlegen(array $admin): array
{
    $schluessel = (string) api_wert('vorlage');
    $werte = (array) api_wert('werte', []);
    $v = null;
    foreach (osdl_vorlagen_roh() as $x) {
        if (osdl_vorlage_schluessel($x) === $schluessel) {
            $v = $x;
            break;
        }
    }
    if (!$v) {
        throw new ApiFehler(t('Diesen Indexer kennt Prowlarr nicht (mehr). Bitte die Liste neu laden.'), 404);
    }
    $pflicht = array_column(osdl_felder($v), null, 'name');
    foreach ($v['fields'] as &$f) {
        $n = (string) ($f['name'] ?? '');
        if (isset($pflicht[$n])) {
            $w = trim((string) ($werte[$n] ?? ''));
            if ($w === '') {
                throw new ApiFehler(t('Bitte „{feld}“ ausfüllen.', ['feld' => $pflicht[$n]['label']]), 422);
            }
            if ($pflicht[$n]['adresse'] && !preg_match('#^https?://[^\s/$.?\#].[^\s]*$#i', $w)) {
                throw new ApiFehler(t('Die Adresse muss mit http:// oder https:// beginnen.'), 422);
            }
            $f['value'] = $w;
        }
    }
    unset($f);
    $name = trim((string) api_wert('name')) ?: (string) $v['name'];
    $v = array_replace($v, ['name' => mb_substr($name, 0, 80), 'enable' => true, 'redirect' => !empty($v['supportsRedirect']), 'appProfileId' => 1, 'priority' => 25, 'tags' => []]);
    unset($v['id']);
    [$st, $j] = osdl_prowlarr('POST', '/api/v1/indexer/test', $v, 60);
    if ($st >= 400) {
        throw new ApiFehler(t('Prowlarr kann den Indexer nicht erreichen: {meldung}', ['meldung' => osdl_prowlarr_fehler($j, $st)]), 422);
    }
    [$st, $j] = osdl_prowlarr('POST', '/api/v1/indexer', $v, 60);
    if ($st >= 400) {
        throw new ApiFehler(t('Prowlarr hat den Indexer nicht angelegt: {meldung}', ['meldung' => osdl_prowlarr_fehler($j, $st)]), 422);
    }
    log_sicherheitsereignis((int) $admin['id'], 'geraet_indexer', $name);
    return ['ok' => true, 'indexer' => osdl_indexer_liste()];
}

function osdl_prowlarr_fehler($j, int $st): string
{
    if (is_array($j)) {
        $m = [];
        foreach (array_is_list($j) ? $j : [$j] as $e) {
            if (is_array($e) && ($e['errorMessage'] ?? $e['message'] ?? '') !== '') {
                $m[] = (string) ($e['errorMessage'] ?? $e['message']);
            }
        }
        if ($m) {
            return implode(' · ', array_unique($m));
        }
    }
    return 'HTTP ' . $st;
}

function osdl_indexer_weg(array $admin): array
{
    $id = (int) api_wert('id');
    if (!in_array($id, array_column(osdl_indexer_liste(), 'id'), true)) {
        throw new ApiFehler(t('Diesen Indexer gibt es nicht.'), 404);
    }
    [$st] = osdl_prowlarr('DELETE', '/api/v1/indexer/' . $id);
    if ($st >= 400) {
        throw new ApiFehler(t('Prowlarr antwortet unerwartet (HTTP {status}).', ['status' => $st]), 502);
    }
    log_sicherheitsereignis((int) $admin['id'], 'geraet_indexer_weg', (string) $id);
    return ['ok' => true, 'indexer' => osdl_indexer_liste()];
}

function osdl_aktion(array $admin, string $aktion): array
{
    return match ($aktion) {
        'downloads-an' => os_geraet_anfrage('POST', '/downloads/an', []),
        'downloads-aus' => (function () use ($admin) {
            $r = os_geraet_anfrage('POST', '/downloads/aus', [], false, 120);
            // der Standard zeigte auf das Gerät → Usenet aus, sonst liefe die Suche ins Leere
            if (str_starts_with(einstellung('sabnzbd_url'), 'http://127.0.0.1:')) {
                einstellung_setzen('usenet_aktiv', '0');
            }
            einstellung_setzen('os_downloads_verknuepft', '');
            log_sicherheitsereignis((int) $admin['id'], 'geraet_downloads_aus', '');
            return $r;
        })(),
        'downloads-server' => osdl_server_speichern($admin),
        'downloads-server-weg' => osdl_server_weg($admin),
        'downloads-indexer' => osdl_indexer_anlegen($admin),
        'downloads-indexer-weg' => osdl_indexer_weg($admin),
        default => throw new ApiFehler(t('Unbekannte Aktion.'), 404),
    };
}
