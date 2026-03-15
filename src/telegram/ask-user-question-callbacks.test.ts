import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatAnsweredMessage,
  formatCompleteMessage,
  formatExpiredMessage,
  formatInProgressMessage,
  formatWaitingForOtherMessage,
  isAuqCallbackData,
  parseAuqCallbackData,
  resolveAuqPendingStatePath,
} from "./ask-user-question-callbacks.js";

describe("isAuqCallbackData", () => {
  it("returns true for valid auq: prefix", () => {
    expect(isAuqCallbackData("auq:abc123:0")).toBe(true);
    expect(isAuqCallbackData("auq:abc123:other")).toBe(true);
    expect(isAuqCallbackData("auq:xyz:99")).toBe(true);
    expect(isAuqCallbackData("auq:abc123:0:1")).toBe(true);
    expect(isAuqCallbackData("auq:abc123:2:other")).toBe(true);
  });

  it("returns false for non-auq data", () => {
    expect(isAuqCallbackData("model:gpt-4")).toBe(false);
    expect(isAuqCallbackData("other:abc123:0")).toBe(false);
    expect(isAuqCallbackData("")).toBe(false);
    expect(isAuqCallbackData("auq")).toBe(false);
  });
});

describe("parseAuqCallbackData", () => {
  describe("new format with questionIndex", () => {
    describe("option type", () => {
      it("parses valid option callback with questionIndex", () => {
        const result = parseAuqCallbackData("auq:abc123:0:1");
        expect(result).toEqual({
          type: "option",
          questionId: "abc123",
          questionIndex: 0,
          optionIndex: 1,
        });
      });

      it("parses option with higher indices", () => {
        const result = parseAuqCallbackData("auq:xyz:2:42");
        expect(result).toEqual({
          type: "option",
          questionId: "xyz",
          questionIndex: 2,
          optionIndex: 42,
        });
      });

      it("returns null for negative questionIndex", () => {
        expect(parseAuqCallbackData("auq:abc:-1:0")).toBeNull();
      });

      it("returns null for negative optionIndex", () => {
        expect(parseAuqCallbackData("auq:abc:0:-1")).toBeNull();
      });

      it("returns null for NaN questionIndex", () => {
        expect(parseAuqCallbackData("auq:abc:xyz:0")).toBeNull();
      });

      it("returns null for NaN optionIndex", () => {
        expect(parseAuqCallbackData("auq:abc:0:xyz")).toBeNull();
      });
    });

    describe("other type with questionIndex", () => {
      it("parses valid other callback with questionIndex", () => {
        const result = parseAuqCallbackData("auq:abc123:1:other");
        expect(result).toEqual({
          type: "other",
          questionId: "abc123",
          questionIndex: 1,
        });
      });

      it("parses other for question 0", () => {
        const result = parseAuqCallbackData("auq:xyz:0:other");
        expect(result).toEqual({
          type: "other",
          questionId: "xyz",
          questionIndex: 0,
        });
      });
    });
  });

  describe("legacy format (backwards compat)", () => {
    describe("option type", () => {
      it("parses legacy option callback as questionIndex=0", () => {
        const result = parseAuqCallbackData("auq:abc123:0");
        expect(result).toEqual({
          type: "option",
          questionId: "abc123",
          questionIndex: 0,
          optionIndex: 0,
        });
      });

      it("parses legacy option with higher index as questionIndex=0", () => {
        const result = parseAuqCallbackData("auq:xyz:42");
        expect(result).toEqual({
          type: "option",
          questionId: "xyz",
          questionIndex: 0,
          optionIndex: 42,
        });
      });

      it("returns null for negative option index (legacy)", () => {
        expect(parseAuqCallbackData("auq:abc:-1")).toBeNull();
      });

      it("returns null for NaN option index (legacy)", () => {
        expect(parseAuqCallbackData("auq:abc:xyz")).toBeNull();
      });
    });

    describe("other type (legacy)", () => {
      it("parses legacy other callback as questionIndex=0", () => {
        const result = parseAuqCallbackData("auq:abc123:other");
        expect(result).toEqual({
          type: "other",
          questionId: "abc123",
          questionIndex: 0,
        });
      });
    });
  });

  describe("invalid formats", () => {
    it("returns null for missing prefix", () => {
      expect(parseAuqCallbackData("abc123:0")).toBeNull();
    });

    it("returns null for too few parts", () => {
      expect(parseAuqCallbackData("auq:abc")).toBeNull();
      expect(parseAuqCallbackData("auq:")).toBeNull();
    });

    it("returns null for empty questionId", () => {
      expect(parseAuqCallbackData("auq::0")).toBeNull();
      expect(parseAuqCallbackData("auq::0:1")).toBeNull();
    });

    it("returns null for empty action", () => {
      expect(parseAuqCallbackData("auq:abc:")).toBeNull();
    });

    it("returns null for too many parts", () => {
      expect(parseAuqCallbackData("auq:abc:0:1:extra")).toBeNull();
    });
  });

  describe("whitespace handling", () => {
    it("trims whitespace", () => {
      const result = parseAuqCallbackData("  auq:abc:0  ");
      expect(result).toEqual({
        type: "option",
        questionId: "abc",
        questionIndex: 0,
        optionIndex: 0,
      });
    });

    it("trims whitespace for new format", () => {
      const result = parseAuqCallbackData("  auq:abc:1:2  ");
      expect(result).toEqual({
        type: "option",
        questionId: "abc",
        questionIndex: 1,
        optionIndex: 2,
      });
    });
  });
});

describe("formatAnsweredMessage", () => {
  it("formats basic answer", () => {
    const result = formatAnsweredMessage({
      question: "What is your name?",
      header: "Personal Info",
      selectedLabel: "Alice",
    });
    expect(result).toContain("✅");
    expect(result).toContain("Question answered");
    expect(result).toContain("Personal Info");
    expect(result).toContain("What is your name?");
    expect(result).toContain("Alice");
  });

  it("includes description when provided", () => {
    const result = formatAnsweredMessage({
      question: "Choose a color",
      header: "Preferences",
      selectedLabel: "Blue",
      selectedDescription: "The color of the sky",
    });
    expect(result).toContain("Blue");
    expect(result).toContain("The color of the sky");
  });
});

describe("formatWaitingForOtherMessage", () => {
  it("formats waiting message", () => {
    const result = formatWaitingForOtherMessage({
      question: "What is your favorite food?",
      header: "Food Preferences",
    });
    expect(result).toContain("✏️");
    expect(result).toContain("Waiting for your answer");
    expect(result).toContain("Food Preferences");
    expect(result).toContain("What is your favorite food?");
    expect(result).toContain("Type your custom answer below");
  });
});

describe("formatExpiredMessage", () => {
  it("formats expired message", () => {
    const result = formatExpiredMessage({
      question: "Are you available?",
      header: "Scheduling",
    });
    expect(result).toContain("⌛");
    expect(result).toContain("Question expired");
    expect(result).toContain("Scheduling");
    expect(result).toContain("Are you available?");
    expect(result).toContain("This question has expired");
  });
});

describe("formatInProgressMessage", () => {
  it("formats first question with no previous answers", () => {
    const result = formatInProgressMessage({
      question: "What is your name?",
      header: "Personal Info",
      options: [
        { label: "Alice", description: "Name Alice" },
        { label: "Bob", description: "Name Bob" },
      ],
      questionIndex: 0,
      totalQuestions: 3,
      previousAnswers: [],
    });
    expect(result).toContain("Question 1 of 3");
    expect(result).toContain("Personal Info");
    expect(result).toContain("What is your name?");
    expect(result).not.toContain("✅");
  });

  it("formats middle question with previous answers", () => {
    const result = formatInProgressMessage({
      question: "What is your email?",
      header: "Contact Info",
      options: [{ label: "work@example.com", description: "Work email" }],
      questionIndex: 1,
      totalQuestions: 3,
      previousAnswers: [
        { header: "Name", question: "What is your name?", answer: "Alice" },
      ],
    });
    expect(result).toContain("Question 2 of 3");
    expect(result).toContain("Contact Info");
    expect(result).toContain("What is your email?");
    expect(result).toContain("✅");
    expect(result).toContain("Name");
    expect(result).toContain("Alice");
  });

  it("formats last question with all previous answers", () => {
    const result = formatInProgressMessage({
      question: "Any additional comments?",
      header: "Comments",
      options: [{ label: "None", description: "No comments" }],
      questionIndex: 2,
      totalQuestions: 3,
      previousAnswers: [
        { header: "Name", question: "What is your name?", answer: "Alice" },
        { header: "Email", question: "What is your email?", answer: "alice@example.com" },
      ],
    });
    expect(result).toContain("Question 3 of 3");
    expect(result).toContain("Comments");
    expect(result).toContain("Alice");
    expect(result).toContain("alice@example\\.com"); // Escaped dot
  });

  it("escapes Markdown special characters in headers and answers", () => {
    const result = formatInProgressMessage({
      question: "What is your name?",
      header: "Info [Required]",
      options: [{ label: "Test", description: "Test" }],
      questionIndex: 1,
      totalQuestions: 2,
      previousAnswers: [
        { header: "Q1 *Important*", question: "First?", answer: "Answer_with_underscores" },
      ],
    });
    // Should escape special chars
    expect(result).toContain("\\*Important\\*");
    expect(result).toContain("Answer\\_with\\_underscores");
    expect(result).toContain("\\[Required\\]");
  });
});

describe("formatCompleteMessage", () => {
  it("formats completion with all answers", () => {
    const result = formatCompleteMessage({
      totalQuestions: 2,
      answers: [
        { header: "Name", question: "What is your name?", answer: "Alice" },
        { header: "Email", question: "What is your email?", answer: "alice@example.com" },
      ],
    });
    expect(result).toContain("✅");
    expect(result).toContain("All 2 questions answered");
    expect(result).toContain("Name");
    expect(result).toContain("Alice");
    expect(result).toContain("Email");
    expect(result).toContain("alice@example\\.com"); // Escaped dot
  });

  it("formats single question completion", () => {
    const result = formatCompleteMessage({
      totalQuestions: 1,
      answers: [{ header: "Choice", question: "Pick one?", answer: "Option A" }],
    });
    expect(result).toContain("All 1 questions answered");
    expect(result).toContain("Choice");
    expect(result).toContain("Option A");
  });

  it("formats empty answers gracefully", () => {
    const result = formatCompleteMessage({
      totalQuestions: 0,
      answers: [],
    });
    expect(result).toContain("All 0 questions answered");
  });
});

describe("resolveAuqPendingStatePath", () => {
  it("prefers the matching sessionId token from sessions.json over legacy chatId token", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "auq-agent-"));
    try {
      const sessionsDir = join(agentDir, "sessions");
      mkdirSync(join(sessionsDir, "ask-user-question"), { recursive: true });
      writeFileSync(
        join(sessionsDir, "sessions.json"),
        JSON.stringify(
          {
            "agent:main:telegram:direct:5833829839": {
              sessionId: "d5de2e8c-32d6-467a-8ff0-08d981636212",
              updatedAt: 1773504155254,
              deliveryContext: {
                channel: "telegram",
                to: "telegram:5833829839",
                accountId: "default",
              },
            },
          },
          null,
          2,
        ),
      );

      const statePath = resolveAuqPendingStatePath({
        agentDir,
        chatId: 5833829839,
        isGroup: false,
        isForum: false,
      });

      expect(statePath).toBe(
        join(
          agentDir,
          "sessions",
          "ask-user-question",
          "d5de2e8c-32d6-467a-8ff0-08d981636212.pending.json",
        ),
      );
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("falls back to the parent agent sessions.json when the session registry lives outside agentDir", () => {
    const agentRoot = mkdtempSync(join(tmpdir(), "auq-agent-root-"));
    const agentDir = join(agentRoot, "agent");
    try {
      mkdirSync(join(agentDir, "sessions", "ask-user-question"), { recursive: true });
      mkdirSync(join(agentRoot, "sessions"), { recursive: true });
      writeFileSync(
        join(agentRoot, "sessions", "sessions.json"),
        JSON.stringify(
          {
            "agent:main:telegram:direct:5833829839": {
              sessionId: "add77cdb-3bcc-436a-99a5-aa1942eb70fc",
              updatedAt: 1773504155254,
              deliveryContext: {
                channel: "telegram",
                to: "telegram:5833829839",
                accountId: "default",
              },
            },
          },
          null,
          2,
        ),
      );

      const statePath = resolveAuqPendingStatePath({
        agentDir,
        chatId: 5833829839,
        isGroup: false,
        isForum: false,
      });

      expect(statePath).toBe(
        join(
          agentDir,
          "sessions",
          "ask-user-question",
          "add77cdb-3bcc-436a-99a5-aa1942eb70fc.pending.json",
        ),
      );
    } finally {
      rmSync(agentRoot, { recursive: true, force: true });
    }
  });

  it("falls back to the legacy chatId_thread token when no matching session exists", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "auq-agent-"));
    try {
      const sessionsDir = join(agentDir, "sessions");
      mkdirSync(join(sessionsDir, "ask-user-question"), { recursive: true });
      writeFileSync(join(sessionsDir, "sessions.json"), JSON.stringify({}, null, 2));

      const statePath = resolveAuqPendingStatePath({
        agentDir,
        chatId: -100123456,
        isGroup: true,
        isForum: true,
        messageThreadId: 42,
      });

      expect(statePath).toBe(
        join(agentDir, "sessions", "ask-user-question", "-100123456_42.pending.json"),
      );
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});
