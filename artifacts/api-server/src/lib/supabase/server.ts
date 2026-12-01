import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

let adminClient: SupabaseClient | null = null;

/**
 * Supabase client with the service role key for backend admin operations.
 * Bypasses RLS — use only for server-side trusted operations.
 *
 * Created lazily so modules that import auth helpers can still be loaded in
 * environments without Supabase credentials (unit tests, scripts, tooling).
 * The missing-config error is raised on first real use instead of at import.
 */
export function getSupabaseAdmin(): SupabaseClient {
  const key = supabaseServiceRoleKey ?? supabaseAnonKey;
  if (!supabaseUrl || !key) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_ANON_KEY env vars");
  }
  if (!adminClient) {
    adminClient = createClient(supabaseUrl, key, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }
  return adminClient;
}

/**
 * Verify a Supabase JWT (access token) and return the user id.
 * Expects the token as a Bearer token in the Authorization header.
 */
export async function verifySupabaseToken(authHeader: string | undefined): Promise<string | null> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7);
  const { data, error } = await getSupabaseAdmin().auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user.id;
}
