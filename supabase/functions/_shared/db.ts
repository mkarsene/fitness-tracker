import postgres from "postgres";

// SUPABASE_DB_URL is provided automatically to Edge Functions.
// prepare:false keeps it compatible with the transaction pooler.
export const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
  prepare: false,
  max: 3,
  idle_timeout: 20,
  connect_timeout: 10,
  transform: { undefined: null },
  types: {
    // Return `date` as plain 'YYYY-MM-DD' strings, `numeric` as numbers.
    date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x },
    numeric: { to: 1700, from: [1700], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
    // bigserial ids stay far below 2^53, so plain numbers are safe (the app sends them back as numbers).
    bigint: { to: 20, from: [20], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
  },
});
