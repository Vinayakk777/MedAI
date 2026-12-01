import { useState } from "react";
import { Redirect, useLocation } from "wouter";
import { LogIn, ShieldCheck } from "lucide-react";
import { useAuth } from "@/lib/auth";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

export default function SignInPage() {
  const { user, loading, signIn, signUp } = useAuth();
  const [busy, setBusy] = useState<"sign-in" | "sign-up" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, setLocation] = useLocation();

  const start = async (mode: "sign-in" | "sign-up") => {
    setBusy(mode);
    setError(null);
    try {
      if (mode === "sign-in") await signIn();
      else await signUp();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start sign in.");
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex items-center gap-3 text-muted-foreground text-sm">
          <span className="w-2 h-2 rounded-full bg-cyan-400 animate-pulse" />
          Checking your session…
        </div>
      </div>
    );
  }

  if (user) return <Redirect to="/chat" />;

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-background px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-foreground mb-2">Welcome back</h1>
          <p className="text-muted-foreground">Sign in to continue to MedAI</p>
        </div>

        {error && (
          <div className="mb-6 p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-sm text-rose-400">
            {error}
          </div>
        )}

        <div className="space-y-3">
          <button
            onClick={() => void start("sign-in")}
            disabled={busy !== null}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-primary text-primary-foreground font-semibold disabled:opacity-50 transition-colors"
          >
            <LogIn className="w-4 h-4" />
            {busy === "sign-in" ? "Redirecting…" : "Sign in securely"}
          </button>

          <button
            onClick={() => void start("sign-up")}
            disabled={busy !== null}
            className="w-full px-4 py-3 rounded-xl border border-white/10 text-foreground font-medium hover:bg-white/5 disabled:opacity-50 transition-colors"
          >
            {busy === "sign-up" ? "Redirecting…" : "Create an account"}
          </button>
        </div>

        <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <ShieldCheck className="w-3.5 h-3.5" />
          Secured by Kinde. You'll continue on our hosted sign-in page.
        </p>

        <p className="mt-6 text-sm text-muted-foreground text-center">
          <button onClick={() => setLocation(`${basePath}/`)} className="text-primary underline">
            Back to home
          </button>
        </p>
      </div>
    </div>
  );
}
