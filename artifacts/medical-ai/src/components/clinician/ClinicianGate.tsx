import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { motion } from "framer-motion";
import { AlertTriangle, ArrowLeft, LogOut, ShieldCheck, Stethoscope } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/supabase";

export type ClinicianProfile = {
  id: string;
  userId: string;
  fullName: string;
  role: "patient" | "doctor" | "nurse" | "admin";
  title?: string | null;
  specialty?: string | null;
  department?: string | null;
  isActive?: boolean | null;
};

function FullScreenLoader() {
  return (
    <div className="min-h-screen bg-background flex items-center justify-center">
      <div className="flex items-center gap-3 text-muted-foreground text-sm">
        <span className="w-2 h-2 rounded-full bg-cyan-400 animate-pulse" />
        Verifying clinician access…
      </div>
    </div>
  );
}

export function ClinicianGate({ children }: { children: React.ReactNode }) {
  const { user, loading, signOut } = useAuth();

  const profileQuery = useQuery({
    queryKey: ["clinician", "profile", user?.id],
    enabled: !!user,
    retry: false,
    queryFn: async (): Promise<ClinicianProfile | null> => {
      try {
        return await apiFetch<ClinicianProfile>("/api/clinician/profile");
      } catch (err) {
        if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
          return null;
        }
        throw err;
      }
    },
  });

  const bootstrapStatus = useQuery({
    queryKey: ["clinician", "bootstrap-status", user?.id],
    enabled: !!user && !profileQuery.isLoading && profileQuery.data === null,
    retry: false,
    queryFn: () => apiFetch<{ canBootstrap: boolean }>("/api/clinician/bootstrap/status"),
  });

  if (loading || (user && profileQuery.isLoading)) return <FullScreenLoader />;

  if (!user) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center px-4">
        <div className="text-center space-y-4">
          <p className="text-muted-foreground">Sign in to access the clinician portal.</p>
          <Link
            href="/sign-in"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold"
          >
            Sign in
          </Link>
        </div>
      </div>
    );
  }

  if (profileQuery.data) {
    return <>{children}</>;
  }

  return (
    <AccessRequiredScreen
      email={user.emailAddresses?.[0]?.emailAddress ?? null}
      canBootstrap={Boolean(bootstrapStatus.data?.canBootstrap)}
      onSignOut={() => void signOut()}
      onBootstrapped={() => void profileQuery.refetch()}
    />
  );
}

function AccessRequiredScreen({
  email,
  canBootstrap,
  onSignOut,
  onBootstrapped,
}: {
  email: string | null;
  canBootstrap: boolean;
  onSignOut: () => void;
  onBootstrapped: () => void;
}) {
  const [fullName, setFullName] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [error, setError] = useState<string | null>(null);

  const bootstrap = useMutation({
    mutationFn: () =>
      apiFetch<{ id: string; role: string }>("/api/clinician/bootstrap", {
        method: "POST",
        body: JSON.stringify({ fullName, email, specialty: specialty || undefined }),
      }),
    onSuccess: () => onBootstrapped(),
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Could not create the admin profile.");
    },
  });

  return (
    <div className="min-h-screen bg-background flex items-center justify-center px-4 py-12">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-lg rounded-2xl border border-white/10 bg-card p-8 space-y-6"
      >
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center">
            <Stethoscope className="w-5 h-5 text-cyan-400" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-foreground">Clinician access required</h1>
            <p className="text-xs text-muted-foreground">
              This area is restricted to credentialed clinicians.
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 flex gap-3">
          <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
          <p className="text-xs text-amber-200/80 leading-relaxed">
            The account <strong className="text-amber-100">{email ?? "signed-in user"}</strong> does
            not have an active clinician profile. Ask an administrator to create one, or sign out and
            use an approved account.
          </p>
        </div>

        {canBootstrap && (
          <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-foreground">First-time setup</h2>
            </div>
            <p className="text-xs text-muted-foreground">
              No clinicians exist yet. You can claim the initial administrator account for this
              installation.
            </p>
            <input
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Full name"
              className="w-full px-3 py-2 rounded-lg bg-background border border-white/10 text-sm text-foreground"
            />
            <input
              value={specialty}
              onChange={(e) => setSpecialty(e.target.value)}
              placeholder="Specialty (optional)"
              className="w-full px-3 py-2 rounded-lg bg-background border border-white/10 text-sm text-foreground"
            />
            {error && <p className="text-xs text-rose-400">{error}</p>}
            <button
              onClick={() => bootstrap.mutate()}
              disabled={!fullName.trim() || bootstrap.isPending}
              className="w-full px-4 py-2 rounded-lg bg-cyan-500 text-white text-sm font-semibold disabled:opacity-50 hover:bg-cyan-600 transition-colors"
            >
              {bootstrap.isPending ? "Creating admin…" : "Claim administrator account"}
            </button>
          </div>
        )}

        <div className="flex items-center justify-between gap-3">
          <Link
            href="/chat"
            className="inline-flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to assistant
          </Link>
          <button
            onClick={onSignOut}
            className="inline-flex items-center gap-2 text-xs text-rose-400 hover:text-rose-300"
          >
            <LogOut className="w-3.5 h-3.5" /> Sign out
          </button>
        </div>
      </motion.div>
    </div>
  );
}
