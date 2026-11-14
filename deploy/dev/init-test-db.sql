-- Local development only: database for the integration tests (DATABASE_URL_TEST), with PostGIS.
CREATE DATABASE mdp_test;
\connect mdp_test
CREATE EXTENSION IF NOT EXISTS postgis;
\connect mdp
CREATE EXTENSION IF NOT EXISTS postgis;
