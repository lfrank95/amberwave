<?php
/**
 * Verwaltungsübersicht „Was ist zu tun“: offene Pflegeaufgaben der Bibliothek, Posteingang neu eingetroffener Alben
 * und die Erkennung aufgeteilter Alben (z. B. „[Disc 2]“ als eigene Edition).
 */
declare(strict_types=1);

require_once __DIR__ . '/bibliothek.php';

/** Verlustfrei hat eine Bittiefe in der Qualitätsangabe („FLAC 16/44.1“), verlustbehaftet nicht („MP3 320 kbit/s“). */
const PFLEGE_VERLUSTFREI = "REGEXP '^[A-Z0-9]+ [0-9]+/'";

/** SQL-Bedingung (auf alben a): nur verlustbehaftete Dateien. */
function pflege_sql_verlustbehaftet(): string
{
    return "EXISTS (SELECT 1 FROM editionen v1 WHERE v1.album_id = a.id AND v1.anzahl_dateien > 0)
        AND NOT EXISTS (SELECT 1 FROM editionen v2 WHERE v2.album_id = a.id AND v2.anzahl_dateien > 0 AND v2.beste_qualitaet " . PFLEGE_VERLUSTFREI . ')';
}

/**
 * Aufgeteilte Alben: eine Tags-Edition, die in eine andere Edition desselben Albums gehört – weil sie genau deren
 * Lücken füllen könnte (MusicBrainz-Titel ohne Datei) oder weil ihr Ordner nach CD/Disc/Bonus heißt.
 * Rückgabe: [album_id => ['von' => edition, 'nach' => edition]]
 * $alben: nur diese Alben prüfen (null = alle)
 */
function pflege_aufgeteilt(?array $alben = null): array
{
    $p = [];
    $nur = '';
    if ($alben !== null) {
        $alben = array_values(array_filter(array_map('intval', $alben)));
        if (!$alben) {
            return [];
        }
        [$in, $p] = db_in($alben);
        $nur = " AND e.album_id IN {$in}";
    }
    $zeilen = db_alle("SELECT e.album_id, e.id AS von, s.id AS nach, e.anzahl_tracks AS n,
            SUBSTRING_INDEX(e.ordner, '/', -1) REGEXP '(?i)(^|[^[:alpha:]])(cd|disc|disk)[ ._-]*[0-9]+|bonus' AS ordner_passt
        FROM editionen e
        JOIN editionen s ON s.album_id = e.album_id AND s.id <> e.id AND s.anzahl_tracks > 0
        WHERE e.quelle = 'tags' AND e.anzahl_tracks > 0{$nur} AND (
            (s.anzahl_dateien < s.anzahl_tracks AND e.anzahl_tracks <= s.anzahl_tracks - s.anzahl_dateien)
            OR SUBSTRING_INDEX(e.ordner, '/', -1) REGEXP '(?i)(^|[^[:alpha:]])(cd|disc|disk)[ ._-]*[0-9]+|bonus'
        )
        ORDER BY e.album_id, (s.anzahl_dateien < s.anzahl_tracks) DESC, s.quelle = 'musicbrainz' DESC, s.anzahl_tracks DESC", $p);
    $aus = [];
    foreach ($zeilen as $z) {
        $a = (int) $z['album_id'];
        if (isset($aus[$a])) {
            continue;
        }
        // Nur über die Lücken gefunden: es muss auch nach denselben Stücken aussehen (sonst ist es eher eine zweite, gleiche Edition)
        if (!(int) $z['ordner_passt']) {
            require_once __DIR__ . '/editionen_verschieben.php';
            $plan = ev_planen((int) $z['von'], (int) $z['nach'], [], 'nummer');
            if ($plan['zaehler']['luecke'] * 2 < (int) $z['n']) {
                continue;
            }
        }
        $aus[$a] = ['von' => (int) $z['von'], 'nach' => (int) $z['nach']];
    }
    return $aus;
}

/** Zahlen für die Kacheln „Bibliothek pflegen“ und den Pflegegrad. */
function pflege_zahlen(): array
{
    $alle = (int) db_wert('SELECT COUNT(*) FROM alben');
    $ohneMb = (int) db_wert("SELECT COUNT(DISTINCT e.album_id) FROM editionen e JOIN alben a ON a.id = e.album_id WHERE e.quelle = 'tags' AND a.mb_ohne = 0");
    $ohneCover = (int) db_wert("SELECT COUNT(*) FROM alben a JOIN editionen e ON e.id = a.anzeige_edition_id WHERE e.cover_datei = ''");
    $lh = konfig()['lautheit']['aktiv'] ? db_zeile('SELECT COUNT(*) AS alle, SUM(lautheit_am IS NOT NULL) AS fertig FROM dateien WHERE track_id IS NOT NULL') : null;
    $anteile = [];
    if ($alle > 0) {
        $anteile['abgeglichen'] = round(100 * ($alle - $ohneMb) / $alle);
        $anteile['cover'] = round(100 * ($alle - $ohneCover) / $alle);
    }
    if ($lh && (int) $lh['alle'] > 0) {
        $anteile['lautheit'] = round(100 * (int) $lh['fertig'] / (int) $lh['alle']);
    }
    return [
        'neu' => (int) db_wert('SELECT COUNT(*) FROM alben WHERE gesichtet = 0'),
        'ohne_mb' => $ohneMb,
        'aufgeteilt' => count(pflege_aufgeteilt()),
        'unvollstaendig' => (int) db_wert('SELECT COUNT(*) FROM alben a JOIN editionen e ON e.id = a.anzeige_edition_id WHERE e.anzahl_dateien < e.anzahl_tracks'),
        'mehrere' => (int) db_wert('SELECT COUNT(*) FROM (SELECT album_id FROM editionen GROUP BY album_id HAVING COUNT(*) > 1) x'),
        'ohne_cover' => $ohneCover,
        'verlustbehaftet' => (int) db_wert('SELECT COUNT(*) FROM alben a WHERE ' . pflege_sql_verlustbehaftet()),
        'liedtexte' => (static function () { require_once __DIR__ . '/liedtexte.php'; try { return lt_zahlen(); } catch (Throwable $e) { return null; } })(),
        'alben' => $alle,
        'anteile' => $anteile,
        'grad' => $anteile ? (int) round(array_sum($anteile) / count($anteile)) : null,
    ];
}

/** Posteingang: die neuesten ungesichteten Alben mit Stand (MusicBrainz, Cover, Lautheit). */
function pflege_eingang(int $anzahl = 5): array
{
    $zeilen = db_alle('SELECT a.id, a.titel, a.credit_id, a.erstjahr, a.mb_ohne, e.id AS edition_id, e.cover_datei, e.beste_qualitaet, e.quelle AS ed_quelle,
            (SELECT COUNT(*) FROM editionen t WHERE t.album_id = a.id AND t.quelle = \'tags\') AS tags_ed,
            (SELECT COUNT(*) FROM editionen l WHERE l.album_id = a.id AND l.anzahl_dateien > 0 AND l.album_lautheit_am IS NULL) AS lh_offen
        FROM alben a LEFT JOIN editionen e ON e.id = a.anzeige_edition_id WHERE a.gesichtet = 0 ORDER BY a.id DESC LIMIT ' . max(1, min(50, $anzahl)));
    $credits = credit_listen(array_column($zeilen, 'credit_id'));
    $geteilt = pflege_aufgeteilt(array_column($zeilen, 'id'));
    $nachTitel = [];
    foreach ($geteilt as $g) {
        $nachTitel[$g['nach']] = null;
    }
    if ($nachTitel) {
        [$in, $pp] = db_in(array_keys($nachTitel));
        foreach (db_alle("SELECT id, titel FROM editionen WHERE id IN {$in}", $pp) as $e) {
            $nachTitel[(int) $e['id']] = $e['titel'];
        }
    }
    $lhAktiv = (bool) konfig()['lautheit']['aktiv'];
    return array_map(static function ($z) use ($credits, $geteilt, $nachTitel, $lhAktiv) {
        $id = (int) $z['id'];
        $g = $geteilt[$id] ?? null;
        return [
            'id' => $id, 'titel' => $z['titel'], 'kuenstler' => $credits[(int) $z['credit_id']] ?? [], 'jahr' => $z['erstjahr'] !== null ? (int) $z['erstjahr'] : null,
            'edition_id' => $z['edition_id'] !== null ? (int) $z['edition_id'] : null, 'qualitaet' => $z['beste_qualitaet'], 'cover' => bild_url('cover', $z['cover_datei'], 300),
            'mb' => (int) $z['tags_ed'] === 0 || (int) $z['mb_ohne'] === 1, 'eigen' => (int) $z['mb_ohne'] === 1, 'hat_cover' => (string) $z['cover_datei'] !== '',
            'lautheit' => !$lhAktiv ? null : ((int) $z['lh_offen'] > 0 ? 'laeuft' : 'gut'),
            'aufgeteilt' => $g ? ['von' => $g['von'], 'nach' => $g['nach'], 'nach_titel' => $nachTitel[$g['nach']] ?? ''] : null,
        ];
    }, $zeilen);
}

/** POST /admin/eingang/gesichtet – {ids:[…]} oder {passende:true} (abgeglichen, mit Cover, nicht aufgeteilt). */
function api_admin_eingang_gesichtet(): array
{
    if (api_wert('passende')) {
        $kandidaten = array_map('intval', array_column(db_alle("SELECT a.id FROM alben a JOIN editionen e ON e.id = a.anzeige_edition_id
            WHERE a.gesichtet = 0 AND e.cover_datei <> '' AND (a.mb_ohne = 1 OR NOT EXISTS (SELECT 1 FROM editionen t WHERE t.album_id = a.id AND t.quelle = 'tags'))"), 'id'));
        $geteilt = pflege_aufgeteilt($kandidaten);
        $ids = array_values(array_filter($kandidaten, static fn($i) => !isset($geteilt[$i])));
    } else {
        $ids = array_values(array_unique(array_filter(array_map('intval', (array) api_wert('ids', [])), static fn($i) => $i > 0)));
    }
    foreach (array_chunk($ids, 1000) as $teil) {
        [$in, $pp] = db_in($teil);
        db_tun("UPDATE alben SET gesichtet = 1 WHERE id IN {$in}", $pp);
    }
    return ['ok' => true, 'abgehakt' => count($ids), 'offen' => (int) db_wert('SELECT COUNT(*) FROM alben WHERE gesichtet = 0')];
}
