import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { CheckCircle, Plus, ShieldCheck, UserCog, UserPlus, XCircle } from "lucide-react";
import { apiFetch } from "@/lib/api";

type ClinicianProfile = {
  id: string;
  userId: string;
  fullName: string;
  role: "patient" | "doctor" | "nurse" | "admin";
  title?: string | null;
  specialty?: string | null;
  department?: string | null;
  email?: string | null;
  licenseNumber?: string | null;
  isActive?: boolean | null;
  createdAt?: string;
};

const ROLES = ["doctor", "nurse", "admin"] as const;

const emptyForm = {
  userId: "",
  fullName: "",
  email: "",
  role: "doctor" as (typeof ROLES)[number],
  title: "Dr.",
  specialty: "",
  department: "",
  licenseNumber: "",
};

export function ClinicianAdmin() {
  const qc = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const [patientUserId, setPatientUserId] = useState("");
  const [relationship, setRelationship] = useState("primary_care");

  const { data: clinicians = [], isLoading } = useQuery<ClinicianProfile[]>({
    queryKey: ["clinician", "admin", "clinicians"],
    queryFn: () => apiFetch("/api/clinician/admin/clinicians"),
  });

  const createClinician = useMutation({
    mutationFn: () =>
      apiFetch<{ id: string }>("/api/clinician/admin/clinicians", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          email: form.email || undefined,
          specialty: form.specialty || undefined,
          department: form.department || undefined,
          licenseNumber: form.licenseNumber || undefined,
        }),
      }),
    onSuccess: () => {
      setForm(emptyForm);
      setShowForm(false);
      setError(null);
      qc.invalidateQueries({ queryKey: ["clinician", "admin", "clinicians"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not create clinician."),
  });

  const updateClinician = useMutation({
    mutationFn: ({ userId, body }: { userId: string; body: Record<string, unknown> }) =>
      apiFetch(`/api/clinician/admin/clinicians/${userId}`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["clinician", "admin", "clinicians"] }),
  });

  const assignPatient = useMutation({
    mutationFn: (clinicianId: string) =>
      apiFetch("/api/clinician/patients/assign", {
        method: "POST",
        body: JSON.stringify({
          clinicianId,
          patientUserId: patientUserId.trim(),
          relationship,
        }),
      }),
    onSuccess: () => {
      setPatientUserId("");
      setAssigningId(null);
      qc.invalidateQueries({ queryKey: ["clinician", "admin", "clinicians"] });
    },
  });

  const unassignPatient = useMutation({
    mutationFn: (clinicianId: string) =>
      apiFetch("/api/clinician/patients/unassign", {
        method: "POST",
        body: JSON.stringify({ clinicianId, patientUserId: patientUserId.trim() }),
      }),
    onSuccess: () => {
      setPatientUserId("");
      setAssigningId(null);
      qc.invalidateQueries({ queryKey: ["clinician", "admin", "clinicians"] });
    },
  });

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <UserCog className="w-6 h-6 text-cyan-400" />
          <div>
            <h2 className="text-xl font-bold text-white">Clinician Management</h2>
            <p className="text-xs text-muted-foreground">
              Create profiles and control who can enter the clinician portal.
            </p>
          </div>
        </div>
        <button
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-cyan-500 text-white text-sm font-semibold hover:bg-cyan-600 transition-colors"
        >
          <Plus className="w-4 h-4" /> {showForm ? "Close" : "Add clinician"}
        </button>
      </div>

      {showForm && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-xl border border-white/10 bg-white/[0.03] p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-white">New clinician profile</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Field label="Supabase user ID" value={form.userId} onChange={(v) => setForm({ ...form, userId: v })} placeholder="UUID from Authentication → Users" />
            <Field label="Full name" value={form.fullName} onChange={(v) => setForm({ ...form, fullName: v })} placeholder="Ada Lovelace" />
            <Field label="Email" value={form.email} onChange={(v) => setForm({ ...form, email: v })} placeholder="doctor@clinic.com" type="email" />
            <div className="space-y-2">
              <label className="text-xs font-medium text-muted-foreground">Role</label>
              <select
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value as (typeof ROLES)[number] })}
                className="w-full px-3 py-2 rounded-lg bg-background border border-white/10 text-sm text-white"
              >
                {ROLES.map((role) => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ))}
              </select>
            </div>
            <Field label="Title" value={form.title} onChange={(v) => setForm({ ...form, title: v })} placeholder="Dr." />
            <Field label="Specialty" value={form.specialty} onChange={(v) => setForm({ ...form, specialty: v })} placeholder="Cardiology" />
            <Field label="Department" value={form.department} onChange={(v) => setForm({ ...form, department: v })} placeholder="Internal Medicine" />
            <Field label="License number" value={form.licenseNumber} onChange={(v) => setForm({ ...form, licenseNumber: v })} placeholder="Optional" />
          </div>
          {error && <p className="text-xs text-rose-400">{error}</p>}
          <button
            onClick={() => createClinician.mutate()}
            disabled={!form.userId.trim() || !form.fullName.trim() || createClinician.isPending}
            className="px-4 py-2 rounded-lg bg-cyan-500 text-white text-sm font-semibold disabled:opacity-50 hover:bg-cyan-600 transition-colors"
          >
            {createClinician.isPending ? "Creating…" : "Create profile"}
          </button>
        </motion.div>
      )}

      <div className="rounded-xl border border-white/10 bg-white/[0.02] overflow-hidden">
        <div className="grid grid-cols-[1.4fr_1fr_0.7fr_0.7fr_1.1fr] gap-3 px-4 py-3 border-b border-white/10 text-[11px] uppercase tracking-wide text-muted-foreground">
          <span>Clinician</span>
          <span>User ID</span>
          <span>Role</span>
          <span>Status</span>
          <span>Patients</span>
        </div>
        {isLoading ? (
          <p className="p-4 text-sm text-muted-foreground">Loading clinicians…</p>
        ) : clinicians.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No clinician profiles yet.</p>
        ) : (
          clinicians.map((c) => (
            <div key={c.id} className="border-b border-white/5 last:border-0">
              <div className="grid grid-cols-[1.4fr_1fr_0.7fr_0.7fr_1.1fr] gap-3 px-4 py-3 items-center">
                <div>
                  <p className="text-sm text-white font-medium">{c.title ? `${c.title} ` : ""}{c.fullName}</p>
                  <p className="text-xs text-muted-foreground">{c.specialty || c.email || "—"}</p>
                </div>
                <code className="text-[11px] text-muted-foreground truncate">{c.userId}</code>
                <span className="text-xs capitalize text-cyan-300">{c.role}</span>
                <button
                  onClick={() =>
                    updateClinician.mutate({
                      userId: c.userId,
                      body: { isActive: !(c.isActive ?? true) },
                    })
                  }
                  className={`inline-flex items-center gap-1.5 text-xs font-medium ${c.isActive ?? true ? "text-emerald-400" : "text-rose-400"}`}
                >
                  {c.isActive ?? true ? <CheckCircle className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                  {c.isActive ?? true ? "Active" : "Inactive"}
                </button>
                <button
                  onClick={() => {
                    setAssigningId(assigningId === c.id ? null : c.id);
                    setPatientUserId("");
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-300 hover:text-cyan-200"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  {assigningId === c.id ? "Cancel" : "Assign patient"}
                </button>
              </div>

              {assigningId === c.id && (
                <div className="px-4 pb-3 flex flex-col sm:flex-row gap-2">
                  <input
                    value={patientUserId}
                    onChange={(e) => setPatientUserId(e.target.value)}
                    placeholder="Patient Supabase user ID"
                    className="flex-1 px-3 py-2 rounded-lg bg-background border border-white/10 text-xs text-white placeholder:text-muted-foreground/40"
                  />
                  <select
                    value={relationship}
                    onChange={(e) => setRelationship(e.target.value)}
                    className="px-3 py-2 rounded-lg bg-background border border-white/10 text-xs text-white"
                  >
                    <option value="primary_care">Primary care</option>
                    <option value="consulting">Consulting</option>
                    <option value="temporary">Temporary</option>
                    <option value="emergency">Emergency</option>
                  </select>
                  <button
                    onClick={() => assignPatient.mutate(c.id)}
                    disabled={!patientUserId.trim() || assignPatient.isPending}
                    className="px-3 py-2 rounded-lg bg-cyan-500 text-white text-xs font-semibold disabled:opacity-50 hover:bg-cyan-600"
                  >
                    {assignPatient.isPending ? "Assigning…" : "Assign"}
                  </button>
                  <button
                    onClick={() => unassignPatient.mutate(c.id)}
                    disabled={!patientUserId.trim() || unassignPatient.isPending}
                    className="px-3 py-2 rounded-lg bg-white/5 border border-white/10 text-xs text-muted-foreground disabled:opacity-50 hover:text-white"
                  >
                    Unassign
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-4 flex gap-3">
        <ShieldCheck className="w-4 h-4 text-cyan-400 flex-shrink-0 mt-0.5" />
        <p className="text-xs text-muted-foreground leading-relaxed">
          Profiles are keyed to the Supabase Authentication user ID. Copy it from the Supabase
          dashboard before adding a clinician. Deactivating a profile blocks portal access
          immediately on the next request.
        </p>
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
}) {
  return (
    <div className="space-y-2">
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full px-3 py-2 rounded-lg bg-background border border-white/10 text-sm text-white placeholder:text-muted-foreground/40"
      />
    </div>
  );
}
