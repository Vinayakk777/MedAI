import { motion } from "framer-motion";
import {
  Activity,
  Brain,
  FileUp,
  HeartPulse,
  Pill,
  ShieldAlert,
  Sparkles,
  Stethoscope,
} from "lucide-react";

type Capability = {
  icon: typeof Stethoscope;
  title: string;
  description: string;
  prompt: string;
  accent: string;
  bg: string;
  border: string;
};

const capabilities: Capability[] = [
  {
    icon: Stethoscope,
    title: "Symptom assessment",
    description: "Describe what you're feeling and get a structured, safety-checked assessment.",
    prompt: "I have some symptoms I'd like to walk through one at a time. Please start by asking me what's going on.",
    accent: "text-cyan-400",
    bg: "bg-cyan-500/10",
    border: "border-cyan-500/20",
  },
  {
    icon: Pill,
    title: "Medication questions",
    description: "Understand dosing, interactions, side effects, and when to call a pharmacist.",
    prompt: "I'd like to review my medications for interactions and side effects.",
    accent: "text-violet-400",
    bg: "bg-violet-500/10",
    border: "border-violet-500/20",
  },
  {
    icon: FileUp,
    title: "Analyze a report",
    description: "Upload a lab result, prescription, or imaging report and ask what it means.",
    prompt: "I'd like help understanding a medical report. I'll attach it in my next message.",
    accent: "text-amber-400",
    bg: "bg-amber-500/10",
    border: "border-amber-500/20",
  },
  {
    icon: HeartPulse,
    title: "Chronic care check-in",
    description: "Track trends, review vitals, and prepare questions for your next appointment.",
    prompt: "Help me do a check-in on my chronic condition and prepare questions for my doctor.",
    accent: "text-rose-400",
    bg: "bg-rose-500/10",
    border: "border-rose-500/20",
  },
  {
    icon: Brain,
    title: "Mental wellbeing",
    description: "Talk through stress, sleep, mood, and get signposted to the right support.",
    prompt: "I'd like to talk about how I've been feeling emotionally and get some support.",
    accent: "text-emerald-400",
    bg: "bg-emerald-500/10",
    border: "border-emerald-500/20",
  },
  {
    icon: ShieldAlert,
    title: "When to seek care",
    description: "Understand red flags and whether you need urgent, emergency, or routine care.",
    prompt: "How do I know whether my symptoms need urgent care, the emergency room, or a routine appointment?",
    accent: "text-sky-400",
    bg: "bg-sky-500/10",
    border: "border-sky-500/20",
  },
];

const examplePrompts = [
  "I've had a headache for 3 days — what should I watch for?",
  "Can I take ibuprofen with my blood pressure medication?",
  "Explain these lab results in plain language",
  "Help me prepare for a cardiology appointment",
];

export function AssistantHero({ onSelect }: { onSelect: (prompt: string) => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] as const }}
      className="max-w-3xl mx-auto px-4 py-10"
    >
      <div className="flex flex-col items-center text-center mb-10">
        <motion.div
          animate={{
            boxShadow: [
              "0 0 0 0 rgba(6,182,212,0.18)",
              "0 0 48px 10px rgba(6,182,212,0.12)",
              "0 0 0 0 rgba(6,182,212,0.18)",
            ],
          }}
          transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut" }}
          className="w-16 h-16 rounded-2xl bg-primary/15 border border-primary/25 flex items-center justify-center mb-5"
        >
          <Activity className="w-8 h-8 text-primary" />
        </motion.div>

        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary/8 border border-primary/15 mb-4">
          <Sparkles className="w-3 h-3 text-primary" />
          <span className="text-[10px] font-semibold tracking-wide text-primary uppercase">
            MedAI Medical Assistant
          </span>
        </div>

        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-foreground mb-3">
          What can I help you with today?
        </h1>
        <p className="text-sm text-muted-foreground max-w-xl leading-relaxed">
          A safety-checked medical assistant for symptoms, medications, reports, and care
          decisions. Every answer is grounded in medical guidance and tells you when to see a
          clinician.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-8">
        {capabilities.map((cap, i) => {
          const Icon = cap.icon;
          return (
            <motion.button
              key={cap.title}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, delay: 0.06 + i * 0.04 }}
              whileHover={{ y: -2 }}
              whileTap={{ scale: 0.99 }}
              onClick={() => onSelect(cap.prompt)}
              data-testid={`assistant-capability-${i}`}
              className={`text-left p-4 rounded-2xl border ${cap.border} ${cap.bg} hover:border-white/20 transition-all group`}
            >
              <div className={`w-9 h-9 rounded-xl ${cap.bg} border ${cap.border} flex items-center justify-center mb-3 group-hover:scale-105 transition-transform`}>
                <Icon className={`w-4.5 h-4.5 ${cap.accent}`} />
              </div>
              <h3 className="text-sm font-semibold text-foreground mb-1">{cap.title}</h3>
              <p className="text-xs text-muted-foreground leading-relaxed">{cap.description}</p>
            </motion.button>
          );
        })}
      </div>

      <div className="mb-8">
        <p className="text-[11px] uppercase tracking-wide text-muted-foreground/70 font-medium mb-3 text-center">
          Try asking
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {examplePrompts.map((prompt) => (
            <button
              key={prompt}
              onClick={() => onSelect(prompt)}
              className="px-3 py-1.5 rounded-full border border-white/8 bg-card/60 text-xs text-muted-foreground hover:text-foreground hover:border-white/20 transition-colors"
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[11px] text-muted-foreground/60">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" /> Safety-checked responses
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-cyan-400" /> Cites medical sources
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-400" /> Not a substitute for a clinician
        </span>
      </div>
    </motion.div>
  );
}
