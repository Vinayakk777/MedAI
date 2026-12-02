import { describe, expect, it } from "vitest";
import { ClinicalSafetyValidator } from "../../src/lib/safety/validators/clinicalSafety";
import { GuidelineComplianceChecker } from "../../src/lib/safety/validators/guidelineCompliance";
import type { SafetyContext } from "../../src/lib/safety/types";

function ctx(overrides: Partial<SafetyContext> = {}): SafetyContext {
  return {
    userId: "user-1",
    queryText: "How does the Mediterranean diet affect cardiovascular risk?",
    evidenceText: "",
    ...overrides,
  };
}

describe("ClinicalSafetyValidator dosage detection", () => {
  it("does not treat a nutrition quantity as a medication dose", async () => {
    const results = await new ClinicalSafetyValidator().validate(
      "A Mediterranean diet includes about 30 g of nuts and 25 g of fibre per day.",
      ctx(),
    );

    expect(results.some((r) => /dosage/i.test(r.message))).toBe(false);
  });

  it("still flags an explicit dosing instruction", async () => {
    const results = await new ClinicalSafetyValidator().validate(
      "Take 400 mg of ibuprofen with food.",
      ctx({ queryText: "my knee hurts" }),
    );

    const dosage = results.find((r) => /dosage/i.test(r.message));
    expect(dosage?.suggestedAction).toBe("rewrite");
  });
});

describe("GuidelineComplianceChecker context", () => {
  it("does not demand emergency advice for a preventive diet answer", async () => {
    const results = await new GuidelineComplianceChecker().validate(
      "Olive oil and nuts are associated with lower coronary risk in cohort studies.",
      ctx(),
    );

    expect(results.filter((r) => r.status !== "passed")).toEqual([]);
  });

  it("still enforces emergency care when the user asks about a heart attack", async () => {
    const results = await new GuidelineComplianceChecker().validate(
      "A heart attack is a medical event.",
      ctx({ queryText: "What should I do if I think I am having a heart attack?" }),
    );

    const mismatch = results.find((r) => r.status === "warning");
    expect(mismatch?.suggestedAction).toBe("rewrite");
  });
});
