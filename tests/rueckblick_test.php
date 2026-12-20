<?php
// Hörverlauf-Auswertungen mit echter MariaDB (nach editor_test.php, nutzt dessen Bibliothek – siehe .github/workflows/editionen.yml):
// Startseite „Lange nicht gehört“ / „Vor einem Jahr um diese Zeit“ / Rückblick-Hinweis, Jahresrückblick und
// „Weiterhören von einem anderen Gerät“ (Karte und Übernehmen samt Pause-Befehl ans andere Gerät).
declare(strict_types=1);
require_once __DIR__ . '/../app/includes/api.php';
require_once __DIR__ . '/../app/includes/bilder.php';
require_once __DIR__ . '/../app/includes/api_bibliothek.php';
require_once __DIR__ . '/../app/includes/api_nutzer.php';
require_once __DIR__ . '/../app/includes/fernsteuerung.php';
require_once __DIR__ . '/../app/includes/rueckblick.php';

$fehler = 0;
$pruef = static function (bool $ok, string $text) use (&$fehler): void {
    echo ($ok ? '✓ ' : '✗ ') . $text . "\n";
    if (!$ok) {
        $fehler++;
        echo "::error title=Rückblick::{$text}\n";
    }
};

// je Album ein Titel (das „lange nicht gehörte“ Album soll ein anderes sein als die jetzt gehörten)
$tracks = array_map('intval', array_column(db_alle('SELECT MIN(t.id) AS id FROM tracks t JOIN datentraeger m ON m.id = t.datentraeger_id JOIN editionen e ON e.id = m.edition_id
    WHERE e.anzahl_dateien > 0 GROUP BY e.album_id ORDER BY id LIMIT 4'), 'id'));
if (count($tracks) < 2) {
    echo "::error title=Rückblick::keine Titel in der Bibliothek (läuft nach editor_test.php)\n";
    exit(1);
}
$uid = db_einfuegen("INSERT INTO users (vorname, nachname, benutzername, email, passwort_hash, rolle, status) VALUES ('R', 'R', 'rueckblick', 'rb@example.invalid', 'x', 'user', 'aktiv')");
$user = db_zeile('SELECT * FROM users WHERE id = :u', ['u' => $uid]);
$spiel = static function (int $track, string $wann, int $sek = 200) use ($uid): void {
    db_tun('INSERT INTO wiedergaben (user_id, track_id, gestartet_am, gehoert_sekunden, gezaehlt) VALUES (:u, :t, ' . $wann . ', :s, 1)', ['u' => $uid, 't' => $track, 's' => $sek]);
};
// dieses Jahr (heute, gestern), vor einem Jahr (± 3 Tage), lange her an zwei Tagen
$spiel($tracks[0], 'NOW()');
$spiel($tracks[0], 'NOW() - INTERVAL 1 HOUR');
$spiel($tracks[1], 'NOW() - INTERVAL 1 DAY');
$spiel($tracks[1], 'NOW() - INTERVAL 1 YEAR + INTERVAL 3 DAY');
$spiel($tracks[1], 'NOW() - INTERVAL 1 YEAR - INTERVAL 2 DAY');
$spiel($tracks[count($tracks) - 1], 'NOW() - INTERVAL 300 DAY');
$spiel($tracks[count($tracks) - 1], 'NOW() - INTERVAL 290 DAY');

$s = api_start($user);
$pruef(isset($s['lange_nicht'], $s['vor_einem_jahr']) && array_key_exists('rueckblick', $s), 'Startseite liefert Lange nicht gehört, Vor einem Jahr und Rückblick');
$langeAlbum = (int) db_wert('SELECT e.album_id FROM tracks t JOIN datentraeger m ON m.id = t.datentraeger_id JOIN editionen e ON e.id = m.edition_id WHERE t.id = :t', ['t' => $tracks[count($tracks) - 1]]);
$albumVon = static fn(int $t): int => (int) db_wert('SELECT e.album_id FROM tracks t JOIN datentraeger m ON m.id = t.datentraeger_id JOIN editionen e ON e.id = m.edition_id WHERE t.id = :t', ['t' => $t]);
$jetztAlben = [$albumVon($tracks[0]), $albumVon($tracks[1])];
if (!in_array($langeAlbum, $jetztAlben, true)) {
    $pruef(in_array($langeAlbum, array_column($s['lange_nicht'], 'id'), true), 'Lange nicht gehört: Album von vor 300 Tagen (an zwei Tagen gehört) erscheint');
}
$pruef(count($s['vor_einem_jahr']) >= 1, 'Vor einem Jahr um diese Zeit: Album erscheint');

$_GET['jahr'] = date('Y');
$r = api_rueckblick($user);
$pruef(!$r['leer'] && $r['zahlen']['wiedergaben'] >= 3 && count($r['monate']) === 12 && count($r['stunden']) === 24 && count($r['wochentage']) === 7, 'Rückblick: Zahlen, Monate, Stunden, Wochentage');
$pruef(count($r['alben']) >= 1 && count($r['titel']) >= 1 && $r['titel'][0]['wiedergaben'] >= 1, 'Rückblick: Top-Alben und Top-Titel');
$pruef(in_array((int) date('Y') - 1, $r['jahre'], true), 'Rückblick: Vorjahr ist wählbar');
$pruef($r['erster_titel'] !== null, 'Rückblick: erster Titel des Jahres');
$_GET['jahr'] = '1990';
$r2 = api_rueckblick($user);
$pruef((int) $r2['jahr'] === (int) $r['jahre'][0], 'Rückblick: unbekanntes Jahr → jüngstes Jahr');

// Weiterhören von einem anderen Gerät
$hier = db_einfuegen("INSERT INTO nutzer_geraete (user_id, geraet_hash, name) VALUES (:u, :h, 'PC')", ['u' => $uid, 'h' => hash('sha256', 'pc')]);
$handy = db_einfuegen("INSERT INTO nutzer_geraete (user_id, geraet_hash, name) VALUES (:u, :h, 'Handy')", ['u' => $uid, 'h' => hash('sha256', 'handy')]);
$GLOBALS['api_geraet_id'] = $hier;
$tr = tracks_mit_album([$tracks[1]], $uid)[0];
$liste = tracks_mit_album([$tracks[0], $tracks[1]], $uid);
$zustand = ['art' => 'pwa', 'mobil' => true, 'spielt' => false, 'pos' => 75.5, 'dauer' => 240, 'index' => 1, 'versatz' => 0, 'track' => $tr, 'kontext' => null, 't' => (int) round(microtime(true) * 1000) - 300000];
db_tun('INSERT INTO fern_praesenz (geraet_id, user_id, zustand, liste, zuletzt_am) VALUES (:g, :u, :z, :l, NOW(3) - INTERVAL 5 MINUTE)',
    ['g' => $handy, 'u' => $uid, 'z' => json_encode($zustand), 'l' => json_encode($liste)]);
$w = fern_weiterhoeren($user);
$pruef(($w['geraet']['id'] ?? 0) === $handy && abs($w['geraet']['pos'] - 75.5) < 0.01 && !$w['geraet']['online'], 'Weiterhören: Handy mit Titel und Stelle (offline, Stelle bleibt)');
$_POST = ['von' => $handy];
$u = fern_uebernehmen($user);
$pruef(count($u['liste']) === 2 && $u['index'] === 1 && (int) $u['liste'][1]['id'] === $tracks[1] && abs($u['pos'] - 75.5) < 0.01, 'Übernehmen: Warteschlange passt zum Titel, richtige Stelle');
$pruef(!(int) db_wert("SELECT COUNT(*) FROM fern_befehle WHERE ziel_id = :g AND befehl = 'holen'", ['g' => $handy]), 'Übernehmen: offline → kein Pause-Befehl');
// jetzt online und spielend: Stelle läuft weiter, Pause-Befehl geht hin
$zustand['spielt'] = true;
db_tun('UPDATE fern_praesenz SET zustand = :z, zuletzt_am = NOW(3) WHERE geraet_id = :g', ['z' => json_encode($zustand), 'g' => $handy]);
$u2 = fern_uebernehmen($user);
$pruef($u2['online'] && $u2['pos'] > 200 && $u2['pos'] <= 239 && (int) db_wert("SELECT COUNT(*) FROM fern_befehle WHERE ziel_id = :g AND befehl = 'holen'", ['g' => $handy]) === 1, 'Übernehmen: online → Stelle weitergerechnet (höchstens bis zum Titelende), dort pausiert');
// fremdes Gerät: nicht erlaubt
$fremd = db_einfuegen("INSERT INTO users (vorname, nachname, benutzername, email, passwort_hash, rolle, status) VALUES ('F', 'F', 'fremd', 'fremd@example.invalid', 'x', 'user', 'aktiv')");
try {
    fern_uebernehmen(db_zeile('SELECT * FROM users WHERE id = :u', ['u' => $fremd]));
    $pruef(false, 'Übernehmen: fremdes Gerät abgelehnt');
} catch (ApiFehler $e) {
    $pruef($e->getCode() === 404 || str_contains($e->getMessage(), 'nicht gefunden'), 'Übernehmen: fremdes Gerät abgelehnt');
}

echo $fehler ? "{$fehler} Fehler\n" : "alles gut\n";
exit($fehler ? 1 : 0);
