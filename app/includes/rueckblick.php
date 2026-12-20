<?php
// Jahresrückblick: was jemand in einem Jahr gehört hat – Stunden, Lieblingsalben, -künstler und -titel, Entdeckungen,
// Verlauf über die Monate und Tageszeiten. Alles aus dem eigenen Hörverlauf (wiedergaben), nur für das eigene Konto.
declare(strict_types=1);

/** GET /rueckblick?jahr=YYYY (ohne: das jüngste Jahr mit Wiedergaben) */
function api_rueckblick(array $user): array
{
    $uid = (int) $user['id'];
    $jahre = array_map('intval', array_column(db_alle('SELECT DISTINCT YEAR(gestartet_am) AS j FROM wiedergaben WHERE user_id = :u AND gezaehlt = 1 ORDER BY j DESC', ['u' => $uid]), 'j'));
    $jahr = (int) ($_GET['jahr'] ?? 0);
    if (!in_array($jahr, $jahre, true)) {
        $jahr = $jahre[0] ?? (int) date('Y');
    }
    $p = ['u' => $uid, 'a' => $jahr . '-01-01 00:00:00', 'b' => ($jahr + 1) . '-01-01 00:00:00'];
    $im = 'w.user_id = :u AND w.gestartet_am >= :a AND w.gestartet_am < :b';
    $basis = 'FROM wiedergaben w JOIN tracks t ON t.id = w.track_id JOIN datentraeger m ON m.id = t.datentraeger_id JOIN editionen e ON e.id = m.edition_id JOIN alben a ON a.id = e.album_id';

    $z = db_zeile("SELECT COALESCE(SUM(w.gehoert_sekunden), 0) AS sek, SUM(w.gezaehlt) AS n, COUNT(DISTINCT CASE WHEN w.gezaehlt = 1 THEN w.track_id END) AS titel,
            COUNT(DISTINCT CASE WHEN w.gezaehlt = 1 THEN a.id END) AS alben, COUNT(DISTINCT DATE(w.gestartet_am)) AS tage
        {$basis} WHERE {$im}", $p) ?: [];
    $kuenstlerZahl = (int) db_wert("SELECT COUNT(DISTINCT cn.kuenstler_id) FROM wiedergaben w JOIN tracks t ON t.id = w.track_id
        JOIN credit_namen cn ON cn.credit_id = t.credit_id WHERE {$im} AND w.gezaehlt = 1", $p);
    if (!(int) ($z['n'] ?? 0)) {
        return ['jahr' => $jahr, 'jahre' => $jahre, 'leer' => true];
    }

    $gruppe = 'a.id, a.titel, a.credit_id, a.typ, a.zusatz_typen, a.erstjahr, a.hinzugefuegt_am, e.id, e.jahr, e.cover_datei, e.beste_qualitaet, e.anzahl_tracks, e.anzahl_dateien, e.laenge_ms, a.editionen_einzeln, e.titel, e.kommentar, e.land, e.explizit';
    $alben = db_alle('SELECT ' . ALBUM_SPALTEN . ", COUNT(*) AS n, COALESCE(SUM(w.gehoert_sekunden), 0) AS sek {$basis}
        WHERE {$im} AND w.gezaehlt = 1 GROUP BY {$gruppe} ORDER BY n DESC, sek DESC LIMIT 10", $p);
    $albumItems = album_items($alben, $uid);
    foreach ($albumItems as $i => &$it) {
        $it['wiedergaben'] = (int) $alben[$i]['n'];
        $it['minuten'] = (int) round($alben[$i]['sek'] / 60);
    }
    unset($it);

    $kuenstler = db_alle("SELECT k.id, k.name, k.bild_datei, COUNT(*) AS n, COALESCE(SUM(w.gehoert_sekunden), 0) AS sek
        FROM wiedergaben w JOIN tracks t ON t.id = w.track_id JOIN credit_namen cn ON cn.credit_id = t.credit_id JOIN kuenstler k ON k.id = cn.kuenstler_id
        WHERE {$im} AND w.gezaehlt = 1 GROUP BY k.id, k.name, k.bild_datei ORDER BY n DESC, sek DESC LIMIT 10", $p);
    // Entdeckungen: zum ersten Mal überhaupt in diesem Jahr gehört (und dann gleich mehrmals)
    $neu = db_alle("SELECT k.id, k.name, k.bild_datei, COUNT(*) AS n, MIN(w.gestartet_am) AS erst
        FROM wiedergaben w JOIN tracks t ON t.id = w.track_id JOIN credit_namen cn ON cn.credit_id = t.credit_id JOIN kuenstler k ON k.id = cn.kuenstler_id
        WHERE {$im} AND w.gezaehlt = 1
          AND NOT EXISTS (SELECT 1 FROM wiedergaben w2 JOIN tracks t2 ON t2.id = w2.track_id JOIN credit_namen c2 ON c2.credit_id = t2.credit_id
                          WHERE w2.user_id = :u2 AND w2.gezaehlt = 1 AND w2.gestartet_am < :a2 AND c2.kuenstler_id = k.id)
        GROUP BY k.id, k.name, k.bild_datei HAVING n >= 3 ORDER BY n DESC LIMIT 8", $p + ['u2' => $uid, 'a2' => $p['a']]);
    $kuenstlerAus = static fn(array $l) => array_map(static fn($k) => [
        'id' => (int) $k['id'], 'name' => (string) $k['name'], 'bild' => bild_url('kuenstler', $k['bild_datei'], 300),
        'wiedergaben' => (int) $k['n'], 'minuten' => isset($k['sek']) ? (int) round($k['sek'] / 60) : null,
        'erst' => isset($k['erst']) ? iso($k['erst']) : null,
    ], $l);

    $titel = db_alle("SELECT w.track_id, COUNT(*) AS n FROM wiedergaben w WHERE {$im} AND w.gezaehlt = 1 GROUP BY w.track_id ORDER BY n DESC, MAX(w.gestartet_am) DESC LIMIT 10", $p);
    $zahlen = array_column($titel, 'n', 'track_id');
    $titelItems = tracks_mit_album(array_map('intval', array_column($titel, 'track_id')), $uid);
    foreach ($titelItems as &$tr) {
        $tr['wiedergaben'] = (int) ($zahlen[$tr['id']] ?? 0);
    }
    unset($tr);
    usort($titelItems, static fn($x, $y) => $y['wiedergaben'] <=> $x['wiedergaben']);

    $monate = array_fill(0, 12, 0);
    foreach (db_alle("SELECT MONTH(w.gestartet_am) AS m, SUM(w.gehoert_sekunden) AS sek FROM wiedergaben w WHERE {$im} GROUP BY m", $p) as $r) {
        $monate[(int) $r['m'] - 1] = (int) round($r['sek'] / 60);
    }
    $stunden = array_fill(0, 24, 0);
    foreach (db_alle("SELECT HOUR(w.gestartet_am) AS h, SUM(w.gehoert_sekunden) AS sek FROM wiedergaben w WHERE {$im} GROUP BY h", $p) as $r) {
        $stunden[(int) $r['h']] = (int) round($r['sek'] / 60);
    }
    $wochentage = array_fill(0, 7, 0);   // Montag = 0
    foreach (db_alle("SELECT WEEKDAY(w.gestartet_am) AS d, SUM(w.gehoert_sekunden) AS sek FROM wiedergaben w WHERE {$im} GROUP BY d", $p) as $r) {
        $wochentage[(int) $r['d']] = (int) round($r['sek'] / 60);
    }
    $tag = db_zeile("SELECT DATE(w.gestartet_am) AS d, SUM(w.gehoert_sekunden) AS sek FROM wiedergaben w WHERE {$im} GROUP BY d ORDER BY sek DESC LIMIT 1", $p);
    $erster = db_wert("SELECT w.track_id FROM wiedergaben w WHERE {$im} AND w.gezaehlt = 1 ORDER BY w.gestartet_am, w.id LIMIT 1", $p);
    $ersterTitel = $erster ? (tracks_mit_album([(int) $erster], $uid)[0] ?? null) : null;

    return [
        'jahr' => $jahr, 'jahre' => $jahre, 'leer' => false,
        'zahlen' => [
            'minuten' => (int) round(((int) $z['sek']) / 60), 'wiedergaben' => (int) $z['n'], 'titel' => (int) $z['titel'],
            'alben' => (int) $z['alben'], 'kuenstler' => $kuenstlerZahl, 'tage' => (int) $z['tage'],
        ],
        'alben' => $albumItems,
        'kuenstler' => $kuenstlerAus($kuenstler),
        'entdeckungen' => $kuenstlerAus($neu),
        'titel' => $titelItems,
        'monate' => $monate, 'stunden' => $stunden, 'wochentage' => $wochentage,
        'staerkster_tag' => $tag ? ['datum' => (string) $tag['d'], 'minuten' => (int) round($tag['sek'] / 60)] : null,
        'erster_titel' => $ersterTitel,
    ];
}
