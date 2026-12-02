// @ts-nocheck
import { serviceClient, audit, type AdminIdentity } from './auth.ts';
import { readConfig } from './config.ts';
import { decisionUrl, readDecision, signDecision } from './decisions.ts';
import { triggerOutbox } from './outbox.ts';

const MAX_ANSWERS = 30;
const MAX_ANSWER_LENGTH = 1500;

function clean(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, MAX_ANSWER_LENGTH);
}

function escapeHtml(value: unknown): string {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function currentContent(): Promise<Record<string, any>> {
  const { data, error } = await serviceClient.from('site_content').select('content').eq('id', 1).maybeSingle();
  if (error || !data?.content) throw new Error('CONTENT_MISSING');
  return data.content as Record<string, any>;
}

export async function submitApplication(rawAnswers: unknown[], originIp: string) {
  if (!Array.isArray(rawAnswers)) throw Object.assign(new Error('ANSWERS_REQUIRED'), { code: 'ANSWERS_REQUIRED' });
  if (rawAnswers.length > MAX_ANSWERS) throw Object.assign(new Error('TOO_MANY_ANSWERS'), { code: 'TOO_MANY_ANSWERS' });
  const content = await currentContent();
  const questions: Array<{ id: string; label: string; type: string; required: boolean; partTitle: string }> = [];
  for (const part of content.activation?.form?.parts || []) {
    for (const question of part.questions || []) questions.push({ ...question, partTitle: part.title || '' });
  }

  const byId = new Map<string, string>();
  for (const entry of rawAnswers) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== 'string') continue;
    byId.set(item.id, clean(typeof item.value === 'string' ? item.value : ''));
  }

  const answers: Array<Record<string, unknown>> = [];
  let email = '';
  const missing: string[] = [];
  for (const question of questions) {
    const value = byId.get(question.id) || '';
    if (question.required && !value) missing.push(question.label.replace(/\s*\*$/, ''));
    if (question.type === 'email' && value && !email) email = value;
    answers.push({ id: question.id, label: question.label, type: question.type, value, part: question.partTitle });
  }
  if (missing.length) throw Object.assign(new Error('MISSING_ANSWERS'), { code: 'MISSING_ANSWERS', fields: missing.slice(0, 30) });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw Object.assign(new Error('INVALID_EMAIL'), { code: 'INVALID_EMAIL', fields: ['البريد الإلكتروني'] });

  const applicationId = crypto.randomUUID();
  const cfg = await readConfig();
  const siteName = String(content.general?.siteName || 'The Realm Cfw');
  const acceptToken = await signDecision(cfg.decisionSecret, { applicationId, decision: 'accepted' });
  const rejectToken = await signDecision(cfg.decisionSecret, { applicationId, decision: 'rejected' });
  const button = (token: string, label: string) => cfg.publicUrl && token
    ? { type: 2, style: 5, url: decisionUrl(cfg.publicUrl, token), label }
    : null;
  const buttons = [button(acceptToken, 'قبول'), button(rejectToken, 'رفض')].filter(Boolean);
  const fields = answers.map((answer) => ({
    name: String(answer.label || '').replace(/\s*\*$/, '').slice(0, 256),
    value: String(answer.value || '—').slice(0, 1024),
    inline: false,
  }));
  const webhookPayload = {
    username: 'The Realm Cfw — طلبات التفعيل',
    content: 'طلب تفعيل جديد من ' + siteName + ' — ' + email,
    nonce: applicationId.slice(0, 25),
    enforce_nonce: true,
    embeds: [{ title: 'طلب تفعيل جديد', color: 0xc1121f, timestamp: new Date().toISOString(), fields: fields.slice(0, 25), footer: { text: 'رقم الطلب ' + applicationId.slice(0, 8) } }],
    ...(buttons.length ? { components: [{ type: 1, components: buttons }] } : {}),
  };

  const { error } = await serviceClient.from('applications').insert({
    id: applicationId,
    email,
    answers_json: answers,
    origin_ip: originIp,
    webhook_status: cfg.webhookUrl ? 'queued' : 'skipped',
  });
  if (error) throw error;

  if (cfg.webhookUrl) {
    const now = Date.now();
    await serviceClient.from('outbox_jobs').insert({
      application_id: applicationId,
      kind: 'discord_create',
      payload_json: { payload: webhookPayload },
      next_attempt_at: now,
      idempotency_key: 'discord_create:' + applicationId,
      created_at: now,
      updated_at: now,
    });
    triggerOutbox();
  }
  await audit('activation.created', applicationId, { email, webhook: Boolean(cfg.webhookUrl) });
  return { id: applicationId };
}

function applicationMessage(status: 'accepted' | 'rejected', siteName: string, note: string) {
  if (status === 'accepted') {
    return {
      subject: 'تم قبول طلب التفعيل — ' + siteName,
      text: 'مرحباً،\n\nيسرنا إبلاغك بأن طلب التفعيل الخاص بك في ' + siteName + ' قد تم قبوله.\n' +
        (note ? 'ملاحظة الإدارة: ' + note + '\n' : '') + '\nستجد خطوات الدخول وروابط التفعيل في الموقع.\n\nمع تحيات إدارة ' + siteName,
    };
  }
  return {
    subject: 'بخصوص طلب التفعيل — ' + siteName,
    text: 'مرحباً،\n\nشكراً لتقديمك على التفعيل في ' + siteName + '.\nلم يُقبل الطلب هذه المرة.\n' +
      (note ? 'ملاحظة الإدارة: ' + note + '\n' : '') + '\nيمكنك قراءة الشروط وتقديم طلب جديد في أي وقت.\n\nمع تحيات إدارة ' + siteName,
  };
}

export async function decideApplication(
  applicationId: string,
  decision: 'accepted' | 'rejected',
  note: string,
  actor: AdminIdentity | null,
) {
  const { data: application, error } = await serviceClient.from('applications').select('*').eq('id', applicationId).maybeSingle();
  if (error) throw error;
  if (!application) return { ok: false, code: 'NOT_FOUND' as const };
  if (application.status !== 'pending') return { ok: false, code: 'ALREADY_DECIDED' as const, status: application.status };

  const now = new Date().toISOString();
  const { data: updated, error: updateError } = await serviceClient
    .from('applications')
    .update({ status: decision, decided_at: now, decision_note: note, decided_by: actor?.userId || null, mail_status: 'queued' })
    .eq('id', applicationId)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  if (updateError) throw updateError;
  if (!updated) return { ok: false, code: 'ALREADY_DECIDED' as const };

  const content = await currentContent();
  const siteName = String(content.general?.siteName || 'The Realm Cfw');
  const message = applicationMessage(decision, siteName, note);
  const jobs: Array<Record<string, unknown>> = [
    {
      application_id: applicationId,
      kind: 'mail_decision',
      payload_json: {
        to: application.email,
        subject: message.subject,
        text: message.text,
        html: '<p>' + escapeHtml(message.text).replace(/\n/g, '<br>') + '</p>',
      },
      next_attempt_at: Date.now(),
      idempotency_key: 'mail_decision:' + applicationId + ':' + decision,
      created_at: Date.now(),
      updated_at: Date.now(),
    },
  ];

  if (updated.message_id) {
    jobs.push({
      application_id: applicationId,
      kind: 'discord_edit',
      payload_json: {
        messageId: updated.message_id,
        payload: {
          content: (decision === 'accepted' ? 'قُبل الطلب — ' : 'رُفض الطلب — ') + application.email + ' · ' + siteName,
          components: [],
          embeds: [{
            title: decision === 'accepted' ? 'تم قبول الطلب' : 'تم رفض الطلب',
            color: decision === 'accepted' ? 0x22c55e : 0xc1121f,
            timestamp: new Date().toISOString(),
            description: 'القرار: ' + (decision === 'accepted' ? 'تم قبول الطلب.' : 'تم رفض الطلب.') +
              '\n' + (note ? 'ملاحظة: ' + note + '\n' : '') + 'البريد: قيد الإرسال',
            footer: { text: 'رقم الطلب ' + applicationId.slice(0, 8) },
          }],
        },
      },
      next_attempt_at: Date.now(),
      idempotency_key: 'discord_edit:' + applicationId + ':' + decision,
      created_at: Date.now(),
      updated_at: Date.now(),
    });
  }

  const { error: jobError } = await serviceClient.from('outbox_jobs').insert(jobs);
  if (jobError) throw jobError;
  await audit('decision.finalized', applicationId, { status: decision, jobs: jobs.map((job) => job.kind) }, actor?.userId || null);
  triggerOutbox();
  return { ok: true, status: decision };
}

export async function previewDecision(token: string) {
  const cfg = await readConfig();
  const verdict = await readDecision(cfg.decisionSecret, token);
  if (!verdict.ok) return { ok: false, error: verdict.error };
  const { data: application } = await serviceClient.from('applications').select('id,email,status').eq('id', verdict.applicationId).maybeSingle();
  if (!application) return { ok: false, error: 'not_found' };
  return {
    ok: true,
    applicationId: application.id,
    email: application.email,
    applicationStatus: application.status,
    decision: verdict.decision,
    expiresAt: verdict.expiresAt,
  };
}

export async function submitDecisionToken(token: string, note = '') {
  const cfg = await readConfig();
  const verdict = await readDecision(cfg.decisionSecret, token);
  if (!verdict.ok) return { ok: false, code: verdict.error };
  return decideApplication(verdict.applicationId, verdict.decision, clean(note).slice(0, 1000), null);
}

