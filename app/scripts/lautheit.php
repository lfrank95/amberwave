<?php
// Lautheitsmessung sofort (statt erst im Minutentakt des Zeitplans): angestoßen, wenn ein noch nicht gemessenes Album
// gespielt wird. Misst zuerst diese Alben, dann – bis die Zeit um ist – den Rest. Läuft schon eine Messung, endet es sofort.
declare(strict_types=1);
if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit;
}
require_once __DIR__ . '/../includes/api.php';
require_once __DIR__ . '/../includes/lautheit.php';
set_time_limit(0);
lh_stapel(55);
