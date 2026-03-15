/**
 * Telegram inline button utilities for ask_user_question tool.
 *
 * Callback data patterns (max 64 bytes for Telegram):
 * - auq:{questionId}:{qIdx}:{optionIndex} - user selected an option (new format)
 * - auq:{questionId}:{qIdx}:other          - user wants to provide custom input (new format)
 * - auq:{questionId}:{optionIndex}        - legacy format (treated as qIdx=0)
 * - auq:{questionId}:other                 - legacy format (treated as qIdx=0)
 *
 * The plugin (ask-user-question) saves pending state to:
 *   {agentDir}/sessions/ask-user-question/{sessionToken}.pending.json
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const CALLBACK_PREFIX = "auq:";

/**
 * Escape Markdown special characters for Telegram.
 * Telegram Markdown V1 special chars: _ * [ ] ( ) ~ ` > # + - = | { } . !
 */
function escapeMarkdown(text: string): string {
  return text.replace(/([_*[\]()~`>#+=|{}.!-])/g, "\\$1");
}

/**
 * Parsed ask_user_question callback data.
 * questionIndex is 0-based, indicating which question in the sequence.
 */
export type ParsedAuqCallback =
  | { type: "option"; questionId: string; questionIndex: number; optionIndex: number }
  | { type: "other"; questionId: string; questionIndex: number };

/**
 * Pending question state stored by the plugin.
 */
export type PendingQuestionState = {
  questionId: string;
  sessionId: string;
  sessionKey?: string;
  askedAt: string;
  expiresAt: string;
  questions: Array<{
    question: string;
    header: string;
    options: Array<{ label: string; description: string }>;
    multiSelect: boolean;
  }>;
  /** Version for optimistic locking against concurrent callback races. */
  version?: number;
  /** 0-based index of the current question being asked. */
  currentQuestionIndex?: number;
  status: "pending" | "in_progress" | "answered" | "expired" | "waiting_for_other";
  answers?: Record<string, string>;
  waitingForOther?: string;
  /** Which question index is waiting for custom input (set when "Other" is clicked). */
  waitingForQuestionIndex?: number;
  /** Chat ID where the question was asked (set when "Other" is clicked). */
  chatId?: number;
  /** Message ID of the question message (set when "Other" is clicked, used to edit on answer). */
  messageId?: number;
};

/**
 * Check if callback data is an ask_user_question callback.
 */
export function isAuqCallbackData(data: string): boolean {
  return data.startsWith(CALLBACK_PREFIX);
}

/**
 * Parse ask_user_question callback data.
 * Returns null if the data doesn't match the expected pattern.
 *
 * Supports both formats:
 * - New: auq:{questionId}:{qIdx}:{optionIndex} or auq:{questionId}:{qIdx}:other
 * - Legacy: auq:{questionId}:{optionIndex} or auq:{questionId}:other (treated as qIdx=0)
 */
export function parseAuqCallbackData(data: string): ParsedAuqCallback | null {
  const trimmed = data.trim();
  if (!trimmed.startsWith(CALLBACK_PREFIX)) {
    return null;
  }

  const payload = trimmed.slice(CALLBACK_PREFIX.length);
  const parts = payload.split(":");

  // New format: auq:{questionId}:{qIdx}:{optionIndex} or auq:{questionId}:{qIdx}:other
  if (parts.length === 3) {
    const [questionId, qIdxStr, action] = parts;
    if (!questionId || !qIdxStr || !action) {
      return null;
    }

    const questionIndex = Number.parseInt(qIdxStr, 10);
    if (Number.isNaN(questionIndex) || questionIndex < 0) {
      return null;
    }

    if (action === "other") {
      return { type: "other", questionId, questionIndex };
    }

    const optionIndex = Number.parseInt(action, 10);
    if (Number.isNaN(optionIndex) || optionIndex < 0) {
      return null;
    }

    return { type: "option", questionId, questionIndex, optionIndex };
  }

  // Legacy format: auq:{questionId}:{optionIndex} or auq:{questionId}:other
  if (parts.length === 2) {
    const [questionId, action] = parts;
    if (!questionId || !action) {
      return null;
    }

    if (action === "other") {
      return { type: "other", questionId, questionIndex: 0 };
    }

    const optionIndex = Number.parseInt(action, 10);
    if (Number.isNaN(optionIndex) || optionIndex < 0) {
      return null;
    }

    return { type: "option", questionId, questionIndex: 0, optionIndex };
  }

  return null;
}

/**
 * Resolve the pending state path for ask_user_question callbacks.
 * Matches the plugin's path resolution logic.
 */
function sanitizeAuqToken(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function resolveLegacyAuqSessionToken(params: {
  chatId: number;
  isGroup: boolean;
  isForum: boolean;
  messageThreadId?: number;
}): string {
  const { chatId, isGroup, isForum, messageThreadId } = params;
  if (isGroup && isForum && messageThreadId != null) {
    return sanitizeAuqToken(`${chatId}_${messageThreadId}`);
  }
  return sanitizeAuqToken(String(chatId));
}

function loadSessionsForAuq(agentDir: string): Array<{
  sessionKey: string;
  sessionId?: string;
  updatedAt: number;
  deliveryContext?: { channel?: string; to?: string };
}> {
  try {
    const candidatePaths = [
      join(agentDir, "sessions", "sessions.json"),
      join(dirname(agentDir), "sessions", "sessions.json"),
    ];
    const sessionsPath = candidatePaths.find((candidate) => existsSync(candidate));
    if (!sessionsPath) {
      return [];
    }
    const raw = JSON.parse(readFileSync(sessionsPath, "utf8")) as Record<string, unknown>;
    return Object.entries(raw)
      .map(([sessionKey, value]) => {
        if (!value || typeof value !== "object") {
          return null;
        }
        const entry = value as Record<string, unknown>;
        const deliveryContext =
          entry.deliveryContext && typeof entry.deliveryContext === "object"
            ? (entry.deliveryContext as { channel?: string; to?: string })
            : undefined;
        const updatedAtRaw = entry.updatedAt;
        const updatedAt =
          typeof updatedAtRaw === "number"
            ? updatedAtRaw
            : typeof updatedAtRaw === "string" && updatedAtRaw.trim()
              ? Number.parseInt(updatedAtRaw, 10) || 0
              : 0;
        return {
          sessionKey,
          sessionId: typeof entry.sessionId === "string" ? entry.sessionId : undefined,
          updatedAt,
          deliveryContext,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  } catch {
    return [];
  }
}

function resolveSessionDerivedAuqTokens(params: {
  agentDir: string;
  chatId: number;
  messageThreadId?: number;
}): string[] {
  const expectedTo = `telegram:${params.chatId}`;
  const candidates = loadSessionsForAuq(params.agentDir)
    .filter((entry) => entry.deliveryContext?.channel === "telegram")
    .filter((entry) => entry.deliveryContext?.to === expectedTo)
    .filter((entry) => {
      const key = entry.sessionKey;
      const hasThreadMarker = key.includes(":topic:") || key.includes(":thread:");
      if (params.messageThreadId == null) {
        return !hasThreadMarker;
      }
      if (!hasThreadMarker) {
        return true;
      }
      return key.endsWith(`:topic:${params.messageThreadId}`) || key.endsWith(`:thread:${params.messageThreadId}`);
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const tokens: string[] = [];
  const seen = new Set<string>();
  const pushToken = (value: string | undefined) => {
    const trimmed = (value ?? "").trim();
    if (!trimmed) {
      return;
    }
    const token = sanitizeAuqToken(trimmed);
    if (!token || seen.has(token)) {
      return;
    }
    seen.add(token);
    tokens.push(token);
  };

  for (const candidate of candidates) {
    pushToken(candidate.sessionId);
    pushToken(candidate.sessionKey);
  }

  return tokens;
}

export function resolveAuqPendingStatePath(params: {
  agentDir: string;
  chatId: number;
  isGroup: boolean;
  isForum: boolean;
  messageThreadId?: number;
}): string {
  const sessionTokens = resolveSessionDerivedAuqTokens({
    agentDir: params.agentDir,
    chatId: params.chatId,
    messageThreadId: params.messageThreadId,
  });
  const legacyToken = resolveLegacyAuqSessionToken(params);
  const sessionToken = sessionTokens[0] ?? legacyToken;
  return join(params.agentDir, "sessions", "ask-user-question", `${sessionToken}.pending.json`);
}

/**
 * Load pending question state from file.
 */
export function loadPendingQuestionState(statePath: string): PendingQuestionState | null {
  try {
    if (!existsSync(statePath)) {
      return null;
    }
    const raw = readFileSync(statePath, "utf8");
    const state = JSON.parse(raw) as PendingQuestionState;

    // Check expiration
    const expiresAt = new Date(state.expiresAt);
    if (expiresAt < new Date()) {
      return null;
    }

    return state;
  } catch {
    return null;
  }
}

/**
 * Save pending question state to file.
 */
export function savePendingQuestionState(statePath: string, state: PendingQuestionState): void {
  try {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
  } catch {
    // Ignore save failures
  }
}

/**
 * Format the answered state message (after user clicks an option).
 */
export function formatAnsweredMessage(params: {
  question: string;
  header: string;
  selectedLabel: string;
  selectedDescription?: string;
}): string {
  const lines = [
    `✅ _Question answered_`,
    "",
    `**${escapeMarkdown(params.header)}**`,
    escapeMarkdown(params.question),
    "",
    `**Answer:** ${escapeMarkdown(params.selectedLabel)}`,
  ];
  if (params.selectedDescription) {
    lines.push(`_${escapeMarkdown(params.selectedDescription)}_`);
  }
  return lines.join("\n");
}

/**
 * Format the waiting for custom input state message (after user clicks "Other").
 */
export function formatWaitingForOtherMessage(params: { question: string; header: string }): string {
  const lines = [
    `✏️ _Waiting for your answer..._`,
    "",
    `**${escapeMarkdown(params.header)}**`,
    escapeMarkdown(params.question),
    "",
    `_Type your custom answer below._`,
  ];
  return lines.join("\n");
}

/**
 * Format the expired state message.
 */
export function formatExpiredMessage(params: { question: string; header: string }): string {
  const lines = [
    `⌛ _Question expired_`,
    "",
    `**${escapeMarkdown(params.header)}**`,
    escapeMarkdown(params.question),
    "",
    `_This question has expired. Please ask again if needed._`,
  ];
  return lines.join("\n");
}

/**
 * Format the in-progress message showing the current question with previous answers.
 */
export function formatInProgressMessage(params: {
  question: string;
  header: string;
  options: Array<{ label: string; description: string }>;
  questionIndex: number;
  totalQuestions: number;
  previousAnswers: Array<{ header: string; question: string; answer: string }>;
}): string {
  const lines: string[] = [];

  // Show progress header
  lines.push(`**Question ${params.questionIndex + 1} of ${params.totalQuestions}**`);
  lines.push("");

  // Show previous answers (if any)
  for (const prev of params.previousAnswers) {
    lines.push(`✅ _${escapeMarkdown(prev.header)}_`);
    lines.push(`**Answer:** ${escapeMarkdown(prev.answer)}`);
    lines.push("");
  }

  // Show current question
  lines.push(`**${escapeMarkdown(params.header)}**`);
  lines.push(escapeMarkdown(params.question));

  return lines.join("\n");
}

/**
 * Format the complete message showing all questions and answers.
 */
export function formatCompleteMessage(params: {
  totalQuestions: number;
  answers: Array<{ header: string; question: string; answer: string }>;
}): string {
  const lines: string[] = [];

  lines.push(`✅ _All ${params.totalQuestions} questions answered_`);
  lines.push("");

  for (const ans of params.answers) {
    lines.push(`**${escapeMarkdown(ans.header)}**`);
    lines.push(escapeMarkdown(ans.question));
    lines.push(`**Answer:** ${escapeMarkdown(ans.answer)}`);
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}
