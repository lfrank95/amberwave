<?php
// Migration 054 (PHP): Metadaten-Editor (0.9.1-beta.28)
// - hand_felder: welche Felder von Hand gesetzt wurden (Anzeige „von Hand“ – unabhängig vom Schutz vor dem Abgleich)
// - kuenstler_nicht_doppelt: „ist jemand anderes“ – diese Paare schlägt „Zusammenführen“ nicht mehr vor
declare(strict_types=1);
foreach (['alben', 'editionen', 'tracks', 'kuenstler'] as $tab) {
    $da = $pdo->query("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '{$tab}' AND COLUMN_NAME = 'hand_felder'")->fetchColumn();
    if ((int) $da === 0) {
        $pdo->exec("ALTER TABLE {$tab} ADD COLUMN hand_felder VARCHAR(255) NOT NULL DEFAULT ''");
    }
}
$pdo->exec("CREATE TABLE IF NOT EXISTS kuenstler_nicht_doppelt (
    a INT NOT NULL,
    b INT NOT NULL,
    PRIMARY KEY (a, b),
    CONSTRAINT fk_knd_a FOREIGN KEY (a) REFERENCES kuenstler(id) ON DELETE CASCADE,
    CONSTRAINT fk_knd_b FOREIGN KEY (b) REFERENCES kuenstler(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
// Andere Schreibweisen von Hand werden beim Einlesen gesucht (kuenstler_holen) – dafür ein Index
$da = $pdo->query("SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'kuenstler_aliase' AND INDEX_NAME = 'idx_alias_typ_name'")->fetchColumn();
if ((int) $da === 0) {
    $pdo->exec('ALTER TABLE kuenstler_aliase ADD INDEX idx_alias_typ_name (typ, name(100))');
}
