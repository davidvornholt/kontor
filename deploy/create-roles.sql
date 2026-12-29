-- PostgreSQL runs this once, when it creates the empty database. The
-- migrations then grant these roles what they may do.
\getenv sync_password KONTOR_SYNC_PASSWORD
\getenv reader_password KONTOR_READER_PASSWORD
CREATE ROLE kontor_sync LOGIN PASSWORD :'sync_password';
CREATE ROLE kontor_reader LOGIN PASSWORD :'reader_password';
