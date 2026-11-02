-- Reverts 0085. Partner tokens and the access journal are lost: tokens must be issued again.
DROP TABLE IF EXISTS feed_access_log;
DROP TABLE IF EXISTS feed_tokens;
