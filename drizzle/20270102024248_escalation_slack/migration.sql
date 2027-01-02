ALTER TABLE "nephthys_host" ADD COLUMN "escalation_channel" text;--> statement-breakpoint
ALTER TABLE "ticket_escalation" ADD COLUMN "assigned_to" text;--> statement-breakpoint
ALTER TABLE "ticket_escalation" ADD COLUMN "slack_channel" text;--> statement-breakpoint
ALTER TABLE "ticket_escalation" ADD COLUMN "slack_ts" text;--> statement-breakpoint
ALTER TABLE "ticket_escalation" ADD CONSTRAINT "ticket_escalation_assigned_to_user_id_fkey" FOREIGN KEY ("assigned_to") REFERENCES "user"("id") ON DELETE SET NULL;