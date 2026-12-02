<?php
// Editionen zusammenlegen / Titel verschieben (mit echter MariaDB und ffmpeg, siehe .github/workflows/editionen.yml):
// Eine CD 2 im eigenen Ordner wird als eigene Edition erkannt und in die Edition der CD 1 gelegt; ein Titel füllt eine
// Lücke („Datei fehlt“), einer wird zweite Datei. Danach wird neu eingelesen – das Ergebnis muss bleiben, ebenso Playlist,
// Favorit und Verlauf. Zum Schluss wandert ein einzelner Titel in ein anderes Album und bleibt auch dort.
declare(strict_types=1);
require_once __DIR__ . '/../app/includes/api.php';
require_once __DIR__ . '/../app/includes/editionen_verschieben.php';
require_once __DIR__ . '/../app/includes/pflege.php';

$fehler = 0;
$pruef = static function (bool $ok, string $text) use (&$fehler): void {
    echo ($ok ? '✓ ' : '✗ ') . $text . "\n";
    if (!$ok) {
        $fehler++;
        echo "::error title=Editionen::{$text}\n";
    }
};
$wurzel = konfig()['pfade']['musik'];
$datei = static function (string $rel, array $tags, int $sek = 5) use ($wurzel): void {
    @mkdir(dirname($wurzel . '/' . $rel), 0775, true);
    $meta = '';
    foreach ($tags as $k => $v) {
        $meta .= ' -metadata ' . escapeshellarg($k . '=' . $v);
    }
    shell_exec('ffmpeg -nostdin -loglevel error -y -f lavfi -i ' . escapeshellarg("sine=frequency=440:duration={$sek}") . ' -ac 2 -ar 44100 -c:a flac' . $meta . ' ' . escapeshellarg($wurzel . '/' . $rel));
};
$scan = static function (string $art = 'neu'): void {
    exec('php ' . escapeshellarg(__DIR__ . '/../app/scripts/scan.php') . ' ' . $art . ' 2>&1', $aus, $rc);
    if ($rc !== 0) {
        echo implode("\n", array_slice($aus, -20)) . "\n";
        exit(1);
    }
};
$editionVon = static fn(string $ordner): ?int => ($id = db_wert('SELECT id FROM editionen WHERE ordner = :o', ['o' => $ordner])) ? (int) $id : null;
$titelVon = static fn(int $e): array => db_alle('SELECT t.id, m.pos AS disc, t.pos, t.titel, (SELECT COUNT(*) FROM dateien d WHERE d.track_id = t.id) AS n
    FROM tracks t JOIN datentraeger m ON m.id = t.datentraeger_id WHERE m.edition_id = :e ORDER BY m.pos, t.pos, t.id', ['e' => $e]);
$editionVonTrack = static fn(int $t): ?int => ($id = db_wert('SELECT m.edition_id FROM tracks t JOIN datentraeger m ON m.id = t.datentraeger_id WHERE t.id = :t', ['t' => $t])) ? (int) $id : null;

// Bibliothek: CD 1 und CD 2 in zwei Ordnern (CD 2 mit „[Disc 2]“ im Albumtitel), dazu ein zweites Album
$basis = ['ARTIST' => 'Testband', 'ALBUMARTIST' => 'Testband'];
foreach (['Song One', 'Song Two', 'Song Three'] as $i => $t) {
    $datei('Testband/Album (2001)/0' . ($i + 1) . " - {$t}.flac", $basis + ['ALBUM' => 'Album', 'TITLE' => $t, 'TRACKNUMBER' => (string) ($i + 1), 'DISCNUMBER' => '1', 'DATE' => '2001']);
}
foreach (['Song Four', 'Song Five', 'Song Six', 'Song Two'] as $i => $t) {
    $datei('Testband/Album (2001) Bonus/0' . ($i + 1) . " - {$t}.flac", $basis + ['ALBUM' => 'Album [Disc 2]', 'TITLE' => $t, 'TRACKNUMBER' => (string) ($i + 1), 'DISCNUMBER' => '2', 'DATE' => '2001'], 6 + $i);
}
$datei('Testband/Album (2001) Extra/03 - Song Three (alt mix).flac', $basis + ['ALBUM' => 'Album', 'TITLE' => 'Song Three (alt mix)', 'TRACKNUMBER' => '3', 'DISCNUMBER' => '1', 'DATE' => '2001']);
foreach (['Other A', 'Other B'] as $i => $t) {
    $datei('Testband/Other (2005)/0' . ($i + 1) . " - {$t}.flac", $basis + ['ALBUM' => 'Other', 'TITLE' => $t, 'TRACKNUMBER' => (string) ($i + 1), 'DATE' => '2005']);
}
$scan('voll');

$e1 = $editionVon('Testband/Album (2001)');
$e2 = $editionVon('Testband/Album (2001) Bonus');
$eo = $editionVon('Testband/Other (2005)');
$pruef($e1 && $e2 && $eo, "Scan: drei Editionen ({$e1}, {$e2}, {$eo})");
if (!$e1 || !$e2 || !$eo) {
    print_r(db_alle('SELECT id, album_id, ordner, quelle FROM editionen'));
    exit(1);
}
$pruef((int) db_wert('SELECT album_id FROM editionen WHERE id = :a', ['a' => $e1]) === (int) db_wert('SELECT album_id FROM editionen WHERE id = :a', ['a' => $e2]),
    'CD 1 und CD 2 sind zwei Editionen desselben Albums');

// Verwaltungsübersicht: neu eingetroffen, aufgeteilt erkannt (Ordner „… Bonus“), nichts verlustbehaftet
$pz = pflege_zahlen();
$pruef($pz['neu'] === 2 && count(pflege_eingang(5)) === 2, "Übersicht: 2 Alben neu eingetroffen ({$pz['neu']})");
$geteilt = pflege_aufgeteilt();
$albumE1 = (int) db_wert('SELECT album_id FROM editionen WHERE id = :e', ['e' => $e1]);
$pruef(($geteilt[$albumE1]['von'] ?? 0) === $e2 && $pz['aufgeteilt'] === 1, 'Übersicht: Bonus-Ordner als aufgeteilt erkannt (' . json_encode($geteilt) . ')');
$pruef($pz['verlustbehaftet'] === 0 && $pz['grad'] !== null, 'Übersicht: nur FLAC → nichts verlustbehaftet, Pflegegrad berechnet');
db_tun('UPDATE alben SET gesichtet = 1 WHERE id = :a', ['a' => $albumE1]);
$pruef(pflege_zahlen()['neu'] === 1, 'Übersicht: abgehakt → 1 neu');

// Ziel-Edition hat auf CD 2 schon einen Titel ohne Datei (wie bei MusicBrainz „Datei fehlt“) und einen, der danach fehlen bleibt
$dt2 = db_einfuegen('INSERT INTO datentraeger (edition_id, pos) VALUES (:e, 2)', ['e' => $e1]);
$luecke = db_einfuegen("INSERT INTO tracks (mbid, datentraeger_id, pos, nummer, titel, laenge_ms) VALUES ('00000000-0000-4000-8000-000000000001', :d, 1, '1', 'Song Four (Remastered 2011)', 6000)", ['d' => $dt2]);
$fehlt = db_einfuegen("INSERT INTO tracks (mbid, datentraeger_id, pos, nummer, titel, laenge_ms) VALUES ('00000000-0000-4000-8000-000000000002', :d, 9, '9', 'Hidden Track', 60000)", ['d' => $dt2]);
db_tun("UPDATE editionen SET quelle = 'musicbrainz' WHERE id = :e", ['e' => $e1]);

// Nutzerdaten an Titeln der CD-2-Edition
$u = db_einfuegen("INSERT INTO users (vorname, nachname, benutzername, email, passwort_hash, rolle, status) VALUES ('T', 'T', 'test', 'test@example.invalid', 'x', 'admin', 'aktiv')");
$q = $titelVon($e2);
$qFour = (int) $q[0]['id'];   // füllt die Lücke
$qFive = (int) $q[1]['id'];   // kommt dazu
$qTwo = (int) $q[3]['id'];    // „Song Two“ auf CD 2, Platz 4 → kommt dazu (anderer Platz), nicht doppelt
$pl = db_einfuegen("INSERT INTO playlists (user_id, name) VALUES (:u, 'Test')", ['u' => $u]);
db_tun('INSERT INTO playlist_eintraege (playlist_id, track_id, pos) VALUES (:p, :t, 1), (:p2, :t2, 2)', ['p' => $pl, 't' => $qFour, 'p2' => $pl, 't2' => $qFive]);
db_tun("INSERT INTO favoriten (user_id, art, objekt_id) VALUES (:u, 'track', :t)", ['u' => $u, 't' => $qFour]);
db_tun('INSERT INTO wiedergaben (user_id, track_id, edition_id, gezaehlt) VALUES (:u, :t, :e, 1)', ['u' => $u, 't' => $qFour, 'e' => $e2]);
db_tun('INSERT INTO weiterhoeren (user_id, edition_id, track_id) VALUES (:u, :e, :t)', ['u' => $u, 'e' => $e2, 't' => $qFive]);

// Vorschau
$plan = ev_planen($e2, $e1, [], 'nummer');
$z = $plan['zaehler'];
$pruef($z['luecke'] === 1 && $z['neu'] === 3 && $z['doppelt'] === 0 && $z['fehlt'] === 1, 'Vorschau nach Nummer: 1 füllt Lücke, 3 kommen dazu, 1 fehlt weiter (' . json_encode($z) . ')');
$pruef($plan['quelle_leer'] === true, 'Vorschau: Quelle ist danach leer');
$planCd = ev_planen($e2, $e1, [], 'cd');
$pruef($planCd['zaehler']['neu'] === 4 && max(array_column($planCd['ziel'], 'disc')) === 3, 'Vorschau als eigene CD: 4 Titel als CD 3');
$pruef((bool) $titelVon($e2), 'Vorschau ändert nichts');

// Ausführen
$r = ev_ausfuehren($e2, $e1, [], 'nummer');
$pruef($r['quelle_geloescht'] && !db_wert('SELECT 1 FROM editionen WHERE id = :e', ['e' => $e2]), 'Zusammengelegt: CD-2-Edition aufgelöst');
$nach = $titelVon($e1);
$pruef(count($nach) === 8, 'Ziel hat 8 Titel (3 + 2 auf CD 2 + 3 dazu), ' . count($nach) . ' gefunden');
$pruef((int) db_wert('SELECT COUNT(*) FROM dateien WHERE track_id = :t', ['t' => $luecke]) === 1, 'Lücke „Song Four (Remastered 2011)“ hat jetzt die Datei');
$pruef($editionVonTrack($qFive) === $e1, 'kommt dazu: Titel „Song Five“ ist mit seiner ID mitgewandert');
$pruef((int) db_wert('SELECT track_id FROM playlist_eintraege WHERE playlist_id = :p AND pos = 1', ['p' => $pl]) === $luecke, 'Playlist zeigt auf den Ziel-Titel');
$pruef((bool) db_wert("SELECT 1 FROM favoriten WHERE art = 'track' AND objekt_id = :t", ['t' => $luecke]), 'Favorit zeigt auf den Ziel-Titel');
$pruef((int) db_wert('SELECT COUNT(*) FROM wiedergaben WHERE track_id = :t AND edition_id = :e', ['t' => $luecke, 'e' => $e1]) === 1, 'Verlauf zeigt auf Ziel-Titel und -Edition');
$pruef((int) db_wert('SELECT edition_id FROM weiterhoeren WHERE user_id = :u', ['u' => $u]) === $e1, 'Weiterhören zeigt auf die Ziel-Edition');
$pruef(db_wert('SELECT quelle FROM editionen WHERE id = :e', ['e' => $e1]) === 'musicbrainz', 'Ziel bleibt MusicBrainz-Edition');
$vorher = json_encode($titelVon($e1));

// Neu einlesen (inkrementell und voll): alles bleibt
foreach (['neu', 'voll'] as $art) {
    $scan($art);
    $jetzt = json_encode($titelVon($e1));
    $pruef($jetzt === $vorher, "nach Scan „{$art}“: Ziel-Edition unverändert" . ($jetzt === $vorher ? '' : "\n  vorher {$vorher}\n  jetzt  {$jetzt}"));
    $pruef(!db_wert('SELECT 1 FROM editionen WHERE ordner = :o', ['o' => 'Testband/Album (2001) Bonus']), "nach Scan „{$art}“: keine neue Edition für den CD-2-Ordner");
    $pruef((int) db_wert('SELECT COUNT(*) FROM playlist_eintraege WHERE playlist_id = :p', ['p' => $pl]) === 2, "nach Scan „{$art}“: Playlist vollständig");
}

// Zweite Fassung eines vorhandenen Titels (eigener Ordner „Extra“) → doppelt
$ex = $editionVon('Testband/Album (2001) Extra');
$pruef((bool) $ex, 'Extra-Ordner ist eine eigene Edition');
$planEx = ev_planen($ex, $e1, [], 'nummer');
$pruef($planEx['zaehler']['doppelt'] === 1, 'Vorschau: „Song Three (alt mix)“ wird zweite Datei von „Song Three“');
ev_ausfuehren($ex, $e1, [], 'nummer');
$drei = array_values(array_filter($titelVon($e1), static fn($t) => $t['titel'] === 'Song Three'))[0] ?? ['n' => 0];
$pruef((int) $drei['n'] === 2, '„Song Three“ hat jetzt zwei Dateien');
$scan('voll');
$drei = array_values(array_filter($titelVon($e1), static fn($t) => $t['titel'] === 'Song Three'))[0] ?? ['n' => 0];
$pruef((int) $drei['n'] === 2 && !$editionVon('Testband/Album (2001) Extra'), 'nach Scan: zwei Dateien, keine Extra-Edition');

// Einzelner Titel in eine Tags-Edition eines anderen Albums: Ziel wird „manuell“, Quelle behält den Rest
$song1 = (int) $titelVon($e1)[0]['id'];
$r = ev_ausfuehren($e1, $eo, [$song1], 'nummer');
$pruef(!$r['quelle_geloescht'] && $editionVonTrack($song1) === $eo, 'Einzelner Titel wandert ins andere Album, Quelle bleibt');
$pruef(db_wert('SELECT quelle FROM editionen WHERE id = :e', ['e' => $eo]) === 'manuell', 'Tags-Ziel wird „manuell“ (der Scan baut es nicht neu auf)');
$posSong1 = (int) db_wert('SELECT pos FROM tracks WHERE id = :t', ['t' => $song1]);
$pruef($posSong1 === 3, "Platz 1 war belegt (anderes Stück) → hinten angehängt (Platz {$posSong1})");
$eoVorher = json_encode($titelVon($eo));
$e1Vorher = json_encode($titelVon($e1));
$scan('voll');
$pruef(json_encode($titelVon($eo)) === $eoVorher, 'nach Scan: anderes Album behält den Titel');
$pruef(json_encode($titelVon($e1)) === $e1Vorher, 'nach Scan: Quelle ohne den Titel, sonst unverändert');

// Teilweise aus der (jetzt manuellen) Edition als eigene CD; der Rest bleibt
$a = $titelVon($eo);
$eoAlt = $eo;
$r = ev_ausfuehren($eo, $e1, [(int) $a[0]['id']], 'cd');
$pruef(!$r['quelle_geloescht'] && max(array_column($titelVon($e1), 'disc')) === 3, 'als eigene CD: Titel landet auf CD 3');
$scan('voll');
$pruef(count($titelVon($eoAlt)) === 2 && max(array_column($titelVon($e1), 'disc')) === 3, 'nach Scan: beides bleibt');

echo $fehler ? "\n{$fehler} Fehler\n" : "\nAlles in Ordnung\n";
exit($fehler ? 1 : 0);
