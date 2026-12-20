<?php
declare(strict_types=1);
// Liedtexte: aus .lrc-Dateien neben dem Titel, aus den Tags oder von LRCLIB (lrclib.net, frei und offen, ohne Schlüssel).
// Reihenfolge: Datei vor LRCLIB; von Hand Bearbeitetes oder Gesperrtes überschreibt nichts. LRCLIB passt nur, wenn die
// Dauer bis auf ±2 s stimmt (dort so festgelegt) – zusätzlich prüfen wir, ob der Text zur Länge passt, sonst „unsicher“.
// Abgelehnte LRCLIB-Einträge kommen auf eine Sperrliste je Titel und werden nie wieder geholt.
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/einstellungen.php';
require_once __DIR__ . '/musicbrainz.php';   // http_holen
require_once __DIR__ . '/schreibschutz.php';
require_once __DIR__ . '/plattform.php';

/** Adresse der LRCLIB-API (AW_LRCLIB_URL nur für Tests) */
function lt_lrclib_basis(): string
{
    return rtrim((string) (getenv('AW_LRCLIB_URL') ?: 'https://lrclib.net/api'), '/');
}

final class LtUeberlastet extends RuntimeException
{
}

/* ---------- LRC lesen und bauen ---------- */

/** Zeilen [[ms, text], …] aus LRC – null, wenn es kein synchroner Text ist (weniger als 3 Zeitstempel). Versteht [offset:±ms]
 *  und mehrere Zeitstempel je Zeile; Wort-Zeitstempel <mm:ss.xx> fallen weg. */
function lt_lrc_zeilen(string $text): ?array
{
    $versatz = 0;
    if (preg_match('/^\[offset:\s*([+-]?\d+)\s*\]/mi', $text, $m)) {
        $versatz = (int) $m[1];
    }
    $zeilen = [];
    foreach (preg_split('/\R/u', $text) ?: [] as $z) {
        if (!preg_match('/^((?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+)(.*)$/u', trim($z), $m)) {
            continue;
        }
        $inhalt = trim((string) preg_replace('/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/', '', $m[2]));
        preg_match_all('/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/', $m[1], $st, PREG_SET_ORDER);
        foreach ($st as $s) {
            $bruch = isset($s[3]) ? (int) str_pad($s[3], 3, '0') : 0;
            $zeilen[] = [max(0, (int) $s[1] * 60000 + (int) $s[2] * 1000 + $bruch - $versatz), $inhalt];
        }
    }
    if (count($zeilen) < 3) {
        return null;
    }
    usort($zeilen, static fn($a, $b) => $a[0] <=> $b[0]);
    return $zeilen;
}

function lt_lrc_bauen(array $zeilen): string
{
    return implode("\n", array_map(static function ($z) {
        $ms = (int) $z[0];
        return sprintf('[%02d:%02d.%02d] %s', intdiv($ms, 60000), intdiv($ms % 60000, 1000), intdiv($ms % 1000, 10), $z[1]);
    }, $zeilen));
}

/** Text ohne Zeitstempel (für synchrone Texte: nur die Zeilen) */
function lt_klartext(string $text): string
{
    $z = lt_lrc_zeilen($text);
    if ($z !== null) {
        return implode("\n", array_map(static fn($x) => $x[1], $z));
    }
    return trim((string) preg_replace('/^\[[a-z]+:[^\]]*\]\s*$/mi', '', $text));
}

/* ---------- Titel ---------- */

/** Was wir zum Suchen brauchen: Titel, Künstler, Album, Dauer, die Dateien (absolut) samt Tags */
function lt_track_info(int $id): ?array
{
    $t = db_zeile('SELECT t.id, t.titel, t.laenge_ms, COALESCE(c.anzeige, ce.anzeige, \'\') AS kuenstler, e.titel AS album, e.id AS edition_id, e.album_id
        FROM tracks t JOIN datentraeger d ON d.id = t.datentraeger_id JOIN editionen e ON e.id = d.edition_id
        LEFT JOIN credits c ON c.id = t.credit_id LEFT JOIN credits ce ON ce.id = e.credit_id WHERE t.id = :id', ['id' => $id]);
    if (!$t) {
        return null;
    }
    $wurzel = rtrim((string) konfig()['pfade']['musik'], '/');
    $dateien = [];
    foreach (db_alle('SELECT pfad, laenge_ms, tags_json FROM dateien WHERE track_id = :id AND fehler = \'\' ORDER BY id', ['id' => $id]) as $d) {
        $pfad = (string) $d['pfad'];
        $dateien[] = ['abs' => str_starts_with($pfad, '/') ? $pfad : $wurzel . '/' . $pfad, 'laenge_ms' => (int) $d['laenge_ms'],
            'tags' => json_decode((string) $d['tags_json'], true) ?: []];
    }
    $ms = (int) ($dateien[0]['laenge_ms'] ?? 0) ?: (int) $t['laenge_ms'];
    return ['id' => (int) $t['id'], 'titel' => (string) $t['titel'], 'kuenstler' => (string) $t['kuenstler'], 'album' => (string) $t['album'],
        'album_id' => (int) $t['album_id'], 'dauer_s' => (int) round($ms / 1000), 'dateien' => $dateien];
}

/** .lrc neben der Datei oder ein Text in den Tags – ['text', 'quelle' => 'lrc'|'tag'] oder null */
function lt_lokal(array $info, ?string $eigene = null): ?array
{
    foreach ($info['dateien'] as $d) {
        $basis = preg_replace('/\.[^.\/]+$/', '', $d['abs']);
        foreach (['.lrc', '.LRC'] as $endung) {
            $f = $basis . $endung;
            if ($f !== $eigene && is_file($f) && filesize($f) > 10 && filesize($f) < 500000) {
                $text = trim((string) file_get_contents($f));
                if (!mb_check_encoding($text, 'UTF-8')) {
                    $text = (string) mb_convert_encoding($text, 'UTF-8', 'Windows-1252');
                }
                $text = (string) preg_replace('/^\xEF\xBB\xBF/', '', $text);
                if ($text !== '') {
                    return ['text' => $text, 'quelle' => 'lrc', 'datei' => $f];
                }
            }
        }
    }
    foreach ($info['dateien'] as $d) {
        $beste = null;
        foreach ($d['tags'] as $k => $werte) {
            if (!preg_match('/^(SYNCEDLYRICS|LYRICS|UNSYNCEDLYRICS)(?:[-_:].*)?$/i', (string) $k)) {
                continue;
            }
            $text = trim((string) (is_array($werte) ? ($werte[0] ?? '') : $werte));
            if (mb_strlen($text) < 20) {
                continue;
            }
            // ein synchroner Text schlägt einen ohne Zeiten
            if ($beste === null || (lt_lrc_zeilen($text) !== null && lt_lrc_zeilen($beste) === null)) {
                $beste = $text;
            }
        }
        if ($beste !== null) {
            return ['text' => $beste, 'quelle' => 'tag'];
        }
    }
    return null;
}

/** Passt der Text zur Länge des Titels? Liefert die Gründe, warum nicht (leer = passt) */
function lt_pruefen(string $text, int $dauer_s): array
{
    $gruende = [];
    $z = lt_lrc_zeilen($text);
    if ($z !== null && $dauer_s > 0) {
        $letzte = (int) ($z[count($z) - 1][0] / 1000);
        if ($letzte > $dauer_s + 5) {
            $gruende[] = 'zu_lang';
        } elseif ($dauer_s > 100 && $letzte < $dauer_s * 0.5) {
            $gruende[] = 'endet_frueh';
        }
    }
    $zeichen = mb_strlen(lt_klartext($text));
    if ($dauer_s > 60 && $zeichen < 60) {
        $gruende[] = 'sehr_kurz';
    } elseif ($dauer_s > 0 && $zeichen > $dauer_s * 40) {
        $gruende[] = 'sehr_lang';
    }
    return $gruende;
}

/* ---------- Speichern ---------- */

function lt_zeile(int $id): ?array
{
    return db_zeile('SELECT * FROM liedtexte WHERE track_id = :id', ['id' => $id]);
}

/**
 * Text speichern (die bisherige Fassung bleibt als „vorher“ zum Zurückholen). $art: 'sync'|'text' (aus dem Text bestimmt,
 * wenn null), 'ohne' (ohne Gesang) oder 'aus' (kein Text gewünscht).
 */
function lt_speichern(int $id, string $text, string $quelle, ?string $art = null, ?int $lrclib_id = null, array $gruende = [], ?bool $gesperrt = null): array
{
    $alt = lt_zeile($id);
    $art ??= lt_lrc_zeilen($text) !== null ? 'sync' : 'text';
    $vorher = $alt && in_array($alt['art'], ['sync', 'text'], true) ? json_encode(['text' => $alt['text'], 'art' => $alt['art'], 'quelle' => $alt['quelle'],
        'lrclib_id' => $alt['lrclib_id'], 'versatz_ms' => (int) $alt['versatz_ms']], JSON_UNESCAPED_UNICODE) : ($alt['vorher'] ?? null);
    db_tun('INSERT INTO liedtexte (track_id, art, text, quelle, lrclib_id, unsicher, gruende, gesperrt, versatz_ms, vorher)
        VALUES (:id, :art, :text, :quelle, :lid, :u, :g, :s, 0, :v)
        ON DUPLICATE KEY UPDATE versatz_ms = IF(text = VALUES(text), versatz_ms, 0), art = VALUES(art), text = VALUES(text), quelle = VALUES(quelle),
            lrclib_id = VALUES(lrclib_id), unsicher = VALUES(unsicher), gruende = VALUES(gruende), gesperrt = VALUES(gesperrt), vorher = VALUES(vorher)',
        ['id' => $id, 'art' => $art, 'text' => $text, 'quelle' => $quelle, 'lid' => $lrclib_id, 'u' => $gruende ? 1 : 0, 'g' => implode(',', $gruende),
            's' => $gesperrt ?? (bool) ($alt['gesperrt'] ?? false) ? 1 : 0, 'v' => $vorher]);
    db_tun('DELETE FROM liedtext_suche WHERE track_id = :id', ['id' => $id]);
    lt_datei_abgleichen($id);
    return lt_zeile($id) ?? [];
}

/* ---------- .lrc in den Musikordner ---------- */

/** .lrc neben die Datei schreiben bzw. eine selbst geschriebene wieder entfernen (nur, wenn erlaubt und unverändert) */
function lt_datei_abgleichen(int $id): void
{
    $z = lt_zeile($id);
    $soll = $z && $z['art'] !== 'ohne' && $z['art'] !== 'aus' && !(int) $z['unsicher'] && $z['quelle'] !== 'lrc' && einstellung('liedtext_dateien') === 'lrc' && musik_schreiben_erlaubt();
    $alt = $z['lrc_datei'] ?? null;
    try {
        if ($alt && is_file($alt) && sha1_file($alt) === $z['lrc_hash'] && (!$soll || $z['art'] === 'aus')) {
            musik_schreibschutz($alt);
            @unlink($alt);
            db_tun('UPDATE liedtexte SET lrc_datei = NULL, lrc_hash = NULL WHERE track_id = :id', ['id' => $id]);
            return;
        }
        if (!$soll) {
            return;
        }
        $info = lt_track_info($id);
        $erste = $info['dateien'][0]['abs'] ?? null;
        if (!$erste) {
            return;
        }
        $ziel = preg_replace('/\.[^.\/]+$/', '', $erste) . '.lrc';
        if (is_file($ziel) && $ziel !== $alt) {
            return;   // eine fremde .lrc rühren wir nicht an
        }
        if ($alt === $ziel && is_file($ziel) && sha1_file($ziel) !== $z['lrc_hash']) {
            return;   // inzwischen von Hand geändert
        }
        musik_schreibschutz($ziel);
        $inhalt = "[ti:{$info['titel']}]\n[ar:{$info['kuenstler']}]\n[al:{$info['album']}]\n[by:Amberwave]\n" . ((int) $z['versatz_ms'] ? '[offset:' . sprintf('%+d', (int) $z['versatz_ms']) . "]\n" : '') . $z['text'] . "\n";
        if (@file_put_contents($ziel, $inhalt) !== false) {
            db_tun('UPDATE liedtexte SET lrc_datei = :d, lrc_hash = :h WHERE track_id = :id', ['d' => $ziel, 'h' => sha1($inhalt), 'id' => $id]);
        }
    } catch (Throwable $e) {
        // nur lesen oder keine Rechte: der Text bleibt in der Datenbank
    }
}

/* ---------- LRCLIB ---------- */

/** Ein Aufruf bei LRCLIB: höchstens einer je Sekunde (alle Prozesse), Pause nach 429 (Retry-After) */
function lt_lrclib(string $pfad, array $param = []): array
{
    $datei = konfig()['pfade']['cache'] . '/tmp/lrclib.zustand';
    if (!is_dir(dirname($datei))) {
        @mkdir(dirname($datei), 0775, true);
    }
    $h = fopen($datei, 'c+');
    flock($h, LOCK_EX);
    $z = json_decode((string) stream_get_contents($h), true) ?: ['letzte' => 0.0, 'pause_bis' => 0.0];
    $jetzt = microtime(true);
    if ($z['pause_bis'] > $jetzt) {
        flock($h, LOCK_UN);
        fclose($h);
        throw new LtUeberlastet(t('LRCLIB ist gerade überlastet – Amberwave fragt in {s} s wieder.', ['s' => (int) ceil($z['pause_bis'] - $jetzt)]));
    }
    $warten = 1.0 - ($jetzt - (float) $z['letzte']);
    if ($warten > 0) {
        usleep((int) ($warten * 1000000));
    }
    $z['letzte'] = microtime(true);
    $schreiben = static function () use ($h, &$z): void {
        ftruncate($h, 0);
        rewind($h);
        fwrite($h, (string) json_encode($z));
        fflush($h);
    };
    $schreiben();
    flock($h, LOCK_UN);
    $url = lt_lrclib_basis() . $pfad . ($param ? '?' . http_build_query($param, '', '&', PHP_QUERY_RFC3986) : '');
    try {
        $r = http_holen($url, ['Accept: application/json', 'User-Agent: ' . amberwave_user_agent(false) . ' (https://github.com/lfrank95/amberwave)'], 20);
    } catch (MbFehler $e) {
        fclose($h);
        throw new LtUeberlastet(t('LRCLIB ist nicht erreichbar: {f}', ['f' => $e->getMessage()]));
    }
    if ($r['status'] === 429 || $r['status'] >= 500) {
        flock($h, LOCK_EX);
        $z['pause_bis'] = microtime(true) + min(900, max(30, (int) ($r['retry_after'] ?? 60)));
        $schreiben();
        flock($h, LOCK_UN);
        fclose($h);
        throw new LtUeberlastet(t('LRCLIB ist gerade überlastet (Status {s}).', ['s' => $r['status']]));
    }
    fclose($h);
    if ($r['status'] === 404) {
        return ['status' => 404];
    }
    $d = json_decode((string) $r['body'], true);
    if ($r['status'] !== 200 || !is_array($d)) {
        throw new LtUeberlastet(t('Unerwartete Antwort von LRCLIB (Status {s}).', ['s' => $r['status']]));
    }
    return ['status' => 200, 'daten' => $d];
}

function lt_abgelehnt(int $id): array
{
    return array_map('intval', array_column(db_alle('SELECT lrclib_id FROM liedtext_abgelehnt WHERE track_id = :id', ['id' => $id]), 'lrclib_id'));
}

/** Einen LRCLIB-Eintrag übernehmen (Prüfung, Sperrliste) – false, wenn er nicht taugt */
function lt_lrclib_uebernehmen(int $id, array $e, int $dauer_s, bool $von_hand = false): bool
{
    $lid = (int) ($e['id'] ?? 0);
    if (!$von_hand && in_array($lid, lt_abgelehnt($id), true)) {
        return false;
    }
    if (!empty($e['instrumental'])) {
        lt_speichern($id, '', 'lrclib', 'ohne', $lid);
        return true;
    }
    $text = trim((string) ($e['syncedLyrics'] ?? '')) ?: trim((string) ($e['plainLyrics'] ?? ''));
    if ($text === '') {
        return false;
    }
    lt_speichern($id, $text, 'lrclib', null, $lid, $von_hand ? [] : lt_pruefen($text, $dauer_s));
    return true;
}

/** Bei LRCLIB holen (passend nach Künstler, Titel, Album und Dauer). Nicht gefunden: nach einem Tag noch einmal, dann alle 30 Tage. */
function lt_lrclib_holen(array $info): bool
{
    $param = ['track_name' => $info['titel'], 'artist_name' => $info['kuenstler']];
    if ($info['album'] !== '') {
        $param['album_name'] = $info['album'];
    }
    if ($info['dauer_s'] > 0) {
        $param['duration'] = min(3600, $info['dauer_s']);
    }
    $r = lt_lrclib('/get', $param);
    if ($r['status'] === 200 && lt_lrclib_uebernehmen($info['id'], $r['daten'], $info['dauer_s'])) {
        return true;
    }
    db_tun('INSERT INTO liedtext_suche (track_id, versuche, naechster, letzter_status) VALUES (:id, 1, DATE_ADD(NOW(), INTERVAL 1 DAY), :s)
        ON DUPLICATE KEY UPDATE versuche = versuche + 1, naechster = DATE_ADD(NOW(), INTERVAL IF(versuche >= 2, 30, 1) DAY), letzter_status = VALUES(letzter_status), vorrang = 0',
        ['id' => $info['id'], 's' => (string) $r['status']]);
    return false;
}

/**
 * Liedtext eines Titels bereitstellen: vorhanden → so lassen (außer: eine .lrc ist neu dazugekommen), sonst aus der Datei,
 * sonst – wenn erlaubt und dran – von LRCLIB. $lrclib_jetzt: auch dann fragen, wenn der nächste Versuch noch nicht fällig ist.
 */
function lt_ermitteln(int $id, bool $online, bool $lrclib_jetzt = false): ?array
{
    $z = lt_zeile($id);
    if ($z && ((int) $z['gesperrt'] || $z['quelle'] === 'hand' || $z['art'] === 'aus')) {
        return $z;
    }
    $info = lt_track_info($id);
    if (!$info) {
        return $z;
    }
    // Datei vor LRCLIB – auch eine später dazugelegte oder geänderte .lrc ersetzt den gespeicherten Text (die von uns
    // selbst geschriebene .lrc zählt nicht)
    $lokal = lt_lokal($info, $z['lrc_datei'] ?? null);
    if ($lokal && (!$z || $z['text'] !== $lokal['text'])) {
        return lt_speichern($id, $lokal['text'], $lokal['quelle']);
    }
    if ($z || !$online || einstellung('liedtext_lrclib') !== '1') {
        return $z;
    }
    if (!$lrclib_jetzt && db_wert('SELECT 1 FROM liedtext_suche WHERE track_id = :id AND naechster > NOW()', ['id' => $id])) {
        return null;
    }
    lt_lrclib_holen($info);
    return lt_zeile($id);
}

/* ---------- Ausgabe ---------- */

function lt_objekt(?array $z, int $id): array
{
    if (!$z) {
        return ['track_id' => $id, 'art' => 'keiner', 'gesucht' => (bool) db_wert('SELECT 1 FROM liedtext_suche WHERE track_id = :id', ['id' => $id])];
    }
    $o = ['track_id' => $id, 'art' => $z['art'], 'quelle' => $z['quelle'], 'unsicher' => (bool) (int) $z['unsicher'], 'gruende' => array_values(array_filter(explode(',', (string) $z['gruende']))),
        'gesperrt' => (bool) (int) $z['gesperrt'], 'versatz_ms' => (int) $z['versatz_ms'], 'lrclib_id' => $z['lrclib_id'] !== null ? (int) $z['lrclib_id'] : null,
        'vorher' => $z['vorher'] !== null, 'datei' => $z['lrc_datei'] !== null, 'geaendert' => $z['geaendert_am'] ? date('c', (int) strtotime((string) $z['geaendert_am'])) : null];
    if ($z['art'] === 'sync') {
        $o['zeilen'] = lt_lrc_zeilen((string) $z['text']) ?? [];
    } elseif ($z['art'] === 'text') {
        $o['text'] = lt_klartext((string) $z['text']);
    }
    return $o;
}

/** GET /liedtext/{id} – für alle Angemeldeten; holt bei Bedarf gleich (einmal, beim Abspielen) */
function api_liedtext(int $id): array
{
    if (!db_wert('SELECT 1 FROM tracks WHERE id = :id', ['id' => $id])) {
        throw new ApiFehler(t('Titel nicht gefunden.'), 404);
    }
    try {
        $z = lt_ermitteln($id, true);
    } catch (LtUeberlastet $e) {
        $z = lt_zeile($id);
    }
    $o = lt_objekt($z, $id);
    if (!$z) {
        $o['online'] = einstellung('liedtext_lrclib') === '1';
    }
    return $o;
}

/* ---------- Verwaltung ---------- */

function lt_admin_rohtext(int $id): array
{
    $z = lt_zeile($id);
    $info = lt_track_info($id);
    return ['track' => $info ? ['titel' => $info['titel'], 'kuenstler' => $info['kuenstler'], 'album' => $info['album'], 'dauer_s' => $info['dauer_s']] : null,
        'roh' => $z ? (string) $z['text'] : '', 'abgelehnt' => count(lt_abgelehnt($id))] + lt_objekt($z, $id);
}

/** PUT /admin/liedtext/{id} – {text, gesperrt} von Hand */
function api_admin_liedtext_speichern(int $id): array
{
    $text = trim(str_replace("\r", '', (string) api_wert('text', '')));
    $gesperrt = (bool) api_wert('gesperrt', false);
    if ($text === '') {
        throw new ApiFehler(t('Der Text ist leer. Zum Entfernen „Text stimmt nicht …“ nehmen.'));
    }
    if (mb_strlen($text) > 60000) {
        throw new ApiFehler(t('Der Text ist zu lang.'));
    }
    lt_speichern($id, $text, 'hand', null, null, [], $gesperrt);
    return lt_admin_rohtext($id);
}

/** POST /admin/liedtext/{id}/einstellen – {versatz_ms?, gesperrt?, geprueft?} */
function api_admin_liedtext_einstellen(int $id): array
{
    if (!lt_zeile($id)) {
        throw new ApiFehler(t('Kein Liedtext gespeichert.'), 404);
    }
    if (api_wert('versatz_ms') !== null) {
        db_tun('UPDATE liedtexte SET versatz_ms = :v WHERE track_id = :id', ['v' => max(-30000, min(30000, (int) api_wert('versatz_ms'))), 'id' => $id]);
    }
    if (api_wert('gesperrt') !== null) {
        db_tun('UPDATE liedtexte SET gesperrt = :g WHERE track_id = :id', ['g' => api_wert('gesperrt') ? 1 : 0, 'id' => $id]);
    }
    if (api_wert('geprueft')) {
        db_tun('UPDATE liedtexte SET unsicher = 0, gruende = \'\' WHERE track_id = :id', ['id' => $id]);
    }
    lt_datei_abgleichen($id);
    return lt_admin_rohtext($id);
}

/** POST /admin/liedtext/{id}/falsch – {art: 'falsch' (anderer Text) | 'ohne' (ohne Gesang) | 'aus' (keinen)} */
function api_admin_liedtext_falsch(int $id): array
{
    lt_falsch($id, (string) api_wert('art', 'falsch'));
    return lt_admin_rohtext($id);
}

function lt_falsch(int $id, string $art): void
{
    $z = lt_zeile($id);
    if ($z && $z['lrclib_id'] !== null && $art !== 'ohne') {
        db_tun('INSERT IGNORE INTO liedtext_abgelehnt (track_id, lrclib_id) VALUES (:id, :l)', ['id' => $id, 'l' => (int) $z['lrclib_id']]);
    }
    if ($art === 'ohne' || $art === 'aus') {
        lt_speichern($id, '', 'hand', $art, null, [], true);
    } elseif ($z) {
        // verworfen: Text weg (bleibt als „vorher“), ungesperrt „aus“ – der Hintergrund lässt ihn in Ruhe, bis man selbst einen
        // anderen wählt oder „Bei LRCLIB suchen“ drückt (der abgelehnte bleibt dann außen vor)
        lt_speichern($id, '', 'hand', 'aus', null, [], false);
    }
}

/** POST /admin/liedtext/{id}/zurueck – vorige Fassung wiederherstellen */
function api_admin_liedtext_zurueck(int $id): array
{
    lt_zurueck($id);
    return lt_admin_rohtext($id);
}

function lt_zurueck(int $id): void
{
    $z = lt_zeile($id);
    $v = $z && $z['vorher'] ? json_decode((string) $z['vorher'], true) : null;
    if (!$v) {
        throw new ApiFehler(t('Es gibt keine vorige Fassung.'));
    }
    if ($v['lrclib_id'] ?? null) {
        db_tun('DELETE FROM liedtext_abgelehnt WHERE track_id = :id AND lrclib_id = :l', ['id' => $id, 'l' => (int) $v['lrclib_id']]);
    }
    lt_speichern($id, (string) $v['text'], (string) $v['quelle'], (string) $v['art'], isset($v['lrclib_id']) ? (int) $v['lrclib_id'] : null);
    db_tun('UPDATE liedtexte SET versatz_ms = :v WHERE track_id = :id', ['v' => (int) ($v['versatz_ms'] ?? 0), 'id' => $id]);
}

/** GET /admin/liedtext/{id}/treffer?q= – Stichwortsuche bei LRCLIB (bis 20), ohne abgelehnte, mit Dauer-Abweichung */
function api_admin_liedtext_treffer(int $id): array
{
    if (!lt_track_info($id)) {
        throw new ApiFehler(t('Titel nicht gefunden.'), 404);
    }
    try {
        return lt_treffer($id, trim((string) ($_GET['q'] ?? '')));
    } catch (LtUeberlastet $e) {
        throw new ApiFehler($e->getMessage(), 503);
    }
}

function lt_treffer(int $id, string $q = ''): array
{
    $info = lt_track_info($id);
    $r = lt_lrclib('/search', $q !== '' ? ['q' => $q] : ['track_name' => $info['titel'], 'artist_name' => $info['kuenstler']]);
    $weg = lt_abgelehnt($id);
    $treffer = [];
    foreach ($r['status'] === 200 ? $r['daten'] : [] as $e) {
        if (!is_array($e) || in_array((int) ($e['id'] ?? 0), $weg, true)) {
            continue;
        }
        $plain = trim((string) ($e['plainLyrics'] ?? '')) ?: lt_klartext((string) ($e['syncedLyrics'] ?? ''));
        $treffer[] = ['id' => (int) $e['id'], 'titel' => (string) ($e['trackName'] ?? ''), 'kuenstler' => (string) ($e['artistName'] ?? ''),
            'album' => (string) ($e['albumName'] ?? ''), 'dauer_s' => (int) round((float) ($e['duration'] ?? 0)), 'synchron' => trim((string) ($e['syncedLyrics'] ?? '')) !== '',
            'instrumental' => !empty($e['instrumental']), 'vorschau' => implode(' / ', array_slice(array_values(array_filter(array_map('trim', explode("\n", $plain)))), 0, 3)),
            'abweichung_s' => $info['dauer_s'] && !empty($e['duration']) ? (int) round((float) $e['duration'] - $info['dauer_s']) : null];
    }
    usort($treffer, static fn($a, $b) => [abs($a['abweichung_s'] ?? 999), !$a['synchron']] <=> [abs($b['abweichung_s'] ?? 999), !$b['synchron']]);
    return ['treffer' => $treffer, 'dauer_s' => $info['dauer_s'], 'abgelehnt' => count($weg)];
}

/** POST /admin/liedtext/{id}/nehmen – {lrclib_id} */
function api_admin_liedtext_nehmen(int $id): array
{
    try {
        lt_nehmen($id, (int) api_wert('lrclib_id', 0));
    } catch (LtUeberlastet $e) {
        throw new ApiFehler($e->getMessage(), 503);
    } catch (RuntimeException $e) {
        throw new ApiFehler($e->getMessage());
    }
    return lt_admin_rohtext($id);
}

/** Einen bestimmten LRCLIB-Eintrag von Hand übernehmen (auch einen früher abgelehnten) */
function lt_nehmen(int $id, int $lid): void
{
    $info = lt_track_info($id);
    if ($lid <= 0 || !$info) {
        throw new RuntimeException(t('Ungültige Auswahl.'));
    }
    $r = lt_lrclib('/get/' . $lid);
    if ($r['status'] !== 200 || !lt_lrclib_uebernehmen($id, $r['daten'], $info['dauer_s'], true)) {
        throw new RuntimeException(t('Dieser Eintrag hat keinen Text.'));
    }
    db_tun('DELETE FROM liedtext_abgelehnt WHERE track_id = :id AND lrclib_id = :l', ['id' => $id, 'l' => $lid]);
}

/** Zahlen für die Übersicht */
function lt_zahlen(): array
{
    $z = db_zeile("SELECT COUNT(*) AS titel, SUM(l.art = 'sync') AS sync, SUM(l.art = 'text') AS text, SUM(l.art = 'ohne') AS ohne, SUM(l.art = 'aus') AS aus,
            SUM(l.unsicher = 1 AND l.art IN ('sync', 'text')) AS pruefen
        FROM tracks t LEFT JOIN liedtexte l ON l.track_id = t.id WHERE EXISTS (SELECT 1 FROM dateien d WHERE d.track_id = t.id)") ?: [];
    $titel = (int) ($z['titel'] ?? 0);
    $da = (int) $z['sync'] + (int) $z['text'] + (int) $z['ohne'] + (int) $z['aus'];
    return ['titel' => $titel, 'sync' => (int) $z['sync'], 'text' => (int) $z['text'], 'ohne' => (int) $z['ohne'] + (int) $z['aus'],
        'fehlt' => max(0, $titel - $da), 'pruefen' => (int) $z['pruefen'], 'anteil' => $titel ? (int) round(100 * $da / $titel) : null, 'job' => lt_job_stand()];
}

/** GET /admin/liedtexte?filter=pruefen|fehlt|text|sync|ohne&seite=&q= */
function api_admin_liedtexte(): array
{
    $filter = (string) ($_GET['filter'] ?? 'pruefen');
    $wo = match ($filter) {
        'fehlt' => 'l.track_id IS NULL',
        'text' => "l.art = 'text'",
        'sync' => "l.art = 'sync'",
        'ohne' => "l.art IN ('ohne', 'aus')",
        default => "l.unsicher = 1 AND l.art IN ('sync', 'text')",
    };
    $p = [];
    $q = trim((string) ($_GET['q'] ?? ''));
    if ($q !== '') {
        $wo .= ' AND t.suchtext LIKE :q';
        $p['q'] = '%' . mb_strtolower($q) . '%';
    }
    $seite = max(0, (int) ($_GET['seite'] ?? 0));
    $zeilen = db_alle("SELECT t.id, t.titel, COALESCE(c.anzeige, ce.anzeige, '') AS kuenstler, e.titel AS album, e.album_id, l.art, l.quelle, l.unsicher, l.gruende, l.gesperrt,
            s.naechster, s.versuche
        FROM tracks t JOIN datentraeger d ON d.id = t.datentraeger_id JOIN editionen e ON e.id = d.edition_id
        LEFT JOIN credits c ON c.id = t.credit_id LEFT JOIN credits ce ON ce.id = e.credit_id
        LEFT JOIN liedtexte l ON l.track_id = t.id LEFT JOIN liedtext_suche s ON s.track_id = t.id
        WHERE EXISTS (SELECT 1 FROM dateien x WHERE x.track_id = t.id) AND {$wo}
        ORDER BY e.album_id DESC, d.pos, t.pos LIMIT 100 OFFSET " . ($seite * 100), $p);
    return ['filter' => $filter, 'seite' => $seite, 'titel' => array_map(static fn($r) => ['id' => (int) $r['id'], 'titel' => $r['titel'], 'kuenstler' => $r['kuenstler'],
        'album' => $r['album'], 'album_id' => (int) $r['album_id'], 'art' => $r['art'] ?? 'keiner', 'quelle' => $r['quelle'], 'unsicher' => (bool) (int) $r['unsicher'],
        'gruende' => array_values(array_filter(explode(',', (string) $r['gruende']))), 'gesperrt' => (bool) (int) $r['gesperrt'],
        'gesucht' => $r['versuche'] !== null, 'naechster' => $r['naechster'] ? date('c', (int) strtotime((string) $r['naechster'])) : null], $zeilen), 'zahlen' => lt_zahlen()];
}

/** POST /admin/liedtexte/holen – {track_ids:[…]} oder {album_id} oder {alle:true}: vorziehen und den Hintergrund anstoßen */
function api_admin_liedtexte_holen(): array
{
    $ids = array_values(array_filter(array_map('intval', (array) api_wert('track_ids', []))));
    if ($album = (int) api_wert('album_id', 0)) {
        $ids = array_map('intval', array_column(db_alle('SELECT t.id FROM tracks t JOIN datentraeger d ON d.id = t.datentraeger_id JOIN editionen e ON e.id = d.edition_id
            WHERE e.album_id = :a AND EXISTS (SELECT 1 FROM dateien x WHERE x.track_id = t.id)', ['a' => $album]), 'id'));
    }
    if (api_wert('alle')) {
        db_tun('UPDATE liedtext_suche SET naechster = NOW(), vorrang = 1');
    }
    foreach (array_slice($ids, 0, 5000) as $id) {
        db_tun('INSERT INTO liedtext_suche (track_id, versuche, naechster, letzter_status, vorrang) VALUES (:id, 0, NOW(), \'\', 1)
            ON DUPLICATE KEY UPDATE naechster = NOW(), vorrang = 1', ['id' => $id]);
    }
    if ($ids) {
        // verworfene (ungesperrt „aus“) wieder freigeben – der abgelehnte LRCLIB-Eintrag bleibt außen vor; „Lieber keinen“ ist gesperrt
        db_tun('DELETE FROM liedtexte WHERE art = \'aus\' AND gesperrt = 0 AND track_id IN (' . implode(',', array_slice($ids, 0, 5000)) . ')');
    }
    lt_job_starten();
    return ['ok' => true, 'n' => count($ids)];
}

/* ---------- Hintergrund ---------- */

function lt_job_datei(): string
{
    return konfig()['pfade']['cache'] . '/tmp/liedtexte.json';
}

function lt_job_stand(): array
{
    $d = @json_decode((string) @file_get_contents(lt_job_datei()), true);
    if (!is_array($d)) {
        return ['laeuft' => false];
    }
    $d['laeuft'] = ($d['laeuft'] ?? false) && (time() - (int) ($d['zeit'] ?? 0)) < 120;
    return $d;
}

function lt_job_starten(): void
{
    $php = aw_php();
    aw_hintergrund(aw_arg($php) . ' ' . aw_arg(__DIR__ . '/../scripts/liedtexte.php'), konfig()['pfade']['cache'] . '/tmp/liedtexte.log', false);
}

/** Wer ist als Nächstes dran: ohne Text, nicht gesperrt, fällig – Vorgezogene, dann Neues zuerst */
function lt_kandidaten(int $n): array
{
    return array_map('intval', array_column(db_alle('SELECT t.id FROM tracks t LEFT JOIN liedtexte l ON l.track_id = t.id LEFT JOIN liedtext_suche s ON s.track_id = t.id
        WHERE l.track_id IS NULL AND (s.track_id IS NULL OR s.naechster <= NOW()) AND EXISTS (SELECT 1 FROM dateien d WHERE d.track_id = t.id)
        ORDER BY COALESCE(s.vorrang, 0) DESC, t.id DESC LIMIT ' . max(1, min(1000, $n))), 'id'));
}
