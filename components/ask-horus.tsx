"use client";

import { Loader, MessageCircle, SendHorizontal, Square, X } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { readAiStream } from "@/lib/use-ai-summary";
import { cn } from "@/lib/utils";
import type { Ticket } from "@/types/nephthys";
import { useTicketPeek } from "./ticket-peek";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader } from "./ui/card";
import { Textarea } from "./ui/textarea";

type Turn = { role: "user" | "assistant"; content: string; error?: boolean };

// Per instance, for this tab only: it can hold Slack message content, so it's
// never persisted, but switching pages shouldn't lose the conversation.
const conversations = new Map<string, Turn[]>();

const STARTERS = [
  "What should I pick up next?",
  "Which of my claims need a bump?",
  "What's been waiting the longest, and why?",
  "Who's carrying the most claims right now?",
];

/**
 * Chat about the queue on the helper's own Hack Club AI key. The server
 * rebuilds the context every turn, so answers track the live queue.
 */
export function AskHorusWidget({
  slug,
  tickets,
}: {
  slug: string;
  tickets: Ticket[];
}) {
  const [turns, setTurns] = useState<Turn[]>(
    () => conversations.get(slug) ?? [],
  );
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    conversations.set(slug, turns);
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [slug, turns]);
  useEffect(() => () => controller.current?.abort(), []);

  async function send(text: string) {
    const question = text.trim();
    if (!question || busy) return;
    const history = [
      ...turns.filter((t) => !t.error),
      { role: "user" as const, content: question },
    ];
    setTurns([...history, { role: "assistant", content: "" }]);
    setDraft("");
    setBusy(true);
    const abort = new AbortController();
    controller.current = abort;

    let answer = "";
    const show = (turn: Turn) => setTurns([...history, turn]);
    try {
      const response = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          slug,
          messages: history.map(({ role, content }) => ({ role, content })),
        }),
        signal: abort.signal,
      });
      const { truncated, finished } = await readAiStream(response, (chunk) => {
        answer += chunk;
        show({ role: "assistant", content: answer });
      });
      answer = answer.trim();
      if (!answer)
        show({
          role: "assistant",
          error: true,
          content: truncated
            ? "The model used its whole budget before answering. Try again, or pick a model that doesn't think as long in Preferences → AI."
            : "The model returned an empty answer.",
        });
      else
        show({
          role: "assistant",
          content: truncated || !finished ? `${answer} …` : answer,
        });
    } catch (error) {
      if (abort.signal.aborted) {
        // Stopped before a word came back: put the question back to edit.
        if (answer) show({ role: "assistant", content: `${answer} …` });
        else {
          setTurns(history.slice(0, -1));
          setDraft(question);
        }
      } else {
        show({
          role: "assistant",
          error: true,
          content: error instanceof Error ? error.message : "Something broke.",
        });
      }
    } finally {
      if (controller.current === abort) controller.current = null;
      setBusy(false);
    }
  }

  return (
    <Card className="ph-no-capture">
      <CardHeader className="flex flex-row items-center justify-between">
        <div>
          <h1 className="text-lg flex flex-row items-center gap-2">
            <MessageCircle size={16} className="text-primary" />
            Ask Horus
          </h1>
          <p className="text-muted-foreground font-sans">
            Chat about the live queue, claims, replies and escalations. Mention
            a ticket as #1234 and it reads the whole thing.
          </p>
        </div>
        {turns.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setTurns([])}
          >
            <X /> Clear
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {turns.length === 0 ? (
          <div className="flex flex-wrap gap-2">
            {STARTERS.map((s) => (
              <Button
                key={s}
                size="sm"
                variant="outline"
                onClick={() => send(s)}
              >
                {s}
              </Button>
            ))}
          </div>
        ) : (
          <div
            ref={log}
            className="flex max-h-[28rem] flex-col gap-3 overflow-y-auto pr-1"
            aria-live="polite"
          >
            {turns.map((turn, i) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: append-only log
                key={i}
                className={cn(
                  "max-w-[85%] whitespace-pre-wrap px-3 py-2 text-sm",
                  turn.role === "user"
                    ? "self-end bg-primary text-primary-foreground"
                    : "self-start border bg-input/30",
                  turn.error && "border-destructive text-destructive",
                )}
              >
                {turn.role === "assistant" && !turn.content && busy ? (
                  <Loader size={14} className="animate-spin" />
                ) : turn.role === "assistant" ? (
                  <WithTicketLinks text={turn.content} tickets={tickets} />
                ) : (
                  turn.content
                )}
              </div>
            ))}
          </div>
        )}
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send(draft);
          }}
        >
          <Textarea
            value={draft}
            maxLength={4000}
            rows={1}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                send(draft);
              }
            }}
            placeholder="Ask about the queue, or paste a ticket number…"
            aria-label="Message Horus"
            className="min-h-10"
          />
          {busy ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => controller.current?.abort()}
            >
              <Square /> Stop
            </Button>
          ) : (
            <Button type="submit" disabled={!draft.trim()}>
              <SendHorizontal /> Send
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

/** Plain text with every #id that's in the queue turned into a peek button. */
function WithTicketLinks({
  text,
  tickets,
}: {
  text: string;
  tickets: Ticket[];
}) {
  const peek = useTicketPeek();
  const byId = useMemo(() => new Map(tickets.map((t) => [t.id, t])), [tickets]);
  const parts = text.split(/(#\d{1,9}\b)/g);
  return parts.map((part, i) => {
    const ticket = /^#\d+$/.test(part) ? byId.get(Number(part.slice(1))) : null;
    return ticket && peek ? (
      <button
        // biome-ignore lint/suspicious/noArrayIndexKey: static split of one string
        key={i}
        type="button"
        className="font-mono text-primary underline underline-offset-2"
        onClick={() => peek.open(ticket)}
      >
        {part}
      </button>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: static split of one string
      <Fragment key={i}>{part}</Fragment>
    );
  });
}
