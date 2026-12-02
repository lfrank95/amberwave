<?php
// Migration 052 (PHP): „Neu eingetroffen“ in der Verwaltungsübersicht – Alben, die der Admin noch nicht durchgesehen hat.
// Was schon da ist, gilt als gesichtet; neue Alben kommen mit 0 dazu.
declare(strict_types=1);
$da = $pdo->query("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'alben' AND COLUMN_NAME = 'gesichtet'")->fetchColumn();
if ((int) $da === 0) {
    $pdo->exec('ALTER TABLE alben ADD COLUMN gesichtet TINYINT(1) NOT NULL DEFAULT 0, ADD INDEX idx_alben_gesichtet (gesichtet)');
    $pdo->exec('UPDATE alben SET gesichtet = 1');
}
