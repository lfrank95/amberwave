<?php
declare(strict_types=1);
require_once __DIR__ . '/sicherheit.php';

/**
 * Geräte-Begrenzung: pro Nutzer höchstens N gleichzeitig angemeldete Geräte.
 * Browser werden über ein langlebiges Cookie "geraet" erkannt, Apps über ihren Geräte-Schlüssel.
 * Meldet sich ein weiteres Gerät an, wird das am längsten ungenutzte abgemeldet.
 */

function geraete_max(array $user): int
{
    $c = konfig()['sicherheit'];
    return $user['rolle'] === 'admin' ? (int) $c['max_geraete_admin'] : (int) $c['max_geraete'];
}

function geraet_cookie_hash(bool $anlegen = true): ?string
{
    $roh = (string) ($_COOKIE['geraet'] ?? '');
    if (!preg_match('/^[a-f0-9]{48}$/', $roh)) {
        if (!$anlegen) {
            return null;
        }
        $roh = bin2hex(random_bytes(24));
        $_COOKIE['geraet'] = $roh;
        if (!headers_sent()) {
            setcookie('geraet', $roh, ['expires' => time() + 400 * 86400, 'path' => '/', 'secure' => ist_https(), 'httponly' => true, 'samesite' => 'Lax']);
        }
    }
    return hash('sha256', $roh);
}

/**
 * Feste Kennung der Amberwave-Apps (Android-App, Windows Client) aus der Kennzeile „aw-geraet/<hex>“: bleibt gleich, auch wenn
 * Cookies verloren gehen oder sich die Adresse des Servers ändert (Heimnetz ↔ unterwegs) – so wird eine neue Anmeldung auf
 * demselben Gerät nicht zu einem weiteren Gerät. Browser haben keine; dort zählt das Cookie „geraet“.
 */
function geraet_app_hash(?string $ua = null): ?string
{
    $ua ??= (string) ($_SERVER['HTTP_USER_AGENT'] ?? '');
    return preg_match('~\baw-geraet/([a-f0-9]{32,64})\b~', $ua, $m) ? hash('sha256', 'app-geraet|' . $m[1]) : null;
}

/**
 * Gerät dieses Aufrufs für ein Konto: zuerst über die App-Kennung, sonst über das Cookie. Hat ein Gerät bisher nur das
 * Cookie (vor der App-Kennung angelegt), bekommt es jetzt die App-Kennung – es bleibt dasselbe Gerät.
 * Liefert ['id' => …, 'beendet_am' => …] oder null.
 */
function geraet_dieses(int $userId, bool $cookieAnlegen): ?array
{
    $app = geraet_app_hash();
    $cookie = geraet_cookie_hash($cookieAnlegen && $app === null);
    if ($app !== null) {
        $z = db_zeile('SELECT id, beendet_am FROM nutzer_geraete WHERE user_id = :u AND geraet_hash = :h', ['u' => $userId, 'h' => $app]);
        if ($z) {
            return $z;
        }
        if ($cookie !== null) {
            $alt = db_zeile('SELECT id, beendet_am FROM nutzer_geraete WHERE user_id = :u AND geraet_hash = :h', ['u' => $userId, 'h' => $cookie]);
            if ($alt) {
                db_tun('UPDATE nutzer_geraete SET geraet_hash = :h WHERE id = :id', ['h' => $app, 'id' => $alt['id']]);
                return $alt;
            }
        }
        return null;
    }
    return $cookie !== null ? db_zeile('SELECT id, beendet_am FROM nutzer_geraete WHERE user_id = :u AND geraet_hash = :h', ['u' => $userId, 'h' => $cookie]) : null;
}

function geraet_name_aus_ua(string $ua): string
{
    // Amberwave Android-App: „… Android 14; Pixel 8 Build/… AmberwaveAndroid/0.9.1 …“ → „Pixel 8 · Android-App“
    if (stripos($ua, 'AmberwaveAndroid/') !== false) {
        $modell = preg_match('~Android [\d.]+; (?:[a-z]{2}(?:[-_][A-Z]{2})?; )?([^;)]+?)(?: Build/[^;)]*)?[;)]~', $ua, $m) ? trim($m[1]) : '';
        if ($modell === '' || strcasecmp($modell, 'K') === 0 || stripos($modell, 'wv') === 0) {
            $modell = '';
        }
        return $modell !== '' ? mb_substr($modell, 0, 60) . ' · ' . t('Android-App') : t('Android-App');
    }
    // Amberwave Windows Client: „AmberwaveClient/0.3.0 (COMPUTERNAME)“
    if (preg_match('~AmberwaveClient/[\w.-]+(?: \(([A-Za-z0-9._-]{1,40})\))?~', $ua, $m)) {
        return !empty($m[1]) ? $m[1] . ' · Windows Client' : 'Windows Client';
    }
    $browser = 'Browser';
    foreach (['Edg' => 'Edge', 'OPR' => 'Opera', 'SamsungBrowser' => 'Samsung Internet', 'Firefox' => 'Firefox', 'CriOS' => 'Chrome', 'Chrome' => 'Chrome', 'Safari' => 'Safari'] as $k => $v) {
        if (stripos($ua, $k) !== false) { $browser = $v; break; }
    }
    $os = t('unbekanntem System');
    foreach (['iPhone' => 'iPhone', 'iPad' => 'iPad', 'Android' => 'Android', 'Windows' => 'Windows', 'Mac OS' => 'macOS', 'Linux' => 'Linux'] as $k => $v) {
        if (stripos($ua, $k) !== false) { $os = $v; break; }
    }
    return t('{browser} auf {os}', ['browser' => $browser, 'os' => $os]);
}

/** Überzählige Geräte (am längsten ungenutzt zuerst) abmelden. */
function geraete_begrenzen(array $user, int $behalten_id): void
{
    $max = geraete_max($user);
    if ($max <= 0) {
        return;
    }
    $andere = array_map('intval', array_column(db_alle(
        'SELECT id FROM nutzer_geraete WHERE user_id = :u AND beendet_am IS NULL AND id <> :id ORDER BY zuletzt_am ASC',
        ['u' => (int) $user['id'], 'id' => $behalten_id]
    ), 'id'));
    $zuviel = count($andere) + 1 - $max;
    for ($i = 0; $i < $zuviel; $i++) {
        geraet_beenden_intern($andere[$i], 'verdraengt');
        rate_zaehlen('geraet_wechsel', (string) $user['id']);
    }
    if ($zuviel > 0) {
        log_sicherheitsereignis((int) $user['id'], 'geraet_verdraengt', tn($zuviel, 'Ein Gerät abgemeldet', '{n} Geräte abgemeldet'));
    }
}

/** Gerät dieses Browsers anlegen/reaktivieren. Liefert die Geräte-ID. */
function geraet_registrieren(array $user): int
{
    $uid = (int) $user['id'];
    $name = mb_substr(geraet_name_aus_ua((string) ($_SERVER['HTTP_USER_AGENT'] ?? '')), 0, 120);
    $ip = mb_substr(client_ip(), 0, 64);
    $vorhanden = geraet_dieses($uid, true);
    $id = $vorhanden ? (int) $vorhanden['id'] : 0;
    $hash = geraet_app_hash() ?? geraet_cookie_hash();
    if ($id) {
        db_tun("UPDATE nutzer_geraete SET beendet_am = NULL, ende_grund = NULL, zuletzt_am = NOW(), name = :n, ip = :ip WHERE id = :id",
            ['n' => $name, 'ip' => $ip, 'id' => $id]);
    } else {
        $id = db_einfuegen("INSERT INTO nutzer_geraete (user_id, art, geraet_hash, name, ip) VALUES (:u, 'browser', :h, :n, :ip)",
            ['u' => $uid, 'h' => $hash, 'n' => $name, 'ip' => $ip]);
    }
    geraete_begrenzen($user, $id);
    return $id;
}

/** true = Gerät noch aktiv. Aktualisiert "zuletzt" höchstens einmal pro Minute. */
function geraet_aktiv(int $userId, int $geraetId): bool
{
    $z = db_zeile('SELECT beendet_am FROM nutzer_geraete WHERE id = :id AND user_id = :u', ['id' => $geraetId, 'u' => $userId]);
    if (!$z || $z['beendet_am'] !== null) {
        return false;
    }
    // Name mitziehen (Browser-Update, Windows Client mit Computername statt „Chrome auf Windows“)
    $ua = (string) ($_SERVER['HTTP_USER_AGENT'] ?? '');
    $name = $ua !== '' ? mb_substr(geraet_name_aus_ua($ua), 0, 120) : null;
    // IP mitziehen: das Dashboard zeigt daran, ob ein Gerät gerade zuhause oder unterwegs ist
    db_tun('UPDATE nutzer_geraete SET zuletzt_am = NOW(), name = COALESCE(:n, name), ip = :ip WHERE id = :id AND zuletzt_am < (NOW() - INTERVAL 60 SECOND)',
        ['id' => $geraetId, 'n' => $name, 'ip' => mb_substr(client_ip(), 0, 64)]);
    return true;
}

/**
 * Gerät, zu dem ein Merk-Token gehört: Geräte-ID (oder null, wenn dieser Browser noch kein Gerät hat) – false = ablehnen.
 * Abgelehnt wird: Geräte-Cookie fehlt, Gerät abgemeldet, oder das Token gehört zu einem anderen Gerät als diesem Browser.
 */
function geraet_fuer_remember(int $userId, ?int $tokenGeraet): int|false|null
{
    if (geraet_app_hash() === null && geraet_cookie_hash(false) === null) {
        return false;
    }
    $z = geraet_dieses($userId, false);
    if ($z && $z['beendet_am'] !== null) {
        return false;
    }
    if ($tokenGeraet !== null && (!$z || (int) $z['id'] !== $tokenGeraet)) {
        return false;
    }
    return $z ? (int) $z['id'] : null;
}

function geraete_aktive(int $userId): array
{
    return db_alle('SELECT id, art, name, eigener_name, ip, erstellt_am, zuletzt_am FROM nutzer_geraete WHERE user_id = :u AND beendet_am IS NULL ORDER BY zuletzt_am DESC', ['u' => $userId]);
}

function geraet_beenden_intern(int $geraetId, string $grund): void
{
    db_tun('UPDATE nutzer_geraete SET beendet_am = NOW(), ende_grund = :g WHERE id = :id AND beendet_am IS NULL', ['g' => $grund, 'id' => $geraetId]);
    db_tun('UPDATE api_tokens SET widerrufen_am = NOW() WHERE geraet_id = :id AND widerrufen_am IS NULL', ['id' => $geraetId]);
    db_tun('DELETE FROM remember_tokens WHERE geraet_id = :id', ['id' => $geraetId]);
}

function geraet_beenden(int $userId, int $geraetId): bool
{
    $ok = (bool) db_wert('SELECT id FROM nutzer_geraete WHERE id = :id AND user_id = :u AND beendet_am IS NULL', ['id' => $geraetId, 'u' => $userId]);
    if ($ok) {
        geraet_beenden_intern($geraetId, 'manuell');
    }
    return $ok;
}

// ---------- Geräte-Schlüssel für Apps ----------

/** Neues App-Gerät mit Schlüssel anlegen. Liefert [token_klartext, geraet_id]. Der Klartext wird nur einmal herausgegeben. */
function api_token_erstellen(array $user, string $name): array
{
    $name = mb_substr(trim($name) !== '' ? trim($name) : 'App', 0, 120);
    $roh = 'aw_' . bin2hex(random_bytes(32));
    $hash = hash('sha256', $roh);
    $geraet = db_einfuegen("INSERT INTO nutzer_geraete (user_id, art, geraet_hash, name, ip) VALUES (:u, 'app', :h, :n, :ip)",
        ['u' => (int) $user['id'], 'h' => hash('sha256', 'app|' . $hash), 'n' => $name, 'ip' => mb_substr(client_ip(), 0, 64)]);
    $tage = (int) konfig()['sicherheit']['api_token_tage'];
    db_tun('INSERT INTO api_tokens (user_id, geraet_id, token_hash, name, gueltig_bis) VALUES (:u, :g, :h, :n, ' . ($tage > 0 ? '(NOW() + INTERVAL ' . $tage . ' DAY)' : 'NULL') . ')',
        ['u' => (int) $user['id'], 'g' => $geraet, 'h' => $hash, 'n' => $name]);
    geraete_begrenzen($user, $geraet);
    return [$roh, $geraet];
}

/** Prüft einen Geräte-Schlüssel. Liefert [user, geraet_id] oder null. */
function api_token_pruefen(string $roh): ?array
{
    if (!preg_match('/^aw_[a-f0-9]{64}$/', $roh)) {
        return null;
    }
    $t = db_zeile(
        'SELECT t.id AS token_id, t.geraet_id, g.beendet_am FROM api_tokens t JOIN nutzer_geraete g ON g.id = t.geraet_id
         WHERE t.token_hash = :h AND t.widerrufen_am IS NULL AND (t.gueltig_bis IS NULL OR t.gueltig_bis > NOW())',
        ['h' => hash('sha256', $roh)]
    );
    if (!$t || $t['beendet_am'] !== null) {
        return null;
    }
    $user = db_zeile('SELECT u.* FROM users u JOIN api_tokens t ON t.user_id = u.id WHERE t.id = :t', ['t' => $t['token_id']]);
    if (!$user) {
        return null;
    }
    db_tun('UPDATE api_tokens SET zuletzt_am = NOW() WHERE id = :id AND (zuletzt_am IS NULL OR zuletzt_am < (NOW() - INTERVAL 60 SECOND))', ['id' => $t['token_id']]);
    db_tun('UPDATE nutzer_geraete SET zuletzt_am = NOW() WHERE id = :id AND zuletzt_am < (NOW() - INTERVAL 60 SECOND)', ['id' => $t['geraet_id']]);
    return [$user, (int) $t['geraet_id']];
}
