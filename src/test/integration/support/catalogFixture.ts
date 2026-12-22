/**
 * A throwaway database holding one object of most kinds NexQL lists, for the
 * query compatibility tests. Reads DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME.
 */
import { Client } from 'pg';

const config = (database: string) => ({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'testuser',
  password: process.env.DB_PASSWORD || 'testpass',
  database,
});

/** Objects in schema `fix`; `parent` is the table the SQL placeholders point at. */
const FIXTURE = `
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
CREATE SCHEMA fix;
CREATE TYPE fix.mood AS ENUM ('ok', 'bad');
CREATE TYPE fix.pair AS (a int, b int);
CREATE DOMAIN fix.positive AS int CHECK (VALUE > 0);
CREATE SEQUENCE fix.parent_seq;
CREATE TABLE fix.parent (
  id serial PRIMARY KEY,
  name text NOT NULL UNIQUE,
  qty fix.positive,
  mood fix.mood DEFAULT 'ok'
);
CREATE TABLE fix.child (
  id serial PRIMARY KEY,
  parent_id int NOT NULL REFERENCES fix.parent (id),
  note text CHECK (note <> '')
);
CREATE INDEX child_note_idx ON fix.child (lower(note)) WHERE note IS NOT NULL;
CREATE TABLE fix.events (id int, at date NOT NULL) PARTITION BY RANGE (at);
CREATE TABLE fix.events_2026 PARTITION OF fix.events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
CREATE VIEW fix.v AS SELECT id, name FROM fix.parent;
CREATE MATERIALIZED VIEW fix.mv AS SELECT id FROM fix.parent;
CREATE FUNCTION fix.add_one(x int) RETURNS int LANGUAGE sql AS 'SELECT x + 1';
CREATE PROCEDURE fix.noop() LANGUAGE sql AS 'SELECT 1';
CREATE AGGREGATE fix.total(int) (SFUNC = int4pl, STYPE = int);
CREATE FUNCTION fix.touch() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
CREATE TRIGGER touch_parent BEFORE UPDATE ON fix.parent FOR EACH ROW EXECUTE PROCEDURE fix.touch();
CREATE FUNCTION fix.on_ddl() RETURNS event_trigger LANGUAGE plpgsql AS 'BEGIN END';
CREATE EVENT TRIGGER fix_ddl ON ddl_command_end EXECUTE PROCEDURE fix.on_ddl();
CREATE RULE keep_parent AS ON DELETE TO fix.parent WHERE old.id = 0 DO INSTEAD NOTHING;
ALTER TABLE fix.child ENABLE ROW LEVEL SECURITY;
CREATE POLICY everyone ON fix.child FOR SELECT USING (true);
CREATE PUBLICATION fix_pub FOR TABLE fix.parent;
CREATE FOREIGN DATA WRAPPER fix_fdw;
CREATE SERVER fix_server FOREIGN DATA WRAPPER fix_fdw;
CREATE USER MAPPING FOR CURRENT_USER SERVER fix_server;
CREATE FOREIGN TABLE fix.remote (id int) SERVER fix_server;
COMMENT ON TABLE fix.parent IS 'fixture';
INSERT INTO fix.parent (name, qty) SELECT 'n' || g, g FROM generate_series(1, 20) g;
ANALYZE;
`;

export interface CatalogFixture {
  client: Client;
  database: string;
  version: number;
  drop(): Promise<void>;
}

export async function createCatalogFixture(label: string): Promise<CatalogFixture> {
  const database = `nexql_${label}_${process.pid}`;
  const admin = new Client(config(process.env.DB_NAME || 'testdb'));
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  await admin.query(`CREATE DATABASE ${database}`);
  const client = new Client(config(database));
  await client.connect();
  await client.query(FIXTURE);
  const { rows } = await client.query('SHOW server_version_num');
  return {
    client,
    database,
    version: Number(rows[0].server_version_num),
    async drop() {
      await client.end();
      await admin.query(`DROP DATABASE IF EXISTS ${database}`);
      await admin.end();
    },
  };
}
