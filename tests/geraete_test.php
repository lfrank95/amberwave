<?php
// Geräte-Erkennung (mit echter MariaDB, siehe .github/workflows/editionen.yml): eine neue Anmeldung auf demselben Gerät
// bleibt dasselbe Gerät – im Browser über das Cookie, in den Apps über ihre feste Kennung (auch ohne Cookie, z. B. nach
// einem Adresswechsel); Gerätenamen der Android-App und des Windows Clients.
declare(strict_types=1);
require_once __DIR__ . '/../app/includes/api.php';
require_once __DIR__ . '/../app/includes/geraete.php';

$fehler = 0;
$pruef = static function (bool $ok, string $text) use (&$fehler): void {
    echo ($ok ? '✓ ' : '✗ ') . $text . "\n";
    if (!$ok) {
        $fehler++;
        echo "::error title=Geräte::{$text}\n";
    }
};
$uid = db_einfuegen("INSERT INTO users (vorname, nachname, benutzername, email, passwort_hash, rolle, status) VALUES ('G', 'G', 'geraete', 'geraete@example.invalid', 'x', 'admin', 'aktiv')");
$user = db_zeile('SELECT * FROM users WHERE id = :u', ['u' => $uid]);
$android = 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A.240505.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 AmberwaveAndroid/0.9.1-beta.34';
$id = '0123456789abcdef0123456789abcdef';

// Browser: gleiches Cookie → gleiches Gerät
$_SERVER['HTTP_USER_AGENT'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
$_COOKIE['geraet'] = str_repeat('a', 48);
$b1 = geraet_registrieren($user);
$b2 = geraet_registrieren($user);
$pruef($b1 === $b2, 'Browser: neue Anmeldung mit demselben Cookie bleibt dasselbe Gerät');

// Android-App vor dem Update (nur Cookie), dann mit Kennung: bleibt dasselbe Gerät und bekommt die Kennung
$_SERVER['HTTP_USER_AGENT'] = $android;
$_COOKIE['geraet'] = str_repeat('b', 48);
$a1 = geraet_registrieren($user);
$_SERVER['HTTP_USER_AGENT'] = $android . ' aw-geraet/' . $id;
$a2 = geraet_registrieren($user);
$pruef($a1 === $a2, 'Android-App: mit Kennung bleibt es das bisherige Gerät');
// Cookies verloren (oder andere Serveradresse): neues Cookie, gleiche Kennung → gleiches Gerät
$_COOKIE['geraet'] = str_repeat('c', 48);
$a3 = geraet_registrieren($user);
$pruef($a3 === $a1, 'Android-App: ohne das alte Cookie (neue Anmeldung) trotzdem dasselbe Gerät');
// abgemeldet und wieder angemeldet → gleiche ID, wieder aktiv
geraet_beenden($uid, $a1);
$a4 = geraet_registrieren($user);
$pruef($a4 === $a1 && db_wert('SELECT beendet_am FROM nutzer_geraete WHERE id = :i', ['i' => $a1]) === null, 'Android-App: nach Abmelden wieder dasselbe Gerät, aktiv');
$pruef(geraet_fuer_remember($uid, $a1) === $a1, 'Angemeldet bleiben: Kennung reicht, auch mit anderem Cookie');
// anderes Handy → anderes Gerät
$_SERVER['HTTP_USER_AGENT'] = $android . ' aw-geraet/' . str_repeat('f', 32);
$a5 = geraet_registrieren($user);
$pruef($a5 !== $a1, 'Anderes Gerät mit eigener Kennung: eigener Eintrag');
$pruef((int) db_wert('SELECT COUNT(*) FROM nutzer_geraete WHERE user_id = :u', ['u' => $uid]) === 3, 'insgesamt drei Geräte (Browser, zwei Handys)');

$pruef(db_wert('SELECT name FROM nutzer_geraete WHERE id = :i', ['i' => $a1]) === 'Pixel 8 · Android-App', 'Name: „Pixel 8 · Android-App“ statt „Chrome auf Android“');
$pruef(geraet_name_aus_ua('Mozilla/5.0 Chrome/126 Electron/38 AmberwaveClient/0.9.1-beta.34 (LORENZO-PC) aw-geraet/' . $id) === 'LORENZO-PC · Windows Client', 'Name: Windows Client mit Rechnername (auch bei Vorabversion)');

echo $fehler ? "{$fehler} Fehler\n" : "alles gut\n";
exit($fehler ? 1 : 0);
