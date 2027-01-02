import type { ErrorCode, ErrorResponse } from "@/types/error";
import { AiError, type StreamEvent } from "./hackclub-ai";

export function jsonError(
  error: ErrorCode,
  message: string,
  status: number,
): Response {
  return Response.json({ error, message } satisfies ErrorResponse, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

const STATUS_BY_CODE: Partial<Record<ErrorCode, number>> = {
  InvalidApiKey: 400,
  KeyNotSet: 400,
  InvalidInput: 400,
  Forbidden: 403,
  RateLimited: 429,
  UpstreamTimeout: 504,
};

export function aiErrorResponse(error: unknown, context: string): Response {
  if (error instanceof AiError) {
    return jsonError(
      error.code,
      error.message,
      STATUS_BY_CODE[error.code] ?? 502,
    );
  }
  console.error(`[${context}]`, error);
  return jsonError("InternalError", "Something broke on our side.", 500);
}

/**
 * Browsers always send Origin on a cross-site POST; refuse those so another
 * site can't spend a signed-in helper's AI credits. Same idea as the check
 * Next.js runs for Server Actions.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host = (
    request.headers.get("x-forwarded-host") ?? request.headers.get("host")
  )
    ?.split(",")[0]
    .trim();
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function readJsonBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  const mediaType = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (mediaType !== "application/json") {
    return null;
  }
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Streams model output as NDJSON: `{"type":"text","text":…}` chunks, then
 * `{"type":"done","truncated":bool}`, or `{"type":"error","message":…}` if
 * the stream breaks midway.
 */
export function ndjsonStream(
  events: AsyncGenerator<StreamEvent>,
  request: Request,
  context: string,
): Response {
  const encoder = new TextEncoder();
  const line = (value: object) => encoder.encode(`${JSON.stringify(value)}\n`);

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await events.next();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue(line(value));
        if (value.type === "done") {
          controller.close();
          // Release the upstream connection now rather than on timeout.
          await events.return(undefined);
        }
      } catch (error) {
        // The helper pressed Stop or closed the tab: nobody is listening.
        if (request.signal.aborted) return;
        if (!(error instanceof AiError)) console.error(`[${context}]`, error);
        controller.enqueue(
          line({
            type: "error",
            message:
              error instanceof AiError
                ? error.message
                : "The answer stream broke off.",
          }),
        );
        controller.close();
      }
    },
    async cancel() {
      await events.return(undefined);
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  });
}
