import type { NotificationConfig } from './notification.service.js';

export const REDACTED_SECRET_MASK = '••••••••';

const MASK_MARKER = '••••';
const SENSITIVE_QUERY_PARAM_RE = /(token|secret|key|auth|pass|pwd|sig|signature|credential|bearer|jwt|session)/i;
const SENSITIVE_VALUE_RE = /^(bearer\s+|eyJ[A-Za-z0-9_-]+\.)/i;
const DISCORD_WEBHOOK_PATH_RE = /^(\/api(?:\/v\d+)?\/webhooks\/[^/]+)\/[^/]+(\/.*)?$/i;
const SLACK_WEBHOOK_PATH_RE = /^(\/services\/[^/]+\/[^/]+)\/[^/]+(\/.*)?$/i;
const NEXTCLOUD_CHAT_PATH_RE = /^(\/ocs\/v\d+(?:\.php)?\/apps\/spreed\/api\/v\d+\/chat)\/[^/]+(\/.*)?$/i;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(value)) {
    if (!FORBIDDEN_OBJECT_KEYS.has(key) && typeof val === 'string') {
      out[key] = val;
    }
  }
  return out;
}

export function isMaskedSecret(value: unknown): boolean {
  return typeof value === 'string' && value.includes(MASK_MARKER);
}

export function maskSecretValue(value: string | undefined | null): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return '';
  }
  return REDACTED_SECRET_MASK;
}

export function redactDiscordWebhookUrl(rawUrl: string | undefined | null): string {
  if (typeof rawUrl !== 'string') {
    return '';
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return '';
  }
  if (isMaskedSecret(trimmed)) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    const discordMatch = DISCORD_WEBHOOK_PATH_RE.exec(parsed.pathname);
    if (discordMatch) {
      return `${parsed.protocol}//${parsed.host}${discordMatch[1]}/${REDACTED_SECRET_MASK}`;
    }
    return `${parsed.protocol}//${parsed.host}/${REDACTED_SECRET_MASK}`;
  } catch {
    return REDACTED_SECRET_MASK;
  }
}

export function redactNextcloudRoomTokenOrWebhook(rawValue: string | undefined | null): string {
  if (typeof rawValue !== 'string') {
    return '';
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return '';
  }
  if (isMaskedSecret(trimmed)) {
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const chatMatch = NEXTCLOUD_CHAT_PATH_RE.exec(parsed.pathname);
      if (chatMatch) {
        return `${parsed.protocol}//${parsed.host}${chatMatch[1]}/${REDACTED_SECRET_MASK}`;
      }
      const segments = parsed.pathname.split('/').filter((seg) => seg.length > 0);
      if (segments.length > 0) {
        segments[segments.length - 1] = REDACTED_SECRET_MASK;
        return `${parsed.protocol}//${parsed.host}/${segments.join('/')}`;
      }
      return `${parsed.protocol}//${parsed.host}/${REDACTED_SECRET_MASK}`;
    } catch {
      return REDACTED_SECRET_MASK;
    }
  }

  return REDACTED_SECRET_MASK;
}

export function redactGenericWebhookUrl(rawUrl: string | undefined | null): string {
  if (typeof rawUrl !== 'string') {
    return '';
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return '';
  }
  if (isMaskedSecret(trimmed)) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    const hasCredentials = Boolean(parsed.username || parsed.password);
    let pathname = parsed.pathname;
    let pathRedacted = false;

    const discordMatch = DISCORD_WEBHOOK_PATH_RE.exec(pathname);
    if (discordMatch) {
      pathname = `${discordMatch[1]}/${REDACTED_SECRET_MASK}`;
      pathRedacted = true;
    } else {
      const slackMatch = SLACK_WEBHOOK_PATH_RE.exec(pathname);
      if (slackMatch) {
        pathname = `${slackMatch[1]}/${REDACTED_SECRET_MASK}`;
        pathRedacted = true;
      }
    }

    let queryRedacted = false;
    const queryPairs: string[] = [];
    for (const [paramKey, paramVal] of parsed.searchParams.entries()) {
      if (SENSITIVE_QUERY_PARAM_RE.test(paramKey) || SENSITIVE_VALUE_RE.test(paramVal)) {
        queryPairs.push(`${encodeURIComponent(paramKey)}=${REDACTED_SECRET_MASK}`);
        queryRedacted = true;
      } else {
        queryPairs.push(`${encodeURIComponent(paramKey)}=${encodeURIComponent(paramVal)}`);
      }
    }

    if (!hasCredentials && !pathRedacted && !queryRedacted) {
      return trimmed;
    }

    const authPrefix = hasCredentials ? `${REDACTED_SECRET_MASK}@` : '';
    const querySuffix = queryPairs.length > 0 ? `?${queryPairs.join('&')}` : '';
    return `${parsed.protocol}//${authPrefix}${parsed.host}${pathname}${querySuffix}`;
  } catch {
    if (trimmed.includes('@') || SENSITIVE_QUERY_PARAM_RE.test(trimmed)) {
      return REDACTED_SECRET_MASK;
    }
    return trimmed;
  }
}

export function redactCustomHeaders(headers: Record<string, string> | undefined | null): Record<string, string> {
  if (!isPlainRecord(headers)) {
    return {};
  }

  const redacted: Record<string, string> = {};
  for (const [key, val] of Object.entries(headers)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key) || typeof val !== 'string') {
      continue;
    }
    redacted[key] = maskSecretValue(val);
  }
  return redacted;
}

/**
 * Single centralized redaction function applied to every notification settings HTTP response
 * (both GET /api/settings/notifications and PUT /api/settings/notifications).
 */
export function redactNotificationConfig(cfg: NotificationConfig): NotificationConfig {
  return {
    enabled: cfg.enabled,
    publicUrl: cfg.publicUrl || '',
    webhookSecret: maskSecretValue(cfg.webhookSecret),
    homeAssistant: {
      enabled: cfg.homeAssistant?.enabled ?? false,
      url: redactGenericWebhookUrl(cfg.homeAssistant?.url),
      token: maskSecretValue(cfg.homeAssistant?.token),
      notifyService: cfg.homeAssistant?.notifyService || 'notify.notify',
      enableActions: cfg.homeAssistant?.enableActions ?? true,
      publicUrl: redactGenericWebhookUrl(cfg.homeAssistant?.publicUrl),
      syncEntitiesEnabled: cfg.homeAssistant?.syncEntitiesEnabled ?? true,
      allowHaTrigger: cfg.homeAssistant?.allowHaTrigger ?? false,
      pollIntervalSeconds: cfg.homeAssistant?.pollIntervalSeconds ?? 10
    },
    nextcloudTalk: {
      enabled: cfg.nextcloudTalk?.enabled ?? false,
      url: redactGenericWebhookUrl(cfg.nextcloudTalk?.url),
      roomTokenOrWebhook: redactNextcloudRoomTokenOrWebhook(cfg.nextcloudTalk?.roomTokenOrWebhook),
      botSecret: maskSecretValue(cfg.nextcloudTalk?.botSecret)
    },
    discord: {
      enabled: cfg.discord?.enabled ?? false,
      webhookUrl: redactDiscordWebhookUrl(cfg.discord?.webhookUrl)
    },
    telegram: {
      enabled: cfg.telegram?.enabled ?? false,
      botToken: maskSecretValue(cfg.telegram?.botToken),
      chatId: cfg.telegram?.chatId || ''
    },
    genericWebhook: {
      enabled: cfg.genericWebhook?.enabled ?? false,
      webhookUrl: redactGenericWebhookUrl(cfg.genericWebhook?.webhookUrl),
      customHeaders: redactCustomHeaders(cfg.genericWebhook?.customHeaders)
    }
  };
}

function resolveSecretField(incoming: unknown, existing: string | undefined): string | undefined {
  if (typeof incoming !== 'string') {
    return undefined;
  }
  if (isMaskedSecret(incoming)) {
    return existing ?? '';
  }
  return incoming;
}

function findExistingHeaderValue(existing: Record<string, string>, headerKey: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(existing, headerKey)) {
    return existing[headerKey];
  }
  const lowerKey = headerKey.toLowerCase();
  for (const [k, v] of Object.entries(existing)) {
    if (k.toLowerCase() === lowerKey) {
      return v;
    }
  }
  return undefined;
}

function mergeCustomHeaders(
  incoming: unknown,
  existing: Record<string, string> | undefined
): Record<string, string> | undefined {
  const incomingHeaders = toStringRecord(incoming);
  if (!incomingHeaders) {
    return undefined;
  }

  const existingHeaders = existing || {};
  const merged: Record<string, string> = {};

  for (const [key, val] of Object.entries(incomingHeaders)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      continue;
    }
    if (isMaskedSecret(val)) {
      const preserved = findExistingHeaderValue(existingHeaders, key);
      if (typeof preserved === 'string' && preserved.length > 0) {
        merged[key] = preserved;
      }
      continue;
    }
    merged[key] = val;
  }

  return merged;
}

/**
 * Pure merge helper for PUT /api/settings/notifications.
 * Preserves persisted secrets when masked placeholders are echoed by the UI,
 * allows explicit clearing via empty string (""), and never mutates caller objects.
 */
export function mergeNotificationSettings(
  current: NotificationConfig,
  rawUpdates: unknown
): Partial<NotificationConfig> {
  if (!isPlainRecord(rawUpdates)) {
    return {};
  }

  const result: Partial<NotificationConfig> = {};

  if (typeof rawUpdates.enabled === 'boolean') {
    result.enabled = rawUpdates.enabled;
  }
  if (typeof rawUpdates.publicUrl === 'string') {
    result.publicUrl = rawUpdates.publicUrl;
  }
  if (typeof rawUpdates.webhookSecret === 'string' && !isMaskedSecret(rawUpdates.webhookSecret)) {
    result.webhookSecret = rawUpdates.webhookSecret;
  }

  if (isPlainRecord(rawUpdates.homeAssistant)) {
    const ha = rawUpdates.homeAssistant;
    const resolvedHaPublicUrl = resolveSecretField(ha.publicUrl, current.homeAssistant?.publicUrl);
    result.homeAssistant = {
      enabled: typeof ha.enabled === 'boolean' ? ha.enabled : (current.homeAssistant?.enabled ?? false),
      url: resolveSecretField(ha.url, current.homeAssistant?.url) ?? current.homeAssistant?.url ?? '',
      token: resolveSecretField(ha.token, current.homeAssistant?.token) ?? current.homeAssistant?.token ?? '',
      notifyService:
        typeof ha.notifyService === 'string' ? ha.notifyService : (current.homeAssistant?.notifyService ?? 'notify.notify'),
      enableActions:
        typeof ha.enableActions === 'boolean' ? ha.enableActions : (current.homeAssistant?.enableActions ?? true),
      ...(resolvedHaPublicUrl !== undefined ? { publicUrl: resolvedHaPublicUrl } : {}),
      syncEntitiesEnabled:
        typeof ha.syncEntitiesEnabled === 'boolean'
          ? ha.syncEntitiesEnabled
          : (current.homeAssistant?.syncEntitiesEnabled ?? true),
      allowHaTrigger:
        typeof ha.allowHaTrigger === 'boolean' ? ha.allowHaTrigger : (current.homeAssistant?.allowHaTrigger ?? false),
      pollIntervalSeconds:
        typeof ha.pollIntervalSeconds === 'number'
          ? ha.pollIntervalSeconds
          : (current.homeAssistant?.pollIntervalSeconds ?? 10)
    };
  }

  if (isPlainRecord(rawUpdates.nextcloudTalk)) {
    const nc = rawUpdates.nextcloudTalk;
    result.nextcloudTalk = {
      enabled: typeof nc.enabled === 'boolean' ? nc.enabled : (current.nextcloudTalk?.enabled ?? false),
      url: resolveSecretField(nc.url, current.nextcloudTalk?.url) ?? current.nextcloudTalk?.url ?? '',
      roomTokenOrWebhook:
        resolveSecretField(nc.roomTokenOrWebhook, current.nextcloudTalk?.roomTokenOrWebhook) ??
        current.nextcloudTalk?.roomTokenOrWebhook ??
        '',
      botSecret: resolveSecretField(nc.botSecret, current.nextcloudTalk?.botSecret) ?? current.nextcloudTalk?.botSecret ?? ''
    };
  }

  if (isPlainRecord(rawUpdates.discord)) {
    const dc = rawUpdates.discord;
    result.discord = {
      enabled: typeof dc.enabled === 'boolean' ? dc.enabled : (current.discord?.enabled ?? false),
      webhookUrl: resolveSecretField(dc.webhookUrl, current.discord?.webhookUrl) ?? current.discord?.webhookUrl ?? ''
    };
  }

  if (isPlainRecord(rawUpdates.telegram)) {
    const tg = rawUpdates.telegram;
    result.telegram = {
      enabled: typeof tg.enabled === 'boolean' ? tg.enabled : (current.telegram?.enabled ?? false),
      botToken: resolveSecretField(tg.botToken, current.telegram?.botToken) ?? current.telegram?.botToken ?? '',
      chatId: typeof tg.chatId === 'string' ? tg.chatId : (current.telegram?.chatId ?? '')
    };
  }

  if (isPlainRecord(rawUpdates.genericWebhook)) {
    const gw = rawUpdates.genericWebhook;
    const mergedHeaders = mergeCustomHeaders(gw.customHeaders, current.genericWebhook?.customHeaders);
    result.genericWebhook = {
      enabled: typeof gw.enabled === 'boolean' ? gw.enabled : (current.genericWebhook?.enabled ?? false),
      webhookUrl:
        resolveSecretField(gw.webhookUrl, current.genericWebhook?.webhookUrl) ??
        current.genericWebhook?.webhookUrl ??
        '',
      customHeaders: mergedHeaders ?? current.genericWebhook?.customHeaders ?? {}
    };
  }

  return result;
}

/**
 * Resolves masked placeholders in POST /api/settings/notifications/test payloads
 * without mutating req.body and without forwarding stored customHeaders to a different URL.
 */
export function resolveTestChannelConfig(
  channel: string,
  rawConfig: unknown,
  current: NotificationConfig
): Record<string, unknown> {
  const resolved: Record<string, unknown> = isPlainRecord(rawConfig) ? { ...rawConfig } : {};

  if (channel === 'homeAssistant') {
    if (isMaskedSecret(resolved.token)) {
      resolved.token = current.homeAssistant?.token || '';
    }
    if (isMaskedSecret(resolved.url)) {
      resolved.url = current.homeAssistant?.url || '';
    }
  } else if (channel === 'nextcloudTalk') {
    if (isMaskedSecret(resolved.botSecret)) {
      resolved.botSecret = current.nextcloudTalk?.botSecret || '';
    }
    if (isMaskedSecret(resolved.roomTokenOrWebhook)) {
      resolved.roomTokenOrWebhook = current.nextcloudTalk?.roomTokenOrWebhook || '';
    }
    if (isMaskedSecret(resolved.url)) {
      resolved.url = current.nextcloudTalk?.url || '';
    }
  } else if (channel === 'telegram') {
    if (isMaskedSecret(resolved.botToken)) {
      resolved.botToken = current.telegram?.botToken || '';
    }
  } else if (channel === 'discord') {
    if (isMaskedSecret(resolved.webhookUrl)) {
      resolved.webhookUrl = current.discord?.webhookUrl || '';
    }
  } else if (channel === 'genericWebhook') {
    if (isMaskedSecret(resolved.webhookUrl)) {
      resolved.webhookUrl = current.genericWebhook?.webhookUrl || '';
    }
    const storedUrl = (current.genericWebhook?.webhookUrl || '').trim();
    const targetUrl = typeof resolved.webhookUrl === 'string' ? resolved.webhookUrl.trim() : '';
    const canReuseStoredHeaders = storedUrl.length > 0 && targetUrl === storedUrl;

    if (isPlainRecord(resolved.customHeaders)) {
      if (canReuseStoredHeaders) {
        resolved.customHeaders = mergeCustomHeaders(resolved.customHeaders, current.genericWebhook?.customHeaders) ?? {};
      } else {
        const safeCustomHeaders: Record<string, string> = {};
        for (const [key, val] of Object.entries(resolved.customHeaders)) {
          if (!FORBIDDEN_OBJECT_KEYS.has(key) && typeof val === 'string' && !isMaskedSecret(val)) {
            safeCustomHeaders[key] = val;
          }
        }
        resolved.customHeaders = safeCustomHeaders;
      }
    }
  }

  return resolved;
}
