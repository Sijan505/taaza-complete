// ============================================================
// SUPABASE CONFIG — fill in your values from the Supabase dashboard
// ============================================================
// Steps:
// 1. Go to https://supabase.com and create a free account/project
// 2. Open SQL Editor → paste & run supabase-schema.sql (repo root)
// 3. Project Settings → API → copy "Project URL" and the "anon" "public" key
// 4. Paste them below

var TAAZA_SUPABASE_CONFIG = {
  url:     "https://dcdftsusvuifxpibhrcs.supabase.co",
  anonKey: "sb_publishable_5lFoNdwkZlO_aDBVwcEZXQ_TjWJDFCz",
  // Databases whose data was fully copied into this one and verified
  // identical (tools/migrate-db.mjs). A device whose data came from one
  // of these is treated as already in sync — no "new database" prompt.
  migratedFrom: ["https://xjgarkitgwdyxzwewqyy.supabase.co"]
};
