<?php
// MusicBrainz-Rücksicht ohne Datenbank: Vorrang für Suchen von Hand, gemeinsame Pause bei 503/429 (auch Retry-After),
// abgelaufener Cache bei Störung, Teilergebnisse und Nachladen. Gegen tests/mb_attrappe.py (Port 8777), siehe pruefen.yml.
// musicbrainz.php wird ohne seine require_once geladen; die paar Hilfsfunktionen hier sind Attrappen, und die Attrappe
// zählt als musicbrainz.org (sonst gilt sie als eigener Spiegel ohne Mengenbegrenzung).
declare(strict_types=1);
$tmp = sys_get_temp_dir() . '/mbtest';
@mkdir($tmp . '/cache', 0775, true);
$quelle = (string) file_get_contents(__DIR__ . '/../app/includes/musicbrainz.php');
$quelle = (string) preg_replace('/^require_once .*$/m', '', $quelle);
$quelle = str_replace("function mb_eigener_server(): bool\n{", "function mb_eigener_server(): bool\n{\n    return false;", $quelle);
$quelle = str_replace('$warten = 1.1 - (microtime(true) - $letzte);', '$warten = 0.02 - (microtime(true) - $letzte);', $quelle);
file_put_contents($tmp . '/mb_kopie.php', $quelle);
function konfig(): array { return ['pfade' => ['cache' => $GLOBALS['tmp'] . '/cache'], 'quellen' => ['musicbrainz_url' => 'x']]; }
function einstellung(string $k): string { return $k === 'musicbrainz_server' ? 'http://127.0.0.1:8777' : ''; }
function t(string $s, array $p = []): string { foreach ($p as $k => $v) { $s = str_replace('{' . $k . '}', (string) $v, $s); } return $s; }
function dienst_zaehlen($u, $s): void {}
function dienst_von($u): string { return 'MusicBrainz'; }
function amberwave_user_agent(bool $x = false): string { return 'Test'; }
function ist_uuid($s): bool { return is_string($s) && (bool) preg_match('/^[0-9a-f-]{36}$/i', $s); }
function name_norm(string $s): string { return mb_strtolower(trim($s)); }
require $tmp . '/mb_kopie.php';
$f = 0;
foreach (glob($tmp . '/cache/musicbrainz/*') ?: [] as $x) { unlink($x); }
$p = function (bool $ok, string $txt) use (&$f) { echo ($ok ? '✓ ' : '✗ ') . $txt . "\n"; if (!$ok) $f++; };
$plan = fn(string $art, string $s) => file_get_contents("http://127.0.0.1:8777/plan?art=$art&s=$s");
$z = fn() => json_decode(file_get_contents('http://127.0.0.1:8777/zaehler'), true);
$reset = function () { foreach (glob($GLOBALS['tmp'] . '/cache/musicbrainz/*') ?: [] as $x) unlink($x); @unlink($GLOBALS['tmp'] . '/cache/tmp/musicbrainz.zustand.json'); };
$reset();

mb_modus('vorne');
// 1. Editionsliste des besten Albums abgewiesen: Ergebnis teilweise, nachladbar
$plan('liste', '503,503');
$r = mb_editionen_suchen('Album', 'Band');
$p($r['teilweise'] === true, 'Liste abgewiesen → teilweise');
$p(count($r['gruppen']) === 2 && $r['gruppen'][0]['nachladbar'] && $r['gruppen'][1]['nachladbar'], 'beide Alben nachladbar, Gefundenes da');
$p(($z()['liste'] ?? 0) === 2, 'von Hand: 2 Versuche (' . ($z()['liste'] ?? 0) . ')');
$p(mb_zustand_aendern()['folge'] === 2 && mb_zustand()['pause'] === 0, 'zwei Abweisungen gezählt, noch keine Pause');
$p(mb_zustand()['vorrang'] > 80, 'Vorrang gesetzt (' . mb_zustand()['vorrang'] . ' s)');
// 2. erneut: Suche aus dem Cache, nur die Liste neu
$vorher = $z();
$r = mb_editionen_suchen('Album', 'Band');
$n = $z();
$p(($n['suche'] ?? 0) === ($vorher['suche'] ?? 0), 'Suche kam aus dem Cache');
$p(($n['liste'] ?? 0) === ($vorher['liste'] ?? 0) + 1 && !$r['teilweise'], 'nur die Liste neu geholt, jetzt vollständig');
$p($r['gruppen'][0]['vollstaendig'] && !$r['gruppen'][0]['nachladbar'] && $r['gruppen'][1]['nachladbar'], 'bestes Album vollständig, zweites nachladbar (nicht gleich geladen)');
$p(mb_zustand_aendern()['folge'] === 0, 'Erfolg setzt die Zählung zurück');
// 3. abgelaufener Cache + Abweisung → alter Stand
foreach (glob($tmp . '/cache/musicbrainz/*.json') as $x) touch($x, time() - 3 * 86400);
$plan('suche', '503,503'); $plan('liste', '503,503');
$r = mb_editionen_suchen('Album', 'Band');
$p($r['aus_cache'] !== null && count($r['gruppen']) === 2, 'abgelaufener Cache bei Störung genutzt (aus_cache gesetzt)');
// 4. dritte Abweisung in Folge → Pause; danach keine Anfrage mehr, Fehler ohne Cache
$p(mb_zustand()['pause'] >= 25, 'nach 4 Abweisungen in Folge Pause (' . mb_zustand()['pause'] . ' s)');
$vorher = $z();
try { mb_abfrage('release', ['query' => 'nichtimcache'], 86400); $p(false, 'Pause ohne Cache → Fehler'); }
catch (MbUeberlastet $e) { $p(str_contains($e->getMessage(), 'pausiert'), 'Pause ohne Cache → ' . $e->getMessage()); }
$p($z() == $vorher, 'während der Pause keine Anfrage an MusicBrainz');
// 5. Retry-After
$reset();
file_get_contents('http://127.0.0.1:8777/plan?art=retry_after&s=7');
$plan('andere', '503');
mb_modus('nebenbei');
try { mb_abfrage('artist/x', [], 86400); } catch (MbUeberlastet $e) {}
$pa = mb_zustand()['pause'];
$p($pa >= 6 && $pa <= 7, "Retry-After 7 → Pause $pa s");
file_get_contents('http://127.0.0.1:8777/plan?art=retry_after&s=');
// 6. nebenbei während Vorrang: keine Anfrage
$reset();
mb_zustand_aendern(fn($z) => ['vorrang_bis' => microtime(true) + 3] + $z);
$vorher = $z();
try { mb_abfrage('artist/y', [], 86400); $p(false, 'nebenbei bei Vorrang'); } catch (MbUeberlastet $e) { $p(true, 'nebenbei bei Vorrang → ' . $e->getMessage()); }
$p($z() == $vorher, 'nebenbei: keine Anfrage während Vorrang');
// 7. hinten wartet, bis der Vorrang abgelaufen ist
mb_modus('hinten');
$t0 = microtime(true);
mb_abfrage('artist/z', [], 86400);
$dt = microtime(true) - $t0;
$p($dt >= 2.0, sprintf('Hintergrund hat auf das Ende des Vorrangs gewartet (%.1f s)', $dt));
$p(mb_zustand()['vorrang'] <= 1, 'Hintergrund setzt keinen Vorrang');
// 8. nur die Gruppe laden (Nachladen)
mb_modus('vorne');
$r = mb_editionen_suchen('', '', '22222222-2222-2222-2222-222222222222');
$p(count($r['gruppen']) === 1 && $r['gruppen'][0]['vollstaendig'] && count($r['gruppen'][0]['editionen']) === 3, 'Nachladen einer Gruppe: vollständig');
echo $f ? "$f Fehler\n" : "alles gut\n";
exit($f ? 1 : 0);
