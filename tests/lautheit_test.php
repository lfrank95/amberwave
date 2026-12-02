<?php
// Lautheit frisch importierter Alben (mit echter MariaDB und ffmpeg, siehe .github/workflows/lautheit.yml):
// Eine große, noch ungemessene Bibliothek; zwei „gerade gespielte“ Alben aus dem hinteren Teil müssen zuerst gemessen
// sein – samt Album-Wert –, lange bevor der Rest fertig ist. Das zweite kommt hinzu, während die Messung schon läuft.
declare(strict_types=1);
require_once __DIR__ . '/../app/includes/api.php';
require_once __DIR__ . '/../app/includes/lautheit.php';
@mkdir(konfig()['pfade']['cache'] . '/tmp', 0775, true);

$fehler = 0;
$pruef = static function (bool $ok, string $text) use (&$fehler): void {
    echo ($ok ? '✓ ' : '✗ ') . $text . "\n";
    if (!$ok) {
        $fehler++;
        echo "::error title=Lautheit::{$text}\n";
    }
};
$tracksVon = static fn(int $e): array => array_map('intval', array_column(db_alle('SELECT t.id FROM tracks t JOIN datentraeger m ON m.id = t.datentraeger_id WHERE m.edition_id = :e ORDER BY m.pos, t.pos', ['e' => $e]), 'id'));
$offenAusser = static fn(array $e): int => (int) db_wert('SELECT COUNT(*) FROM dateien d JOIN tracks t ON t.id = d.track_id JOIN datentraeger m ON m.id = t.datentraeger_id WHERE d.lautheit_am IS NULL AND m.edition_id NOT IN (' . implode(',', array_map('intval', $e)) . ')');
$fertig = static function (array $tracks): bool {
    foreach (lh_fuer_tracks($tracks) as $x) {
        if (!empty($x['v'])) {
            return false;
        }
    }
    return true;
};

$gesamt = (int) db_wert('SELECT COUNT(*) FROM dateien WHERE lautheit_am IS NULL');
// Alben mit mindestens 4 messbaren Titeln (16/44,1 – die 24/96-Vorlagen enthalten nur den Kopf), aus dem hinteren Teil
$alben = array_map('intval', array_column(db_alle('SELECT m.edition_id FROM dateien d JOIN tracks t ON t.id = d.track_id JOIN datentraeger m ON m.id = t.datentraeger_id
    GROUP BY m.edition_id HAVING COUNT(*) >= 4 AND MAX(d.abtastrate) <= 48000 ORDER BY m.edition_id DESC LIMIT 2'), 'edition_id'));
[$e1, $e2] = $alben;
$t1 = $tracksVon($e1);
$t2 = $tracksVon($e2);
echo "Bibliothek: {$gesamt} ungemessene Dateien; gespielt werden Edition {$e1} (" . count($t1) . " Titel) und danach {$e2} (" . count($t2) . " Titel)\n";

// Die erzeugte Bibliothek ist stumm (nur Dateiköpfe) – die zwei gespielten Alben bekommen echtes rosa Rauschen,
// unterschiedlich laut, damit es Titel- und Album-Werte gibt
$wurzel = konfig()['pfade']['musik'];
foreach ([[$e1, 0.25], [$e2, 0.08]] as [$e, $amp]) {
    foreach (db_alle('SELECT d.pfad FROM dateien d JOIN tracks t ON t.id = d.track_id JOIN datentraeger m ON m.id = t.datentraeger_id WHERE m.edition_id = :e', ['e' => $e]) as $i => $z) {
        $ziel = $wurzel . '/' . $z['pfad'];
        $tmp = sys_get_temp_dir() . '/lh_' . getmypid() . '.flac';
        $a = $amp * (1 + 0.15 * ($i % 3));
        shell_exec('ffmpeg -nostdin -loglevel error -y -f lavfi -i ' . escapeshellarg("anoisesrc=color=pink:amplitude={$a}:duration=20:seed=" . ($i + 1))
            . ' -ac 2 -ar 44100 -c:a flac ' . escapeshellarg($tmp) . ' && mv -f ' . escapeshellarg($tmp) . ' ' . escapeshellarg($ziel));
    }
}

$x = lh_fuer_tracks($t1);
$pruef(count(array_filter($x, static fn($z) => !empty($z['v']) && $z['q'] === 'fehlt')) === count($t1), 'frisch importiert: alle Titel „fehlt“ und vorläufig (v)');
$pruef(abs(lh_schaetzung() + 10.0) < 0.01, 'noch keine gemessenen Alben → Schätzung −10 LUFS');

// 1) erstes Album wird gespielt → Messung startet sofort, dieses Album zuerst
$s = microtime(true);
lh_vorrang_merken(array_slice($t1, 0, 3));
$ok = false;
while (microtime(true) - $s < 40) {
    if ($fertig($t1)) {
        $ok = true;
        break;
    }
    usleep(200000);
}
$d1 = round(microtime(true) - $s, 1);
$rest = $offenAusser([$e1, $e2]);
$pruef($ok, "gespieltes Album fertig gemessen nach {$d1} s");
$pruef($rest > $gesamt / 2, "dabei der Rest der Bibliothek noch offen ({$rest} von {$gesamt}) – das Album kam zuerst");
$a = array_values(lh_fuer_tracks($t1));
$pruef($a && $a[0]['a'] !== null && $a[0]['t'] !== null && $a[0]['q'] === 'messung', 'Album-Wert sofort da (a = ' . json_encode($a[0]['a'] ?? null) . ' LUFS)');
$pruef(lh_laeuft(), 'Messung läuft im Hintergrund weiter (Rest der Bibliothek)');

// 2) während die Messung läuft, wird ein weiteres ungemessenes Album gespielt
$s = microtime(true);
lh_vorrang_merken([$t2[0]]);
$ok = false;
while (microtime(true) - $s < 20) {
    if ($fertig($t2)) {
        $ok = true;
        break;
    }
    usleep(200000);
}
$d2 = round(microtime(true) - $s, 1);
$rest2 = $offenAusser([$e1, $e2]);
$pruef($ok, "zweites Album von der laufenden Messung übernommen, fertig nach {$d2} s");
$pruef($rest2 > 0, "auch da noch Rest offen ({$rest2}) – vorgezogen, nicht nur zufällig dran");
$v = lh_vorrang();
$b = array_values(lh_fuer_tracks($t2));
$pruef($b && $b[0]['a'] !== null && $b[0]['a'] < $a[0]['a'] - 5, 'zweites (leiseres) Album: Album-Wert ' . json_encode($b[0]['a'] ?? null) . ' LUFS');
echo 'Vorrang-Liste jetzt: ' . json_encode($v) . "\n";

// 3) Schätzung, sobald genug Alben gemessen sind
while (lh_laeuft()) {
    usleep(500000);
}
@unlink(konfig()['pfade']['cache'] . '/tmp/lautheit-schaetzung.json');
$n = (int) db_wert('SELECT COUNT(*) FROM editionen WHERE album_lufs IS NOT NULL');
$sch = lh_schaetzung();
$pruef($n < 5 || ($sch < -3 && $sch > -40), "Schätzung aus {$n} gemessenen Alben: {$sch} LUFS");
exit($fehler ? 1 : 0);
