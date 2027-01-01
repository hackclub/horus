CREATE TABLE "ticket_escalation" (
	"id" text PRIMARY KEY,
	"instance_id" text NOT NULL,
	"ticket_id" integer NOT NULL,
	"message_ts" text NOT NULL,
	"title" text,
	"note" text,
	"escalated_by" text,
	"resolved_by" text,
	"resolved_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ticket_escalation_instance_idx" ON "ticket_escalation" ("instance_id");--> statement-breakpoint
ALTER TABLE "ticket_escalation" ADD CONSTRAINT "ticket_escalation_instance_id_instance_id_fkey" FOREIGN KEY ("instance_id") REFERENCES "instance"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ticket_escalation" ADD CONSTRAINT "ticket_escalation_escalated_by_user_id_fkey" FOREIGN KEY ("escalated_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ticket_escalation" ADD CONSTRAINT "ticket_escalation_resolved_by_user_id_fkey" FOREIGN KEY ("resolved_by") REFERENCES "user"("id") ON DELETE SET NULL;