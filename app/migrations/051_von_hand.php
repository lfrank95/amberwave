<?php
// Migration 051 (PHP): Dateien, die von Hand in eine andere Edition verschoben wurden (Editionen zusammenlegen),
// bleiben dort – der Scanner ordnet sie nicht wieder nach Ordner und Tags zu.
declare(strict_types=1);
$da = $pdo->query("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dateien' AND COLUMN_NAME = 'von_hand'")->fetchColumn();
if ((int) $da === 0) {
    $pdo->exec('ALTER TABLE dateien ADD COLUMN von_hand TINYINT(1) NOT NULL DEFAULT 0');
}
