<?php
// Migration 053 (PHP): Liedtexte je Titel (aus .lrc, Tags, LRCLIB oder von Hand), Suchstand bei LRCLIB und je Titel
// abgelehnte LRCLIB-Einträge (werden nie wieder geholt).
declare(strict_types=1);
$pdo->exec("CREATE TABLE IF NOT EXISTS liedtexte (
    track_id INT NOT NULL PRIMARY KEY,
    art ENUM('sync','text','ohne','aus') NOT NULL,
    text MEDIUMTEXT NOT NULL,
    quelle VARCHAR(10) NOT NULL,
    lrclib_id INT NULL,
    unsicher TINYINT(1) NOT NULL DEFAULT 0,
    gruende VARCHAR(200) NOT NULL DEFAULT '',
    gesperrt TINYINT(1) NOT NULL DEFAULT 0,
    versatz_ms INT NOT NULL DEFAULT 0,
    vorher MEDIUMTEXT NULL,
    lrc_datei VARCHAR(2000) NULL,
    lrc_hash CHAR(40) NULL,
    geaendert_am DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_lt_art (art),
    INDEX idx_lt_unsicher (unsicher),
    CONSTRAINT fk_lt_track FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
$pdo->exec("CREATE TABLE IF NOT EXISTS liedtext_suche (
    track_id INT NOT NULL PRIMARY KEY,
    versuche SMALLINT NOT NULL DEFAULT 0,
    naechster DATETIME NOT NULL,
    letzter_status VARCHAR(20) NOT NULL DEFAULT '',
    vorrang TINYINT(1) NOT NULL DEFAULT 0,
    INDEX idx_lts_naechster (naechster),
    CONSTRAINT fk_lts_track FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
$pdo->exec("CREATE TABLE IF NOT EXISTS liedtext_abgelehnt (
    track_id INT NOT NULL,
    lrclib_id INT NOT NULL,
    PRIMARY KEY (track_id, lrclib_id),
    CONSTRAINT fk_lta_track FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
