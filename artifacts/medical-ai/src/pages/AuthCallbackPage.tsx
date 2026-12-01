import { Redirect } from "wouter";
import { Activity } from "lucide-react";
import { motion } from "framer-motion";
import { useAuth } from "@/lib/auth";

/**
 * Landing page Kinde redirects back to after the hosted sign-in/sign-up flow.
 * The Kinde SDK exchanges the authorization code on mount, so we only need to
 * wait for the session state and forward the user into the app.
 */
export default function AuthCallbackPage() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="flex items-center gap-3 text-muted-foreground text-sm">
          <motion.div
            animate={{ rotate: 360 }}
            transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
          >
            <Activity className="w-5 h-5 text-primary" />
          </motion.div>
          Completing sign in…
        </div>
      </div>
    );
  }

  return <Redirect to={user ? "/chat" : "/sign-in"} />;
}
