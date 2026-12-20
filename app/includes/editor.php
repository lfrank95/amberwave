<?php
declare(strict_types=1);
require_once __DIR__ . '/api_metadaten.php';
require_once __DIR__ . '/aufraeumen.php';

/**
 * Metadaten-Editor (0.9.1-beta.28): eine Seite je Album (Album · Edition · Titel · Mitwirkende · Dateien) und je Künstler.
 * Liest und schreibt über die vorhandenen Funktionen in api_metadaten.php; hier liegt, was der Editor zusätzlich braucht:
 * alles zu einer Edition in einer Antwort, mehrere Titel auf einmal, nur Tags schreiben, Doppelte finden und zusammenführen.
 */

/** Steht in einem Künstlernamen noch ein ganzer Credit („Daft Punk feat. Julian Casablancas“)? */
function editor_ist_roh(string $name): bool
{
    return (bool) preg_match('/\s(feat\.?|ft\.|featuring)\s/iu', $name);
}

/**
 * Einen Credit-Text in Teile zerlegen: [['name' => …, 'verbindung' => …], …]. Getrennt wird nur an „feat.“ –
 * der Teil davor bleibt ganz („Earth, Wind & Fire“), dahinter trennen auch „&“ und Komma die Gäste.
 */
function editor_credit_zerlegen(string $text): array
{
    $m = preg_split('/\s+(?:feat\.?|ft\.|featuring)\s+/iu', trim($text), 2) ?: [$text];
    $aus = [['name' => trim($m[0]), 'verbindung' => count($m) > 1 ? ' feat. ' : '']];
    if (count($m) > 1) {
        $gaeste = preg_split('/(\s+&\s+|,\s+)/u', trim($m[1]), -1, PREG_SPLIT_DELIM_CAPTURE) ?: [$m[1]];
        for ($i = 0; $i < count($gaeste); $i += 2) {
            if (trim($gaeste[$i]) !== '') {
                $aus[] = ['name' => trim($gaeste[$i]), 'verbindung' => isset($gaeste[$i + 1]) ? (trim($gaeste[$i + 1]) === ',' ? ', ' : ' & ') : ''];
            }
        }
    }
    $aus = array_values(array_filter($aus, static fn($x) => $x['name'] !== ''));
    if ($aus) {
        $aus[count($aus) - 1]['verbindung'] = '';
    }
    return $aus;
}

/** Credit mit Markierung „roh“ (Name enthält noch mehrere Künstler, ohne MusicBrainz) */
function editor_credit(?int $creditId): array
{
    $l = credit_liste($creditId);
    if (!$l) {
        return [];
    }
    $mb = [];
    foreach (db_alle('SELECT id, mbid, name FROM kuenstler WHERE id IN ' . db_ids(array_column($l, 'id'))) as $k) {
        $mb[(int) $k['id']] = $k;
    }
    return array_map(static fn($k) => $k + ['roh' => empty($mb[$k['id']]['mbid']) && editor_ist_roh((string) ($mb[$k['id']]['name'] ?? $k['name'])), 'mb' => !empty($mb[$k['id']]['mbid'])], $l);
}

/** Alles zu einer Edition für den Editor: Felder, Titel (mit Künstlern, Schutz, Herkunft), Mitwirkende */
function api_admin_edition_editor(int $id): array
{
    $basis = api_admin_edition($id);
    $e = edition_laden($id);
    $a = db_zeile('SELECT credit_id FROM alben WHERE id = :a', ['a' => $e['album_id']]);
    $albumCredit = (int) ($e['credit_id'] ?: $a['credit_id']);
    $zeilen = [];
    foreach (db_alle('SELECT t.id, t.credit_id, t.gesperrte_felder, t.hand_felder, t.explizit, t.explizit_quelle, t.isrc, t.mbid,
            (SELECT l.art FROM liedtexte l WHERE l.track_id = t.id) AS lt, (SELECT l.quelle FROM liedtexte l WHERE l.track_id = t.id) AS lt_quelle,
            (SELECT d.pfad FROM dateien d WHERE d.track_id = t.id ORDER BY d.id LIMIT 1) AS pfad
        FROM tracks t JOIN datentraeger m ON m.id = t.datentraeger_id WHERE m.edition_id = :e', ['e' => $id]) as $z) {
        $zeilen[(int) $z['id']] = $z;
    }
    $basis['tracks'] = array_map(static function ($t) use ($zeilen, $albumCredit) {
        $z = $zeilen[$t['id']] ?? [];
        $c = (int) ($z['credit_id'] ?? 0);
        return $t + [
            'kuenstler' => $c && $c !== $albumCredit ? editor_credit($c) : null,
            'gesperrt' => gesperrte_felder($z['gesperrte_felder'] ?? ''), 'hand' => gesperrte_felder($z['hand_felder'] ?? ''),
            'explizit' => ($z['explizit_quelle'] ?? '') === 'hand' ? (int) $z['explizit'] : 'auto', 'explizit_wert' => isset($z['explizit']) && $z['explizit'] !== null ? (int) $z['explizit'] : null,
            'isrc' => (string) ($z['isrc'] ?? ''), 'mb' => !empty($z['mbid']), 'liedtext' => $z['lt'] ?? null, 'liedtext_quelle' => $z['lt_quelle'] ?? null,
            'pfad' => $z['pfad'] ?? null,
        ];
    }, $basis['tracks']);
    $basis['album_kuenstler'] = editor_credit($albumCredit);
    $basis['mitwirkende'] = api_admin_mitwirkende($id);
    $basis['groesse'] = (int) db_wert('SELECT COALESCE(SUM(d.groesse), 0) FROM dateien d JOIN tracks t ON t.id = d.track_id JOIN datentraeger m ON m.id = t.datentraeger_id WHERE m.edition_id = :e', ['e' => $id]);
    $basis['datum'] = (string) $e['datum'];
    return $basis;
}

/**
 * Mehrere Titel einer Edition auf einmal: {"tracks":[{id, titel?, pos?, disc?, kuenstler?, wie_album?, explizit?, gesperrt?}]}.
 * Nummern werden erst für alle zusammen geprüft (Tauschen geht), dann alles in einer Transaktion geschrieben.
 */
function api_admin_titel_stapel(array $admin, int $editionId): array
{
    return titel_stapel($admin, $editionId, api_wert('tracks'));
}

function titel_stapel(array $admin, int $editionId, $eingabe): array
{
    edition_laden($editionId);
    if (!is_array($eingabe) || !$eingabe) {
        throw new ApiFehler(t('Keine Titel übergeben.'));
    }
    $eingabe = array_slice($eingabe, 0, 1000);
    $gehoert = [];
    foreach (db_alle('SELECT t.id, t.pos, m.pos AS disc FROM tracks t JOIN datentraeger m ON m.id = t.datentraeger_id WHERE m.edition_id = :e', ['e' => $editionId]) as $t) {
        $gehoert[(int) $t['id']] = [(int) $t['disc'], (int) $t['pos']];
    }
    $nummern = [];
    foreach ($eingabe as $e) {
        $id = (int) ($e['id'] ?? 0);
        if (!isset($gehoert[$id])) {
            throw new ApiFehler(t('Titel gehört nicht zu dieser Edition.'), 422);
        }
        if (isset($e['pos']) || isset($e['disc'])) {
            $nummern[$id] = [(int) ($e['disc'] ?? $gehoert[$id][0]), (int) ($e['pos'] ?? $gehoert[$id][1])];
        }
    }
    if ($nummern) {
        track_nummern_pruefen($editionId, $nummern);
    }
    $n = 0;
    db()->beginTransaction();
    try {
        foreach ($eingabe as $e) {
            if (track_aendern((int) $e['id'], $e, false)) {
                $n++;
            }
        }
        db()->commit();
    } catch (Throwable $ex) {
        db()->rollBack();
        throw $ex;
    }
    log_sicherheitsereignis((int) $admin['id'], 'titelliste_bearbeitet', '#' . $editionId . ' ×' . $n);
    return ['ok' => true, 'geaendert' => $n];
}

/** Stand der Dateien einer Edition: weichen die Tags ab, was würde umbenannt? ($neu: Vorschau frisch rechnen) */
function api_admin_edition_dateien(int $editionId, bool $neu): array
{
    $e = edition_laden($editionId);
    $schreiben = ['musik' => einstellung('musik_schreiben') === '1', 'auto' => einstellung('tags_auto_schreiben') !== '0'];
    if ((int) $e['anzahl_dateien'] === 0) {
        return ['dateien' => 0, 'schreiben' => $schreiben];
    }
    $p = db_zeile('SELECT * FROM aufraeum_plaene WHERE edition_id = :e', ['e' => $editionId]);
    if ($neu || !$p || ($p['stand'] ?? '') !== af_plan_stand() || in_array($p['status'], ['fertig', 'fehler'], true)) {
        try {
            af_plan_erstellen($editionId);
        } catch (Throwable $ex) {
            return ['dateien' => (int) $e['anzahl_dateien'], 'schreiben' => $schreiben, 'fehler' => $ex->getMessage()];
        }
        $p = db_zeile('SELECT * FROM aufraeum_plaene WHERE edition_id = :e', ['e' => $editionId]);
    }
    $plan = json_decode((string) ($p['plan_json'] ?? ''), true) ?: [];
    $felder = [];
    $tags = 0;
    $cover = 0;
    $umbenennen = [];
    foreach ($plan['dateien'] ?? [] as $d) {
        if ($d['tags']) {
            $tags++;
            foreach ($d['unterschiede'] ?? [] as $u) {
                $felder[$u[0]] = ($felder[$u[0]] ?? 0) + 1;
            }
        }
        if ($d['cover']) {
            $cover++;
        }
        if (!empty($d['nach'])) {
            $umbenennen[] = ['von' => $d['von'], 'nach' => $d['nach']];
        }
    }
    arsort($felder);
    $beispiel = null;
    foreach ($plan['dateien'] ?? [] as $d) {
        if ($d['tags'] && !empty($d['unterschiede'])) {
            $beispiel = ['datei' => basename((string) $d['von']), 'unterschiede' => array_slice($d['unterschiede'], 0, 12)];
            break;
        }
    }
    return [
        'dateien' => (int) $e['anzahl_dateien'], 'tags' => $tags, 'cover' => $cover, 'felder' => $felder, 'beispiel' => $beispiel,
        'ordner' => (string) $e['ordner'], 'ordner_neu' => (string) ($plan['ordner_neu'] ?? $e['ordner']),
        'umbenennen' => array_slice($umbenennen, 0, 6), 'umbenennen_zahl' => count($umbenennen), 'muell' => count($plan['muell'] ?? []),
        'status' => $p['status'] ?? null, 'schreiben' => $schreiben, 'probleme' => $plan['probleme'] ?? [],
    ];
}

/** Nur Tags und Cover in die Dateien schreiben (kein Umbenennen) */
function api_admin_edition_tags_schreiben(array $admin, int $editionId): array
{
    edition_laden($editionId);
    if (einstellung('musik_schreiben') !== '1') {
        throw new ApiFehler(musik_schreibschutz_text(), 409);
    }
    if (session_status() === PHP_SESSION_ACTIVE) {
        session_write_close();
    }
    set_time_limit(600);
    try {
        $r = af_nur_tags($editionId);
    } catch (Throwable $ex) {
        throw new ApiFehler($ex->getMessage(), 409);
    }
    log_sicherheitsereignis((int) $admin['id'], 'tags_geschrieben', '#' . $editionId . ' ×' . $r['geschrieben']);
    return $r + ['stand' => api_admin_edition_dateien($editionId, false)];
}

// ---------- Künstler: Doppelte, Zusammenführen, Aufteilen ----------

/** Wie oft kommt ein Künstler vor? (Alben als Albumkünstler, Titel, Mitwirkung) und zwei Beispiel-Titel */
function editor_kuenstler_vorkommen(int $kid): array
{
    $alben = (int) db_wert('SELECT COUNT(*) FROM alben a JOIN credit_namen cn ON cn.credit_id = a.credit_id WHERE cn.kuenstler_id = :k', ['k' => $kid]);
    $titel = (int) db_wert('SELECT COUNT(*) FROM tracks t JOIN credit_namen cn ON cn.credit_id = t.credit_id WHERE cn.kuenstler_id = :k', ['k' => $kid]);
    $mit = (int) db_wert("SELECT COUNT(*) FROM beziehungen WHERE von_art = 'kuenstler' AND von_id = :k", ['k' => $kid]);
    $bsp = array_column(db_alle('SELECT DISTINCT t.titel FROM tracks t JOIN credit_namen cn ON cn.credit_id = t.credit_id WHERE cn.kuenstler_id = :k ORDER BY t.titel LIMIT 2', ['k' => $kid]), 'titel');
    if (!$bsp) {
        $bsp = array_column(db_alle('SELECT DISTINCT a.titel FROM alben a JOIN credit_namen cn ON cn.credit_id = a.credit_id WHERE cn.kuenstler_id = :k ORDER BY a.titel LIMIT 2', ['k' => $kid]), 'titel');
    }
    return ['alben' => $alben, 'titel' => $titel, 'mitwirkend' => $mit, 'beispiele' => $bsp];
}

/**
 * Mögliche Doppelte eines Künstlers: gleiche Schreibweise (normalisiert), fast gleich (Tippfehler) oder ein Credit-Text,
 * der mit seinem Namen beginnt („Daft Punk feat. …“). Paare, die als „jemand anderes“ markiert sind, bleiben außen vor.
 */
function api_admin_kuenstler_doppelte(int $id): array
{
    $k = db_zeile('SELECT id, name, name_norm, mbid FROM kuenstler WHERE id = :id', ['id' => $id]);
    if (!$k) {
        throw new ApiFehler(t('Künstler nicht gefunden.'), 404);
    }
    $nicht = [];
    foreach (db_alle('SELECT a, b FROM kuenstler_nicht_doppelt WHERE a = :x OR b = :y', ['x' => $id, 'y' => $id]) as $z) {
        $nicht[(int) $z['a'] === $id ? (int) $z['b'] : (int) $z['a']] = true;
    }
    $norm = (string) $k['name_norm'];
    $kand = [];
    $dazu = static function (array $z, string $art, string $grund) use (&$kand, $nicht, $id, $k) {
        $oid = (int) $z['id'];
        if ($oid === $id || isset($nicht[$oid]) || isset($kand[$oid])) {
            return;
        }
        if ($art === 'merge' && $z['mbid'] && $k['mbid'] && $z['mbid'] !== $k['mbid']) {
            return; // zwei verschiedene MusicBrainz-Künstler – echte Namensvettern
        }
        $kand[$oid] = ['id' => $oid, 'name' => $z['name'], 'mb' => !empty($z['mbid']), 'art' => $art, 'grund' => $grund];
    };
    foreach (db_alle('SELECT id, name, mbid FROM kuenstler WHERE name_norm = :n AND id <> :id LIMIT 20', ['n' => $norm, 'id' => $id]) as $z) {
        $dazu($z, 'merge', t('Gleicher Name'));
    }
    if (mb_strlen($norm) >= 4) {
        $grenze = mb_strlen($norm) >= 9 ? 2 : 1;
        foreach (db_alle('SELECT id, name, name_norm, mbid FROM kuenstler WHERE name_norm LIKE :p AND id <> :id LIMIT 400', ['p' => mb_substr($norm, 0, 3) . '%', 'id' => $id]) as $z) {
            $on = (string) $z['name_norm'];
            if ($on !== $norm && abs(mb_strlen($on) - mb_strlen($norm)) <= $grenze && levenshtein(substr($on, 0, 255), substr($norm, 0, 255)) <= $grenze) {
                $dazu($z, 'merge', t('Fast gleich geschrieben'));
            }
        }
    }
    foreach (db_alle('SELECT id, name, mbid FROM kuenstler WHERE mbid IS NULL AND id <> :id AND (name LIKE :a OR name LIKE :b OR name LIKE :c OR name LIKE :d) LIMIT 30',
        ['id' => $id, 'a' => $k['name'] . ' feat%', 'b' => $k['name'] . ' ft.%', 'c' => $k['name'] . ' & %', 'd' => $k['name'] . ', %']) as $z) {
        if (editor_ist_roh((string) $z['name'])) {
            $dazu($z, 'split', t('Mehrere Künstler in einem Namen'));
        }
    }
    $aus = [];
    foreach ($kand as $c) {
        $c['vorkommen'] = editor_kuenstler_vorkommen($c['id']);
        if ($c['art'] === 'split') {
            $c['teile'] = editor_credit_zerlegen($c['name']);
        }
        $aus[] = $c;
    }
    return ['kandidaten' => array_slice($aus, 0, 20)];
}

/** Künstler $von in $id aufgehen lassen; der andere Name bleibt als Schreibweise (Alias) erhalten */
function api_admin_kuenstler_zusammenfuehren(array $admin, int $id): array
{
    return kuenstler_zusammenfuehren_von($admin, $id, (int) api_wert('von', 0));
}

function kuenstler_zusammenfuehren_von(array $admin, int $id, int $von): array
{
    $k = db_zeile('SELECT id, name, mbid FROM kuenstler WHERE id = :id', ['id' => $id]);
    $v = db_zeile('SELECT id, name, mbid FROM kuenstler WHERE id = :id', ['id' => $von]);
    if (!$k || !$v || $von === $id) {
        throw new ApiFehler(t('Künstler nicht gefunden.'), 404);
    }
    if ($k['mbid'] && $v['mbid'] && $k['mbid'] !== $v['mbid']) {
        throw new ApiFehler(t('Beide sind verschiedene Künstler bei MusicBrainz – Zusammenführen geht nur von Hand nach dem Lösen der Verknüpfung.'), 409);
    }
    $credits = array_map('intval', array_column(db_alle('SELECT DISTINCT credit_id FROM credit_namen WHERE kuenstler_id = :v', ['v' => $von]), 'credit_id'));
    db()->beginTransaction();
    try {
        // Angezeigt wird danach der gemeinsame Name (nicht „Daft-Punk“), die alte Schreibweise bleibt als Alias
        db_tun('UPDATE credit_namen SET name_als = :n WHERE kuenstler_id = :v AND name_als = :alt', ['n' => $k['name'], 'v' => $von, 'alt' => $v['name']]);
        kuenstler_zusammenfuehren($von, $id);
        if (name_norm((string) $v['name']) !== '' && $v['name'] !== $k['name']
            && !db_wert('SELECT 1 FROM kuenstler_aliase WHERE kuenstler_id = :k AND name = :n', ['k' => $id, 'n' => $v['name']])) {
            db_tun("INSERT INTO kuenstler_aliase (kuenstler_id, name, typ) VALUES (:k, :n, 'manuell')", ['k' => $id, 'n' => mb_substr((string) $v['name'], 0, 500)]);
        }
        foreach ($credits as $c) {
            credit_neu_berechnen($c);
        }
        db()->commit();
    } catch (Throwable $ex) {
        db()->rollBack();
        throw $ex;
    }
    foreach (db_alle('SELECT DISTINCT a.id FROM alben a JOIN credit_namen cn ON cn.credit_id = a.credit_id WHERE cn.kuenstler_id = :k', ['k' => $id]) as $z) {
        album_suchtext_aktualisieren((int) $z['id']);
    }
    log_sicherheitsereignis((int) $admin['id'], 'kuenstler_zusammengefuehrt', '#' . $von . ' → #' . $id);
    return ['ok' => true, 'name' => $v['name']];
}

/**
 * Einen „rohen“ Künstler (ganzer Credit als Name) überall in echte Künstler aufteilen.
 * {"teile":[{"name":"Daft Punk","verbindung":" feat. "},{"name":"Julian Casablancas","verbindung":""}]}
 */
function api_admin_kuenstler_aufteilen(array $admin, int $id): array
{
    return kuenstler_aufteilen_in($admin, $id, api_wert('teile'));
}

function kuenstler_aufteilen_in(array $admin, int $id, $teile): array
{
    $k = db_zeile('SELECT id, name FROM kuenstler WHERE id = :id', ['id' => $id]);
    if (!$k) {
        throw new ApiFehler(t('Künstler nicht gefunden.'), 404);
    }
    $teile = is_array($teile) && $teile ? $teile : editor_credit_zerlegen((string) $k['name']);
    $teile = array_values(array_filter(array_map(static fn($t) => ['name' => trim((string) ($t['name'] ?? '')), 'verbindung' => mb_substr((string) ($t['verbindung'] ?? ''), 0, 60)], array_slice($teile, 0, 12)), static fn($t) => $t['name'] !== ''));
    if (count($teile) < 2) {
        throw new ApiFehler(t('Zum Aufteilen braucht es mindestens zwei Namen.'));
    }
    $n = 0;
    db()->beginTransaction();
    try {
        $ids = [];
        foreach ($teile as $t) {
            $ids[] = mb_strtolower($t['name']) === mb_strtolower((string) $k['name']) ? $id : kuenstler_holen($t['name'], null, '', 'manuell');
        }
        foreach (array_map('intval', array_column(db_alle('SELECT DISTINCT credit_id FROM credit_namen WHERE kuenstler_id = :k', ['k' => $id]), 'credit_id')) as $c) {
            $alt = db_alle('SELECT kuenstler_id, name_als, verbindung FROM credit_namen WHERE credit_id = :c ORDER BY pos', ['c' => $c]);
            $neu = [];
            foreach ($alt as $z) {
                if ((int) $z['kuenstler_id'] !== $id) {
                    $neu[] = $z;
                    continue;
                }
                foreach ($teile as $i => $t) {
                    $neu[] = ['kuenstler_id' => $ids[$i], 'name_als' => $t['name'], 'verbindung' => $i === count($teile) - 1 ? $z['verbindung'] : ($t['verbindung'] !== '' ? $t['verbindung'] : ' & ')];
                }
            }
            // derselbe Künstler zweimal in einem Credit ergibt keinen Sinn
            $gesehen = [];
            $neu = array_values(array_filter($neu, static function ($z) use (&$gesehen) {
                if (isset($gesehen[(int) $z['kuenstler_id']])) {
                    return false;
                }
                return $gesehen[(int) $z['kuenstler_id']] = true;
            }));
            $neu[count($neu) - 1]['verbindung'] = '';
            db_tun('DELETE FROM credit_namen WHERE credit_id = :c', ['c' => $c]);
            foreach ($neu as $pos => $z) {
                db_tun('INSERT INTO credit_namen (credit_id, pos, kuenstler_id, name_als, verbindung) VALUES (:c, :p, :k, :n, :v)',
                    ['c' => $c, 'p' => $pos, 'k' => (int) $z['kuenstler_id'], 'n' => mb_substr((string) $z['name_als'], 0, 500), 'v' => (string) $z['verbindung']]);
            }
            credit_neu_berechnen($c);
            $n++;
        }
        // Der rohe Eintrag selbst ist danach leer – weg damit, wenn nichts anderes mehr auf ihn zeigt
        if (!in_array($id, $ids, true) && !db_wert('SELECT 1 FROM credit_namen WHERE kuenstler_id = :k LIMIT 1', ['k' => $id])
            && !db_wert("SELECT 1 FROM beziehungen WHERE (von_art = 'kuenstler' AND von_id = :a) OR (zu_art = 'kuenstler' AND zu_id = :b) LIMIT 1", ['a' => $id, 'b' => $id])) {
            db_tun('DELETE FROM kuenstler WHERE id = :id', ['id' => $id]);
            geloescht_merken('kuenstler', $id);
        }
        db()->commit();
    } catch (Throwable $ex) {
        db()->rollBack();
        throw $ex;
    }
    log_sicherheitsereignis((int) $admin['id'], 'kuenstler_aufgeteilt', '#' . $id . ' ' . $k['name'] . ' ×' . $n);
    return ['ok' => true, 'credits' => $n, 'kuenstler' => array_map(static fn($i, $t) => ['id' => $i, 'name' => $t['name']], $ids, $teile)];
}

/** „Ist jemand anderes“: dieses Paar nicht mehr als Doppelte vorschlagen */
function api_admin_kuenstler_nicht_doppelt(int $id): array
{
    return kuenstler_nicht_doppelt($id, (int) api_wert('andere', 0));
}

function kuenstler_nicht_doppelt(int $id, int $andere): array
{
    if (!$andere || $andere === $id || !db_wert('SELECT id FROM kuenstler WHERE id = :k', ['k' => $andere])) {
        throw new ApiFehler(t('Künstler nicht gefunden.'), 404);
    }
    db_tun('INSERT IGNORE INTO kuenstler_nicht_doppelt (a, b) VALUES (:a, :b)', ['a' => min($id, $andere), 'b' => max($id, $andere)]);
    return ['ok' => true];
}
