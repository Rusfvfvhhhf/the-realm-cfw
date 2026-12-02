// @ts-nocheck
import { serviceClient } from './auth.ts';

export type IntegrationConfig = {
  webhookUrl: string;
  publicUrl: string;
  decisionSecret: string;
  mailProvider: string;
  mailApiKey: string;
  mailFrom: string;
};

async function configValue(key: string): Promise<string> {
  const { data } = await serviceClient.from('app_config').select('value').eq('key', key).maybeSingle();
  return String(data?.value || '');
}

async function secretValue(name: string): Promise<string> {
  const { data, error } = await serviceClient.rpc('get_app_secret', { p_name: name });
  if (error) return '';
  return String(data || '');
}

export async function readConfig(): Promise<IntegrationConfig> {
  const [publicUrl, mailProvider, mailFrom, webhookUrl, decisionSecret, mailApiKey] = await Promise.all([
    configValue('activation_public_url'),
    configValue('activation_mail_provider'),
    configValue('activation_mail_from'),
    secretValue('discord_webhook_url'),
    secretValue('decision_secret'),
    secretValue('mail_api_key'),
  ]);
  return { publicUrl, mailProvider, mailApiKey, mailFrom, webhookUrl, decisionSecret };
}

export async function configView() {
  const cfg = await readConfig();
  return {
    webhookUrl: '',
    publicUrl: cfg.publicUrl,
    decisionSecretMask: '',
    hasDecisionSecret: Boolean(cfg.decisionSecret && cfg.decisionSecret.length >= 32),
    hasWebhook: Boolean(cfg.webhookUrl),
    mailProvider: cfg.mailProvider,
    mailFrom: cfg.mailFrom,
    hasMailKey: Boolean(cfg.mailApiKey),
    mailKeyMask: cfg.mailApiKey ? '••••••' : '',
    mailReady: Boolean(['resend', 'brevo'].includes(cfg.mailProvider.toLowerCase()) && cfg.mailApiKey && cfg.mailFrom),
    webhookReady: Boolean(cfg.webhookUrl),
    decisionReady: Boolean(cfg.publicUrl && cfg.decisionSecret.length >= 32),
  };
}

export async function saveConfig(body: Record<string, unknown>) {
  const writes: Promise<unknown>[] = [];
  const setConfig = (key: string, value: string) => {
    writes.push(serviceClient.from('app_config').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' }));
  };
  const setSecret = (name: string, value: string) => {
    writes.push(serviceClient.rpc('set_app_secret', { p_name: name, p_value: value }));
  };

  if (typeof body.webhookUrl === 'string' && body.webhookUrl.trim()) {
    const parsed = new URL(body.webhookUrl.trim());
    if (parsed.protocol !== 'https:') throw new Error('INVALID_WEBHOOK');
    setSecret('discord_webhook_url', parsed.toString());
  }
  const provider = String(body.mailProvider || '').toLowerCase().trim();
  if (provider && !['resend', 'brevo'].includes(provider)) throw new Error('INVALID_PROVIDER');
  const mailFrom = String(body.mailFrom || '').trim();
  if (mailFrom && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(mailFrom)) throw new Error('INVALID_FROM');
  setConfig('activation_mail_provider', provider);
  setConfig('activation_mail_from', mailFrom);

  if (typeof body.mailApiKey === 'string' && body.mailApiKey.trim()) setSecret('mail_api_key', body.mailApiKey.trim());
  if (typeof body.publicUrl === 'string' && body.publicUrl.trim()) {
    const parsed = new URL(body.publicUrl.trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('INVALID_PUBLIC_URL');
    setConfig('activation_public_url', parsed.toString().replace(/\/+$/, ''));
  }
  if (typeof body.decisionSecret === 'string' && body.decisionSecret.trim()) {
    const secret = body.decisionSecret.trim();
    if (secret.length < 32) throw new Error('WEAK_DECISION_SECRET');
    setSecret('decision_secret', secret);
  }

  await Promise.all(writes);
  const cfg = await readConfig();
  return cfg;
}

