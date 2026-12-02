const BASE_PATH = '';
const SUPABASE_URL = (document.querySelector('meta[name="supabase-url"]')?.content || '').trim();
const SUPABASE_KEY = (document.querySelector('meta[name="supabase-publishable-key"]')?.content || '').trim();
const token = new URLSearchParams(window.location.search).get('t') || '';
const title = document.getElementById('decision-title');
const message = document.getElementById('decision-message');
const meta = document.getElementById('decision-meta');
const form = document.getElementById('decision-form');
const note = document.getElementById('decision-note');
const confirm = document.getElementById('decision-confirm');
let preview = null;

function renderError(text) {
  title.textContent = 'تعذر فتح الرابط';
  message.textContent = text;
  form.hidden = true;
}

async function request(url, options) {
  const response = await fetch(url, options);
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) throw new Error((data && data.message) || 'فشل الطلب.');
  return data || {};
}

async function loadPreview() {
  if (!token) return renderError('رابط القرار غير موجود.');
  if (!SUPABASE_URL || !SUPABASE_KEY) return renderError('إعداد Supabase غير متوفر في هذه النسخة.');
  try {
    preview = await request(SUPABASE_URL + '/functions/v1/realm-decision?t=' + encodeURIComponent(token), {
      headers: { Accept: 'application/json', apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY },
    });
    const accept = preview.decision === 'accepted';
    title.textContent = accept ? 'تأكيد قبول الطلب' : 'تأكيد رفض الطلب';
    message.textContent = preview.applicationStatus === 'pending'
      ? 'راجع بيانات الطلب ثم أكّد القرار. لن يُنفّذ القرار قبل الضغط على الزر.'
      : 'تم اتخاذ قرار لهذا الطلب بالفعل.';
    meta.hidden = false;
    meta.innerHTML = 'البريد: <strong></strong><br>رقم الطلب: <strong></strong>';
    const strongs = meta.querySelectorAll('strong');
    strongs[0].textContent = preview.email || '';
    strongs[1].textContent = String(preview.applicationId || '').slice(0, 8);
    form.hidden = preview.applicationStatus !== 'pending';
    confirm.textContent = accept ? 'تأكيد القبول' : 'تأكيد الرفض';
  } catch (error) {
    renderError(error.message || 'الرابط غير صالح أو منتهي.');
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!preview) return;
  confirm.disabled = true;
  confirm.textContent = 'جارٍ تنفيذ القرار…';
  try {
    await request(SUPABASE_URL + '/functions/v1/realm-decision', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        apikey: SUPABASE_KEY,
        Authorization: 'Bearer ' + SUPABASE_KEY,
      },
      body: JSON.stringify({ token, note: note.value.trim() }),
    });
    title.textContent = preview.decision === 'accepted' ? 'تم قبول الطلب' : 'تم رفض الطلب';
    message.textContent = 'سُجّل القرار وأُضيف إشعار البريد إلى قائمة الإرسال.';
    form.hidden = true;
  } catch (error) {
    message.textContent = error.message || 'تعذر تنفيذ القرار.';
  } finally {
    confirm.disabled = false;
  }
});

loadPreview();
