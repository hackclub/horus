import "server-only";
import { db } from "@/db";
import { getTickets } from "./nephthys";
import { parseTicketRef, type TicketRef } from "./slack";
import {
  type EscalationTarget,
  getEscalationTargets,
  getInstanceBySlug,
  type InstanceRef,
} from "./viewer";

// `/horus <subcommand>` in Slack. Slack users are matched to Horus accounts
// by Slack ID (everyone signs in to Horus with Hack Club, which carries it),
// and only members of an instance can act on it, same as the dashboard.

export const ESCALATE_CALLBACK = "horus_escalate";
/** The "Escalate with Horus" message shortcut (Connect to apps menu). */
export const ESCALATE_MESSAGE_SHORTCUT = "horus_escalate_message";
const SLACK_OPTION_LIMIT = 100;

export type HorusSlackUser = { id: string; slack_id: string; name: string };

export async function horusUserBySlackId(
  slackId: string,
): Promise<HorusSlackUser | null> {
  const found = await db.query.user.findFirst({
    where: { slack_id: slackId },
    columns: { id: true, slack_id: true, name: true },
  });
  return found ?? null;
}

/** Instances (with a Nephthys host) the user is a member of. */
async function memberInstances(userId: string) {
  const rows = await db.query.member.findMany({
    where: { userId },
    with: {
      organization: {
        columns: { slug: true },
        with: {
          instance: {
            columns: { id: true },
            with: {
              nephthys_host: {
                columns: { slackChannel: true, escalationChannel: true },
              },
            },
          },
        },
      },
    },
  });
  return rows.flatMap((r) => {
    const host = r.organization?.instance?.nephthys_host;
    return host && r.organization?.slug
      ? [{ slug: r.organization.slug, ...host }]
      : [];
  });
}

/**
 * Which instance a command is about: the one named in it, else the one whose
 * help or escalation channel it was run in, else the user's only instance.
 */
export async function pickInstance(
  userId: string,
  channelId: string,
  slugArg: string | null,
): Promise<{ instance: InstanceRef } | { error: string }> {
  const mine = await memberInstances(userId);
  if (mine.length === 0)
    return { error: "You're not a member of any Horus instance." };

  let slug: string | undefined;
  if (slugArg) {
    slug = mine.find((m) => m.slug === slugArg.toLowerCase())?.slug;
    if (!slug)
      return {
        error: `You're not a member of an instance called \`${slugArg}\`. Yours: ${mine.map((m) => `\`${m.slug}\``).join(", ")}.`,
      };
  } else {
    slug =
      mine.find(
        (m) =>
          m.slackChannel === channelId || m.escalationChannel === channelId,
      )?.slug ?? (mine.length === 1 ? mine[0].slug : undefined);
    if (!slug)
      return {
        error: `You're on more than one instance, so run this in its help channel or name it: \`/horus escalate ${mine[0].slug} 1234\`. Yours: ${mine.map((m) => `\`${m.slug}\``).join(", ")}.`,
      };
  }

  const instance = await getInstanceBySlug(slug);
  return instance ? { instance } : { error: "That instance is gone." };
}

/** `escalate [instance] [ticket]`, in either order. */
export function parseEscalateArgs(args: string[]) {
  let slug: string | null = null;
  let ticket = "";
  for (const arg of args) {
    if (parseTicketRef(arg)) ticket = arg;
    else if (/^[a-z0-9-]+$/i.test(arg)) slug = arg;
  }
  return { slug, ticket };
}

/** The open ticket whose thread starts at `ts`, if any. */
export async function openTicketByTs(instance: InstanceRef, ts: string) {
  const open = await getTickets(instance.host, { status: "OPEN,IN_PROGRESS" });
  return open.find((t) => t.message_ts === ts) ?? null;
}

/** Ticket ID for a ref; thread links are matched against the open queue. */
export async function resolveTicketRef(
  instance: InstanceRef,
  ref: TicketRef,
): Promise<number | null> {
  if ("id" in ref) return ref.id;
  return (await openTicketByTs(instance, ref.ts))?.id ?? null;
}

/** Carried through the modal, so the submission knows what it's about. */
export type EscalateMetadata = { slug: string; responseUrl: string | null };

const plain = (text: string) => ({ type: "plain_text", text, emoji: true });

/**
 * The same fields as the dashboard's Escalate form, as a Slack modal.
 * `found` is a line about the ticket a shortcut was run on.
 */
export async function escalateModal(
  instance: InstanceRef,
  ticket: string,
  metadata: EscalateMetadata,
  found?: string,
) {
  const targets: EscalationTarget[] = instance.escalationChannel
    ? await getEscalationTargets(instance.organizationId)
    : [];

  return {
    type: "modal",
    callback_id: ESCALATE_CALLBACK,
    private_metadata: JSON.stringify(metadata),
    title: plain("Escalate ticket"),
    submit: plain("Escalate"),
    close: plain("Cancel"),
    blocks: [
      ...(found
        ? [{ type: "section", text: { type: "mrkdwn", text: found } }]
        : []),
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: instance.escalationChannel
              ? `*${instance.name}*: posts the thread link to <#${instance.escalationChannel}> and shows it on the Horus dashboard.`
              : `*${instance.name}*: shows it on the Horus dashboard's Escalated list.`,
          },
        ],
      },
      {
        type: "input",
        block_id: "ticket",
        label: plain("Ticket"),
        hint: plain("A ticket number like 18644, or a link to its thread."),
        element: {
          type: "plain_text_input",
          action_id: "value",
          ...(ticket ? { initial_value: ticket } : {}),
          placeholder: plain("18644"),
        },
      },
      ...(targets.length
        ? [
            {
              type: "input",
              block_id: "assignee",
              optional: true,
              label: plain("Ping"),
              hint: plain("Optional. Leave empty to just post it."),
              element: {
                type: "static_select",
                action_id: "value",
                placeholder: plain("Nobody"),
                options: targets.slice(0, SLACK_OPTION_LIMIT).map((t) => ({
                  text: plain(t.name.slice(0, 75)),
                  value: t.userId,
                })),
              },
            },
          ]
        : []),
      {
        type: "input",
        block_id: "note",
        optional: true,
        label: plain("Note"),
        element: {
          type: "plain_text_input",
          action_id: "value",
          multiline: true,
          max_length: 500,
          placeholder: plain("What does the next tier need to know?"),
        },
      },
    ],
  };
}

/** True when the Slack user is a member of the instance. */
export async function isMember(instance: InstanceRef, userId: string) {
  const member = await db.query.member.findFirst({
    where: { organizationId: instance.organizationId, userId },
    columns: { id: true },
  });
  return !!member;
}
