<?php
// Liedtexte im Hintergrund: erst aus den Dateien (.lrc, Tags), dann – wenn eingeschaltet – von LRCLIB, höchstens einer je
// Sekunde. Läuft höchstens einmal gleichzeitig und bis zu 15 Minuten am Stück; der Zeitplan stößt ihn wieder an.
declare(strict_types=1);
if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit;
}
require_once __DIR__ . '/../includes/hilfen.php';
require_once __DIR__ . '/../includes/liedtexte.php';

@mkdir(konfig()['pfade']['cache'] . '/tmp', 0775, true);
$sperre = fopen(konfig()['pfade']['cache'] . '/tmp/liedtexte.lock', 'c');
if (!$sperre || !flock($sperre, LOCK_EX | LOCK_NB)) {
    exit(0);   // läuft schon
}
mb_modus('hinten');
$online = einstellung('liedtext_lrclib') === '1';
$ende = time() + 900;
$stand = ['laeuft' => true, 'start' => time(), 'geprueft' => 0, 'gefunden' => 0, 'gesamt' => 0, 'zeit' => time(), 'hinweis' => ''];
$merken = static function () use (&$stand): void {
    $stand['zeit'] = time();
    @file_put_contents(lt_job_datei(), json_encode($stand));
};
$stand['gesamt'] = (int) db_wert('SELECT COUNT(*) FROM tracks t LEFT JOIN liedtexte l ON l.track_id = t.id LEFT JOIN liedtext_suche s ON s.track_id = t.id
    WHERE l.track_id IS NULL AND (s.track_id IS NULL OR s.naechster <= NOW()) AND EXISTS (SELECT 1 FROM dateien d WHERE d.track_id = t.id)');
$merken();
$gesehen = [];
while (time() < $ende) {
    $ids = array_values(array_diff(lt_kandidaten(100), $gesehen));
    if (!$ids) {
        break;
    }
    foreach ($ids as $id) {
        $gesehen[] = $id;
        try {
            $z = lt_ermitteln($id, $online, true);
            if ($z) {
                $stand['gefunden']++;
            } elseif (!$online) {
                // ohne LRCLIB: nicht jedes Mal dieselben Dateien lesen – in einem Tag wieder nachsehen
                db_tun('INSERT INTO liedtext_suche (track_id, versuche, naechster, letzter_status) VALUES (:id, 0, DATE_ADD(NOW(), INTERVAL 1 DAY), \'lokal\')
                    ON DUPLICATE KEY UPDATE naechster = DATE_ADD(NOW(), INTERVAL 1 DAY), vorrang = 0', ['id' => $id]);
            }
        } catch (LtUeberlastet $e) {
            $stand['hinweis'] = $e->getMessage();
            $merken();
            break 2;   // Pause: der Zeitplan versucht es später wieder
        } catch (Throwable $e) {
            echo date('c') . " Titel {$id}: " . log_sauber($e->getMessage()) . "\n";
            db_tun('INSERT INTO liedtext_suche (track_id, versuche, naechster, letzter_status) VALUES (:id, 1, DATE_ADD(NOW(), INTERVAL 1 DAY), \'fehler\')
                ON DUPLICATE KEY UPDATE naechster = DATE_ADD(NOW(), INTERVAL 1 DAY), letzter_status = \'fehler\', vorrang = 0', ['id' => $id]);
        }
        $stand['geprueft']++;
        if ($stand['geprueft'] % 5 === 0) {
            $merken();
        }
        if (time() >= $ende) {
            break 2;
        }
    }
}
$stand['laeuft'] = false;
$merken();
