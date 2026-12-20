<?php
// Metadaten-Editor (mit echter MariaDB und ffmpeg – siehe .github/workflows/editionen.yml):
// alles zu einer Edition, ein Titel und mehrere Titel auf einmal (Nummern tauschen, Künstler, wie das Album),
// „von Hand“ und Schutz, nach einem Abgleich, Doppelte finden, Aufteilen, Zusammenführen samt Schreibweise,
// Stand der Dateien und nur Tags schreiben (Audio bleibt bitgenau).
declare(strict_types=1);
require_once __DIR__ . '/../app/includes/api.php';
require_once __DIR__ . '/../app/includes/editor.php';

$fehler = 0;
$pruef = static function (bool $ok, string $text) use (&$fehler): void {
    echo ($ok ? '✓ ' : '✗ ') . $text . "\n";
    if (!$ok) {
        $fehler++;
        echo "::error title=Editor::{$text}\n";
    }
};
$wurzel = konfig()['pfade']['musik'];
$datei = static function (string $rel, array $tags) use ($wurzel): void {
    @mkdir(dirname($wurzel . '/' . $rel), 0775, true);
    $meta = '';
    foreach ($tags as $k => $v) {
        $meta .= ' -metadata ' . escapeshellarg($k . '=' . $v);
    }
    shell_exec('ffmpeg -nostdin -loglevel error -y -f lavfi -i ' . escapeshellarg('sine=frequency=330:duration=4') . ' -ac 2 -ar 44100 -c:a flac' . $meta . ' ' . escapeshellarg($wurzel . '/' . $rel));
};
$tagsVon = static function (string $rel) use ($wurzel): array {
    $j = json_decode((string) shell_exec('ffprobe -v quiet -print_format json -show_format ' . escapeshellarg($wurzel . '/' . $rel)), true) ?: [];
    return array_change_key_case($j['format']['tags'] ?? [], CASE_UPPER);
};
$audioVon = static fn(string $rel): string => (string) shell_exec('ffmpeg -nostdin -loglevel error -i ' . escapeshellarg($wurzel . '/' . $rel) . ' -map 0:a -f md5 - 2>/dev/null');

$basis = ['ALBUMARTIST' => 'Editorband', 'ALBUM' => 'Feldversuch', 'DATE' => '2011'];
$datei('Editorband/Feldversuch/01 - Eins.flac', $basis + ['ARTIST' => 'Editorband', 'TITLE' => 'Eins', 'TRACKNUMBER' => '1']);
$datei('Editorband/Feldversuch/02 - Zwei.flac', $basis + ['ARTIST' => 'Editorband feat. Gast Eins', 'TITLE' => 'Zwei', 'TRACKNUMBER' => '2']);
$datei('Editorband/Feldversuch/03 - Drei.flac', $basis + ['ARTIST' => 'Editorband', 'TITLE' => 'Drei (feat. Gast Zwei)', 'TRACKNUMBER' => '3']);
$datei('Editor-Band/Nebenbei/01 - Vier.flac', ['ALBUMARTIST' => 'Editor-Bandd', 'ARTIST' => 'Editor-Bandd', 'ALBUM' => 'Nebenbei', 'TITLE' => 'Vier', 'TRACKNUMBER' => '1', 'DATE' => '2012']);
exec('php ' . escapeshellarg(__DIR__ . '/../app/scripts/scan.php') . ' voll 2>&1', $aus, $rc);
if ($rc !== 0) {
    echo implode("\n", array_slice($aus, -20)) . "\n";
    exit(1);
}
$admin = ['id' => db_einfuegen("INSERT INTO users (vorname, nachname, benutzername, email, passwort_hash, rolle, status) VALUES ('E', 'E', 'editor', 'editor@example.invalid', 'x', 'admin', 'aktiv')")];
$ed = (int) db_wert("SELECT e.id FROM editionen e JOIN alben a ON a.id = e.album_id WHERE a.titel = 'Feldversuch'");
$albumId = (int) db_wert('SELECT album_id FROM editionen WHERE id = :e', ['e' => $ed]);
$band = (int) db_wert("SELECT id FROM kuenstler WHERE name = 'Editorband'");
$pruef($ed > 0 && $band > 0, 'Scan: Album „Feldversuch“ und Künstler „Editorband“');

// ---------- alles zu einer Edition ----------
$x = api_admin_edition_editor($ed);
$tid = [];
foreach ($x['tracks'] as $t) {
    $tid[$t['titel']] = $t['id'];
}
$pruef(count($x['tracks']) === 3 && isset($tid['Eins'], $tid['Zwei'], $tid['Drei (feat. Gast Zwei)']), 'Editor: drei Titel (' . implode(', ', array_keys($tid)) . ')');
$zwei = array_values(array_filter($x['tracks'], static fn($t) => $t['titel'] === 'Zwei'))[0];
$pruef(($zwei['kuenstler'][0]['roh'] ?? false) === true, 'Editor: „Editorband feat. Gast Eins“ ist als Text markiert (roh)');
$eins = array_values(array_filter($x['tracks'], static fn($t) => $t['titel'] === 'Eins'))[0];
$pruef($eins['kuenstler'] === null, 'Editor: Titel mit dem Albumkünstler zeigt „wie das Album“ (null)');
$pruef(isset($x['mitwirkende']['typen']) && $x['groesse'] > 0, 'Editor: Mitwirkende und Größe dabei');

// ---------- ein Titel ----------
$g = track_aendern($tid['Eins'], ['titel' => 'Eins neu']);
$t1 = db_zeile('SELECT titel, gesperrte_felder, hand_felder FROM tracks WHERE id = :t', ['t' => $tid['Eins']]);
$pruef($g === ['titel'] && $t1['titel'] === 'Eins neu', 'Titel geändert');
$pruef(str_contains($t1['hand_felder'], 'titel') && str_contains($t1['gesperrte_felder'], 'titel'), 'geänderter Titel: „von Hand“ und geschützt');
$g = track_aendern($tid['Eins'], ['titel' => 'Eins neu', 'gesperrt' => []]);
$pruef($g === [] && db_wert('SELECT gesperrte_felder FROM tracks WHERE id = :t', ['t' => $tid['Eins']]) === '', 'Schutz von Hand aufgehoben, Wert bleibt');

// ---------- mehrere Titel ----------
titel_stapel($admin, $ed, [['id' => $tid['Eins'], 'pos' => 2], ['id' => $tid['Zwei'], 'pos' => 1]]);
$pruef((int) db_wert('SELECT pos FROM tracks WHERE id = :t', ['t' => $tid['Eins']]) === 2 && (int) db_wert('SELECT pos FROM tracks WHERE id = :t', ['t' => $tid['Zwei']]) === 1, 'Stapel: Nummern getauscht ohne Fehler „doppelt belegt“');
try {
    titel_stapel($admin, $ed, [['id' => $tid['Eins'], 'pos' => 3]]);
    $pruef(false, 'Stapel: doppelte Nummer wird abgelehnt');
} catch (ApiFehler $e) {
    $pruef(true, 'Stapel: doppelte Nummer wird abgelehnt');
}
titel_stapel($admin, $ed, [['id' => $tid['Drei (feat. Gast Zwei)'], 'titel' => 'Drei', 'kuenstler' => [['name' => 'Editorband', 'verbindung' => ' feat. '], ['name' => 'Gast Zwei', 'verbindung' => '']]]]);
$c3 = (int) db_wert('SELECT credit_id FROM tracks WHERE id = :t', ['t' => $tid['Drei (feat. Gast Zwei)']]);
$namen = array_column(credit_liste($c3), 'name');
$pruef($namen === ['Editorband', 'Gast Zwei'] && db_wert('SELECT titel FROM tracks WHERE id = :t', ['t' => $tid['Drei (feat. Gast Zwei)']]) === 'Drei', 'Stapel: „feat.“ aus dem Titel in den Künstler (' . implode(' + ', $namen) . ')');
$pruef((int) db_wert('SELECT kuenstler_id FROM credit_namen WHERE credit_id = :c AND pos = 0', ['c' => $c3]) === $band, 'Stapel: vorhandener Künstler wiederverwendet, nicht neu angelegt');
titel_stapel($admin, $ed, [['id' => $tid['Eins'], 'explizit' => 1]]);
$pruef(db_zeile('SELECT explizit, explizit_quelle FROM tracks WHERE id = :t', ['t' => $tid['Eins']]) == ['explizit' => 1, 'explizit_quelle' => 'hand'], 'Stapel: explizit von Hand');

// ---------- nach einem Abgleich ----------
db_tun("UPDATE tracks SET hand_felder = 'titel,kuenstler', gesperrte_felder = 'kuenstler' WHERE id = :t", ['t' => $tid['Drei (feat. Gast Zwei)']]);
hand_nach_abgleich($albumId, $ed);
$pruef(db_wert('SELECT hand_felder FROM tracks WHERE id = :t', ['t' => $tid['Drei (feat. Gast Zwei)']]) === 'kuenstler', 'Abgleich: ungeschütztes „von Hand“ fällt weg, geschütztes bleibt');

// ---------- Doppelte ----------
$d = api_admin_kuenstler_doppelte($band);
$arten = [];
foreach ($d['kandidaten'] as $k) {
    $arten[$k['name']] = $k['art'];
}
$pruef(($arten['Editor-Bandd'] ?? '') === 'merge', 'Doppelte: „Editor-Bandd“ (fast gleich) zum Zusammenführen (' . json_encode($arten, JSON_UNESCAPED_UNICODE) . ')');
$pruef(($arten['Editorband feat. Gast Eins'] ?? '') === 'split', 'Doppelte: „Editorband feat. Gast Eins“ zum Aufteilen');
$zerlegt = editor_credit_zerlegen('Earth, Wind & Fire feat. A & B, C');
$pruef(array_column($zerlegt, 'name') === ['Earth, Wind & Fire', 'A', 'B', 'C'] && $zerlegt[0]['verbindung'] === ' feat. ', 'Zerlegen: vor „feat.“ bleibt ganz, dahinter einzeln');

// ---------- Aufteilen ----------
$roh = (int) db_wert("SELECT id FROM kuenstler WHERE name = 'Editorband feat. Gast Eins'");
kuenstler_aufteilen_in($admin, $roh, null);
$c2 = (int) db_wert('SELECT credit_id FROM tracks WHERE id = :t', ['t' => $tid['Zwei']]);
$teile2 = db_alle('SELECT name_als, verbindung FROM credit_namen WHERE credit_id = :c ORDER BY pos', ['c' => $c2]); // credit_liste() merkt sich Credits je Aufruf
$pruef(array_column($teile2, 'name_als') === ['Editorband', 'Gast Eins'] && ($teile2[0]['verbindung'] ?? '') === ' feat. ', 'Aufteilen: Titel „Zwei“ hat jetzt zwei echte Künstler (' . json_encode($teile2, JSON_UNESCAPED_UNICODE) . ')');
$pruef(!db_wert('SELECT id FROM kuenstler WHERE id = :k', ['k' => $roh]), 'Aufteilen: der Text-Künstler ist weg');

// ---------- Zusammenführen ----------
$neben = (int) db_wert("SELECT id FROM kuenstler WHERE name = 'Editor-Bandd'");
kuenstler_nicht_doppelt($band, $neben);
$pruef(!in_array('Editor-Bandd', array_column(api_admin_kuenstler_doppelte($band)['kandidaten'], 'name'), true), '„Ist jemand anderes“: nicht mehr vorgeschlagen');
db_tun('DELETE FROM kuenstler_nicht_doppelt WHERE a = :a OR b = :b', ['a' => $band, 'b' => $band]);
kuenstler_zusammenfuehren_von($admin, $band, $neben);
$pruef(!db_wert('SELECT id FROM kuenstler WHERE id = :k', ['k' => $neben]), 'Zusammenführen: „Editor-Bandd“ ist weg');
$an = db_zeile("SELECT a.id, cn.name_als FROM alben a JOIN credit_namen cn ON cn.credit_id = a.credit_id WHERE a.titel = 'Nebenbei'");
$pruef((int) db_wert('SELECT cn.kuenstler_id FROM alben a JOIN credit_namen cn ON cn.credit_id = a.credit_id WHERE a.titel = :t', ['t' => 'Nebenbei']) === $band && $an['name_als'] === 'Editorband', 'Zusammenführen: „Nebenbei“ gehört jetzt Editorband und zeigt den gemeinsamen Namen');
$pruef((bool) db_wert("SELECT 1 FROM kuenstler_aliase WHERE kuenstler_id = :k AND name = 'Editor-Bandd' AND typ = 'manuell'", ['k' => $band]), 'Zusammenführen: alte Schreibweise als Alias gespeichert');
$pruef(kuenstler_holen('Editor-Bandd') === $band, 'Einlesen: „Editor-Bandd“ landet über den Alias bei Editorband');

// ---------- Dateien: Stand und nur Tags schreiben ----------
$st = api_admin_edition_dateien($ed, true);
$pruef(($st['tags'] ?? 0) >= 2 && isset($st['felder']['TITLE']), 'Dateien: Tags weichen ab (' . ($st['tags'] ?? '-') . ' Dateien, ' . implode(',', array_keys($st['felder'] ?? [])) . ')');
$rel = (string) db_wert('SELECT d.pfad FROM dateien d WHERE d.track_id = :t', ['t' => $tid['Eins']]);
$audio = $audioVon($rel);
einstellung_setzen('musik_schreiben', '1');
$r = af_nur_tags($ed);
$pruef($r['geschrieben'] >= 2 && $r['fehler'] === 0, 'Nur Tags schreiben: ' . $r['geschrieben'] . ' Dateien, ' . $r['fehler'] . ' Fehler ' . implode(' | ', array_filter($r['log'], static fn($l) => str_starts_with($l, '✗'))));
$tg = $tagsVon($rel);
$pruef(($tg['TITLE'] ?? '') === 'Eins neu', 'Datei hat den neuen Titel (' . ($tg['TITLE'] ?? '-') . ')');
$pruef($audio !== '' && $audioVon($rel) === $audio, 'Audio bitgenau unverändert');
$pruef(is_file($wurzel . '/' . $rel), 'Datei nicht umbenannt oder verschoben');
$st = api_admin_edition_dateien($ed, false);
$pruef(($st['tags'] ?? 1) === 0, 'Dateien danach aktuell');
einstellung_setzen('musik_schreiben', '0');
try {
    api_admin_edition_tags_schreiben($admin, $ed);
    $pruef(false, 'Schreibschutz: Tags schreiben abgelehnt');
} catch (ApiFehler $e) {
    $pruef(true, 'Schreibschutz: Tags schreiben abgelehnt');
}

echo $fehler ? "\n{$fehler} Fehler\n" : "\nAlles in Ordnung\n";
exit($fehler ? 1 : 0);
