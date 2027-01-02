"use client";

import { useCallback, useSyncExternalStore } from "react";
import type { AiStreamLine } from "@/types/ai";

export type AiSummaryState = {
  status: "idle" | "loading" | "streaming" | "done" | "error";
  text: string;
  truncated: boolean;
  error: string | null;
};

const IDLE: AiSummaryState = {
  status: "idle",
  text: "",
  truncated: false,
  error: null,
};

// One entry per ticket, for this tab only. Requests live here rather than in a
// component, so closing the peek doesn't throw away an answer that's already
// being paid for, and reopening the ticket shows it again. Never persisted:
// it's derived from Slack message content.
type Entry = {
  state: AiSummaryState;
  controller: AbortController | null;
  listeners: Set<() => void>;
};

const entries = new Map<string, Entry>();

function entryFor(key: string): Entry {
  let entry = entries.get(key);
  if (!entry) {
    entry = { state: IDLE, controller: null, listeners: new Set() };
    entries.set(key, entry);
  }
  return entry;
}

function update(key: string, state: AiSummaryState) {
  const entry = entryFor(key);
  entry.state = state;
  for (const listener of entry.listeners) listener();
}

/**
 * Reads an NDJSON answer from the AI routes, calling `onText` per chunk.
 * Throws with the server's message on an error response or error line.
 * `finished` is false when the stream ended without its "done" line.
 */
export async function readAiStream(
  response: Response,
  onText: (text: string) => void,
): Promise<{ truncated: boolean; finished: boolean }> {
  if (!response.ok || !response.body) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message || `Request failed (${response.status})`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let truncated = false;
  let finished = false;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const raw = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!raw) continue;

      const line = JSON.parse(raw) as AiStreamLine;
      if (line.type === "text") onText(line.text);
      else if (line.type === "done") {
        truncated = line.truncated;
        finished = true;
      } else if (line.type === "error") throw new Error(line.message);
    }
  }
  return { truncated, finished };
}

async function stream(key: string, body: { slug: string; ticketId: number }) {
  const entry = entryFor(key);
  entry.controller?.abort();
  const controller = new AbortController();
  entry.controller = controller;
  update(key, { ...IDLE, status: "loading" });

  let text = "";
  let truncated = false;
  let finished = false;
  try {
    const response = await fetch("/api/ai/summary", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    ({ truncated, finished } = await readAiStream(response, (chunk) => {
      text += chunk;
      update(key, {
        status: "streaming",
        text,
        truncated: false,
        error: null,
      });
    }));

    // No "done" line: the server was cut off (e.g. a function time limit).
    if (!finished) truncated = true;
    text = text.trim();
    update(
      key,
      text
        ? { status: "done", text, truncated, error: null }
        : {
            status: "error",
            text,
            truncated,
            error: truncated
              ? "The model used its whole budget before answering. Try again, or pick a model that doesn't think as long in Preferences → AI."
              : "The model returned an empty answer.",
          },
    );
  } catch (error) {
    if (controller.signal.aborted) {
      // Stopped by the helper (or superseded by a newer run of this key).
      if (entry.controller === controller) {
        update(
          key,
          text ? { status: "done", text, truncated: true, error: null } : IDLE,
        );
      }
      return;
    }
    update(key, {
      status: "error",
      text,
      truncated,
      error: error instanceof Error ? error.message : "Something broke.",
    });
  } finally {
    if (entry.controller === controller) entry.controller = null;
  }
}

/** Streams POST /api/ai/summary for one ticket. */
export function useAiSummary(slug: string, ticketId: number) {
  const key = `${slug}:${ticketId}`;

  const subscribe = useCallback(
    (listener: () => void) => {
      const entry = entryFor(key);
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
      };
    },
    [key],
  );
  const state = useSyncExternalStore(
    subscribe,
    () => entryFor(key).state,
    () => IDLE,
  );

  const run = useCallback(
    () => stream(key, { slug, ticketId }),
    [key, slug, ticketId],
  );
  const stop = useCallback(() => entryFor(key).controller?.abort(), [key]);

  return { ...state, run, stop };
}
