// Runs the real supabase.sql without a Supabase project: embedded Postgres by
// default, or any Postgres through a connection string. Development and tests only.
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// The parts of a Supabase database that supabase.sql relies on.
const SUPABASE_SHIM = `
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  end $$;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid());
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('app.uid', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated;
  create publication supabase_realtime;
`;

/**
 * With `attach`, uses a database that already is a Supabase one and installs nothing.
 * @param {{ url?: string, schemas?: string[], attach?: boolean }} [options]
 */
export async function openDatabase({ url, schemas = ['supabase.sql'], attach = false } = {}) {
  let db;
  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max: 20 });
    db = {
      exec: (sql) => pool.query(sql),
      query: (sql, params) => pool.query(sql, params),
      async transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query('begin');
          const result = await fn(client);
          await client.query('commit');
          return result;
        } catch (error) {
          await client.query('rollback');
          throw error;
        } finally { client.release(); }
      },
      close: () => pool.end(),
    };
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite();
  }
  if (!attach) await db.exec(SUPABASE_SHIM);
  const load = (path) => db.exec(read(path).replace('create extension if not exists pgcrypto;', ''));
  if (!attach) for (const schema of schemas) await load(schema);

  return {
    load,
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
    rows: async (sql, params) => (await db.query(sql, params)).rows,
    newUser: async () => (await db.query('insert into auth.users default values returning id')).rows[0].id,
    /** Calls an API function the way PostgREST does: as a role, with named arguments. */
    rpc: (userId, name, args = {}, role = 'authenticated') => db.transaction(async (tx) => {
      if (!/^\w+$/.test(name) || !Object.keys(args).every((key) => /^\w+$/.test(key))) throw new Error('Bad request');
      await tx.query("select set_config('app.uid', $1, true)", [userId ?? '']);
      await tx.query(`set local role ${role === 'anon' ? 'anon' : 'authenticated'}`);
      const list = Object.keys(args).map((key, i) => `${key} => $${i + 1}`).join(', ');
      const values = Object.values(args).map((v) => (v && typeof v === 'object' ? JSON.stringify(v) : v));
      return (await tx.query(`select public.${name}(${list}) as result`, values)).rows[0].result;
    }),
    /** Makes the next rolls predictable. Never part of supabase.sql. */
    async loadDice(values) {
      await db.exec(`create table if not exists public.test_dice (id serial, value integer);
        truncate public.test_dice; insert into public.test_dice(value) values ${values.map((v) => `(${Number(v)})`).join(',') || '(1)'};
        create or replace function public.ludo_dice() returns integer language plpgsql volatile as $$
        declare v integer; begin
          delete from public.test_dice where id = (select min(id) from public.test_dice) returning value into v;
          return coalesce(v, ludo_random(6) + 1);
        end $$;`);
    },
  };
}
