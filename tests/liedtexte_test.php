<?php
// Liedtexte (mit echter MariaDB und ffmpeg, LRCLIB als Attrappe – siehe .github/workflows/editionen.yml):
// .lrc neben der Datei, Text im Tag, LRCLIB (passend, unsicher, nicht gefunden, instrumental), Sperrliste nach
// „falsch“, Treffer ohne den abgelehnten, Übernehmen von Hand, Zurück, .lrc schreiben und wieder entfernen.
declare(strict_types=1);
require_once __DIR__ . '/../app/includes/api.php';
require_once __DIR__ . '/../app/includes/liedtexte.php';
require_once __DIR__ . '/../app/includes/pflege.php';

$fehler = 0;
$pruef = static function (bool $ok, string $text) use (&$fehler): void {
    echo ($ok ? '✓ ' : '✗ ') . $text . "\n";
    if (!$ok) {
        $fehler++;
        echo "::error title=Liedtexte::{$text}\n";
    }
};
$wurzel = konfig()['pfade']['musik'];
$zaehler = static fn(): array => json_decode((string) file_get_contents('http://127.0.0.1:8778/zaehler'), true) ?: [];
$datei = static function (string $rel, array $tags) use ($wurzel): void {
    @mkdir(dirname($wurzel . '/' . $rel), 0775, true);
    $meta = '';
    foreach ($tags as $k => $v) {
        $meta .= ' -metadata ' . escapeshellarg($k . '=' . $v);
    }
    shell_exec('ffmpeg -nostdin -loglevel error -y -f lavfi -i ' . escapeshellarg('sine=frequency=440:duration=5') . ' -ac 2 -ar 44100 -c:a flac' . $meta . ' ' . escapeshellarg($wurzel . '/' . $rel));
};
$basis = ['ARTIST' => 'Liedband', 'ALBUMARTIST' => 'Liedband', 'ALBUM' => 'Texte', 'DATE' => '2010'];
$titel = ['Mit Datei', 'Mit Tag', 'Online', 'Falsch', 'Fehlt', 'Instrumental'];
foreach ($titel as $i => $t) {
    $tags = $basis + ['TITLE' => $t, 'TRACKNUMBER' => (string) ($i + 1)];
    if ($t === 'Mit Tag') {
        $tags['LYRICS'] = "[00:00.40]Aus dem Tag eins\n[00:01.40]Aus dem Tag zwei\n[00:02.40]Aus dem Tag drei";
    }
    $datei('Liedband/Texte (2010)/0' . ($i + 1) . " - {$t}.flac", $tags);
}
file_put_contents($wurzel . '/Liedband/Texte (2010)/01 - Mit Datei.lrc', "\xEF\xBB\xBF[ar:Liedband]\n[00:00.30]Aus der Datei eins\n[00:01.30]Aus der Datei zwei\n[00:02.30]Aus der Datei drei\n");
exec('php ' . escapeshellarg(__DIR__ . '/../app/scripts/scan.php') . ' voll 2>&1', $aus, $rc);
if ($rc !== 0) {
    echo implode("\n", array_slice($aus, -20)) . "\n";
    exit(1);
}
$id = [];
foreach ($titel as $t) {
    $id[$t] = (int) db_wert('SELECT t.id FROM tracks t JOIN dateien d ON d.track_id = t.id WHERE t.titel = :t', ['t' => $t]);
}
$pruef(!in_array(0, $id, true), 'Scan: sechs Titel (' . json_encode($id) . ')');

// Aus den Dateien – ohne LRCLIB zu fragen
$vorher = $zaehler();
$z = lt_ermitteln($id['Mit Datei'], true);
$pruef(($z['quelle'] ?? '') === 'lrc' && $z['art'] === 'sync' && (lt_lrc_zeilen($z['text'])[0][1] ?? '') === 'Aus der Datei eins', '.lrc neben der Datei: synchron, BOM entfernt');
$z = lt_ermitteln($id['Mit Tag'], true);
$pruef(($z['quelle'] ?? '') === 'tag' && $z['art'] === 'sync', 'LYRICS-Tag: synchron (' . ($z['quelle'] ?? '-') . ')');
$pruef(($zaehler()['/api/get'] ?? 0) === ($vorher['/api/get'] ?? 0), 'für Texte aus Dateien keine Anfrage an LRCLIB');

// LRCLIB
$z = lt_ermitteln($id['Online'], true);
$pruef(($z['quelle'] ?? '') === 'lrclib' && (int) $z['lrclib_id'] === 101 && !(int) $z['unsicher'], 'LRCLIB: passender Text übernommen, sicher');
$pruef(str_starts_with((string) ($zaehler()['ua'] ?? ''), 'Amberwave/'), 'LRCLIB: mit User-Agent gefragt');
$z = lt_ermitteln($id['Falsch'], true);
$pruef((int) ($z['unsicher'] ?? 0) === 1 && str_contains((string) $z['gruende'], 'zu_lang'), 'LRCLIB: Text länger als der Titel → „vielleicht falsch“');
$z = lt_ermitteln($id['Instrumental'], true);
$pruef(($z['art'] ?? '') === 'ohne', 'LRCLIB: instrumental → ohne Gesang');
$z = lt_ermitteln($id['Fehlt'], true);
$naechster = (string) db_wert('SELECT naechster FROM liedtext_suche WHERE track_id = :id', ['id' => $id['Fehlt']]);
$pruef($z === null && strtotime($naechster) > time() + 80000, 'LRCLIB: nicht gefunden → in einem Tag noch einmal');
$n = $zaehler()['/api/get'] ?? 0;
lt_ermitteln($id['Fehlt'], true);
$pruef(($zaehler()['/api/get'] ?? 0) === $n, 'nicht gefunden: bis dahin keine weitere Anfrage');
$pruef(!array_intersect(lt_kandidaten(1000), array_values($id)), 'Hintergrund: keiner unserer Titel mehr dran');

// Falsch → Sperrliste, Treffer ohne den abgelehnten, anderen nehmen, zurück
lt_falsch($id['Falsch'], 'falsch');
$z = lt_zeile($id['Falsch']);
$pruef(($z['art'] ?? '') === 'aus' && !(int) $z['gesperrt'] && $z['vorher'] !== null, 'falsch: verworfen, vorige Fassung aufgehoben');
$pruef(lt_abgelehnt($id['Falsch']) === [201], 'falsch: LRCLIB-Eintrag 201 auf der Sperrliste');
$tr = lt_treffer($id['Falsch']);
$pruef(array_column($tr['treffer'], 'id') === [202], 'Treffer ohne den abgelehnten (' . json_encode(array_column($tr['treffer'], 'id')) . ')');
$pruef(($tr['treffer'][0]['abweichung_s'] ?? null) === 1 && $tr['treffer'][0]['synchron'], 'Treffer: Dauer-Abweichung und synchron');
lt_nehmen($id['Falsch'], 202);
$z = lt_zeile($id['Falsch']);
$pruef((int) $z['lrclib_id'] === 202 && !(int) $z['unsicher'] && $z['art'] === 'sync', 'anderen Treffer übernommen');
db_tun('DELETE FROM liedtexte WHERE track_id = :id', ['id' => $id['Falsch']]);
db_tun('DELETE FROM liedtext_suche WHERE track_id = :id', ['id' => $id['Falsch']]);
lt_ermitteln($id['Falsch'], true, true);
$pruef(lt_zeile($id['Falsch']) === null, 'abgelehnter Eintrag wird nie wieder automatisch geholt');

// Von Hand, gesperrt; eine .lrc schlägt LRCLIB
lt_speichern($id['Online'], "[00:01.00]Von Hand eins\n[00:02.00]zwei\n[00:03.00]drei", 'hand', null, null, [], true);
file_put_contents($wurzel . '/Liedband/Texte (2010)/03 - Online.lrc', "[00:00.10]Datei eins\n[00:01.10]Datei zwei\n[00:02.10]Datei drei\n");
$pruef((lt_ermitteln($id['Online'], true)['quelle'] ?? '') === 'hand', 'gesperrt von Hand: auch eine neue .lrc überschreibt nicht');
lt_zurueck($id['Online']);
$pruef((lt_zeile($id['Online'])['quelle'] ?? '') === 'lrclib', 'zurück: vorige Fassung (LRCLIB) wieder da');
db_tun('UPDATE liedtexte SET gesperrt = 0 WHERE track_id = :id', ['id' => $id['Online']]);
$pruef((lt_ermitteln($id['Online'], true)['quelle'] ?? '') === 'lrc', 'neue .lrc neben der Datei ersetzt den LRCLIB-Text');
unlink($wurzel . '/Liedband/Texte (2010)/03 - Online.lrc');

// .lrc schreiben (nur geprüfte, nur mit Schreibrecht) und mit dem Text wieder entfernen
einstellung_setzen('liedtext_dateien', 'lrc');
einstellung_setzen('musik_schreiben', '1');
lt_speichern($id['Online'], "[00:00.50]Geschrieben eins\n[00:01.50]zwei\n[00:02.50]drei", 'hand');
$ziel = $wurzel . '/Liedband/Texte (2010)/03 - Online.lrc';
$pruef(is_file($ziel) && str_contains((string) file_get_contents($ziel), 'Geschrieben eins'), '.lrc neben die Datei geschrieben');
$pruef((lt_ermitteln($id['Online'], true)['quelle'] ?? '') === 'hand', 'die eigene .lrc zählt nicht als neue Datei');
lt_speichern($id['Falsch'], "[00:00.50]a\n[00:01.50]b\n[00:30.00]c", 'lrclib', null, 999, ['zu_lang']);
$pruef(!is_file($wurzel . '/Liedband/Texte (2010)/04 - Falsch.lrc'), 'unsichere Texte werden nicht geschrieben');
lt_falsch($id['Online'], 'aus');
$pruef(!is_file($ziel), 'Text entfernt → selbst geschriebene .lrc wieder weg');
$pruef(is_file($wurzel . '/Liedband/Texte (2010)/01 - Mit Datei.lrc'), 'fremde .lrc bleibt unangetastet');

$lz = lt_zahlen();
$pruef($lz['pruefen'] === 1 && $lz['fehlt'] >= 1 && $lz['sync'] >= 3, 'Zahlen: 1 zu prüfen (' . json_encode($lz) . ')');
echo $fehler ? "{$fehler} Fehler\n" : "alles gut\n";
exit($fehler ? 1 : 0);
