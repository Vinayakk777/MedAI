import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, Loader2, ExternalLink, ShieldCheck } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ProfileModal({ isOpen, onClose }: ProfileModalProps) {
  const { user, openAccountPortal } = useAuth();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const email = user?.emailAddresses?.[0]?.emailAddress ?? "";
  const displayName = user?.fullName || [user?.firstName, user?.lastName].filter(Boolean).join(" ");
  const avatarInitials =
    [user?.firstName?.[0], user?.lastName?.[0]].filter(Boolean).join("").toUpperCase() ||
    email[0]?.toUpperCase() ||
    "U";

  const handleManageAccount = async () => {
    setOpening(true);
    setError(null);
    try {
      await openAccountPortal();
      onClose();
    } catch {
      setError("Could not open the account portal. Try again from the sign-in page.");
    } finally {
      setOpening(false);
    }
  };

  const handleClose = () => {
    setError(null);
    onClose();
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={handleClose}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[200]"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="fixed inset-0 flex items-center justify-center z-[201] pointer-events-none px-4"
          >
            <div className="pointer-events-auto w-full max-w-md bg-card rounded-2xl border border-white/8 shadow-[0_32px_80px_rgba(0,0,0,0.6)] overflow-hidden">
              {/* Header */}
              <div className="flex items-center justify-between px-6 py-4 border-b border-white/5">
                <h2 className="text-base font-semibold text-foreground">Your profile</h2>
                <button
                  onClick={handleClose}
                  className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-white/5 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Body */}
              <div className="px-6 py-6 space-y-5">
                <div className="flex flex-col items-center gap-3">
                  {user?.imageUrl ? (
                    <img
                      src={user.imageUrl}
                      alt=""
                      className="w-20 h-20 rounded-full object-cover ring-4 ring-primary/20"
                    />
                  ) : (
                    <div className="w-20 h-20 rounded-full bg-primary/20 border-2 border-primary/30 flex items-center justify-center text-primary text-2xl font-bold">
                      {avatarInitials}
                    </div>
                  )}
                  <div className="text-center">
                    <p className="text-sm font-semibold text-foreground">{displayName || "MedAI user"}</p>
                    <p className="text-xs text-muted-foreground">{email || "—"}</p>
                  </div>
                </div>

                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <ShieldCheck className="w-4 h-4 text-cyan-400" />
                    Managed by Kinde
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Your name, email, password and profile photo are managed by the identity
                    provider. Use the account portal to update them.
                  </p>
                </div>

                {error && (
                  <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">
                    {error}
                  </p>
                )}
              </div>

              {/* Footer */}
              <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-white/5">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleClose}
                  className="text-muted-foreground hover:text-foreground"
                >
                  Close
                </Button>
                <Button
                  size="sm"
                  onClick={() => void handleManageAccount()}
                  disabled={opening}
                  className="bg-primary hover:bg-primary/90 text-primary-foreground"
                >
                  {opening ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                      Opening…
                    </>
                  ) : (
                    <>
                      <ExternalLink className="w-3.5 h-3.5 mr-1.5" />
                      Manage account
                    </>
                  )}
                </Button>
              </div>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
