<?php
/**
 * Editionen zusammenlegen / Titel in eine andere Edition verschieben.
 *
 * Die Dateien bleiben, wo sie liegen – nur die Zuordnung (dateien.track_id, tracks.datentraeger_id) ändert sich.
 * Verschobene Dateien bekommen dateien.von_hand = 1, damit der Scanner sie nicht wieder nach Ordner und Tags einsortiert
 * (siehe scan_von_hand_abtrennen). Die Ziel-Edition wird von „tags“ auf „manuell“ gestellt, sonst baute der nächste
 * Scan sie aus den Dateien ihres Ordners neu auf und würfe die dazugekommenen Titel wieder hinaus.
 */
declare(strict_types=1);

require_once __DIR__ . '/bibliothek.php';
require_once __DIR__ . '/musicbrainz.php';
require_once __DIR__ . '/scanner.php';
require_once __DIR__ . '/lautheit.php';

/** Titel einer Edition mit Datenträger und Dateien (für Plan und Vorschau). */
function ev_titel(int $editionId): array
{
    $tracks = db_alle('SELECT t.id, t.pos, t.nummer, t.titel, t.laenge_ms, t.mbid, m.id AS dt_id, m.pos AS disc
        FROM tracks t JOIN datentraeger m ON m.id = t.datentraeger_id WHERE m.edition_id = :e ORDER BY m.pos, t.pos, t.id', ['e' => $editionId]);
    if (!$tracks) {
        return [];
    }
    $dateien = [];
    foreach (array_chunk(array_column($tracks, 'id'), 1000) as $teil) {
        [$in, $pp] = db_in(array_map('intval', $teil));
        foreach (db_alle("SELECT id, track_id, pfad, format, bittiefe, abtastrate, bitrate, laenge_ms FROM dateien WHERE track_id IN {$in} ORDER BY id", $pp) as $d) {
            $dateien[(int) $d['track_id']][] = $d;
        }
    }
    foreach ($tracks as &$t) {
        $t['id'] = (int) $t['id'];
        $t['pos'] = (int) $t['pos'];
        $t['disc'] = (int) $t['disc'];
        $t['dt_id'] = (int) $t['dt_id'];
        $t['dateien'] = $dateien[$t['id']] ?? [];
        $t['laenge'] = (int) ($t['laenge_ms'] ?: ($t['dateien'][0]['laenge_ms'] ?? 0));
    }
    unset($t);
    return $tracks;
}

/** Klingen die beiden Titel nach demselben Stück? */
function ev_gleiches_stueck(array $a, array $b): bool
{
    if (mb_titel_vergleich((string) $a['titel'], (string) $b['titel']) !== 'anders') {
        return true;
    }
    return false;
}

/**
 * Plan berechnen, ohne etwas zu ändern.
 * $art: 'nummer' (nach CD- und Tracknummer einsortieren) | 'cd' (als eigene CD(s) hinten anhängen)
 * Rückgabe: ['schritte' => [...], 'ziel' => [Titel der Ziel-Edition danach, mit Status], 'zaehler' => [...]]
 */
function ev_planen(int $von, int $nach, array $trackIds, string $art): array
{
    $quelle = ev_titel($von);
    $ziel = ev_titel($nach);
    $gewaehlt = $trackIds ? array_flip(array_map('intval', $trackIds)) : null;
    $quelle = array_values(array_filter($quelle, static fn($t) => $gewaehlt === null || isset($gewaehlt[$t['id']])));

    $schritte = [];   // je Quell-Titel: ['art' => luecke|doppelt|neu, 'track' => id, 'ziel_track' => id|null, 'disc' => n, 'pos' => n]
    $belegt = [];     // Ziel-Titel, die in diesem Plan schon eine Datei bekommen
    $maxPos = [];     // höchste Position je Disc im Ziel
    $discs = [];
    foreach ($ziel as $z) {
        $maxPos[$z['disc']] = max($maxPos[$z['disc']] ?? 0, $z['pos']);
        $discs[$z['disc']] = true;
    }
    $hoechsteDisc = $discs ? max(array_keys($discs)) : 0;

    if ($art === 'cd') {
        $neueDisc = [];
        foreach ($quelle as $q) {
            $neueDisc[$q['disc']] ??= $hoechsteDisc + count($neueDisc) + 1;
            $schritte[] = ['art' => 'neu', 'track' => $q['id'], 'ziel_track' => null, 'disc' => $neueDisc[$q['disc']], 'pos' => $q['pos']];
        }
    } else {
        // Ziel-Titel nach Platz
        $platz = [];
        foreach ($ziel as $z) {
            $platz[$z['disc'] . ':' . $z['pos']][] = $z;
        }
        foreach ($quelle as $q) {
            $treffer = null;
            // 1. derselbe Platz (CD + Nummer), wenn es nach demselben Stück aussieht – oder der Platz noch leer ist und die Länge passt
            foreach ($platz[$q['disc'] . ':' . $q['pos']] ?? [] as $z) {
                if (!$z['id']) {
                    continue; // in diesem Plan schon dazugekommen
                }
                if (ev_gleiches_stueck($q, $z) || (!$z['dateien'] && !isset($belegt[$z['id']]) && $q['laenge'] > 0 && $z['laenge'] > 0 && abs($q['laenge'] - $z['laenge']) <= 3000)) {
                    $treffer = $z;
                    break;
                }
            }
            // 2. sonst ein Titel gleichen Namens ohne Datei irgendwo in der Edition (Nummern verrutscht)
            if (!$treffer) {
                foreach ($ziel as $z) {
                    if (!$z['dateien'] && !isset($belegt[$z['id']]) && ev_gleiches_stueck($q, $z)) {
                        $treffer = $z;
                        break;
                    }
                }
            }
            if ($treffer) {
                $voll = $treffer['dateien'] || isset($belegt[$treffer['id']]);
                $belegt[$treffer['id']] = true;
                $schritte[] = ['art' => $voll ? 'doppelt' : 'luecke', 'track' => $q['id'], 'ziel_track' => $treffer['id'], 'disc' => $treffer['disc'], 'pos' => $treffer['pos']];
                continue;
            }
            // 3. kommt dazu: an seinen Platz, wenn er frei ist, sonst ans Ende der CD
            $disc = $q['disc'];
            $pos = $q['pos'];
            if (isset($platz[$disc . ':' . $pos])) {
                $pos = ($maxPos[$disc] ?? 0) + 1;
            }
            $maxPos[$disc] = max($maxPos[$disc] ?? 0, $pos);
            $platz[$disc . ':' . $pos][] = ['id' => 0, 'titel' => $q['titel'], 'laenge' => $q['laenge'], 'dateien' => $q['dateien'], 'disc' => $disc, 'pos' => $pos];
            $schritte[] = ['art' => 'neu', 'track' => $q['id'], 'ziel_track' => null, 'disc' => $disc, 'pos' => $pos];
        }
    }

    // Vorschau: Ziel-Edition danach
    $qNach = array_column($quelle, null, 'id');
    $zeilen = [];
    $kommtZu = [];
    foreach ($schritte as $s) {
        if ($s['ziel_track']) {
            $kommtZu[$s['ziel_track']][] = $s;
        }
    }
    foreach ($ziel as $z) {
        $st = $z['dateien'] ? 'da' : 'fehlt';
        $datei = $z['dateien'][0]['pfad'] ?? '';
        $von_titel = null;
        if (isset($kommtZu[$z['id']])) {
            $s = $kommtZu[$z['id']][0];
            $st = $s['art'];
            $datei = $qNach[$s['track']]['dateien'][0]['pfad'] ?? $datei;
            $von_titel = $qNach[$s['track']]['titel'];
        }
        $zeilen[] = ['disc' => $z['disc'], 'pos' => $z['pos'], 'nummer' => $z['nummer'] !== '' ? $z['nummer'] : (string) $z['pos'], 'titel' => $z['titel'],
            'laenge_ms' => $z['laenge'], 'datei' => basename((string) $datei), 'status' => $st, 'von_titel' => $von_titel];
    }
    foreach ($schritte as $s) {
        if ($s['art'] === 'neu') {
            $q = $qNach[$s['track']];
            $zeilen[] = ['disc' => $s['disc'], 'pos' => $s['pos'], 'nummer' => (string) $s['pos'], 'titel' => $q['titel'], 'laenge_ms' => $q['laenge'],
                'datei' => basename((string) ($q['dateien'][0]['pfad'] ?? '')), 'status' => 'neu', 'von_titel' => null];
        }
    }
    usort($zeilen, static fn($a, $b) => [$a['disc'], $a['pos']] <=> [$b['disc'], $b['pos']]);
    // Mehrere Quell-Titel auf denselben Ziel-Titel: weitere als eigene Zeile „doppelt“ zeigen
    foreach ($kommtZu as $zid => $liste) {
        foreach (array_slice($liste, 1) as $s) {
            $q = $qNach[$s['track']];
            $zeilen[] = ['disc' => $s['disc'], 'pos' => $s['pos'], 'nummer' => (string) $s['pos'], 'titel' => $q['titel'], 'laenge_ms' => $q['laenge'],
                'datei' => basename((string) ($q['dateien'][0]['pfad'] ?? '')), 'status' => 'doppelt', 'von_titel' => null];
        }
    }
    usort($zeilen, static fn($a, $b) => [$a['disc'], $a['pos']] <=> [$b['disc'], $b['pos']]);

    $zaehler = ['luecke' => 0, 'neu' => 0, 'doppelt' => 0, 'fehlt' => 0];
    foreach ($schritte as $s) {
        $zaehler[$s['art']]++;
    }
    foreach ($zeilen as $z) {
        if ($z['status'] === 'fehlt') {
            $zaehler['fehlt']++;
        }
    }
    $alleQuelle = count(ev_titel($von));
    return ['schritte' => $schritte, 'ziel' => $zeilen, 'zaehler' => $zaehler, 'quelle_leer' => count($quelle) >= $alleQuelle];
}

/** Alle Verweise auf Titel $alt (Verlauf, Playlists, Favoriten, Weiterhören, Klang …) auf Titel $neu umbiegen. */
function ev_verweise_umziehen(int $alt, int $neu): void
{
    static $tabellen = null;
    $tabellen ??= array_column(db_alle("SELECT TABLE_NAME AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'track_id'
        AND TABLE_NAME NOT IN ('dateien', 'tracks')"), 't');
    $p = ['a' => $alt, 'n' => $neu];
    foreach ($tabellen as $tab) {
        if (!preg_match('/^\w+$/', $tab)) {
            continue;
        }
        db_tun("UPDATE IGNORE `{$tab}` SET track_id = :n WHERE track_id = :a", $p);
        db_tun("DELETE FROM `{$tab}` WHERE track_id = :a", ['a' => $alt]); // doppelt (schon beim Ziel-Titel vorhanden)
    }
    db_tun("UPDATE IGNORE favoriten SET objekt_id = :n WHERE art = 'track' AND objekt_id = :a", $p);
    db_tun("DELETE FROM favoriten WHERE art = 'track' AND objekt_id = :a", ['a' => $alt]);
}

/**
 * Plan ausführen. Gibt eine Zusammenfassung zurück.
 */
function ev_ausfuehren(int $von, int $nach, array $trackIds, string $art): array
{
    $vonEd = db_zeile('SELECT * FROM editionen WHERE id = :id', ['id' => $von]);
    $nachEd = db_zeile('SELECT * FROM editionen WHERE id = :id', ['id' => $nach]);
    if (!$vonEd || !$nachEd || $von === $nach) {
        throw new RuntimeException('Edition fehlt');
    }
    $plan = ev_planen($von, $nach, $trackIds, $art);
    if (!$plan['schritte']) {
        return ['plan' => $plan, 'quelle_geloescht' => false];
    }
    $pdo = db();
    $pdo->beginTransaction();
    try {
        // Ziel bleibt so, wie es jetzt zusammengesetzt wird
        if ($nachEd['quelle'] === 'tags') {
            db_tun("UPDATE editionen SET quelle = 'manuell' WHERE id = :id", ['id' => $nach]);
        }
        $dtZiel = [];
        foreach (db_alle('SELECT id, pos FROM datentraeger WHERE edition_id = :e', ['e' => $nach]) as $d) {
            $dtZiel[(int) $d['pos']] = (int) $d['id'];
        }
        $quellDt = [];
        foreach (db_alle('SELECT t.id, m.format, m.titel FROM tracks t JOIN datentraeger m ON m.id = t.datentraeger_id WHERE m.edition_id = :e', ['e' => $von]) as $r) {
            $quellDt[(int) $r['id']] = $r;
        }
        $verschobeneDateien = [];
        foreach ($plan['schritte'] as $s) {
            $tid = (int) $s['track'];
            foreach (db_alle('SELECT id FROM dateien WHERE track_id = :t', ['t' => $tid]) as $d) {
                $verschobeneDateien[] = (int) $d['id'];
            }
            if ($s['art'] === 'neu') {
                if (!isset($dtZiel[$s['disc']])) {
                    $q = $quellDt[$tid] ?? ['format' => '', 'titel' => ''];
                    $dtZiel[$s['disc']] = db_einfuegen('INSERT INTO datentraeger (edition_id, pos, format, titel) VALUES (:e, :p, :f, :t)',
                        ['e' => $nach, 'p' => $s['disc'], 'f' => (string) $q['format'], 't' => $art === 'cd' ? (string) $q['titel'] : '']);
                }
                // Titel wandert samt ID (Verlauf, Playlists und Favoriten bleiben dran). Seine MusicBrainz-Track-ID gehört zur alten Edition.
                db_tun('UPDATE tracks SET datentraeger_id = :d, pos = :p, nummer = :n, mbid = NULL WHERE id = :id',
                    ['d' => $dtZiel[$s['disc']], 'p' => $s['pos'], 'n' => (string) $s['pos'], 'id' => $tid]);
            } else {
                // Datei(en) an den vorhandenen Titel hängen, Verweise umziehen, alten Titel entfernen
                $zid = (int) $s['ziel_track'];
                db_tun('UPDATE dateien SET track_id = :z WHERE track_id = :t', ['z' => $zid, 't' => $tid]);
                ev_verweise_umziehen($tid, $zid);
                db_tun('DELETE FROM tracks WHERE id = :id', ['id' => $tid]);
                geloescht_merken('track', $tid);
            }
        }
        foreach (array_chunk($verschobeneDateien, 1000) as $teil) {
            [$in, $pp] = db_in($teil);
            db_tun("UPDATE dateien SET von_hand = 1 WHERE id IN {$in}", $pp);
        }
        db_tun('DELETE FROM datentraeger WHERE edition_id = :e AND id NOT IN (SELECT datentraeger_id FROM tracks)', ['e' => $von]);

        $quelleLeer = !db_wert('SELECT 1 FROM tracks t JOIN datentraeger m ON m.id = t.datentraeger_id WHERE m.edition_id = :e LIMIT 1', ['e' => $von]);
        if ($quelleLeer) {
            // Wer die alte Edition zuletzt gehört hat, hört in der neuen weiter
            db_tun('UPDATE wiedergaben SET edition_id = :n WHERE edition_id = :v', ['n' => $nach, 'v' => $von]);
            db_tun('DELETE w1 FROM weiterhoeren w1 JOIN weiterhoeren w2 ON w2.user_id = w1.user_id AND w2.edition_id = :n WHERE w1.edition_id = :v', ['n' => $nach, 'v' => $von]);
            db_tun('UPDATE weiterhoeren SET edition_id = :n WHERE edition_id = :v', ['n' => $nach, 'v' => $von]);
            if ((int) db_wert('SELECT edition_wahl_id FROM alben WHERE id = :a', ['a' => $vonEd['album_id']]) === $von) {
                db_tun('UPDATE alben SET edition_wahl_id = NULL WHERE id = :a', ['a' => $vonEd['album_id']]);
            }
            edition_loeschen($von);
        } else {
            edition_kennzahlen($von);
        }
        // Verlauf und Weiterhören mit verschobenem Titel, aber alter Edition: auf die neue zeigen
        db_tun('UPDATE wiedergaben w JOIN tracks t ON t.id = w.track_id JOIN datentraeger m ON m.id = t.datentraeger_id SET w.edition_id = m.edition_id
            WHERE w.edition_id = :v AND m.edition_id = :n', ['v' => $von, 'n' => $nach]);
        db_tun('UPDATE IGNORE weiterhoeren w JOIN tracks t ON t.id = w.track_id JOIN datentraeger m ON m.id = t.datentraeger_id SET w.edition_id = m.edition_id
            WHERE w.edition_id = :v AND m.edition_id = :n', ['v' => $von, 'n' => $nach]);
        edition_kennzahlen($nach);

        $alben = array_unique([(int) $vonEd['album_id'], (int) $nachEd['album_id']]);
        foreach ($alben as $a) {
            if (!db_wert('SELECT 1 FROM editionen WHERE album_id = :a LIMIT 1', ['a' => $a])) {
                if (db_wert("SELECT quelle FROM alben WHERE id = :a", ['a' => $a]) === 'tags') {
                    db_tun('DELETE FROM alben WHERE id = :a', ['a' => $a]);
                    geloescht_merken('album', $a);
                }
                continue;
            }
            album_anzeige_aktualisieren($a);
        }
        $pdo->commit();
    } catch (Throwable $x) {
        $pdo->rollBack();
        throw $x;
    }
    // Albumlautheit neu (die Titel sind meist schon gemessen; sonst holt der Hintergrund-Job das nach)
    lh_album_berechnen($nach);
    if (!$quelleLeer) {
        lh_album_berechnen($von);
    }
    return ['plan' => $plan, 'quelle_geloescht' => $quelleLeer];
}

/** Kurzbeschreibung einer Edition für den Dialog. */
function ev_karte(array $e): array
{
    $discs = (int) db_wert('SELECT COUNT(*) FROM datentraeger WHERE edition_id = :e', ['e' => $e['id']]);
    return [
        'id' => (int) $e['id'], 'album_id' => (int) $e['album_id'], 'titel' => $e['titel'], 'quelle' => $e['quelle'], 'ordner' => $e['ordner'],
        'jahr' => $e['jahr'] !== null ? (int) $e['jahr'] : null, 'discs' => $discs, 'tracks' => (int) $e['anzahl_tracks'], 'dateien' => (int) $e['anzahl_dateien'],
        'qualitaet' => $e['beste_qualitaet'], 'cover' => bild_url('cover', $e['cover_datei'], 300),
        'kuenstler' => implode(', ', array_column(credit_liste($e['credit_id'] !== null ? (int) $e['credit_id'] : null), 'name')),
    ];
}

/**
 * Punkte, wie gut eine Edition als Ziel passt: gleiche Titel ohne Datei (Lücken) zählen am meisten,
 * dann die angezeigte Edition, dann MusicBrainz-Editionen.
 */
function ev_passung(int $von, array $ziel, int $angezeigt): float
{
    $plan = ev_planen($von, (int) $ziel['id'], [], 'nummer');
    return $plan['zaehler']['luecke'] * 10 + $plan['zaehler']['doppelt'] + ((int) $ziel['id'] === $angezeigt ? 3 : 0) + ($ziel['quelle'] === 'musicbrainz' ? 2 : 0);
}

/** GET /admin/editionen/{id}/verschieben – Ausgangslage für den Dialog: Quelle, ihre Titel, mögliche Ziele im selben Album. */
function api_admin_ev_start(int $id): array
{
    $e = db_zeile('SELECT * FROM editionen WHERE id = :id', ['id' => $id]);
    if (!$e) {
        throw new ApiFehler(t('Edition nicht gefunden.'), 404);
    }
    $angezeigt = (int) db_wert('SELECT anzeige_edition_id FROM alben WHERE id = :a', ['a' => $e['album_id']]);
    $ziele = [];
    foreach (db_alle('SELECT * FROM editionen WHERE album_id = :a AND id <> :id ORDER BY datum, id', ['a' => $e['album_id'], 'id' => $id]) as $z) {
        $ziele[] = ev_karte($z) + ['angezeigt' => (int) $z['id'] === $angezeigt, 'passung' => ev_passung($id, $z, $angezeigt)];
    }
    $beste = null;
    foreach ($ziele as $i => $z) {
        if ($beste === null || $z['passung'] > $ziele[$beste]['passung']) {
            $beste = $i;
        }
    }
    foreach ($ziele as $i => &$z) {
        $z['empfohlen'] = $i === $beste && count($ziele) > 1;
        unset($z['passung']);
    }
    unset($z);
    $titel = array_map(static fn($t) => ['id' => $t['id'], 'disc' => $t['disc'], 'pos' => $t['pos'], 'titel' => $t['titel'], 'laenge_ms' => $t['laenge'],
        'datei' => basename((string) ($t['dateien'][0]['pfad'] ?? ''))], ev_titel($id));
    return ['quelle' => ev_karte($e) + ['angezeigt' => (int) $e['id'] === $angezeigt], 'titel' => $titel, 'ziele' => $ziele,
        'vorschlag' => $beste !== null ? $ziele[$beste]['id'] : null];
}

/** GET /admin/editionen-suche?q=…&ohne=… – Editionen anderer Alben als Ziel finden. */
function api_admin_ev_suche(): array
{
    $q = trim((string) ($_GET['q'] ?? ''));
    $ohne = api_int('ohne');
    if (mb_strlen($q) < 2) {
        return ['editionen' => []];
    }
    $such = such_norm($q);
    $woerter = array_slice(array_filter(explode(' ', $such), 'strlen'), 0, 6);
    if (!$woerter) {
        return ['editionen' => []];
    }
    $bed = [];
    $pp = ['ohne' => $ohne];
    foreach ($woerter as $i => $w) {
        $bed[] = "a.suchtext LIKE :w{$i}";
        $pp['w' . $i] = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $w) . '%';
    }
    $zeilen = db_alle('SELECT e.* FROM editionen e JOIN alben a ON a.id = e.album_id WHERE ' . implode(' AND ', $bed) . ' AND e.id <> :ohne ORDER BY a.titel, e.datum, e.id LIMIT 30', $pp);
    return ['editionen' => array_map('ev_karte', $zeilen)];
}

/** POST /admin/editionen/{id}/verschieben – {nach, art, tracks[], ausfuehren} → Vorschau bzw. Ergebnis. */
function api_admin_ev_verschieben(int $id): array
{
    $nach = (int) api_wert('nach', 0);
    $art = api_wert('art', 'nummer') === 'cd' ? 'cd' : 'nummer';
    $tracks = array_values(array_filter(array_map('intval', (array) api_wert('tracks', [])), static fn($i) => $i > 0));
    if ($nach <= 0 || $nach === $id || !db_wert('SELECT 1 FROM editionen WHERE id = :id', ['id' => $nach]) || !db_wert('SELECT 1 FROM editionen WHERE id = :id', ['id' => $id])) {
        throw new ApiFehler(t('Edition nicht gefunden.'), 404);
    }
    if (!api_wert('ausfuehren')) {
        $plan = ev_planen($id, $nach, $tracks, $art);
        unset($plan['schritte']);
        return $plan;
    }
    $r = ev_ausfuehren($id, $nach, $tracks, $art);
    $z = $r['plan']['zaehler'];
    $n = $z['luecke'] + $z['neu'] + $z['doppelt'];
    return ['ok' => true, 'verschoben' => $n, 'quelle_geloescht' => $r['quelle_geloescht'],
        'album_id' => (int) db_wert('SELECT album_id FROM editionen WHERE id = :id', ['id' => $nach]), 'edition_id' => $nach,
        'meldung' => $r['quelle_geloescht']
            ? tn($n, 'Ein Titel übernommen, die alte Edition ist aufgelöst.', '{n} Titel übernommen, die alte Edition ist aufgelöst.')
            : tn($n, 'Ein Titel verschoben.', '{n} Titel verschoben.')];
}
