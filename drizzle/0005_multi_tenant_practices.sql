CREATE TABLE "practice_invites" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"email" varchar(255) NOT NULL,
	"role" varchar(16) DEFAULT 'clinician' NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"invited_by" varchar(36),
	"expires_at" timestamp NOT NULL,
	"accepted_at" timestamp,
	"accepted_by" varchar(36),
	"created_at" timestamp DEFAULT now(),
	CONSTRAINT "practice_invites_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "practice_members" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"user_id" varchar(36) NOT NULL,
	"role" varchar(16) DEFAULT 'clinician' NOT NULL,
	"created_at" timestamp DEFAULT now(),
	CONSTRAINT "practice_members_practice_user_unique" UNIQUE("practice_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "practices" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" varchar(48) NOT NULL,
	"name" varchar(160) NOT NULL,
	"status" varchar(16) DEFAULT 'trial' NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"config" jsonb,
	"price_per_intake_cents" integer DEFAULT 300 NOT NULL,
	"included_intakes_per_month" integer DEFAULT 0 NOT NULL,
	"billing_email" varchar(255),
	"stripe_customer_id" varchar(80),
	"stripe_subscription_id" varchar(80),
	"trial_ends_at" timestamp,
	"created_by" varchar(36),
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "practices_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "usage_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"intake_session_id" integer,
	"billable" boolean NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"period_start" date NOT NULL,
	"report_status" varchar(16) DEFAULT 'pending' NOT NULL,
	"report_attempts" integer DEFAULT 0 NOT NULL,
	"reported_at" timestamp,
	"created_at" timestamp DEFAULT now(),
	CONSTRAINT "usage_events_intake_session_id_unique" UNIQUE("intake_session_id")
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "practice_id" integer;--> statement-breakpoint
ALTER TABLE "intake_sessions" ADD COLUMN "practice_id" integer;--> statement-breakpoint
ALTER TABLE "intake_sessions" ADD COLUMN "sample" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "intake_sessions" ADD COLUMN "eligibility" jsonb;--> statement-breakpoint
ALTER TABLE "practice_invites" ADD CONSTRAINT "practice_invites_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "practice_invites" ADD CONSTRAINT "practice_invites_invited_by_user_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "practice_invites" ADD CONSTRAINT "practice_invites_accepted_by_user_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "practice_members" ADD CONSTRAINT "practice_members_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "practice_members" ADD CONSTRAINT "practice_members_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "practices" ADD CONSTRAINT "practices_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_intake_session_id_intake_sessions_id_fk" FOREIGN KEY ("intake_session_id") REFERENCES "public"."intake_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "practice_invites_practice_idx" ON "practice_invites" USING btree ("practice_id");--> statement-breakpoint
CREATE INDEX "practice_invites_invited_by_idx" ON "practice_invites" USING btree ("invited_by");--> statement-breakpoint
CREATE INDEX "practice_invites_accepted_by_idx" ON "practice_invites" USING btree ("accepted_by");--> statement-breakpoint
CREATE INDEX "practice_members_user_idx" ON "practice_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "practices_created_by_idx" ON "practices" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "practices_stripe_customer_idx" ON "practices" USING btree ("stripe_customer_id");--> statement-breakpoint
CREATE INDEX "usage_events_practice_period_idx" ON "usage_events" USING btree ("practice_id","period_start");--> statement-breakpoint
CREATE INDEX "usage_events_report_idx" ON "usage_events" USING btree ("report_status","created_at");--> statement-breakpoint
ALTER TABLE "intake_sessions" ADD CONSTRAINT "intake_sessions_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_practice_idx" ON "audit_events" USING btree ("practice_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "intake_sessions_practice_idx" ON "intake_sessions" USING btree ("practice_id","status","created_at");