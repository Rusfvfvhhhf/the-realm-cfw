// @ts-nocheck
import { serviceClient, audit } from './auth.ts';
import { readConfig } from './config.ts';
import { sendMail, sendWebhook, editWebhookMessage } from './delivery.ts';

type OutboxJob = {
  id: number;
  application_id: string;
  kind: 'discord_create' | 'discord_edit' | 'mail_decision';
  payload_json: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  idempotency_key: string;
};

async function updateApplication(applicationId: string, kind: string, status: string, error: string, result?: { messageId?: string }) {
  if (kind === 'discord_create' || kind === 'discord_edit') {
    const patch: Record<string, unknown> = { webhook_status: status, webhook_error: error };
    if (result?.messageId) patch.message_id = result.messageId;
    await serviceClient.from('applications').update(patch).eq('id', applicationId);
    return;
  }
  if (kind === 'mail_decision') {
    const mapped = status === 'sent' ? 'sent' : status === 'skipped' ? 'not_configured' : status === 'retrying' ? 'retrying' : 'failed';
    await serviceClient.from('applications').update({ mail_status: mapped, mail_error: error }).eq('id', applicationId);
  }
}

async function executeJob(job: OutboxJob): Promise<{ ok: boolean; skipped?: boolean; error?: string; messageId?: string }> {
  const cfg = await readConfig();
  if (job.kind === 'discord_create') {
    if (!cfg.webhookUrl) return { ok: false, skipped: true, error: 'Webhook غير مُهيّأ.' };
    return sendWebhook(cfg.webhookUrl, job.payload_json.payload || {});
  }
  if (job.kind === 'discord_edit') {
    const messageId = String(job.payload_json.messageId || '');
    if (!cfg.webhookUrl || !messageId) return { ok: false, skipped: true, error: 'رسالة Discord غير متاحة.' };
    return editWebhookMessage(cfg.webhookUrl, messageId, job.payload_json.payload || {});
  }
  if (job.kind === 'mail_decision') {
    if (!cfg.mailProvider || !cfg.mailApiKey || !cfg.mailFrom) {
      return { ok: false, skipped: true, error: 'مزوّد البريد غير مُهيّأ.' };
    }
    return sendMail({
      provider: cfg.mailProvider,
      apiKey: cfg.mailApiKey,
      from: cfg.mailFrom,
      to: String(job.payload_json.to || ''),
      subject: String(job.payload_json.subject || ''),
      text: String(job.payload_json.text || ''),
      html: String(job.payload_json.html || ''),
      idempotencyKey: job.idempotency_key,
    });
  }
  return { ok: false, error: 'نوع وظيفة الإشعار غير معروف.' };
}

export async function runOutbox(maxJobs = 8): Promise<{ processed: number; sent: number; retrying: number; failed: number }> {
  const stats = { processed: 0, sent: 0, retrying: 0, failed: 0 };
  for (let index = 0; index < maxJobs; index += 1) {
    const now = Date.now();
    const { data, error } = await serviceClient.rpc('claim_outbox_job', { p_now: now });
    if (error) throw error;
    if (!data) break;
    const job = data as OutboxJob;
    stats.processed += 1;

    let result: { ok: boolean; skipped?: boolean; error?: string; messageId?: string };
    try { result = await executeJob(job); }
    catch (error) { result = { ok: false, error: error instanceof Error ? error.message : String(error) }; }
    result = result || { ok: false, error: 'Outbox handler returned no result.' };

    let status: 'sent' | 'failed' | 'skipped' | 'pending' = 'pending';
    let nextAttemptAt = now;
    let mappedStatus = 'retrying';
    if (result.skipped) { status = 'skipped'; mappedStatus = 'skipped'; stats.failed += 1; }
    else if (result.ok) { status = 'sent'; mappedStatus = 'sent'; stats.sent += 1; }
    else if (job.attempts >= job.max_attempts) { status = 'failed'; mappedStatus = 'failed'; stats.failed += 1; }
    else {
      nextAttemptAt = now + Math.min(60000, 2000 * 2 ** Math.max(0, job.attempts - 1));
      stats.retrying += 1;
    }

    await serviceClient.rpc('finish_outbox_job', {
      p_id: job.id,
      p_status: status,
      p_next_attempt_at: nextAttemptAt,
      p_last_error: String(result.error || '').slice(0, 500),
      p_now: now,
    });
    await updateApplication(job.application_id, job.kind, mappedStatus, String(result.error || ''), result);
    if (!result.ok || result.skipped) {
      await audit('outbox.' + status, String(job.id), {
        kind: job.kind,
        applicationId: job.application_id,
        error: String(result.error || '').slice(0, 300),
      });
    }
  }
  return stats;
}

export function triggerOutbox() {
  const runtime = globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil: (promise: Promise<unknown>) => void } };
  const promise = runOutbox(5).catch((error) => console.error('[realm-outbox]', error));
  if (runtime.EdgeRuntime?.waitUntil) runtime.EdgeRuntime.waitUntil(promise);
}

