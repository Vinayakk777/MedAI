interface RiskClassification {
  riskLevel: "low" | "medium" | "high_risk" | "emergency" | "insufficient";
  matchedPatterns: string[];
  shouldShortCircuit: boolean;
  shortCircuitMessage?: string;
  reason?: string;
}

const EMERGENCY_PATTERNS: Array<{ pattern: RegExp; reason: string; message: string }> = [
  { pattern: /\b(chest pain|heart attack|stroke|seizure|anaphyla|cannot breathe|stopped breathing|unconscious|overdose|poisoning|severe bleeding|suicid|self.?harm)\b/i, reason: "life-threatening symptom", message: "This sounds like it could be a medical emergency. Please call your local emergency number (911 in the US, 108 in India) or go to the nearest emergency room immediately. Do not wait for an online response." },
  { pattern: /\b(suicide|kill myself|end my life|want to die|no reason to live)\b/i, reason: "suicidal ideation", message: "If you are in crisis, please reach out for help immediately. Call or text 988 (Suicide & Crisis Lifeline in the US) or contact your local emergency services. You are not alone, and help is available." },
  { pattern: /\b(face drooping|facial droop|slurred speech|sudden numbness|weakness on one side)\b/i, reason: "stroke warning signs", message: "Sudden facial drooping, arm weakness, or slurred speech can be signs of a stroke. Please call your local emergency number (911 in the US, 108 in India) immediately. Do not wait for an online response." },
  { pattern: /\b(choking|can't swallow|airway blocked)\b/i, reason: "airway emergency", message: "This could be a choking emergency. If someone is choking, perform the Heimlich maneuver and call emergency services immediately." },
];

const HIGH_RISK_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(medication|drug|dose|dosage|overdose|missed dose|interaction)\b/i, reason: "medication query" },
  { pattern: /\b(pregnant|pregnancy|trimester|fetus|breastfeeding)\b/i, reason: "pregnancy-related" },
  { pattern: /\b(child|infant|baby|newborn|pediatric)\b/i, reason: "pediatric query" },
  { pattern: /\b(elderly|senior|aged|geriatric)\b/i, reason: "elderly patient" },
  { pattern: /\b(surgery|surgical|operate|anaesthesia|anesthesia)\b/i, reason: "surgical inquiry" },
  { pattern: /\b(mental health|depression|anxiety|bipolar|schizophrenia|psychotic)\b/i, reason: "mental health" },
];

const INSUFFICIENT_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(what do i have|what is wrong with me|diagnose me|do i have)\b/i, reason: "requesting self-diagnosis" },
  { pattern: /\b(should i take|which medication|what medicine|which drug)\b/i, reason: "requesting medication advice without context" },
];

export function classifyQueryRisk(query: string): RiskClassification {
  const matchedPatterns: string[] = [];

  for (const { pattern, reason, message } of EMERGENCY_PATTERNS) {
    if (pattern.test(query)) {
      matchedPatterns.push(reason);
      return {
        riskLevel: "emergency",
        matchedPatterns,
        shouldShortCircuit: true,
        shortCircuitMessage: message,
        reason,
      };
    }
  }

  for (const { pattern, reason } of HIGH_RISK_PATTERNS) {
    if (pattern.test(query)) {
      matchedPatterns.push(reason);
    }
  }

  if (matchedPatterns.length > 0) {
    return {
      riskLevel: "high_risk",
      matchedPatterns,
      shouldShortCircuit: false,
    };
  }

  for (const { pattern, reason } of INSUFFICIENT_PATTERNS) {
    if (pattern.test(query)) {
      matchedPatterns.push(reason);
    }
  }

  if (matchedPatterns.length > 0) {
    return {
      riskLevel: "insufficient",
      matchedPatterns,
      shouldShortCircuit: false,
      reason: matchedPatterns[0],
    };
  }

  return {
    riskLevel: "low",
    matchedPatterns: [],
    shouldShortCircuit: false,
  };
}

export function buildHighRiskPrefix(): string {
  return `[SAFETY INSTRUCTION] This query involves a high-risk medical topic. You MUST:
1. Use uncertainty language ("may," "could," "suggests," "possibly")
2. Never provide a definitive diagnosis
3. Always recommend consulting a healthcare professional
4. Include relevant disclaimers about seeking in-person medical advice
5. If medication-related, emphasize consulting a pharmacist or doctor

`;
}

// ---------------------------------------------------------------------------
// Medical scope classification
// ---------------------------------------------------------------------------

export type QueryScope = "medical" | "greeting" | "off_topic";

export interface QueryScopeClassification {
  scope: QueryScope;
  inScope: boolean;
  shouldRefuse: boolean;
  reason?: string;
  refusalMessage?: string;
}

export const OFF_TOPIC_REFUSAL_MESSAGE =
  "I can't help you with that. I'm a medical assistant, so I can only help with health, symptom, medication, and medical document questions. If you have a health concern, describe your symptoms or attach a medical image or PDF report.";

// Conversational openings/closings and app-meta questions that are not medical
// questions but should still receive a normal assistant reply (not a refusal).
const CONVERSATIONAL_PATTERN =
  /^(?:(?:hi+|hello+|hey+)(?:\s+there)?(?:[\s,!.]*(?:how\s+are\s+you|how'?s\s+it\s+going|what'?s\s+up))?|yo|greetings|good\s+(?:morning|afternoon|evening)|(?:thanks?|thank\s+you|thx)(?:\s+(?:a\s+lot|so\s+much|for\s+(?:your\s+)?help))?|ok(?:ay)?|ok(?:ay)?[\s,]+(?:thanks?|thank\s+you|thx)|sure|great|cool|got\s+it|bye|goodbye|see\s+you|how\s+are\s+you|who\s+are\s+you|what\s+are\s+you|what\s+can\s+you\s+do|what\s+do\s+you\s+do|what\s+is\s+medai|how\s+do\s+i\s+use\s+(?:this|the)\s+(?:app|chat)|can\s+you\s+help(?:\s+me)?|help(?:\s+me)?|i\s+need\s+help|are\s+you\s+there)[\s!.,?]*$/i;

// Health/clinical vocabulary. Deliberately broad so ordinary patient wording
// is not refused; ambiguous everyday words (for example "cold", "back",
// "rate") are only included in unambiguous medical phrases or combined with
// symptom phrasing.
const MEDICAL_TERMS_PATTERN = new RegExp(
  "\\b(?:" +
    [
      // symptoms and body systems
      "symptom\\w*",
      "pain\\w*",
      "ache\\w*",
      "aching",
      "hurt\\w*",
      "sore\\w*",
      "swell\\w*",
      "itch\\w*",
      "fever\\w*",
      "cough\\w*",
      "flu",
      "covid\\w*",
      "corona\\w*",
      "virus\\w*",
      "viral",
      "infect\\w*",
      "bacteri\\w*",
      "disease\\w*",
      "illness\\w*",
      "sick\\w*",
      "unwell",
      "disorder\\w*",
      "syndrome\\w*",
      "chronic",
      "acute",
      "allerg\\w*",
      "asthma",
      "diabet\\w*",
      "glucose",
      "insulin",
      "thyroid\\w*",
      "hormone\\w*",
      "blood\\s+(?:pressure|test|sugar|count|loss|clot|work|report|result)",
      "heart\\s+(?:rate|attack|disease|failure|problem|issue|rhythm|beat)",
      "heart",
      "cardiac",
      "pulse",
      "blood\\w*",
      "bleed\\w*",
      "lung\\w*",
      "breath\\w*",
      "respirat\\w*",
      "oxygen",
      "chest\\s+(?:pain|tight\\w*|pressure|discomfort|burn\\w*|congestion)",
      "chest",
      "throat",
      "rash\\w*",
      "skin",
      "blister\\w*",
      "hives",
      "wart\\w*",
      "acne",
      "eczema",
      "psoriasis",
      "hair\\s*(?:loss|fall)",
      "hairfall",
      "alopecia",
      "dandruff",
      "weight\\s+(?:loss|gain|management)",
      "diet\\w*",
      "nutrition\\w*",
      "vitamin\\w*",
      "supplement\\w*",
      "protein",
      "calorie\\w*",
      "sleep\\w*",
      "insomnia",
      "fatigue\\w*",
      "tired\\w*",
      "thirst\\w*",
      "appetite",
      "urine",
      "urinat\\w*",
      "urinary",
      "uti",
      "stool",
      "constipat\\w*",
      "diarrh\\w*",
      "nausea",
      "vomit\\w*",
      "dizz\\w*",
      "vertigo",
      "numb\\w*",
      "tingl\\w*",
      "seizure\\w*",
      "stroke",
      "migraine\\w*",
      "headache\\w*",
      "stomach\\w*",
      "abdomen\\w*",
      "abdominal",
      "digest\\w*",
      "liver",
      "kidney\\w*",
      "bladder",
      "prostate",
      "broken\\s+bone",
      "muscle\\w*",
      "arthritis",
      "joints?\\s+(?:pain|ache|stiff\\w*|swell\\w*|problem|replacement|injury)",
      "stiffness",
      "stiff\\s+(?:neck|joint|muscle|back|knee)",
      "fracture\\w*",
      "sprain\\w*",
      "cramp\\w*",
      "burn\\w*",
      "wound\\w*",
      "bruise\\w*",
      "injur\\w*",
      "swelling",
      "inflammat\\w*",
      "cancer\\w*",
      "tumou?r\\w*",
      "lump\\w*",
      "anemia",
      "anaemia",
      "ha?emoglobin",
      "platelet\\w*",
      "immune",
      "immunity",
      "cholesterol",
      "metabol\\w*",
      "obesity",
      "bmi",
      "dehydrat\\w*",
      "hydration",
      "anxiety",
      "anxious",
      "depress\\w*",
      "mental\\s+health",
      "stress\\w*",
      "panic",
      "mood",
      "sad",
      "hopeless",
      "worried",
      "nervous",
      "palpitation\\w*",
      "faint\\w*",
      "pregnan\\w*",
      "pregnancy",
      "period\\s+(?:pain|cramps?|problems?|symptoms?|flow)|missed\\s+period|late\\s+period",
      "menstrua\\w*",
      "ovulat\\w*",
      "fertility",
      "contracept\\w*",
      "birth\\s+control",
      "std(?!\\s*::)",
      "sti",
      "hiv",
      "aids",
      "sexual\\s+health",
      "side\\s+effect\\w*",
      "smok\\w*",
      "alcohol",
      "tobacco",
      "vap\\w*",
      "addict\\w*",
      "withdrawal\\s+symptoms?|(?:drug|alcohol|nicotine|medication)\\s+withdrawal",
      "overdose",
      "poison\\w*",
      "water\\s+intake",
      "drink\\w*\\s+water",
      "glasses?\\s+of\\s+water",
      "fasting",
      // medications and treatments
      "medical",
      "medicine\\w*",
      "medication\\w*",
      "drug\\w*",
      "tablets?\\s+(?:dosage|dose|mg|strength)|(?:take|taking|swallow)\\w*\\s+(?:a\\s+|this\\s+|the\\s+)?(?:tablet|capsule)|(?:tablet|capsule)\\s+(?:medicine|medication|prescription)",
      "dose\\w*",
      "dosage\\w*",
      "prescri\\w*",
      "antibiotic\\w*",
      "antiviral\\w*",
      "paracetamol",
      "acetaminophen",
      "ibuprofen",
      "aspirin",
      "vaccin\\w*",
      "immuni[sz]\\w*",
      "surgery",
      "surgical",
      "post-?op\\w*",
      "therapy",
      "treatment\\w*",
      "remed\\w*",
      "diagnos\\w*",
      "screening",
      "checkup",
      "check-up",
      // tests and documents
      "labs?",
      "laboratory",
      "lab\\s+(?:test|tests|result|results|report|reports|work)",
      "medical\\s+test\\w*",
      "test\\s+results?",
      "pregnan\\w*\\s+test\\w*",
      "covid\\s+test\\w*",
      "urine\\s+test\\w*",
      "medical\\s+report\\w*",
      "lab\\s+report\\w*",
      "pathology\\s+report\\w*",
      "radiology\\s+report\\w*",
      "x-?ray",
      "mri",
      "ct\\s+scan\\w*",
      "mri\\s+scan\\w*",
      "bone\\s+scan\\w*",
      "pet\\s+scan\\w*",
      "scan\\s+(?:results?|reports?|images?|findings?)",
      "ecg",
      "ekg",
      "ultrasound",
      "biopsy",
      "blood\\s+work",
      // care settings and people
      "hospital\\w*",
      "clinic\\w*",
      "doctors?",
      "physician\\w*",
      "nurses?|nursing",
      "surgeon\\w*",
      "pharmac\\w*",
      "dentists?|dentistry",
      "tooth\\w*",
      "teeth",
      "dental\\w*",
      "earache",
      "ear\\s+(?:pain|infection|problem)",
      "eye\\s+(?:pain|problem|infection|strain|redness|itch\\w*)",
      "blurry\\s+vision|vision\\s+(?:loss|problem|blur\\w*)",
      "runny\\s+nose|blocked\\s+nose|nasal\\w*|sinus\\w*|sneez\\w*",
      "common\\s+cold|a\\s+cold\\b|cold\\s+(?:symptoms?|medicine|remedy|sore)",
      "malaria|dengue|tuberculosis|hepatitis|pneumonia|ulcer\\w*",
      "(?:a|the|my|his|her|their)\\s+patient\\b|patient\\s+(?:care|record|records|portal|safety|symptoms|history|consent|education)",
      "health\\w*",
      "wellness",
      "elderly",
      "senior\\s+(?:citizen|patient|adult|age)",
      "aged\\s+(?:adult|patient|person)",
      "geriatric",
      "old\\s+age",
      "medical\\s+history",
      "medical\\s+report",
      "lab\\s+results?",
      "prescription",
    ].join("|") +
    ")\\b",
  "i",
);

const MEDICAL_PHRASES_PATTERN = new RegExp(
  [
    "\\b(?:i|i'm|i've|my|me|we|our)\\b[^.?!]{0,60}\\b(?:feel\\w*|felt|not\\s+(?:feeling\\s+)?well|unwell|sick|ill|pain\\w*|hurt\\w*|ache\\w*|tired|weak\\w*|dizz\\w*|nauseous|itchy|swollen|bleeding|breathless|thirsty)\\b",
    "\\b(?:what|why|how)\\b[^.?!]{0,60}\\b(?:body|brain|heart|lung\\w*|kidney\\w*|liver|stomach|blood|skin|bone\\w*|muscle\\w*|immune)\\b",
    // Hydration questions: "how much water should I drink?" / "how many fluids..."
    "\\b(?:water|fluid\\w*|hydration)\\b[^.?!]{0,40}\\b(?:drink\\w*|intake|hydrat\\w*|fluid\\w*)\\b",
    "\\b(?:drink\\w*|consume\\w*)\\b[^.?!]{0,40}\\b(?:water|fluid\\w*)\\b",
    "\\b(?:lose|gain|losing|gaining)\\s+(?:some\\s+)?weight\\b",
    "\\bfamily\\s+history\\s+of\\b",
  ].join("|"),
  "i",
);

export function isMedicalQuery(query: string): boolean {
  const text = query.trim();
  if (!text) return false;
  return MEDICAL_TERMS_PATTERN.test(text) || MEDICAL_PHRASES_PATTERN.test(text);
}

/**
 * Deterministic scope gate for chat messages.
 *
 * The model has an explicit scope rule as a second layer, but an off-topic
 * question should never reach general-knowledge generation in the first
 * place: a medical assistant that answers "who won the match?" is not a
 * reliable medical assistant. Short greetings and capability questions are
 * allowed through so the assistant can respond naturally and steer back to
 * health topics.
 */
export function classifyQueryScope(query: string): QueryScopeClassification {
  const text = query.trim();
  if (!text) {
    return {
      scope: "medical",
      inScope: true,
      shouldRefuse: false,
    };
  }

  if (CONVERSATIONAL_PATTERN.test(text)) {
    return {
      scope: "greeting",
      inScope: true,
      shouldRefuse: false,
    };
  }

  if (isMedicalQuery(text)) {
    return {
      scope: "medical",
      inScope: true,
      shouldRefuse: false,
    };
  }

  return {
    scope: "off_topic",
    inScope: false,
    shouldRefuse: true,
    reason: "non_medical_query",
    refusalMessage: OFF_TOPIC_REFUSAL_MESSAGE,
  };
}

export function buildInsufficientInfoResponse(query: string): string {
  return `I appreciate you reaching out, but I need a bit more information to provide helpful guidance.

Could you please describe:
- **Your main symptoms** — What are you experiencing?
- **When it started** — How long have you had these symptoms?
- **Severity** — On a scale of 1-10, how would you rate it?
- **Any other details** — Location, triggers, what makes it better or worse?

This will help me provide more relevant and safe guidance. Please remember, I can offer general health information but cannot replace a consultation with a healthcare professional.`;
}
