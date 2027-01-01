export type InstanceApiData = {
  instanceId: string;
  organizationId: string;
  name: string;
  /** null when the stats cron has never recorded this instance. */
  stats: {
    openTickets: number;
    inProgressTickets: number;
    resolvedTickets: number;
    updatedAt: string | null;
  } | null;
  slug: string;
  imageUrl: string | null;
  slackChannel: string | null;
  nephthysHostname: string | null;
  deprecated: boolean;
};

export type RedisInstanceStats = Record<
  string, // instanceId
  {
    openTickets: number;
    resolvedTickets: number;
    inProgressTickets: number;
    /** ISO time of the last successful fetch; missing on pre-2027 entries. */
    updatedAt?: string;
  }
>;
