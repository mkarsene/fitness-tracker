// Claude output that fails validation is retried once; if Claude is unreachable the daily
// review falls back to the stored plan. Run from supabase/functions (see README → Tests).
import { sql } from "../supabase/functions/_shared/db.ts";
import { dailyReview } from "../supabase/functions/_shared/features.ts";

const r = await dailyReview({ force: true });
console.log(`generated_by=${r.generated_by} blocks=${r.plan.blocks.length}`);
const expected = Deno.env.get("EXPECT");
if (r.generated_by !== expected) throw new Error(`expected ${expected}, got ${r.generated_by}`);
console.log("✓ daily review result:", expected);
await sql.end();
