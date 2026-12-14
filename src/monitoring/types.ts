export const webhookProviders = ['cloudflare', 'pingdom', 'sentry'] as const;
export type WebhookProvider = typeof webhookProviders[number];
export const isWebhook = (provider: string): provider is WebhookProvider => webhookProviders.some(p => p === provider);
export const monitoringProviders = ['alertmanager', 'grafana', 'datadog', ...webhookProviders] as const;
export type MonitoringProvider = typeof monitoringProviders[number];
export const isMonitoring = (provider: string): provider is MonitoringProvider => monitoringProviders.some(p => p === provider);

export type MonitoringEvent = {
  eventId: string;
  key: string;
  generation: string;
  intent: 'trigger' | 'recover';
  title: string;
  severity: 'critical' | 'warning' | 'info';
  observedAt: string;
  details: Record<string, unknown>;
  links: string[];
  routingInput: Record<string, unknown>;
  truncated: boolean;
};

export type MonitoringResult = {
  events: MonitoringEvent[];
  dropped: number | null;
  truncated: boolean;
  diagnostics: string[];
};

export type MonitoringMetadata = {eventId:string;sourceGeneration:string};
export type IncompleteEvidence = {bytes:number;sha256:string;readableIds:string[];dropped:number|null;unreadBytes:number;diagnostics:string[]};
