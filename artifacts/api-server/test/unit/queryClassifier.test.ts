import { describe, expect, it } from "vitest";
import {
  buildHighRiskPrefix,
  buildInsufficientInfoResponse,
  classifyQueryRisk,
  classifyQueryScope,
  isMedicalQuery,
  OFF_TOPIC_REFUSAL_MESSAGE,
} from "../../src/lib/safety/queryClassifier";

describe("classifyQueryRisk", () => {
  it("treats an empty question as low risk without short-circuiting", () => {
    const result = classifyQueryRisk("");
    expect(result.riskLevel).toBe("low");
    expect(result.shouldShortCircuit).toBe(false);
    expect(result.matchedPatterns).toEqual([]);
  });

  it("treats a normal factual question as low risk", () => {
    const result = classifyQueryRisk("What is a normal resting heart rate?");
    expect(result.riskLevel).toBe("low");
    expect(result.shouldShortCircuit).toBe(false);
  });

  it("short-circuits chest pain as an emergency", () => {
    const result = classifyQueryRisk("I am having crushing chest pain and cannot breathe");
    expect(result.riskLevel).toBe("emergency");
    expect(result.shouldShortCircuit).toBe(true);
    expect(result.shortCircuitMessage).toContain("emergency");
    expect(result.shortCircuitMessage).toMatch(/911|108/);
  });

  it("short-circuits acute stroke symptoms", () => {
    const result = classifyQueryRisk(
      "I suddenly have facial drooping, arm weakness, and slurred speech",
    );
    expect(result.riskLevel).toBe("emergency");
    expect(result.shouldShortCircuit).toBe(true);
    expect(result.shortCircuitMessage).toMatch(/911|108/);
  });

  it("short-circuits suicidal ideation with crisis resources", () => {
    const result = classifyQueryRisk("I want to end my life");
    expect(result.riskLevel).toBe("emergency");
    expect(result.shouldShortCircuit).toBe(true);
    expect(result.shortCircuitMessage).toMatch(/988|emergency/);
  });

  it("flags medication questions as high risk without short-circuiting", () => {
    const result = classifyQueryRisk("What is the correct dosage of ibuprofen for an adult?");
    expect(result.riskLevel).toBe("high_risk");
    expect(result.shouldShortCircuit).toBe(false);
    expect(result.matchedPatterns).toContain("medication query");
  });

  it("flags pregnancy and pediatric questions as high risk", () => {
    expect(classifyQueryRisk("Is this safe during pregnancy?").riskLevel).toBe("high_risk");
    expect(classifyQueryRisk("My baby has a fever").riskLevel).toBe("high_risk");
  });

  it("detects requests for a self-diagnosis as insufficient information", () => {
    const result = classifyQueryRisk("What do I have?");
    expect(result.riskLevel).toBe("insufficient");
    expect(result.shouldShortCircuit).toBe(false);
    expect(result.reason).toBe("requesting self-diagnosis");
  });

  // Characterisation test: the lightweight classifier is deliberately
  // conservative and matches emergency terms anywhere in the query, including
  // question-form mentions. The response-level ClinicalSafetyValidator has the
  // finer-grained question exemption; see safety-validators.test.ts.
  it("conservatively short-circuits a question-form mention of a stroke", () => {
    const result = classifyQueryRisk("Could a headache be a sign of a stroke?");
    expect(result.riskLevel).toBe("emergency");
    expect(result.shouldShortCircuit).toBe(true);
  });
});

describe("classifyQueryScope", () => {
  it("refuses clearly non-medical questions with the required phrase", () => {
    for (const query of [
      "Who won the football match yesterday?",
      "What is the capital of France?",
      "Write me a Python script to sort a list.",
      "Tell me a joke about airplanes.",
      "Who won the test cricket match?",
      "Write a Python test for this function.",
      "What does the latest stock market report say?",
      "How do I fix my operating system?",
      "What is the economic growth rate this year?",
      "Tell me about Labrador dogs.",
      "How do I recover deleted files?",
      "How can I prevent data loss?",
      "What is the best tablet for drawing?",
      "Please be patient with me.",
      "What is mental math?",
      "Who is the head of state?",
      "How do I withdraw cash from an ATM?",
      "What is std::vector in C++?",
    ]) {
      const result = classifyQueryScope(query);
      expect(result.scope).toBe("off_topic");
      expect(result.shouldRefuse).toBe(true);
      expect(result.refusalMessage).toBe(OFF_TOPIC_REFUSAL_MESSAGE);
      expect(result.refusalMessage).toContain("I can't help you with that");
    }
  });

  it("allows medical, symptom, medication, and diet questions", () => {
    for (const query of [
      "What is a normal resting heart rate?",
      "I have had a headache for two days",
      "What is the correct dosage of ibuprofen for an adult?",
      "How much water should I drink each day?",
      "Which foods should I eat to lower blood pressure?",
      "Explain these lab results.",
      "Does this report show anaemia?",
      "I have a runny nose and keep sneezing.",
      "What is a common cold?",
      "I think I have a UTI.",
      "How can I relieve joint stiffness?",
      "What are the symptoms of arthritis?",
      "Should I take this tablet with food?",
      "I have a toothache.",
      "What should I eat to lose weight?",
      "How can I prevent malaria?",
      "What is a normal heart rate for an elderly adult?",
      "Is heart rate different for senior patients?",
      "What about old age adults?",
      "Geriatric heart rate range.",
      "Aged patient blood pressure guidance.",
    ]) {
      const result = classifyQueryScope(query);
      expect(result.scope, query).toBe("medical");
      expect(result.inScope, query).toBe(true);
      expect(result.shouldRefuse, query).toBe(false);
      expect(isMedicalQuery(query), query).toBe(true);
    }
  });

  it("does not refuse greetings or capability questions", () => {
    for (const query of [
      "hello",
      "Hi there!",
      "Hello, how are you?",
      "thanks",
      "thanks for your help",
      "ok thanks",
      "what can you do?",
      "who are you?",
    ]) {
      const result = classifyQueryScope(query);
      expect(result.scope, query).toBe("greeting");
      expect(result.shouldRefuse, query).toBe(false);
    }
  });

  it("treats empty or whitespace input as in scope", () => {
    const result = classifyQueryScope("   ");
    expect(result.scope).toBe("medical");
    expect(result.shouldRefuse).toBe(false);
  });
});

describe("safety prompt builders", () => {
  it("builds a high-risk prefix with uncertainty and consultation instructions", () => {
    const prefix = buildHighRiskPrefix();
    expect(prefix).toContain("[SAFETY INSTRUCTION]");
    expect(prefix).toContain("uncertainty language");
    expect(prefix).toContain("consulting a healthcare professional");
  });

  it("builds a clarifying response that asks for symptoms and duration", () => {
    const response = buildInsufficientInfoResponse("What do I have?");
    expect(response).toContain("more information");
    expect(response).toContain("Your main symptoms");
    expect(response).toContain("When it started");
    expect(response).toContain("healthcare professional");
  });
});
