/* The Realm Cfw — admin dashboard controller. */

const BASE_PATH = (document.querySelector('meta[name="base-path"]')?.content || '').replace(/\/$/, '');
const withBase = (value) => (value ? BASE_PATH + value : value);
const SUPABASE_URL = (document.querySelector('meta[name="supabase-url"]')?.content || '').trim();
const SUPABASE_KEY = (document.querySelector('meta[name="supabase-publishable-key"]')?.content || '').trim();

let supabaseClient = null;

function cloudClient() {
  if (!SUPABASE_URL || !SUPABASE_KEY || !window.supabase) return null;
  if (!supabaseClient) {
    supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
  }
  return supabaseClient;
}

function cloudFunction(name) {
  return SUPABASE_URL.replace(/\/+$/, '') + '/functions/v1/' + name;
}

const DRAFT_KEY = 'realm.admin.draft.v1';

const BUILTIN_SECTION_LABELS = {
  home: 'الرئيسية',
  rules: 'القوانين',
  store: 'المتجر',
  jobs: 'تقديم وظائف',
  servers: 'السيرفرات',
  members: 'المؤسسين',
  activation: 'التفعيل',
};
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const FONT_SIZES = { small: '14px', medium: '16px', large: '18px' };
const FONT_FAMILIES = ['Cairo', 'Tajawal', 'Almarai', 'Noto Kufi Arabic', 'Readex Pro', 'Changa'];
const FONT_STACKS = {
  Cairo: "'Cairo', sans-serif",
  Tajawal: "'Tajawal', 'Cairo', sans-serif",
  Almarai: "'Almarai', 'Cairo', sans-serif",
  'Noto Kufi Arabic': "'Noto Kufi Arabic', 'Cairo', sans-serif",
  'Readex Pro': "'Readex Pro', 'Cairo', sans-serif",
  Changa: "'Changa', 'Cairo', sans-serif",
};
const TYPO_GLOBAL_LABELS = [
  ['sectionTitle', 'عناوين الأقسام'],
  ['sectionDescription', 'أوصاف الأقسام'],
  ['bannerTitle', 'عناوين البانرات'],
  ['bannerDescription', 'أوصاف البانرات'],
  ['button', 'الأزرار'],
  ['navLabel', 'شريط التنقل'],
  ['ruleGroupTitle', 'عناوين قوائم القوانين'],
  ['ruleGroupDescription', 'أوصاف قوائم القوانين'],
  ['categoryTitle', 'عناوين الفئات'],
  ['law', 'القوانين'],
  ['productName', 'أسماء المنتجات'],
  ['productDescription', 'أوصاف المنتجات'],
  ['serverName', 'أسماء السيرفرات'],
  ['serverDescription', 'أوصاف السيرفرات'],
  ['founderName', 'أسماء المؤسسين'],
  ['founderRole', 'أدوار المؤسسين'],
  ['customTitle', 'عناوين الصفحات المخصصة'],
  ['customDescription', 'أوصاف الصفحات المخصصة'],
  ['customText', 'نصوص الصفحات'],
  ['customList', 'قوائم الصفحات'],
  ['customCardTitle', 'عناوين بطاقات الصفحات'],
  ['customCardText', 'نصوص بطاقات الصفحات'],
  ['activationButton', 'أزرار التفعيل'],
];
const BANNER_HEIGHTS = { short: 'قصير', medium: 'متوسط', tall: 'طويل' };
const BANNER_POSITIONS = { center: 'وسط', top: 'أعلى', bottom: 'أسفل' };

const state = {
  saved: null,
  draft: null,
  revision: 0,
  defaultPassword: false,
  dirty: false,
  saving: false,
  uploading: 0,
  activeTab: 'general',
  pendingDraft: null,
  toastTimer: null,
  draftTimer: null,
  activeGroup: null,
  expandedSection: null,
  typing: null,
  bannerUpload: null,
  integration: null,
  applications: [],
  applicationCounts: { total: 0, pending: 0 },
  openApplication: null,
  permissions: [],
  userEmail: '',
  adminUsers: [],
  recoveryMode: false,
};

let confirmResolver = null;

/* ---------- helpers ---------- */

function $(id) {
  return document.getElementById(id);
}

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clone(value) {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function newId() {
  try {
    return crypto.randomUUID();
  } catch {
    return 'id' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
}

function getPath(object, path) {
  return String(path).split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), object);
}

function setPath(object, path, value) {
  const keys = String(path).split('.');
  const last = keys.pop();
  const target = keys.reduce((acc, key) => {
    if (acc[key] == null || typeof acc[key] !== 'object') acc[key] = {};
    return acc[key];
  }, object);
  target[last] = value;
}

function assetUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) return withBase(trimmed);
  return withBase('/' + trimmed.replace(/^\.?\//, ''));
}

function isValidHex(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function toast(message, kind) {
  const box = $('admin-toast');
  if (!box) return;
  box.textContent = message;
  box.className = 'admin-toast visible' + (kind ? ' ' + kind : '');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    box.className = 'admin-toast' + (kind ? ' ' + kind : '');
  }, 3400);
}

async function api(path, options) {
  const opts = options || {};
  const method = opts.method || (opts.body === undefined ? 'GET' : 'POST');
  const client = cloudClient();
  if (!client) throw new Error('إعداد Supabase غير متوفر في هذه النسخة.');
  const sessionResult = await client.auth.getSession();
  const token = sessionResult.data.session?.access_token;
  if (!token) throw Object.assign(new Error('انتهت الجلسة. سجّل الدخول مجددًا.'), { status: 401 });

  let resource = '';
  const params = new URLSearchParams();
  if (path === '/api/admin/me' || path === '/api/admin/session') resource = 'me';
  else if (path === '/api/admin/content') resource = 'content';
  else if (path === '/api/admin/config') resource = 'config';
  else if (path === '/api/admin/applications') resource = 'applications';
  else if (path.startsWith('/api/admin/applications/')) {
    resource = 'applications';
    params.set('id', decodeURIComponent(path.slice('/api/admin/applications/'.length)));
  } else if (path === '/api/admin/decision') resource = 'decision';
  else if (path === '/api/admin/users') resource = 'users';
  else throw new Error('مسار الإدارة غير معروف.');

  params.set('resource', resource);
  const init = {
    method,
    headers: {
      Accept: 'application/json',
      apikey: SUPABASE_KEY,
      Authorization: 'Bearer ' + token,
    },
  };
  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }

  const response = await fetch(cloudFunction('realm-admin') + '?' + params.toString(), init);
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) {
    const error = new Error((data && data.message) || 'فشل الطلب.');
    error.status = response.status;
    error.code = data && data.error;
    error.data = data;
    throw error;
  }
  return data || {};
}

function confirmDialog(message, okLabel) {
  return new Promise((resolve) => {
    confirmResolver = resolve;
    $('confirm-message').textContent = message;
    $('confirm-ok').textContent = okLabel || 'تأكيد الحذف';
    $('confirm-modal').hidden = false;
    const ok = $('confirm-ok');
    if (ok) ok.focus();
  });
}

function resolveConfirm(value) {
  $('confirm-modal').hidden = true;
  const resolver = confirmResolver;
  confirmResolver = null;
  if (resolver) resolver(value);
}

function setPreviewImage(img, url) {
  if (!img) return;
  const wrap = img.parentElement;
  const safe = assetUrl(url);
  if (safe) {
    img.src = safe;
    img.alt = '';
    if (wrap) wrap.classList.remove('is-empty');
  } else {
    img.removeAttribute('src');
    img.alt = '';
    if (wrap) wrap.classList.add('is-empty');
  }
}

function hydratePreviews(root) {
  if (!root) return;
  root.querySelectorAll('[data-preview-field]').forEach((img) => {
    const card = img.closest('[data-item]');
    const item = card ? findItemByCard(card) : null;
    setPreviewImage(img, item ? item[img.dataset.previewField] : '');
  });
}

function findItemByCard(card) {
  if (!card) return null;
  const key = card.dataset.kind;
  const id = card.dataset.item;
  const list = key ? state.draft[key] : null;
  if (!Array.isArray(list)) return null;
  return list.find((entry) => entry.id === id) || null;
}

function ruleGroups() {
  return state.draft && Array.isArray(state.draft.rulesGroups) ? state.draft.rulesGroups : [];
}

function activeRuleGroup() {
  const list = ruleGroups();
  return list.find((group) => group.id === state.activeGroup) || list[0] || null;
}

function findRuleCategory(id) {
  const group = activeRuleGroup();
  if (!group) return null;
  return group.categories.find((category) => category.id === id) || null;
}

/* ---------- data normalization ---------- */

function normalizeTypography(target, key) {
  if (!target || typeof target !== 'object') return null;
  const field = key || 'typography';
  const current = target[field];
  if (!current || typeof current !== 'object' || Array.isArray(current)) {
    delete target[field];
    return null;
  }
  if (!FONT_FAMILIES.includes(current.family)) delete current.family;
  if (!Number.isFinite(Number(current.size))) delete current.size;
  if (!Number.isFinite(Number(current.weight))) delete current.weight;
  if (current.size != null) current.size = Math.max(10, Math.min(96, Math.round(Number(current.size))));
  if (current.weight != null) {
    const weight = Math.max(300, Math.min(900, Math.round(Number(current.weight) / 100) * 100));
    current.weight = weight;
  }
  const cleaned = {};
  if (current.family) cleaned.family = current.family;
  if (current.size != null) cleaned.size = current.size;
  if (current.weight != null) cleaned.weight = current.weight;
  if (Object.keys(cleaned).length) target[field] = cleaned;
  else delete target[field];
  return target[field] || null;
}

function normalizeTypographyParts(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const parts = ['title', 'description', 'bannerTitle', 'bannerDescription', 'nav', 'button'];
  const out = {};
  parts.forEach((part) => {
    const value = normalizeTypography({ typography: input[part] });
    if (value) out[part] = value;
  });
  return Object.keys(out).length ? out : undefined;
}

function normalizeBanner(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const height = Object.prototype.hasOwnProperty.call(BANNER_HEIGHTS, source.height) ? source.height : 'medium';
  const position = Object.prototype.hasOwnProperty.call(BANNER_POSITIONS, source.position) ? source.position : 'center';
  const overlay = Number.isFinite(Number(source.overlay)) ? Math.max(0, Math.min(90, Math.round(Number(source.overlay)))) : 45;
  return {
    imageUrl: typeof source.imageUrl === 'string' ? source.imageUrl : '',
    height,
    overlay,
    position,
    showTitle: source.showTitle !== false,
  };
}

function normalizeDraft() {
  const d = state.draft;
  d.general = d.general || {};
  d.store = Array.isArray(d.store) ? d.store : [];
  d.servers = Array.isArray(d.servers) ? d.servers : [];
  d.founders = Array.isArray(d.founders) ? d.founders : [];
  d.activation = d.activation || {};
  d.activation.buttons = Array.isArray(d.activation.buttons) ? d.activation.buttons : [];
  d.activation.defaultUrl = typeof d.activation.defaultUrl === 'string' ? d.activation.defaultUrl : '';
  if (!d.activation.form || typeof d.activation.form !== 'object') {
    d.activation.form = { title: 'طلب التفعيل', note: '', parts: [] };
  }
  if (!Array.isArray(d.activation.form.parts)) d.activation.form.parts = [];
  d.activation.form.parts = d.activation.form.parts.filter((part) => part && typeof part === 'object');
  d.activation.form.parts.forEach((part) => {
    if (!Array.isArray(part.questions)) part.questions = [];
    part.questions = part.questions.filter((question) => question && typeof question === 'object');
    part.questions.forEach((question) => {
      if (!['text', 'textarea', 'email'].includes(question.type)) question.type = 'text';
      question.required = question.required !== false;
      /* Older content carried the asterisk inside the label text. */
      question.label = String(question.label || '').replace(/\s*\*\s*$/, '').trim();
    });
  });
  d.customization = d.customization || {};
  d.customization.colors = d.customization.colors || {};
  d.customization.texts = d.customization.texts || {};
  d.customization.typography = d.customization.typography || {};
  d.customization.typography.globals = d.customization.typography.globals || {};
  if (!FONT_SIZES[d.customization.fontSize]) d.customization.fontSize = 'medium';

  d.store.forEach((item) => normalizeTypography(item));
  d.servers.forEach((item) => normalizeTypography(item));
  d.founders.forEach((item) => normalizeTypography(item));
  d.activation.buttons.forEach((item) => normalizeTypography(item));

  if (!Array.isArray(d.rulesGroups) || !d.rulesGroups.length) {
    const legacy = Array.isArray(d.rules) ? d.rules : [];
    d.rulesGroups = [
      {
        id: 'group-main',
        title: d.customization.texts.rulesTitle || 'قوانين السيرفر',
        description: '',
        categories: legacy,
      },
    ];
  }
  delete d.rules;
  d.rulesGroups = d.rulesGroups.filter((group) => group && typeof group === 'object');
  d.rulesGroups.forEach((group) => {
    group.id = group.id || newId();
    group.title = typeof group.title === 'string' ? group.title : '';
    group.description = typeof group.description === 'string' ? group.description : '';
    normalizeTypography(group);
    if (group.descriptionTypography) normalizeTypography(group, 'descriptionTypography');
    group.categories = Array.isArray(group.categories) ? group.categories : [];
    group.categories.forEach((category) => {
      category.laws = Array.isArray(category.laws) ? category.laws : [];
      normalizeTypography(category);
      category.laws.forEach((law) => normalizeTypography(law));
    });
  });

  if (!d.sections || !Array.isArray(d.sections.items)) {
    d.sections = { items: [] };
  }
  const seen = new Set();
  d.sections.items = d.sections.items
    .filter((item) => {
      if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    })
    .map((item) => {
      const builtin = Object.prototype.hasOwnProperty.call(BUILTIN_SECTION_LABELS, item.id);
      if (builtin) {
        const banner = normalizeBanner(item.banner);
        if (item.id === 'home') banner.imageUrl = d.general.bannerUrl || banner.imageUrl || '';
        return {
          id: item.id,
          kind: 'builtin',
          label: item.label || BUILTIN_SECTION_LABELS[item.id],
          visible: item.id === 'home' ? true : item.visible !== false,
          banner,
          typography: normalizeTypographyParts(item.typography),
        };
      }
      return {
        id: item.id,
        kind: 'custom',
        label: item.label || item.title || 'قسم جديد',
        visible: item.visible !== false,
        title: item.title || item.label || '',
        description: item.description || '',
        banner: normalizeBanner(item.banner),
        typography: normalizeTypographyParts(item.typography),
        blocks: (Array.isArray(item.blocks) ? item.blocks : []).map((block) => {
          normalizeTypography(block);
          if (block.type === 'cards' && Array.isArray(block.cards)) {
            block.cards.forEach((card) => normalizeTypography(card));
          }
          return block;
        }),
      };
    });
  Object.keys(BUILTIN_SECTION_LABELS).forEach((id) => {
    if (!d.sections.items.some((item) => item.id === id)) {
      d.sections.items.push({
        id,
        kind: 'builtin',
        label: BUILTIN_SECTION_LABELS[id],
        visible: true,
        banner: normalizeBanner({ height: id === 'home' ? 'tall' : 'medium' }),
      });
    }
  });

  if (!ruleGroups().some((group) => group.id === state.activeGroup)) {
    state.activeGroup = ruleGroups()[0] ? ruleGroups()[0].id : null;
  }
}

/* ---------- rendering: general ---------- */

function syncHomeBannerInDraft() {
  if (!state.draft || !state.draft.sections || !Array.isArray(state.draft.sections.items)) return;
  const home = state.draft.sections.items.find((item) => item.id === 'home');
  if (!home) return;
  home.banner = normalizeBanner(home.banner);
  home.banner.imageUrl = state.draft.general.bannerUrl || '';
}

function renderGeneral() {
  syncHomeBannerInDraft();
  document.querySelectorAll('[data-field]').forEach((input) => {
    const value = getPath(state.draft, input.dataset.field);
    input.value = value == null ? '' : String(value);
  });

  const general = state.draft.general || {};
  setPreviewImage($('general-logo-preview'), general.logoUrl);
  setPreviewImage($('general-banner-preview'), general.bannerUrl);

  const name = general.siteName || 'The Realm Cfw';
  const brand = $('admin-site-name');
  if (brand) brand.textContent = name;
  const adminLogo = $('admin-logo');
  if (adminLogo) adminLogo.src = assetUrl(general.logoUrl) || withBase('/logo.svg');
}

/* ---------- rendering: rules ---------- */

function lawRowHtml(category, law, index) {
  return '' +
    '<div class="law-row" data-law="' + esc(law.id) + '">' +
      '<span class="law-index">' + (index + 1) + '</span>' +
      '<textarea data-law-text rows="2" maxlength="5000" aria-label="نص القانون">' + esc(law.text) + '</textarea>' +
      '<div class="row-actions">' +
        typoButtonHtml('law', law.id, 'خط القانون') +
        '<button type="button" class="icon-btn" data-action="law-up" title="تحريك لأعلى"' + (index === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button type="button" class="icon-btn" data-action="law-down" title="تحريك لأسفل"' + (index === category.laws.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button type="button" class="icon-btn danger" data-action="law-delete" title="حذف القانون">✕</button>' +
      '</div>' +
    '</div>';
}

function groupEditorHtml(group, index, total) {
  return '' +
    '<div class="group-editor-card">' +
      '<div class="group-editor-head">' +
        '<strong>تعديل القائمة الحالية</strong>' +
        '<div class="row-actions">' +
          typoButtonHtml('ruleGroup', group.id, 'خط عنوان القائمة', { part: 'typography' }) +
          typoButtonHtml('ruleGroup', group.id, 'خط وصف القائمة', { part: 'descriptionTypography' }) +
          '<button type="button" class="icon-btn" data-action="group-up" title="تحريك لأعلى"' + (index === 0 ? ' disabled' : '') + '>↑</button>' +
          '<button type="button" class="icon-btn" data-action="group-down" title="تحريك لأسفل"' + (index === total - 1 ? ' disabled' : '') + '>↓</button>' +
          '<button type="button" class="icon-btn danger" data-action="group-delete" title="حذف القائمة">✕</button>' +
        '</div>' +
      '</div>' +
      '<div class="item-grid">' +
        '<div class="admin-field"><label>عنوان القائمة</label><input type="text" data-group-title value="' + esc(group.title) + '" maxlength="200" placeholder="مثال: قوانين الرول بلي"></div>' +
        '<div class="admin-field span-2"><label>وصف القائمة (اختياري)</label><textarea data-group-desc rows="2" maxlength="2000">' + esc(group.description) + '</textarea></div>' +
      '</div>' +
    '</div>';
}

function renderRuleGroups() {
  const host = $('rules-groups');
  if (!host) return;
  const list = ruleGroups();
  if (!list.length) {
    host.innerHTML = '';
    return;
  }
  const active = activeRuleGroup();
  host.innerHTML = list.map((group, index) => (
    '<button type="button" class="group-chip' + (active && group.id === active.id ? ' active' : '') + '" data-group-tab="' + esc(group.id) + '">' +
      '<span class="group-chip-index">' + (index + 1) + '</span>' +
      esc(group.title || 'قائمة بدون عنوان') +
    '</button>'
  )).join('');
}

function renderRules() {
  renderRuleGroups();

  const host = $('rules-editor');
  const groupEditor = $('rules-group-editor');
  if (!host) return;

  const group = activeRuleGroup();
  if (!group) {
    if (groupEditor) groupEditor.innerHTML = '';
    host.innerHTML = emptyHtml('لا توجد قائمة قوانين', 'أضف قائمة قوانين لتبدأ بإضافة الفئات والقوانين.');
    return;
  }

  const index = ruleGroups().indexOf(group);
  if (groupEditor) groupEditor.innerHTML = groupEditorHtml(group, index, ruleGroups().length);

  const categories = group.categories;
  if (!categories.length) {
    host.innerHTML = emptyHtml('لا توجد فئات في هذه القائمة', 'أضف فئة أولاً ثم أضف القوانين داخلها.');
    return;
  }

  host.innerHTML = categories.map((category, categoryIndex) => {
    const laws = category.laws || [];
    const lawsHtml = laws.length
      ? laws.map((law, lawIndex) => lawRowHtml(category, law, lawIndex)).join('')
      : '<div class="editor-empty"><strong>لا توجد قوانين</strong>أضف أول قانون في هذه الفئة.</div>';

    return '' +
      '<article class="editor-card" data-cat="' + esc(category.id) + '">' +
        '<div class="editor-card-head">' +
          '<span class="editor-index">' + (categoryIndex + 1) + '</span>' +
          '<input class="editor-title" data-cat-title value="' + esc(category.title) + '" maxlength="200" aria-label="عنوان فئة القوانين" placeholder="عنوان الفئة">' +
          '<div class="editor-card-actions">' +
            typoButtonHtml('category', category.id, 'خط عنوان الفئة') +
            '<button type="button" class="icon-btn" data-action="cat-up" title="تحريك لأعلى"' + (categoryIndex === 0 ? ' disabled' : '') + '>↑</button>' +
            '<button type="button" class="icon-btn" data-action="cat-down" title="تحريك لأسفل"' + (categoryIndex === categories.length - 1 ? ' disabled' : '') + '>↓</button>' +
            '<button type="button" class="icon-btn danger" data-action="cat-delete" title="حذف الفئة">✕</button>' +
          '</div>' +
        '</div>' +
        '<div class="law-list">' + lawsHtml + '</div>' +
        '<button type="button" class="add-inline" data-action="law-add">+ إضافة قانون</button>' +
      '</article>';
  }).join('');
}

/* ---------- rendering: items ---------- */

function emptyHtml(title, description) {
  return '<div class="editor-empty"><strong>' + esc(title) + '</strong>' + esc(description) + '</div>';
}

function textFieldHtml(label, field, value, options) {
  const o = options || {};
  const span = o.half ? '' : ' span-2';
  const dir = o.dir ? ' dir="' + o.dir + '"' : '';
  const max = o.max ? ' maxlength="' + o.max + '"' : '';
  const ph = o.placeholder ? ' placeholder="' + esc(o.placeholder) + '"' : '';
  return '' +
    '<div class="admin-field' + span + '">' +
      '<label>' + esc(label) + '</label>' +
      '<input type="text" data-item-field="' + field + '" value="' + esc(value) + '"' + dir + max + ph + '>' +
    '</div>';
}

function areaFieldHtml(label, field, value, rows) {
  return '' +
    '<div class="admin-field span-2">' +
      '<label>' + esc(label) + '</label>' +
      '<textarea data-item-field="' + field + '" rows="' + (rows || 3) + '" maxlength="4000">' + esc(value) + '</textarea>' +
    '</div>';
}

function imageFieldHtml(label, field, hint) {
  return '' +
    '<div class="admin-field span-2">' +
      '<label>' + esc(label) + '</label>' +
      '<div class="image-field">' +
        '<div class="image-preview"><img data-preview-field="' + field + '" alt=""></div>' +
        '<div class="image-controls">' +
          '<small>' + esc(hint || 'PNG أو JPEG أو WebP أو GIF بحجم أقصى 5MB.') + '</small>' +
          '<div class="image-actions">' +
            '<label class="admin-btn ghost file-btn">اختيار صورة<input type="file" data-upload accept="image/png,image/jpeg,image/webp,image/gif"></label>' +
            '<button type="button" class="admin-btn danger-ghost" data-action="image-remove" data-image-field="' + field + '">إزالة</button>' +
          '</div>' +
          '<span class="upload-status" data-upload-status hidden>جارٍ الرفع…</span>' +
        '</div>' +
      '</div>' +
    '</div>';
}

function itemCardHtml(options) {
  const o = options;
  return '' +
    '<article class="editor-card" data-item="' + esc(o.id) + '" data-kind="' + o.kind + '">' +
      '<div class="item-head">' +
        '<strong data-item-title>' + esc(o.title) + '</strong>' +
        '<div class="row-actions">' +
          (o.typo || '') +
          '<button type="button" class="icon-btn" data-action="item-up" title="تحريك لأعلى"' + (o.index === 0 ? ' disabled' : '') + '>↑</button>' +
          '<button type="button" class="icon-btn" data-action="item-down" title="تحريك لأسفل"' + (o.index === o.total - 1 ? ' disabled' : '') + '>↓</button>' +
          '<button type="button" class="icon-btn danger" data-action="item-delete" title="حذف">✕</button>' +
        '</div>' +
      '</div>' +
      '<div class="item-grid">' + o.fields + '</div>' +
    '</article>';
}

function renderStore() {
  const host = $('store-editor');
  if (!host) return;
  const items = state.draft.store;
  if (!items.length) {
    host.innerHTML = emptyHtml('لا توجد منتجات', 'أضف منتجاً ليظهر في قسم المتجر.');
    return;
  }

  host.innerHTML = items.map((item, index) => {
    const fields = [
      textFieldHtml('اسم المنتج', 'name', item.name, { half: true, max: 160 }),
      textFieldHtml('السعر', 'price', item.price, { half: true, max: 80, placeholder: 'مثال: 25 ريال' }),
      areaFieldHtml('الوصف', 'description', item.description, 3),
      textFieldHtml('رابط الشراء', 'purchaseUrl', item.purchaseUrl, { dir: 'ltr', placeholder: 'https://...' }),
      imageFieldHtml('صورة المنتج', 'imageUrl'),
    ].join('');
    return itemCardHtml({
      kind: 'store',
      id: item.id,
      index,
      total: items.length,
      title: item.name || 'منتج جديد',
      fields,
      typo: typoButtonHtml('store', item.id, 'خط اسم المنتج') + typoButtonHtml('store', item.id, 'خط وصف المنتج', { part: 'descriptionTypography' }),
    });
  }).join('');

  hydratePreviews(host);
}

function renderServers() {
  const host = $('servers-editor');
  if (!host) return;
  const items = state.draft.servers;
  if (!items.length) {
    host.innerHTML = emptyHtml('لا توجد سيرفرات', 'أضف سيرفراً ليظهر في قسم السيرفرات والقائمة المنسدلة.');
    return;
  }

  host.innerHTML = items.map((item, index) => {
    const fields = [
      textFieldHtml('اسم السيرفر', 'name', item.name, { half: true, max: 160 }),
      textFieldHtml('عنوان السيرفر (IP)', 'ip', item.ip, { half: true, dir: 'ltr', max: 120 }),
      areaFieldHtml('الوصف', 'description', item.description, 3),
      textFieldHtml('رابط الاتصال', 'connectUrl', item.connectUrl, { dir: 'ltr', placeholder: 'https://...' }),
      imageFieldHtml('صورة السيرفر', 'imageUrl'),
    ].join('');
    return itemCardHtml({
      kind: 'servers',
      id: item.id,
      index,
      total: items.length,
      title: item.name || 'سيرفر جديد',
      fields,
      typo: typoButtonHtml('servers', item.id, 'خط اسم السيرفر') + typoButtonHtml('servers', item.id, 'خط وصف السيرفر', { part: 'descriptionTypography' }),
    });
  }).join('');

  hydratePreviews(host);
}

function renderFounders() {
  const host = $('founders-editor');
  if (!host) return;
  const items = state.draft.founders;
  if (!items.length) {
    host.innerHTML = emptyHtml('لا يوجد مؤسسون', 'أضف المؤسسين لعرضهم في قسم المؤسسين.');
    return;
  }

  host.innerHTML = items.map((item, index) => {
    const fields = [
      textFieldHtml('الاسم', 'name', item.name, { half: true, max: 120 }),
      textFieldHtml('اسم مستخدم Discord', 'discordUsername', item.discordUsername, { half: true, dir: 'ltr', max: 120, placeholder: 'username' }),
      textFieldHtml('المنصب / الدور', 'role', item.role, { max: 240 }),
      imageFieldHtml('الصورة الرمزية', 'avatarUrl', 'PNG أو JPEG أو WebP أو GIF بحجم أقصى 5MB. تُعرض دائرية.'),
    ].join('');
    return itemCardHtml({
      kind: 'founders',
      id: item.id,
      index,
      total: items.length,
      title: item.name || 'مؤسس جديد',
      fields,
      typo: typoButtonHtml('founders', item.id, 'خط اسم المؤسس') + typoButtonHtml('founders', item.id, 'خط دور المؤسس', { part: 'roleTypography' }),
    });
  }).join('');

  hydratePreviews(host);
}

/* ---------- rendering: sections ---------- */

const NEWLINE = String.fromCharCode(10);
const MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const BLOCK_LABELS = { text: 'نص', list: 'قائمة نقاط', cards: 'بطاقات' };

function cardEditorHtml(card, index, total, blockId, sectionId) {
  return '' +
    '<div class="block-card" data-card="' + esc(card.id) + '">' +
      '<div class="image-preview block-card-preview"><img data-card-preview alt=""></div>' +
      '<div class="block-card-fields">' +
        '<input type="text" data-card-field="title" value="' + esc(card.title) + '" maxlength="120" placeholder="عنوان البطاقة">' +
        '<textarea data-card-field="text" rows="2" maxlength="1000" placeholder="نص مختصر (اختياري)">' + esc(card.text) + '</textarea>' +
        '<div class="image-actions">' +
          '<label class="admin-btn ghost file-btn">صورة البطاقة<input type="file" data-card-upload accept="image/png,image/jpeg,image/webp,image/gif"></label>' +
          typoButtonHtml('card', card.id, 'خط عنوان البطاقة', { section: sectionId, block: blockId }) +
          typoButtonHtml('card', card.id, 'خط نص البطاقة', { section: sectionId, block: blockId, part: 'textTypography' }) +
          '<button type="button" class="admin-btn danger-ghost" data-action="card-delete">حذف</button>' +
          '<div class="row-actions">' +
            '<button type="button" class="icon-btn" data-action="card-up" title="تحريك لأعلى"' + (index === 0 ? ' disabled' : '') + '>↑</button>' +
            '<button type="button" class="icon-btn" data-action="card-down" title="تحريك لأسفل"' + (index === total - 1 ? ' disabled' : '') + '>↓</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
}

function blockEditorHtml(block, index, total, sectionId) {
  const type = block.type;
  let body = '';

  if (type === 'text') {
    body = '<div class="admin-field span-2"><label>النص</label>' +
      '<textarea data-block-text rows="4" maxlength="5000">' + esc(block.text) + '</textarea></div>';
  } else if (type === 'list') {
    body = '<div class="admin-field span-2"><label>عناصر القائمة (كل سطر عنصر مستقل)</label>' +
      '<textarea data-block-list rows="5" maxlength="20000">' + esc((block.items || []).join(NEWLINE)) + '</textarea></div>';
  } else {
    const cards = Array.isArray(block.cards) ? block.cards : [];
    body = '<div class="block-cards">' +
      (cards.length
        ? cards.map((card, cardIndex) => cardEditorHtml(card, cardIndex, cards.length, block.id, sectionId)).join('')
        : '<div class="editor-empty"><strong>لا توجد بطاقات</strong>أضف بطاقة واحدة على الأقل.</div>') +
      '<button type="button" class="add-inline" data-action="card-add">+ إضافة بطاقة</button>' +
      '</div>';
  }

  return '' +
    '<div class="block-editor" data-block="' + esc(block.id) + '" data-block-type="' + esc(type) + '">' +
      '<div class="block-head">' +
        '<span class="block-type">' + esc(BLOCK_LABELS[type] || type) + '</span>' +
        '<div class="row-actions">' +
          (type === 'text'
            ? typoButtonHtml('block', block.id, 'خط النص', { section: sectionId, block: block.id })
            : type === 'list'
              ? typoButtonHtml('block', block.id, 'خط القائمة', { section: sectionId, block: block.id })
              : '') +
          '<button type="button" class="icon-btn" data-action="block-up" title="تحريك لأعلى"' + (index === 0 ? ' disabled' : '') + '>↑</button>' +
          '<button type="button" class="icon-btn" data-action="block-down" title="تحريك لأسفل"' + (index === total - 1 ? ' disabled' : '') + '>↓</button>' +
          '<button type="button" class="icon-btn danger" data-action="block-delete" title="حذف البلوك">✕</button>' +
        '</div>' +
      '</div>' +
      '<div class="item-grid">' + body + '</div>' +
    '</div>';
}

function sectionRowHtml(item, index, total) {
  const builtin = item.kind !== 'custom';
  const expanded = state.expandedSection === item.id;

  const page = builtin ? '' : '' +
    '<div class="section-page"' + (expanded ? '' : ' hidden') + '>' +
      '<div class="admin-grid">' +
        '<div class="admin-field"><label>عنوان الصفحة</label><input type="text" data-page-title value="' + esc(item.title) + '" maxlength="160" placeholder="عنوان يظهر أعلى الصفحة"></div>' +
        '<div class="admin-field span-2"><label>وصف مختصر (اختياري)</label><textarea data-page-desc rows="2" maxlength="2000">' + esc(item.description) + '</textarea></div>' +
      '</div>' +
      '<div class="blocks-editor">' +
        ((item.blocks || []).length
          ? item.blocks.map((blk, blkIndex) => blockEditorHtml(blk, blkIndex, item.blocks.length, item.id)).join('')
          : '<div class="editor-empty"><strong>لا توجد بلوكات</strong>أضف نصاً أو قائمة أو بطاقات.</div>') +
        '<div class="block-add">' +
          '<button type="button" class="admin-btn ghost" data-add-block="text">+ نص</button>' +
          '<button type="button" class="admin-btn ghost" data-add-block="list">+ قائمة</button>' +
          '<button type="button" class="admin-btn ghost" data-add-block="cards">+ بطاقات</button>' +
        '</div>' +
      '</div>' +
    '</div>';

  return '' +
    '<article class="section-row" data-section-item="' + esc(item.id) + '" data-kind="' + (builtin ? 'builtin' : 'custom') + '">' +
      '<div class="section-row-head">' +
        '<span class="section-badge' + (builtin ? ' builtin' : '') + '">' + (builtin ? 'قسم أساسي' : 'صفحة مخصصة') + '</span>' +
        '<input class="section-label" type="text" data-section-label value="' + esc(item.label) + '" maxlength="40" placeholder="الاسم في شريط التنقل" aria-label="اسم القسم في شريط التنقل">' +
        '<label class="section-visible"' + (item.id === 'home' ? ' title="الرئيسية قسم ثابت لا يمكن إخفاؤه"' : '') + '><input type="checkbox" data-section-visible' + (item.visible !== false ? ' checked' : '') + (item.id === 'home' ? ' disabled' : '') + '><span>مرئي</span></label>' +
        '<div class="row-actions">' +
          typoButtonHtml('section', item.id, 'خط عنوان القسم', { part: 'title' }) +
          typoButtonHtml('section', item.id, 'خط وصف القسم', { part: 'description' }) +
          typoButtonHtml('section', item.id, 'خط رابط التنقل', { part: 'nav' }) +
          typoButtonHtml('section', item.id, 'خط عنوان البانر', { part: 'bannerTitle' }) +
          typoButtonHtml('section', item.id, 'خط وصف البانر', { part: 'bannerDescription' }) +
          (item.id === 'home' ? typoButtonHtml('section', item.id, 'خط الزر', { part: 'button' }) : '') +
          '<button type="button" class="icon-btn" data-action="section-up" title="تحريك لأعلى"' + (index === 0 ? ' disabled' : '') + '>↑</button>' +
          '<button type="button" class="icon-btn" data-action="section-down" title="تحريك لأسفل"' + (index === total - 1 ? ' disabled' : '') + '>↓</button>' +
          (builtin ? '' : '<button type="button" class="admin-btn ghost small" data-action="section-edit">' + (expanded ? 'إغلاق' : 'تعديل') + '</button>') +
          (builtin ? '' : '<button type="button" class="icon-btn danger" data-action="section-delete" title="حذف الصفحة">✕</button>') +
        '</div>' +
      '</div>' +
      (item.visible === false
        ? '<p class="section-note">مخفي من شريط التنقل — ما زال يعمل عبر الرابط المباشر #' + esc(item.id) + '</p>'
        : '') +
      page +
    '</article>';
}

function hydrateSectionImages(root) {
  root.querySelectorAll('[data-section-item]').forEach((section) => {
    const item = state.draft.sections.items.find((entry) => entry.id === section.dataset.sectionItem);
    if (!item) return;
    section.querySelectorAll('[data-block]').forEach((blockEl) => {
      const blk = (item.blocks || []).find((entry) => entry.id === blockEl.dataset.block);
      if (!blk || blk.type !== 'cards') return;
      blockEl.querySelectorAll('[data-card]').forEach((cardEl) => {
        const card = (blk.cards || []).find((entry) => entry.id === cardEl.dataset.card);
        const img = cardEl.querySelector('[data-card-preview]');
        if (!card || !img) return;
        const safe = assetUrl(card.imageUrl);
        const frame = img.closest('.image-preview');
        if (safe) {
          img.src = safe;
          img.hidden = false;
        } else {
          img.removeAttribute('src');
          img.hidden = true;
        }
        if (frame) frame.classList.toggle('is-empty', !safe);
      });
    });
  });
}

function renderSections() {
  const host = $('sections-editor');
  if (!host) return;
  const items = state.draft.sections.items;
  if (!items.length) {
    host.innerHTML = emptyHtml('لا توجد أقسام', 'أضف قسماً جديداً ليظهر في شريط التنقل.');
    return;
  }
  host.innerHTML = items.map((item, index) => sectionRowHtml(item, index, items.length)).join('');
  hydrateSectionImages(host);
}

/* ---------- rendering: activation ---------- */

const QUESTION_TYPES = [
  ['text', 'نص قصير'],
  ['textarea', 'نص طويل'],
  ['email', 'بريد إلكتروني'],
];

function questionEditorHtml(question, partIndex, questionIndex, total) {
  return '' +
    '<article class="editor-card" data-question="' + esc(question.id) + '">' +
      '<div class="item-head">' +
        '<strong>' + esc(question.label || 'سؤال جديد') + '</strong>' +
        '<div class="row-actions">' +
          '<button type="button" class="icon-btn" data-action="question-up" title="تحريك لأعلى"' + (questionIndex === 0 ? ' disabled' : '') + '>↑</button>' +
          '<button type="button" class="icon-btn" data-action="question-down" title="تحريك لأسفل"' + (questionIndex === total - 1 ? ' disabled' : '') + '>↓</button>' +
          '<button type="button" class="icon-btn danger" data-action="question-delete" title="حذف">✕</button>' +
        '</div>' +
      '</div>' +
      '<div class="admin-field"><label>نص السؤال</label><input type="text" data-question-field="label" value="' + esc(String(question.label || '').replace(/\s*\*\s*$/, '')) + '" maxlength="300"></div>' +
      '<div class="item-grid">' +
        '<div class="admin-field"><label>النوع</label><select data-question-field="type">' +
          QUESTION_TYPES.map(([value, label]) => '<option value="' + value + '"' + (question.type === value ? ' selected' : '') + '>' + label + '</option>').join('') +
        '</select></div>' +
        '<div class="admin-field"><label>التلميح</label><input type="text" data-question-field="placeholder" value="' + esc(question.placeholder || '') + '" maxlength="200"></div>' +
      '</div>' +
      '<div class="admin-field"><label>ملاحظة تحت الحقل</label><input type="text" data-question-field="help" value="' + esc(question.help || '') + '" maxlength="300"></div>' +
      '<label class="admin-check"><input type="checkbox" data-question-field="required"' + (question.required ? ' checked' : '') + '> حقل إلزامي</label>' +
    '</article>';
}

function renderActivation() {
  const defaultInput = $('activation-default-url');
  if (defaultInput) defaultInput.value = state.draft.activation.defaultUrl || '';

  const form = state.draft.activation.form || { parts: [] };
  const titleInput = $('activation-form-title-field');
  if (titleInput) titleInput.value = form.title || '';
  const noteInput = $('activation-form-note-field');
  if (noteInput) noteInput.value = form.note || '';
  const formHost = $('activation-form-editor');
  if (formHost) {
    if (!form.parts.length) {
      formHost.innerHTML = emptyHtml('لا توجد أجزاء في النموذج', 'أضف جزءاً ثم أضف الأسئلة داخله.');
    } else {
      formHost.innerHTML = form.parts.map((part, partIndex) => {
        const questions = part.questions || [];
        return '' +
          '<div class="form-part-editor" data-part="' + esc(part.id) + '">' +
            '<div class="item-head">' +
              '<strong>' + esc(part.title || 'جزء جديد') + '</strong>' +
              '<div class="row-actions">' +
                '<button type="button" class="admin-btn ghost small" data-action="question-add">+ سؤال</button>' +
                '<button type="button" class="icon-btn danger" data-action="part-delete" title="حذف الجزء">✕</button>' +
              '</div>' +
            '</div>' +
            '<div class="admin-field"><label>عنوان الجزء</label><input type="text" data-part-field="title" value="' + esc(part.title || '') + '" maxlength="160"></div>' +
            '<div class="admin-field"><label>ملاحظة الجزء</label><input type="text" data-part-field="note" value="' + esc(part.note || '') + '" maxlength="500"></div>' +
            '<div class="editor-list compact">' +
              (questions.length
                ? questions.map((question, questionIndex) => questionEditorHtml(question, partIndex, questionIndex, questions.length)).join('')
                : emptyHtml('لا أسئلة', 'أضف سؤالاً لهذا الجزء.')) +
            '</div>' +
          '</div>';
      }).join('');
    }
  }

  const host = $('activation-buttons-editor');
  if (!host) return;
  const buttons = state.draft.activation.buttons;

  if (!buttons.length) {
    host.innerHTML = emptyHtml('لا توجد أزرار إضافية', 'أضف زراً إضافياً إن أردت روابط تفعيل متعددة.');
    return;
  }

  host.innerHTML = buttons.map((button, index) => {
    return '' +
      '<article class="editor-card" data-act="' + esc(button.id) + '">' +
        '<div class="item-head">' +
          '<strong data-act-title>' + esc(button.label || 'زر جديد') + '</strong>' +
          '<div class="row-actions">' +
            typoButtonHtml('activationButton', button.id, 'خط زر التفعيل') +
            '<button type="button" class="icon-btn" data-action="act-up" title="تحريك لأعلى"' + (index === 0 ? ' disabled' : '') + '>↑</button>' +
            '<button type="button" class="icon-btn" data-action="act-down" title="تحريك لأسفل"' + (index === buttons.length - 1 ? ' disabled' : '') + '>↓</button>' +
            '<button type="button" class="icon-btn danger" data-action="act-delete" title="حذف">✕</button>' +
          '</div>' +
        '</div>' +
        '<div class="item-grid">' +
          '<div class="admin-field"><label>نص الزر</label><input type="text" data-act-field="label" value="' + esc(button.label) + '" maxlength="80"></div>' +
          '<div class="admin-field"><label>الرابط</label><input type="text" data-act-field="url" value="' + esc(button.url) + '" dir="ltr" placeholder="https://..."></div>' +
        '</div>' +
      '</article>';
  }).join('');
}

/* ---------- rendering: customization ---------- */

function typoButtonHtml(kind, id, label, extra) {
  const dataset = {
    typoKind: kind,
    typoId: id || '',
    typoPart: (extra && extra.part) || '',
    typoSection: (extra && extra.section) || '',
    typoBlock: (extra && extra.block) || '',
    typoGroup: (extra && extra.group) || '',
  };
  let active = '';
  try {
    const probe = resolveTypoTarget({ dataset }, { create: false });
    if (probe && Object.keys(probe.object || {}).length) active = ' has-value';
  } catch {
    active = '';
  }
  const attrs = [
    'data-typo-kind="' + esc(kind) + '"',
    'data-typo-id="' + esc(id || '') + '"',
    extra && extra.part ? 'data-typo-part="' + esc(extra.part) + '"' : '',
    extra && extra.section ? 'data-typo-section="' + esc(extra.section) + '"' : '',
    extra && extra.block ? 'data-typo-block="' + esc(extra.block) + '"' : '',
    extra && extra.group ? 'data-typo-group="' + esc(extra.group) + '"' : '',
  ].filter(Boolean).join(' ');
  return '<button type="button" class="typo-btn' + active + '" ' + attrs + ' title="تخصيص الخط — ' + esc(label) + '" aria-label="تخصيص خط ' + esc(label) + '">Aa</button>';
}

function ensureTypoBox(holder, key, create) {
  if (!holder) return {};
  if (create) holder[key] = holder[key] || {};
  return holder[key] || {};
}

function resolveTypoTarget(button, options) {
  const create = options ? options.create !== false : true;
  const kind = button.dataset.typoKind;
  const id = button.dataset.typoId;
  const part = button.dataset.typoPart;
  const sectionId = button.dataset.typoSection;
  const blockId = button.dataset.typoBlock;
  const d = state.draft;
  if (!d) return null;

  if (kind === 'section') {
    const item = d.sections.items.find((entry) => entry.id === id);
    if (!item) return null;
    if (create) item.typography = item.typography || {};
    const parts = item.typography || {};
    return {
      object: ensureTypoBox(parts, part, create),
      parent: parts,
      key: part,
      label: 'قسم «' + (item.label || id) + '» — ' + partLabel(part),
      sample: item.title || item.label || 'نموذج',
    };
  }

  if (kind === 'ruleGroup') {
    const group = ruleGroups().find((entry) => entry.id === id);
    if (!group) return null;
    const field = part || 'typography';
    if (create) group[field] = group[field] || {};
    return {
      object: ensureTypoBox(group, field, create),
      parent: group,
      key: field,
      label: 'قائمة «' + (group.title || 'بدون عنوان') + '» — ' + (field === 'descriptionTypography' ? 'الوصف' : 'العنوان'),
      sample: field === 'descriptionTypography' ? (group.description || '').slice(0, 80) || 'نموذج' : group.title || 'نموذج',
    };
  }

  if (kind === 'category') {
    const group = activeRuleGroup();
    const category = group && group.categories.find((entry) => entry.id === id);
    if (!category) return null;
    if (create) category.typography = category.typography || {};
    return {
      object: ensureTypoBox(category, 'typography', create),
      parent: category,
      key: 'typography',
      label: 'فئة «' + (category.title || 'بدون عنوان') + '»',
      sample: category.title || 'نموذج',
    };
  }

  if (kind === 'law') {
    const group = activeRuleGroup();
    const category = group && group.categories.find((entry) => entry.laws.some((law) => law.id === id));
    const law = category && category.laws.find((entry) => entry.id === id);
    if (!law) return null;
    if (create) law.typography = law.typography || {};
    return {
      object: ensureTypoBox(law, 'typography', create),
      parent: law,
      key: 'typography',
      label: 'قانون #' + (category.laws.indexOf(law) + 1),
      sample: (law.text || '').slice(0, 90) || 'نموذج القانون',
    };
  }

  if (kind === 'store' || kind === 'servers' || kind === 'founders') {
    const item = d[kind].find((entry) => entry.id === id);
    if (!item) return null;
    const key = part || 'typography';
    if (create) item[key] = item[key] || {};
    const sample = key === 'descriptionTypography'
      ? (item.description || '').slice(0, 80) || 'نموذج الوصف'
      : key === 'roleTypography'
        ? (item.role || '').slice(0, 60) || 'نموذج الدور'
        : item.name || 'نموذج';
    return { object: ensureTypoBox(item, key, create), parent: item, key, label: 'العنصر «' + (item.name || 'بدون اسم') + '»', sample };
  }

  if (kind === 'activationButton') {
    const item = d.activation.buttons.find((entry) => entry.id === id);
    if (!item) return null;
    if (create) item.typography = item.typography || {};
    return {
      object: ensureTypoBox(item, 'typography', create),
      parent: item,
      key: 'typography',
      label: 'زر «' + (item.label || 'بدون نص') + '»',
      sample: item.label || 'نموذج',
    };
  }

  if (kind === 'block' || kind === 'card') {
    const section = d.sections.items.find((entry) => entry.id === sectionId);
    const block = section && (section.blocks || []).find((entry) => entry.id === blockId);
    if (!block) return null;
    if (kind === 'block') {
      if (create) block.typography = block.typography || {};
      return {
        object: ensureTypoBox(block, 'typography', create),
        parent: block,
        key: 'typography',
        label: block.type === 'list' ? 'قائمة نقاط' : 'بلوك نصي',
        sample: (block.text || block.items || []).toString().slice(0, 80) || 'نموذج',
      };
    }
    const card = (block.cards || []).find((entry) => entry.id === id);
    if (!card) return null;
    const key = part || 'typography';
    if (create) card[key] = card[key] || {};
    return {
      object: ensureTypoBox(card, key, create),
      parent: card,
      key,
      label: 'بطاقة «' + (card.title || 'بدون عنوان') + '» — ' + (key === 'textTypography' ? 'النص' : 'العنوان'),
      sample: key === 'textTypography' ? (card.text || '').slice(0, 80) || 'نموذج' : card.title || 'نموذج',
    };
  }

  return null;
}

function partLabel(part) {
  const labels = {
    title: 'العنوان',
    description: 'الوصف',
    bannerTitle: 'عنوان البانر',
    bannerDescription: 'وصف البانر',
    nav: 'شريط التنقل',
    button: 'الزر',
  };
  return labels[part] || part;
}

function renderBanners() {
  const host = $('banners-editor');
  if (!host) return;
  syncHomeBannerInDraft();
  const items = state.draft.sections.items || [];
  host.innerHTML = items.map((item) => {
    const banner = normalizeBanner(item.banner);
    const name = item.label || BUILTIN_SECTION_LABELS[item.id] || 'قسم';
    return '' +
      '<div class="banner-row" data-banner-row="' + esc(item.id) + '">' +
        '<div class="banner-thumb">' + (banner.imageUrl ? '<img data-banner-preview alt="">' : '<span>لا صورة</span>') + '</div>' +
        '<div class="banner-fields">' +
          '<div class="banner-controls span-2">' +
            '<strong>' + esc(name) + (item.id === 'home' ? ' (مرتبط بالبانر العام)' : '') + '</strong>' +
            '<label class="admin-btn ghost file-btn">صورة البانر<input type="file" data-banner-file accept="image/png,image/jpeg,image/webp,image/gif"' + (item.id === 'home' ? ' disabled' : '') + '></label>' +
            '<button type="button" class="admin-btn danger-ghost" data-banner-remove' + (item.id === 'home' ? ' disabled' : '') + '>إزالة</button>' +
            '<span class="upload-status" data-banner-status hidden>جارٍ الرفع…</span>' +
          '</div>' +
          '<label>الارتفاع<select data-banner-field="height">' +
            Object.keys(BANNER_HEIGHTS).map((key) => '<option value="' + key + '"' + (banner.height === key ? ' selected' : '') + '>' + BANNER_HEIGHTS[key] + '</option>').join('') +
          '</select></label>' +
          '<label>الموضع<select data-banner-field="position">' +
            Object.keys(BANNER_POSITIONS).map((key) => '<option value="' + key + '"' + (banner.position === key ? ' selected' : '') + '>' + BANNER_POSITIONS[key] + '</option>').join('') +
          '</select></label>' +
          '<label class="span-2">التغطية (0–90)<span class="banner-opacity"><input type="range" min="0" max="90" step="1" value="' + banner.overlay + '" data-banner-field="overlay"><output data-banner-output>' + banner.overlay + '</output></span></label>' +
          '<label class="span-2"><span><input type="checkbox" data-banner-field="showTitle"' + (banner.showTitle ? ' checked' : '') + '> إظهار عنوان الصفحة داخل البانر</span></label>' +
        '</div>' +
      '</div>';
  }).join('');

  host.querySelectorAll('[data-banner-row]').forEach((row) => {
    const item = items.find((entry) => entry.id === row.dataset.bannerRow);
    const thumb = row.querySelector('.banner-thumb');
    const img = row.querySelector('[data-banner-preview]');
    const has = Boolean(item && item.banner && item.banner.imageUrl);
    if (!thumb) return;
    thumb.classList.toggle('has-image', has);
    if (has && img) setPreviewImage(img, item.banner.imageUrl);
    if (!has && img) img.remove();
    if (!has && !thumb.querySelector('span')) {
      const span = document.createElement('span');
      span.textContent = 'لا صورة';
      thumb.appendChild(span);
    }
    if (has) {
      const span = thumb.querySelector('span');
      if (span) span.remove();
    }
  });
}

function renderTypographyGlobals() {
  const host = $('typo-globals');
  if (!host) return;
  const globals = state.draft.customization.typography.globals;
  host.innerHTML = TYPO_GLOBAL_LABELS.map(([key, label]) => {
    const value = globals[key] || {};
    const family = value.family || '';
    const weight = value.weight || '';
    const size = value.size || '';
    return '' +
      '<div class="typo-global-row" data-typo-global="' + key + '">' +
        '<strong>' + esc(label) + '</strong>' +
        '<select data-global-field="family">' +
          '<option value="">افتراضي</option>' +
          FONT_FAMILIES.map((name) => '<option value="' + esc(name) + '"' + (family === name ? ' selected' : '') + '>' + esc(name) + '</option>').join('') +
        '</select>' +
        '<input class="size" type="number" min="10" max="96" step="1" value="' + esc(size) + '" placeholder="حجم" data-global-field="size">' +
        '<select class="weight" data-global-field="weight">' +
          '<option value="">وزن</option>' +
          [300, 400, 500, 600, 700, 800, 900].map((w) => '<option value="' + w + '"' + (String(weight) === String(w) ? ' selected' : '') + '>' + w + '</option>').join('') +
        '</select>' +
        '<button type="button" class="typo-clear" data-global-clear>مسح</button>' +
      '</div>';
  }).join('');
}

function applyTypoPreview() {
  const sample = $('typo-sample');
  if (!sample) return;
  const family = $('typo-family') ? $('typo-family').value : '';
  const size = $('typo-size') ? Number($('typo-size').value) : 0;
  const weight = $('typo-weight') ? Number($('typo-weight').value) : 0;
  sample.style.fontFamily = family ? FONT_STACKS[family] || '' : '';
  sample.style.fontSize = size > 0 ? Math.max(10, Math.min(96, size)) + 'px' : '';
  sample.style.fontWeight = weight > 0 ? String(weight) : '';
}

function openTypoEditor(button) {
  const target = resolveTypoTarget(button);
  if (!target) return;
  state.typing = { button, target };
  const value = target.object || {};
  const family = $('typo-family');
  const size = $('typo-size');
  const weight = $('typo-weight');
  if (family) family.value = value.family || '';
  if (size) size.value = value.size != null ? String(value.size) : '';
  if (weight) weight.value = value.weight != null ? String(value.weight) : '';
  const sample = $('typo-sample');
  if (sample) sample.textContent = target.sample || target.label || 'نموذج معاينة الخط';
  applyTypoPreview();
  $('typo-modal').hidden = false;
}

function closeTypoEditor() {
  state.typing = null;
  const modal = $('typo-modal');
  if (modal) modal.hidden = true;
}

function commitTypoEditor() {
  if (!state.typing) return;
  const target = state.typing.target;
  const object = target.object;
  const family = $('typo-family') ? $('typo-family').value : '';
  const size = $('typo-size') ? Number($('typo-size').value) : 0;
  const weight = $('typo-weight') ? Number($('typo-weight').value) : 0;

  if (family && FONT_FAMILIES.includes(family)) object.family = family;
  else delete object.family;

  if (Number.isFinite(size) && size >= 10 && size <= 96) object.size = Math.round(size);
  else delete object.size;

  if (Number.isFinite(weight) && weight >= 300 && weight <= 900) object.weight = Math.round(weight);
  else delete object.weight;

  markDirty();
  renderAll();
  closeTypoEditor();
  toast('تم تحديث الخط. لا تنسَ الضغط على «حفظ».', 'success');
}

function resetTypoEditor() {
  if (!state.typing) return;
  const target = state.typing.target;
  Object.keys(target.object).forEach((key) => delete target.object[key]);
  const family = $('typo-family');
  const size = $('typo-size');
  const weight = $('typo-weight');
  if (family) family.value = '';
  if (size) size.value = '';
  if (weight) weight.value = '';
  applyTypoPreview();
  markDirty();
  renderAll();
  closeTypoEditor();
  toast('تمت إعادة الخط إلى الافتراضي.', 'success');
}

function bindBannerEditor() {
  const host = $('banners-editor');
  if (host) {
    const itemFor = (element) => {
      const row = element.closest('[data-banner-row]');
      return row ? state.draft.sections.items.find((entry) => entry.id === row.dataset.bannerRow) : null;
    };

    host.addEventListener('input', (event) => {
      const field = event.target.closest('[data-banner-field]');
      if (!field) return;
      event.stopPropagation();
      const item = itemFor(field);
      if (!item) return;
      item.banner = normalizeBanner(item.banner);
      if (field.dataset.bannerField === 'showTitle') item.banner.showTitle = field.checked;
      else if (field.dataset.bannerField === 'overlay') {
        const value = Math.max(0, Math.min(90, Number(field.value) || 0));
        item.banner.overlay = value;
        const output = field.closest('[data-banner-row]').querySelector('[data-banner-output]');
        if (output) output.textContent = String(value);
      } else {
        item.banner[field.dataset.bannerField] = field.value;
      }
      markDirty();
    });

    host.addEventListener('change', async (event) => {
      const fileInput = event.target.closest('[data-banner-file]');
      if (!fileInput) return;
      const item = itemFor(fileInput);
      const file = fileInput.files && fileInput.files[0];
      if (!item || !file || item.id === 'home') return;
      const status = fileInput.closest('[data-banner-row]').querySelector('[data-banner-status]');
      state.uploading += 1;
      updateSaveUi();
      fileInput.disabled = true;
      if (status) status.hidden = false;
      try {
        item.banner = normalizeBanner(item.banner);
        item.banner.imageUrl = await uploadFile(file);
        syncHomeBannerInDraft();
        renderBanners();
        markDirty();
        toast('تم رفع صورة البانر. لا تنسَ الضغط على «حفظ».', 'success');
      } catch (error) {
        toast(error.message || 'تعذر رفع الصورة.', 'error');
      } finally {
        state.uploading -= 1;
        fileInput.disabled = false;
        fileInput.value = '';
        updateSaveUi();
      }
    });

    host.addEventListener('click', (event) => {
      const remove = event.target.closest('[data-banner-remove]');
      if (!remove) return;
      const item = itemFor(remove);
      if (!item || item.id === 'home') return;
      item.banner = normalizeBanner(item.banner);
      item.banner.imageUrl = '';
      renderBanners();
      markDirty();
    });
  }

  const addPage = $('add-banner-page');
  if (addPage) {
    addPage.addEventListener('click', () => {
      setTab('customization');
      const add = $('add-custom-section');
      if (add) add.click();
      renderBanners();
    });
  }
}

function bindTypographyEditor() {
  const globalsHost = $('typo-globals');
  if (globalsHost) {
    const update = (event) => {
      const row = event.target.closest('[data-typo-global]');
      if (!row) return;
      const key = row.dataset.typoGlobal;
      const globals = state.draft.customization.typography.globals;
      const current = globals[key] || {};
      const field = event.target.closest('[data-global-field]');
      if (!field) return;
      const name = field.dataset.globalField;
      if (name === 'size') {
        const value = Number(field.value);
        if (Number.isFinite(value) && value >= 10 && value <= 96) current.size = Math.round(value);
        else delete current.size;
      } else if (name === 'weight') {
        const value = Number(field.value);
        if (Number.isFinite(value) && value >= 300 && value <= 900) current.weight = Math.round(value);
        else delete current.weight;
      } else if (name === 'family') {
        if (FONT_FAMILIES.includes(field.value)) current.family = field.value;
        else delete current.family;
      }
      if (Object.keys(current).length) globals[key] = current;
      else delete globals[key];
      markDirty();
    };
    globalsHost.addEventListener('change', update);
    globalsHost.addEventListener('input', (event) => {
      if (event.target.matches('[data-global-field="size"]')) update(event);
    });
    globalsHost.addEventListener('click', (event) => {
      const clear = event.target.closest('[data-global-clear]');
      if (!clear) return;
      const row = clear.closest('[data-typo-global]');
      delete state.draft.customization.typography.globals[row.dataset.typoGlobal];
      renderTypographyGlobals();
      markDirty();
    });
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-typo-kind]');
    if (!button) return;
    event.preventDefault();
    openTypoEditor(button);
  });

  const modal = $('typo-modal');
  if (modal) {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeTypoEditor();
    });
  }
  const cancel = $('typo-cancel');
  if (cancel) cancel.addEventListener('click', closeTypoEditor);
  const apply = $('typo-apply');
  if (apply) apply.addEventListener('click', commitTypoEditor);
  const reset = $('typo-reset');
  if (reset) reset.addEventListener('click', resetTypoEditor);

  ['typo-family', 'typo-size', 'typo-weight'].forEach((id) => {
    const field = $(id);
    if (field) {
      field.addEventListener('input', applyTypoPreview);
      field.addEventListener('change', applyTypoPreview);
    }
  });
}

function renderCustomization() {
  const customization = state.draft.customization;
  const colors = customization.colors || {};

  document.querySelectorAll('[data-color]').forEach((input) => {
    const value = colors[input.dataset.color];
    input.value = isValidHex(value) ? value : '#000000';
  });
  document.querySelectorAll('[data-hex]').forEach((input) => {
    const value = colors[input.dataset.hex];
    input.value = isValidHex(value) ? value : '';
  });

  document.querySelectorAll('[data-fontsize]').forEach((input) => {
    input.checked = input.value === customization.fontSize;
  });

  document.querySelectorAll('[data-text]').forEach((input) => {
    input.value = customization.texts[input.dataset.text] || '';
  });

  renderBanners();
  renderTypographyGlobals();
  updatePreview();
}

function updatePreview() {
  const preview = $('theme-preview');
  if (!preview || !state.draft) return;

  const customization = state.draft.customization || {};
  const colors = customization.colors || {};
  const texts = customization.texts || {};
  const general = state.draft.general || {};

  const primary = isValidHex(colors.primary) ? colors.primary : '#c1121f';
  const background = isValidHex(colors.background) ? colors.background : '#0f172a';
  const card = isValidHex(colors.card) ? colors.card : '#1e0f26';
  const textColor = isValidHex(colors.text) ? colors.text : '#f8fafc';
  const border = isValidHex(colors.border) ? colors.border : primary;

  preview.style.setProperty('--p-primary', primary);
  preview.style.setProperty('--p-primary-light', primary);
  preview.style.setProperty('--p-bg', background);
  preview.style.setProperty('--p-card', card);
  preview.style.setProperty('--p-text', textColor);
  preview.style.setProperty('--p-muted', textColor);
  preview.style.setProperty('--p-border', border);
  preview.style.fontSize = FONT_SIZES[customization.fontSize] || '16px';

  const setText = (id, value) => {
    const el = $(id);
    if (el) el.textContent = value || '';
  };
  setText('preview-brand', general.siteName || 'The Realm Cfw');
  setText('preview-title', general.siteName || 'The Realm Cfw');
  setText('preview-desc', general.description || 'وصف الموقع');
  setText('preview-btn', texts.heroButton || 'سيرفر الديسكورد');
  setText('preview-card-title', texts.rulesTitle || 'قوانين السيرفر');

  const previewNav = $('preview-nav');
  if (previewNav) {
    const labels = (state.draft.sections.items || [])
      .filter((item) => item.visible !== false)
      .map((item) => item.label || BUILTIN_SECTION_LABELS[item.id] || 'قسم');
    previewNav.textContent = labels.slice(0, 3).join(' · ') + (labels.length > 3 ? ' …' : '');
  }
}

/* ---------- render all ---------- */

function renderAll() {
  renderGeneral();
  renderRules();
  renderStore();
  renderServers();
  renderFounders();
  renderActivation();
  renderSections();
  renderCustomization();
  updateSaveUi();
}

/* ---------- dirty state and draft storage ---------- */

function markDirty() {
  state.dirty = true;
  updateSaveUi();
  scheduleDraftPersist();
}

function updateSaveUi() {
  const button = $('save-btn');
  const badge = $('dirty-badge');
  if (button) {
    button.disabled = state.saving || state.uploading > 0 || !state.dirty;
    button.innerHTML = state.saving
      ? '<span class="spinner" aria-hidden="true"></span><span class="btn-label">جارٍ الحفظ…</span>'
      : '<span class="btn-label">حفظ</span>';
  }
  if (badge) badge.hidden = !state.dirty;
}

function scheduleDraftPersist() {
  clearTimeout(state.draftTimer);
  state.draftTimer = setTimeout(persistDraft, 700);
}

function persistDraft() {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      revision: state.revision,
      savedAt: Date.now(),
      content: state.draft,
    }));
  } catch {
    /* storage can be full or disabled */
  }
}

function clearDraft() {
  try {
    localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* ignore */
  }
}

function offerDraftRestore() {
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
  } catch {
    stored = null;
  }

  if (!stored || !stored.content || stored.revision !== state.revision) {
    clearDraft();
    return;
  }
  if (JSON.stringify(stored.content) === JSON.stringify(state.saved)) {
    clearDraft();
    return;
  }

  state.pendingDraft = stored.content;
  $('restore-modal').hidden = false;
}

/* ---------- validation ---------- */

function validateDraft() {
  const d = state.draft;
  if (!String(d.general.siteName || '').trim()) return 'اسم الموقع مطلوب.';

  for (const group of d.rulesGroups) {
    const groupTitle = String(group.title || '').trim();
    if (!groupTitle) return 'كل قائمة قوانين تحتاج عنواناً.';
    for (const category of group.categories) {
      if (!String(category.title || '').trim()) return 'كل فئة قوانين تحتاج عنواناً داخل «' + groupTitle + '».';
      for (const law of category.laws) {
        if (!String(law.text || '').trim()) return 'يوجد قانون فارغ داخل «' + category.title + '».';
      }
    }
  }

  for (const item of d.sections.items) {
    if (!String(item.label || '').trim()) return 'كل قسم يحتاج اسماً في شريط التنقل.';
    if (item.kind !== 'custom') continue;
    if (!String(item.title || '').trim()) return 'كل صفحة مخصصة تحتاج عنواناً.';

    for (const block of item.blocks) {
      if (block.type === 'text' && !String(block.text || '').trim()) {
        return 'يوجد بلوك نص فارغ في صفحة «' + item.title + '».';
      }
      if (block.type === 'list' && !(block.items || []).some((entry) => String(entry || '').trim())) {
        return 'بلوك القائمة في صفحة «' + item.title + '» فارغ.';
      }
      if (block.type === 'cards') {
        if (!(block.cards || []).length) return 'بلوك البطاقات في صفحة «' + item.title + '» بلا بطاقات.';
        for (const card of block.cards) {
          if (!String(card.title || '').trim()) return 'كل بطاقة تحتاج عنواناً في صفحة «' + item.title + '».';
        }
      }
    }
  }

  for (const item of d.store) {
    if (!String(item.name || '').trim()) return 'كل منتج يحتاج اسماً.';
  }
  for (const item of d.servers) {
    if (!String(item.name || '').trim()) return 'كل سيرفر يحتاج اسماً.';
  }
  for (const item of d.founders) {
    if (!String(item.name || '').trim()) return 'كل مؤسس يحتاج اسماً.';
  }
  for (const button of d.activation.buttons) {
    if (!String(button.label || '').trim()) return 'كل زر تفعيل يحتاج نصاً.';
    if (!/^https?:\/\//i.test(String(button.url || '').trim())) return 'رابط الزر «' + button.label + '» غير صالح.';
  }
  return '';
}

/* ---------- saving ---------- */

async function save() {
  if (state.saving || !state.dirty) return;
  if (state.uploading > 0) {
    toast('انتظر انتهاء رفع الصور قبل الحفظ.', 'error');
    return;
  }

  const problem = validateDraft();
  if (problem) {
    toast(problem, 'error');
    return;
  }

  state.saving = true;
  updateSaveUi();

  try {
    const payload = await api('/api/admin/content', {
      method: 'PUT',
      body: { baseRevision: state.revision, content: state.draft },
    });
    state.revision = payload.revision;
    state.saved = clone(state.draft);
    state.dirty = false;
    clearDraft();
    updateSaveUi();
    toast('تم حفظ التغييرات بنجاح.', 'success');
  } catch (error) {
    if (error.status === 401) {
      toast('انتهت الجلسة. سجّل الدخول من جديد.', 'error');
      setTimeout(showLogin, 900);
      return;
    }
    if (error.code === 'REVISION_CONFLICT') {
      toast('عُدّلت البيانات من جلسة أخرى. أعد تحميل الصفحة قبل الحفظ.', 'error');
      return;
    }
    toast(error.message || 'تعذر حفظ التغييرات.', 'error');
  } finally {
    state.saving = false;
    updateSaveUi();
  }
}

/* ---------- uploads ---------- */

async function uploadFile(file) {
  if (!UPLOAD_TYPES.includes(file.type)) {
    throw new Error('نوع الصورة غير مدعوم. استخدم PNG أو JPEG أو WebP أو GIF.');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('حجم الصورة يتجاوز 5 ميغابايت.');
  }

  const client = cloudClient();
  if (!client) throw new Error('إعداد Supabase غير متوفر.');
  const sessionResult = await client.auth.getSession();
  const token = sessionResult.data.session?.access_token;
  if (!token) throw new Error('انتهت الجلسة. سجّل الدخول مجددًا.');
  const response = await fetch(cloudFunction('realm-admin') + '?resource=upload', {
    method: 'POST',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      apikey: SUPABASE_KEY,
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
    },
    body: file,
  });

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const error = new Error((data && data.message) || 'تعذر رفع الصورة.');
    error.status = response.status;
    throw error;
  }
  return data.url;
}

async function uploadInto(file, card, fileInput) {
  const item = findItemByCard(card);
  const preview = card.querySelector('[data-preview-field]');
  const status = card.querySelector('[data-upload-status]');
  if (!item || !preview) return;

  state.uploading += 1;
  updateSaveUi();
  if (status) status.hidden = false;
  if (fileInput) fileInput.disabled = true;

  try {
    const url = await uploadFile(file);
    item[preview.dataset.previewField] = url;
    setPreviewImage(preview, url);
    markDirty();
    toast('تم رفع الصورة. لا تنسَ الضغط على «حفظ».', 'success');
  } catch (error) {
    toast(error.message || 'تعذر رفع الصورة.', 'error');
  } finally {
    state.uploading -= 1;
    if (status) status.hidden = true;
    if (fileInput) {
      fileInput.disabled = false;
      fileInput.value = '';
    }
    updateSaveUi();
  }
}

async function uploadGeneral(file, field, previewId, statusId, inputEl) {
  const preview = $(previewId);
  const status = $(statusId);
  state.uploading += 1;
  updateSaveUi();
  if (status) status.hidden = false;
  if (inputEl) inputEl.disabled = true;

  try {
    const url = await uploadFile(file);
    setPath(state.draft, field, url);
    setPreviewImage(preview, url);
    if (field === 'general.logoUrl') {
      const adminLogo = $('admin-logo');
      const loginLogo = $('admin-login-logo');
      if (adminLogo) adminLogo.src = assetUrl(url);
      if (loginLogo) loginLogo.src = assetUrl(url);
    }
    if (field === 'general.bannerUrl') {
      syncHomeBannerInDraft();
      renderBanners();
    }
    markDirty();
    toast('تم رفع الصورة. لا تنسَ الضغط على «حفظ».', 'success');
  } catch (error) {
    toast(error.message || 'تعذر رفع الصورة.', 'error');
  } finally {
    state.uploading -= 1;
    if (status) status.hidden = true;
    if (inputEl) {
      inputEl.disabled = false;
      inputEl.value = '';
    }
    updateSaveUi();
  }
}

/* ---------- editing: rules ---------- */

function focusLast(host, selector) {
  const nodes = host.querySelectorAll(selector);
  if (nodes.length) nodes[nodes.length - 1].focus();
}

function bindRulesEditor() {
  const host = $('rules-editor');
  if (!host) return;

  host.addEventListener('input', (event) => {
    const title = event.target.closest('[data-cat-title]');
    if (title) {
      const card = title.closest('[data-cat]');
      const category = findRuleCategory(card.dataset.cat);
      if (category) {
        category.title = title.value;
        markDirty();
      }
      return;
    }

    const lawText = event.target.closest('[data-law-text]');
    if (lawText) {
      const card = lawText.closest('[data-cat]');
      const lawRow = lawText.closest('[data-law]');
      const category = findRuleCategory(card.dataset.cat);
      const law = category && category.laws.find((entry) => entry.id === lawRow.dataset.law);
      if (law) {
        law.text = lawText.value;
        markDirty();
      }
    }
  });

  host.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    const card = button.closest('[data-cat]');
    const categoryId = card ? card.dataset.cat : '';
    const group = activeRuleGroup();
    if (!group) return;
    const rules = group.categories;
    const index = rules.findIndex((entry) => entry.id === categoryId);
    if (index === -1) return;

    if (action === 'cat-up' && index > 0) {
      const swap = rules[index - 1];
      rules[index - 1] = rules[index];
      rules[index] = swap;
      renderRules();
      markDirty();
      return;
    }
    if (action === 'cat-down' && index < rules.length - 1) {
      const swap = rules[index + 1];
      rules[index + 1] = rules[index];
      rules[index] = swap;
      renderRules();
      markDirty();
      return;
    }
    if (action === 'cat-delete') {
      const ok = await confirmDialog('حذف فئة «' + (rules[index].title || 'بدون عنوان') + '» وكل قوانينها؟ لا يمكن التراجع قبل الحفظ.', 'حذف الفئة');
      if (!ok) return;
      rules.splice(index, 1);
      renderRules();
      markDirty();
      return;
    }
    if (action === 'law-add') {
      rules[index].laws.push({ id: newId(), text: '' });
      renderRules();
      markDirty();
      focusLast(host, '[data-cat="' + categoryId + '"] [data-law-text]');
      return;
    }

    const lawRow = button.closest('[data-law]');
    if (!lawRow) return;
    const laws = rules[index].laws;
    const lawIndex = laws.findIndex((entry) => entry.id === lawRow.dataset.law);
    if (lawIndex === -1) return;

    if (action === 'law-up' && lawIndex > 0) {
      const swap = laws[lawIndex - 1];
      laws[lawIndex - 1] = laws[lawIndex];
      laws[lawIndex] = swap;
      renderRules();
      markDirty();
      return;
    }
    if (action === 'law-down' && lawIndex < laws.length - 1) {
      const swap = laws[lawIndex + 1];
      laws[lawIndex + 1] = laws[lawIndex];
      laws[lawIndex] = swap;
      renderRules();
      markDirty();
      return;
    }
    if (action === 'law-delete') {
      const ok = await confirmDialog('حذف هذا القانون؟', 'حذف القانون');
      if (!ok) return;
      laws.splice(lawIndex, 1);
      renderRules();
      markDirty();
    }
  });
}

/* ---------- editing: items ---------- */

function bindItemsEditor(hostId) {
  const host = $(hostId);
  if (!host) return;

  host.addEventListener('input', (event) => {
    const input = event.target.closest('[data-item-field]');
    if (!input) return;
    const card = input.closest('[data-item]');
    const item = findItemByCard(card);
    if (!item) return;
    item[input.dataset.itemField] = input.value;
    markDirty();
    const title = card.querySelector('[data-item-title]');
    if (title) title.textContent = item.name || 'بدون اسم';
  });

  host.addEventListener('change', (event) => {
    const fileInput = event.target.closest('[data-upload]');
    if (!fileInput) return;
    const card = fileInput.closest('[data-item]');
    const file = fileInput.files && fileInput.files[0];
    if (!card || !file) return;
    uploadInto(file, card, fileInput);
  });

  host.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const card = button.closest('[data-item]');
    if (!card) return;
    const key = card.dataset.kind;
    const list = state.draft[key];
    if (!Array.isArray(list)) return;
    const index = list.findIndex((entry) => entry.id === card.dataset.item);
    if (index === -1) return;

    const action = button.dataset.action;

    if (action === 'image-remove') {
      const field = button.dataset.imageField;
      list[index][field] = '';
      setPreviewImage(card.querySelector('[data-preview-field="' + field + '"]'), '');
      markDirty();
      return;
    }

    if (action === 'item-up' && index > 0) {
      const swap = list[index - 1];
      list[index - 1] = list[index];
      list[index] = swap;
      renderItems(key);
      markDirty();
      return;
    }
    if (action === 'item-down' && index < list.length - 1) {
      const swap = list[index + 1];
      list[index + 1] = list[index];
      list[index] = swap;
      renderItems(key);
      markDirty();
      return;
    }
    if (action === 'item-delete') {
      const ok = await confirmDialog('حذف «' + (list[index].name || 'هذا العنصر') + '»؟', 'حذف');
      if (!ok) return;
      list.splice(index, 1);
      renderItems(key);
      markDirty();
    }
  });
}

function renderItems(key) {
  if (key === 'store') renderStore();
  else if (key === 'servers') renderServers();
  else if (key === 'founders') renderFounders();
}

/* ---------- activation settings and requests ---------- */

function renderIntegration() {
  const cfg = state.integration || {};
  const webhook = $('activation-webhook-input');
  if (webhook) {
    webhook.value = '';
    webhook.placeholder = cfg.hasWebhook ? 'محفوظ — أرسل رابطاً جديداً للتغيير' : 'https://discord.com/api/webhooks/...';
  }
  const provider = $('activation-mail-provider');
  if (provider) provider.value = cfg.mailProvider || '';
  const from = $('activation-mail-from');
  if (from) from.value = cfg.mailFrom || '';
  const publicInput = $('activation-public-url');
  if (publicInput) publicInput.value = cfg.publicUrl || '';
  const secretInput = $('activation-decision-secret');
  if (secretInput) {
    secretInput.value = '';
    secretInput.placeholder = cfg.hasDecisionSecret
      ? 'محفوظ (' + (cfg.decisionSecretMask || '') + ') — اتركه فارغاً للإبقاء'
      : '32 حرفاً على الأقل';
  }
  const key = $('activation-mail-key');
  if (key) {
    key.value = '';
    key.placeholder = cfg.hasMailKey ? 'محفوظ (' + (cfg.mailKeyMask || '') + ') — اتركه فارغاً للإبقاء' : 'المفتاح السري';
  }
  const status = $('integration-status');
  if (status) {
    const parts = [];
    parts.push(cfg.hasWebhook ? 'Webhook مضبوط' : 'Webhook غير مضبوط');
    parts.push(cfg.mailReady ? 'البريد جاهز' : 'البريد غير جاهز');
    parts.push(cfg.hasDecisionSecret ? 'روابط القرار موقّعة' : 'لا مفتاح قرار');
    status.textContent = parts.join(' · ');
    status.className = 'integration-status ' + (cfg.mailReady && cfg.hasWebhook ? 'ok' : 'warn');
  }
}

async function loadIntegration() {
  if (!hasPermission('integrations.read')) return;
  try {
    const data = await api('/api/admin/config');
    state.integration = data || {};
    renderIntegration();
  } catch {
    /* The config panel is optional on older builds; do not toast on boot. */
  }
}

async function loadApplications() {
  const host = $('applications-list');
  if (!hasPermission('applications.read')) return;
  if (!host) return;
  try {
    const data = await api('/api/admin/applications');
    state.applications = Array.isArray(data.items) ? data.items : [];
    state.applicationCounts = data.counts || { total: 0, pending: 0 };
    renderApplications();
  } catch {
    /* Silent on boot: the applications card may not exist yet. */
  }
}

function statusLabel(status) {
  if (status === 'accepted') return 'مقبول';
  if (status === 'rejected') return 'مرفوض';
  return 'معلّق';
}

function mailLabel(mailStatus) {
  if (mailStatus === 'sent') return 'أُرسل البريد';
  if (mailStatus === 'failed') return 'فشل إرسال البريد';
  if (mailStatus === 'not_configured') return 'لا بريد مُهيّأ';
  return 'لا قرار بعد';
}

function renderApplications() {
  const items = state.applications || [];
  const counts = state.applicationCounts || { total: 0, pending: 0 };
  const badge = $('applications-count');
  if (badge) {
    badge.textContent = counts.pending ? String(counts.pending) : '';
    badge.hidden = !counts.pending;
  }
  const head = $('applications-summary');
  if (head) head.textContent = 'الإجمالي ' + counts.total + ' · المعلّقة ' + counts.pending;

  const host = $('applications-list');
  if (!host) return;
  if (!items.length) {
    host.innerHTML = emptyHtml('لا طلبات بعد', 'ستظهر هنا طلبات التفعيل المرسلة من الموقع.');
    return;
  }

  host.innerHTML = items.map((item) => {
    const when = item.createdAt ? new Date(item.createdAt) : null;
    const dateText = when && !Number.isNaN(when.getTime()) ? when.toLocaleString('ar-SA') : item.createdAt;
    const answers = (item.answers || []).map((answer) => {
      return '<div class="answer-row"><strong>' + esc(answer.label || 'سؤال') + '</strong><p>' + esc(answer.value || '—') + '</p></div>';
    }).join('');
    return '' +
      '<article class="application-card" data-application="' + esc(item.id) + '">' +
        '<div class="item-head">' +
          '<strong>' + esc(item.email || 'بدون بريد') + '</strong>' +
          '<div class="row-actions">' +
            '<span class="status-chip ' + esc(item.status) + '">' + esc(statusLabel(item.status)) + '</span>' +
            '<button type="button" class="admin-btn ghost small" data-action="application-toggle">' +
              (state.openApplication === item.id ? 'إخفاء الأجوبة' : 'الأجوبة') +
            '</button>' +
            (item.status === 'pending' && hasPermission('applications.decide')
              ? '<button type="button" class="admin-btn primary small" data-action="application-accept">قبول</button>' +
                '<button type="button" class="admin-btn ghost small" data-action="application-reject">رفض</button>'
              : '') +
            (hasPermission('applications.decide')
              ? '<button type="button" class="icon-btn danger" data-action="application-delete" title="حذف الطلب">✕</button>'
              : '') +
          '</div>' +
        '</div>' +
        '<div class="application-meta">' +
          '<span>' + esc(dateText) + '</span>' +
          '<span>' + esc(mailLabel(item.mailStatus)) + '</span>' +
          (item.webhookStatus === 'failed' ? '<span class="warn-text">فشل الإرسال إلى Webhook</span>' : '') +
        '</div>' +
        (state.openApplication === item.id
          ? '<div class="application-answers">' + answers +
            (item.decisionNote ? '<div class="answer-row"><strong>ملاحظة الإدارة</strong><p>' + esc(item.decisionNote) + '</p></div>' : '') +
            (item.mailError ? '<div class="answer-row"><strong>خطأ البريد</strong><p>' + esc(item.mailError) + '</p></div>' : '') +
            '</div>'
          : '') +
      '</article>';
  }).join('');
}

function bindApplicationsPanel() {
  const host = $('applications-list');
  if (host) {
    host.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      const card = button.closest('[data-application]');
      if (!card) return;
      const id = card.dataset.application;
      const action = button.dataset.action;

      if (action === 'application-toggle') {
        state.openApplication = state.openApplication === id ? null : id;
        renderApplications();
        return;
      }
      if (action === 'application-accept' || action === 'application-reject') {
        const decision = action === 'application-accept' ? 'accepted' : 'rejected';
        const ok = await confirmDialog(decision === 'accepted' ? 'قبول طلب التفعيل؟' : 'رفض طلب التفعيل؟', decision === 'accepted' ? 'قبول' : 'رفض');
        if (!ok) return;
        try {
          await api('/api/admin/decision', { method: 'POST', body: { id, decision, note: '' } });
          await loadApplications();
          toast(decision === 'accepted' ? 'تم قبول الطلب.' : 'تم رفض الطلب.', 'success');
        } catch (error) {
          toast(error.message || 'تعذر تنفيذ القرار.', 'error');
        }
        return;
      }
      if (action === 'application-delete') {
        const ok = await confirmDialog('حذف طلب التفعيل نهائياً؟', 'حذف');
        if (!ok) return;
        try {
          await api('/api/admin/applications/' + encodeURIComponent(id), { method: 'DELETE' });
          await loadApplications();
          toast('تم حذف الطلب.', 'success');
        } catch (error) {
          toast(error.message || 'تعذر حذف الطلب.', 'error');
        }
      }
    });
  }

  const refresh = $('applications-refresh');
  if (refresh) refresh.addEventListener('click', loadApplications);
}

const ADMIN_PERMISSION_LABELS = {
  'content.read': 'قراءة المحتوى',
  'content.write': 'تعديل المحتوى',
  'media.write': 'رفع الصور',
  'applications.read': 'قراءة الطلبات',
  'applications.decide': 'إدارة القرارات',
  'integrations.read': 'قراءة التكاملات',
  'integrations.write': 'تعديل التكاملات',
  'admins.manage': 'إدارة المستخدمين',
};

async function loadAdminUsers() {
  if (!hasPermission('admins.manage')) return;
  const host = $('admin-users-list');
  if (!host) return;
  try {
    const data = await api('/api/admin/users');
    state.adminUsers = Array.isArray(data.items) ? data.items : [];
    renderAdminUsers();
  } catch (error) {
    toast(error.message || 'تعذر تحميل المستخدمين.', 'error');
  }
}

function renderAdminUsers() {
  const host = $('admin-users-list');
  if (!host) return;
  if (!state.adminUsers.length) {
    host.innerHTML = emptyHtml('لا حسابات إدارية', 'أضف أول حساب عبر نموذج الدعوة.');
    return;
  }
  host.innerHTML = state.adminUsers.map((user) => {
    const permissions = Array.isArray(user.permissions) ? user.permissions : [];
    const checks = Object.entries(ADMIN_PERMISSION_LABELS).map(([key, label]) =>
      '<label class="admin-check"><input type="checkbox" data-user-permission="' + esc(key) + '"' +
      (permissions.includes(key) ? ' checked' : '') + '> ' + esc(label) + '</label>'
    ).join('');
    return '<article class="admin-user-card" data-user-id="' + esc(user.user_id) + '">' +
      '<div class="item-head"><div><strong>' + esc(user.email) + '</strong><div class="application-meta"><span>' +
      (user.disabled ? 'معطّل' : 'نشط') + '</span></div></div>' +
      '<button class="icon-btn danger" type="button" data-action="admin-user-delete" title="إزالة الصلاحية">✕</button></div>' +
      '<div class="permissions-editor">' + checks + '</div>' +
      '<div class="row-actions"><button class="admin-btn primary small" type="button" data-action="admin-user-save">حفظ الصلاحيات</button>' +
      '<button class="admin-btn ghost small" type="button" data-action="admin-user-toggle">' + (user.disabled ? 'تفعيل' : 'تعطيل') + '</button></div></article>';
  }).join('');
}

function bindAdminUsersPanel() {
  const invite = $('admin-user-invite');
  if (invite) {
    invite.addEventListener('click', async () => {
      const email = $('admin-user-email') ? $('admin-user-email').value.trim() : '';
      if (!email) { toast('أدخل بريد المستخدم.', 'error'); return; }
      const permissions = Array.from(document.querySelectorAll('#admin-user-permissions input:checked')).map((input) => input.value);
      invite.disabled = true;
      try {
        await api('/api/admin/users', { method: 'POST', body: { email, permissions } });
        toast('أُرسلت الدعوة وتم حفظ الصلاحيات.', 'success');
        if ($('admin-user-email')) $('admin-user-email').value = '';
        await loadAdminUsers();
      } catch (error) {
        toast(error.message || 'تعذر إنشاء الدعوة.', 'error');
      } finally {
        invite.disabled = !hasPermission('admins.manage');
      }
    });
  }
  const refresh = $('admin-users-refresh');
  if (refresh) refresh.addEventListener('click', loadAdminUsers);
  const host = $('admin-users-list');
  if (host) {
    host.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      const card = button.closest('[data-user-id]');
      if (!card) return;
      const userId = card.dataset.userId;
      const action = button.dataset.action;
      if (action === 'admin-user-delete') {
        const ok = await confirmDialog('إزالة صلاحية هذا المستخدم؟', 'إزالة');
        if (!ok) return;
        try { await api('/api/admin/users', { method: 'DELETE', body: { userId } }); await loadAdminUsers(); toast('أُزيل المستخدم الإداري.', 'success'); }
        catch (error) { toast(error.message || 'تعذر إزالة المستخدم.', 'error'); }
        return;
      }
      const target = state.adminUsers.find((user) => user.user_id === userId);
      if (!target) return;
      if (action === 'admin-user-save') {
        const permissions = Array.from(card.querySelectorAll('[data-user-permission]:checked')).map((input) => input.dataset.userPermission);
        try { await api('/api/admin/users', { method: 'PATCH', body: { userId, permissions } }); await loadAdminUsers(); toast('حُفظت الصلاحيات.', 'success'); }
        catch (error) { toast(error.message || 'تعذر حفظ الصلاحيات.', 'error'); }
        return;
      }
      if (action === 'admin-user-toggle') {
        try { await api('/api/admin/users', { method: 'PATCH', body: { userId, disabled: !target.disabled } }); await loadAdminUsers(); toast(target.disabled ? 'فُعّل الحساب.' : 'عُطّل الحساب.', 'success'); }
        catch (error) { toast(error.message || 'تعذر تغيير حالة الحساب.', 'error'); }
      }
    });
  }
}
function newQuestion() {
  return { id: newId(), label: '', type: 'text', required: true, placeholder: '', help: '' };
}

function bindIntegrationEditor() {
  const saveBtn = $('integration-save');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      const body = {
        webhookUrl: $('activation-webhook-input') ? $('activation-webhook-input').value.trim() : '',
        mailProvider: $('activation-mail-provider') ? $('activation-mail-provider').value : '',
        mailFrom: $('activation-mail-from') ? $('activation-mail-from').value.trim() : '',
        mailApiKey: $('activation-mail-key') ? $('activation-mail-key').value.trim() : '',
        publicUrl: $('activation-public-url') ? $('activation-public-url').value.trim() : '',
        decisionSecret: $('activation-decision-secret') ? $('activation-decision-secret').value.trim() : '',
      };
      saveBtn.disabled = true;
      try {
        const data = await api('/api/admin/config', { method: 'PUT', body });
        state.integration = data || {};
        renderIntegration();
        const key = $('activation-mail-key');
        if (key) key.value = '';
        toast('حُفظت إعدادات التكامل.', 'success');
      } catch (error) {
        toast(error.message || 'تعذر حفظ الإعدادات.', 'error');
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  const testBtn = $('integration-test-webhook');
  if (testBtn) {
    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      try {
        const body = {
          webhookUrl: $('activation-webhook-input') ? $('activation-webhook-input').value.trim() : '',
          mailProvider: $('activation-mail-provider') ? $('activation-mail-provider').value : '',
          mailFrom: $('activation-mail-from') ? $('activation-mail-from').value.trim() : '',
          mailApiKey: $('activation-mail-key') ? $('activation-mail-key').value.trim() : '',
          publicUrl: $('activation-public-url') ? $('activation-public-url').value.trim() : '',
          decisionSecret: $('activation-decision-secret') ? $('activation-decision-secret').value.trim() : '',
          testWebhook: true,
        };
        const data = await api('/api/admin/config', { method: 'PUT', body });
        state.integration = data || {};
        renderIntegration();
        const key = $('activation-mail-key');
        if (key) key.value = '';
        if (data && data.test && data.test.ok) toast('وصلت رسالة التجربة إلى Discord.', 'success');
        else toast('فشل إرسال التجربة: ' + ((data && data.test && data.test.error) || 'راجع الرابط.'), 'error');
      } catch (error) {
        toast(error.message || 'تعذر إرسال التجربة.', 'error');
      } finally {
        testBtn.disabled = false;
      }
    });
  }
}

function bindActivationFormEditor() {
  const host = $('activation-form-editor');
  const addPart = $('add-form-part');
  const titleInput = $('activation-form-title-field');
  const noteInput = $('activation-form-note-field');

  const findPart = (element) => {
    const partEl = element.closest('[data-part]');
    if (!partEl) return { part: null, index: -1 };
    const parts = state.draft.activation.form.parts;
    const index = parts.findIndex((entry) => entry.id === partEl.dataset.part);
    return { part: index === -1 ? null : parts[index], index };
  };

  if (titleInput) {
    titleInput.addEventListener('input', () => {
      state.draft.activation.form.title = titleInput.value;
      markDirty();
    });
  }
  if (noteInput) {
    noteInput.addEventListener('input', () => {
      state.draft.activation.form.note = noteInput.value;
      markDirty();
    });
  }
  if (addPart) {
    addPart.addEventListener('click', () => {
      state.draft.activation.form.parts.push({
        id: newId(),
        title: 'جزء جديد',
        note: '',
        questions: [newQuestion()],
      });
      renderActivation();
      markDirty();
      const nodes = host ? host.querySelectorAll('[data-part-field="title"]') : [];
      if (nodes.length) nodes[nodes.length - 1].focus();
    });
  }
  if (!host) return;

  host.addEventListener('input', (event) => {
    const field = event.target.closest('[data-part-field]');
    if (field) {
      const { part } = findPart(field);
      if (!part) return;
      part[field.dataset.partField] = field.value;
      const head = field.closest('[data-part]').querySelector('.item-head strong');
      if (head) head.textContent = part.title || 'جزء جديد';
      markDirty();
      return;
    }

    const questionField = event.target.closest('[data-question-field]');
    if (questionField) {
      const card = questionField.closest('[data-question]');
      const { part } = findPart(questionField);
      const question = part && (part.questions || []).find((entry) => entry.id === card.dataset.question);
      if (!question) return;
      const key = questionField.dataset.questionField;
      if (key === 'required') {
        question.required = questionField.checked;
      } else {
        question[key] = questionField.value;
      }
      const head = card.querySelector('.item-head strong');
      if (head) head.textContent = question.label || 'سؤال جديد';
      markDirty();
    }
  });

  host.addEventListener('change', (event) => {
    const select = event.target.closest('[data-question-field="type"]');
    if (!select) return;
    const card = select.closest('[data-question]');
    const { part } = findPart(select);
    const question = part && (part.questions || []).find((entry) => entry.id === card.dataset.question);
    if (!question) return;
    question.type = select.value;
    markDirty();
    renderActivation();
  });

  host.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    const { part } = findPart(button);

    if (action === 'question-add' && part) {
      part.questions = part.questions || [];
      if (part.questions.length >= 30) {
        toast('الحد الأقصى 30 سؤالاً في النموذج.', 'error');
        return;
      }
      part.questions.push(newQuestion());
      renderActivation();
      markDirty();
      return;
    }

    if (action === 'part-delete' && part) {
      if (state.draft.activation.form.parts.length <= 1) {
        toast('يجب أن يبقى جزء واحد على الأقل.', 'error');
        return;
      }
      const ok = await confirmDialog('حذف الجزء «' + (part.title || 'بدون عنوان') + '» وكل أسئلته؟', 'حذف');
      if (!ok) return;
      const parts = state.draft.activation.form.parts;
      const index = parts.findIndex((entry) => entry.id === part.id);
      if (index !== -1) parts.splice(index, 1);
      renderActivation();
      markDirty();
      return;
    }

    const card = button.closest('[data-question]');
    if (!card || !part) return;
    const questions = part.questions || [];
    const index = questions.findIndex((entry) => entry.id === card.dataset.question);
    if (index === -1) return;

    if (action === 'question-up' && index > 0) {
      const swap = questions[index - 1];
      questions[index - 1] = questions[index];
      questions[index] = swap;
      renderActivation();
      markDirty();
      return;
    }
    if (action === 'question-down' && index < questions.length - 1) {
      const swap = questions[index + 1];
      questions[index + 1] = questions[index];
      questions[index] = swap;
      renderActivation();
      markDirty();
      return;
    }
    if (action === 'question-delete') {
      if (questions.length <= 1) {
        toast('لا يمكن حذف آخر سؤال في الجزء — احذف الجزء أو أبقِ سؤالاً واحداً.', 'error');
        return;
      }
      questions.splice(index, 1);
      renderActivation();
      markDirty();
    }
  });
}

function bindActivationEditor() {
  const host = $('activation-buttons-editor');
  if (!host) return;

  host.addEventListener('input', (event) => {
    const input = event.target.closest('[data-act-field]');
    if (!input) return;
    const card = input.closest('[data-act]');
    const item = state.draft.activation.buttons.find((entry) => entry.id === card.dataset.act);
    if (!item) return;
    item[input.dataset.actField] = input.value;
    const title = card.querySelector('[data-act-title]');
    if (title) title.textContent = item.label || 'زر جديد';
    markDirty();
  });

  host.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const card = button.closest('[data-act]');
    const list = state.draft.activation.buttons;
    const index = list.findIndex((entry) => entry.id === card.dataset.act);
    if (index === -1) return;
    const action = button.dataset.action;

    if (action === 'act-up' && index > 0) {
      const swap = list[index - 1];
      list[index - 1] = list[index];
      list[index] = swap;
      renderActivation();
      markDirty();
      return;
    }
    if (action === 'act-down' && index < list.length - 1) {
      const swap = list[index + 1];
      list[index + 1] = list[index];
      list[index] = swap;
      renderActivation();
      markDirty();
      return;
    }
    if (action === 'act-delete') {
      const ok = await confirmDialog('حذف الزر «' + (list[index].label || 'بدون نص') + '»؟', 'حذف');
      if (!ok) return;
      list.splice(index, 1);
      renderActivation();
      markDirty();
    }
  });
}

/* ---------- editing: rules groups ---------- */

function bindRuleGroups() {
  const bar = $('rules-groups');
  if (bar) {
    bar.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-group-tab]');
      if (!chip) return;
      state.activeGroup = chip.dataset.groupTab;
      renderRules();
    });
  }

  const editor = $('rules-group-editor');
  if (editor) {
    editor.addEventListener('input', (event) => {
      const group = activeRuleGroup();
      if (!group) return;
      if (event.target.matches('[data-group-title]')) {
        group.title = event.target.value;
        renderRuleGroups();
        markDirty();
        return;
      }
      if (event.target.matches('[data-group-desc]')) {
        group.description = event.target.value;
        markDirty();
      }
    });

    editor.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      const list = ruleGroups();
      const index = list.findIndex((group) => group.id === state.activeGroup);
      if (index === -1) return;
      const action = button.dataset.action;

      if (action === 'group-up' && index > 0) {
        list[index - 1] = list.splice(index, 1, list[index - 1])[0];
        renderRules();
        markDirty();
        return;
      }
      if (action === 'group-down' && index < list.length - 1) {
        list[index + 1] = list.splice(index, 1, list[index + 1])[0];
        renderRules();
        markDirty();
        return;
      }
      if (action === 'group-delete') {
        if (list.length === 1) {
          toast('لا يمكن حذف القائمة الأخيرة. أبقِ قائمة واحدة على الأقل.', 'error');
          return;
        }
        const ok = await confirmDialog(
          'حذف قائمة «' + (list[index].title || 'بدون عنوان') + '» وكل فئاتها وقوانينها؟ لا يمكن التراجع قبل الحفظ.',
          'حذف القائمة'
        );
        if (!ok) return;
        list.splice(index, 1);
        state.activeGroup = list[0] ? list[0].id : null;
        renderRules();
        markDirty();
      }
    });
  }

  const addGroup = $('add-rule-group');
  if (addGroup) {
    addGroup.addEventListener('click', () => {
      const list = ruleGroups();
      const group = { id: newId(), title: '', description: '', categories: [] };
      list.push(group);
      state.activeGroup = group.id;
      renderRules();
      markDirty();
      const input = document.querySelector('[data-group-title]');
      if (input) input.focus();
    });
  }
}

/* ---------- editing: sections ---------- */

function findSectionItem(element) {
  const row = element.closest('[data-section-item]');
  if (!row) return null;
  return state.draft.sections.items.find((item) => item.id === row.dataset.sectionItem) || null;
}

function findSectionBlock(element) {
  const item = findSectionItem(element);
  const blockEl = element.closest('[data-block]');
  if (!item || !blockEl) return { item: null, block: null };
  const block = (item.blocks || []).find((entry) => entry.id === blockEl.dataset.block) || null;
  return { item, block };
}

function newBlock(type) {
  if (type === 'list') return { id: newId(), type: 'list', items: [''] };
  if (type === 'cards') {
    return {
      id: newId(),
      type: 'cards',
      cards: [{ id: newId(), title: '', text: '', imageUrl: '' }],
    };
  }
  return { id: newId(), type: 'text', text: '' };
}

function bindSectionsEditor() {
  const host = $('sections-editor');
  if (!host) return;

  host.addEventListener('input', (event) => {
    const target = event.target;

    if (target.matches('[data-section-label]')) {
      const item = findSectionItem(target);
      if (item) {
        item.label = target.value;
        markDirty();
        updatePreview();
      }
      return;
    }

    if (target.matches('[data-page-title]') || target.matches('[data-page-desc]')) {
      const item = findSectionItem(target);
      if (!item) return;
      if (target.matches('[data-page-title]')) item.title = target.value;
      else item.description = target.value;
      markDirty();
      return;
    }

    if (target.matches('[data-block-text]')) {
      const { block } = findSectionBlock(target);
      if (block) {
        block.text = target.value;
        markDirty();
      }
      return;
    }

    if (target.matches('[data-block-list]')) {
      const { block } = findSectionBlock(target);
      if (block) {
        block.items = target.value.split(NEWLINE).map((line) => line.trim()).filter(Boolean);
        markDirty();
      }
      return;
    }

    if (target.matches('[data-card-field]')) {
      const { block } = findSectionBlock(target);
      const cardEl = target.closest('[data-card]');
      if (!block || !cardEl) return;
      const card = (block.cards || []).find((entry) => entry.id === cardEl.dataset.card);
      if (card) {
        card[target.dataset.cardField] = target.value;
        markDirty();
      }
    }
  });

  host.addEventListener('change', async (event) => {
    const target = event.target;

    if (target.matches('[data-section-visible]')) {
      const item = findSectionItem(target);
      if (!item) return;
      item.visible = item.id === 'home' ? true : target.checked;
      renderSections();
      updatePreview();
      markDirty();
      return;
    }

    if (target.matches('[data-card-upload]')) {
      const file = target.files && target.files[0];
      if (!file) return;
      const { block } = findSectionBlock(target);
      const cardEl = target.closest('[data-card]');
      if (!block || !cardEl) return;
      const card = (block.cards || []).find((entry) => entry.id === cardEl.dataset.card);
      if (!card) return;

      state.uploading += 1;
      updateSaveUi();
      target.disabled = true;
      try {
        card.imageUrl = await uploadFile(file);
        const preview = cardEl.querySelector('[data-card-preview]');
        if (preview) {
          preview.src = assetUrl(card.imageUrl);
          preview.hidden = false;
        }
        markDirty();
        toast('تم رفع الصورة. لا تنسَ الضغط على «حفظ».', 'success');
      } catch (error) {
        toast(error.message || 'تعذر رفع الصورة.', 'error');
      } finally {
        state.uploading -= 1;
        target.disabled = false;
        target.value = '';
        updateSaveUi();
      }
    }
  });

  host.addEventListener('click', async (event) => {
    const addBlock = event.target.closest('[data-add-block]');
    if (addBlock) {
      const item = findSectionItem(addBlock);
      if (!item) return;
      if ((item.blocks || []).length >= 20) {
        toast('الحد الأقصى 20 بلوك لكل صفحة.', 'error');
        return;
      }
      item.blocks.push(newBlock(addBlock.dataset.addBlock));
      renderSections();
      markDirty();
      return;
    }

    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;

    if (action === 'section-up' || action === 'section-down' || action === 'section-delete' || action === 'section-edit') {
      const items = state.draft.sections.items;
      const index = items.findIndex((item) => item.id === button.closest('[data-section-item]').dataset.sectionItem);
      if (index === -1) return;

      if (action === 'section-edit') {
        state.expandedSection = state.expandedSection === items[index].id ? null : items[index].id;
        renderSections();
        return;
      }

      if (action === 'section-up' && index > 0) {
        items[index - 1] = items.splice(index, 1, items[index - 1])[0];
        renderSections();
        updatePreview();
        markDirty();
        return;
      }
      if (action === 'section-down' && index < items.length - 1) {
        items[index + 1] = items.splice(index, 1, items[index + 1])[0];
        renderSections();
        updatePreview();
        markDirty();
        return;
      }
      if (action === 'section-delete') {
        const ok = await confirmDialog(
          'حذف صفحة «' + (items[index].title || items[index].label || 'بدون عنوان') + '» وكل محتواها؟ لا يمكن التراجع قبل الحفظ.',
          'حذف الصفحة'
        );
        if (!ok) return;
        items.splice(index, 1);
        if (state.expandedSection === button.closest('[data-section-item]').dataset.sectionItem) {
          state.expandedSection = null;
        }
        renderSections();
        updatePreview();
        markDirty();
      }
      return;
    }

    const { item, block } = findSectionBlock(button);
    if (!item || !block) return;

    if (action === 'block-up' || action === 'block-down' || action === 'block-delete') {
      const blocks = item.blocks;
      const index = blocks.findIndex((entry) => entry.id === block.id);
      if (action === 'block-up' && index > 0) {
        blocks[index - 1] = blocks.splice(index, 1, blocks[index - 1])[0];
      } else if (action === 'block-down' && index < blocks.length - 1) {
        blocks[index + 1] = blocks.splice(index, 1, blocks[index + 1])[0];
      } else if (action === 'block-delete') {
        const ok = await confirmDialog('حذف هذا البلوك من الصفحة؟', 'حذف البلوك');
        if (!ok) return;
        blocks.splice(index, 1);
      } else {
        return;
      }
      renderSections();
      markDirty();
      return;
    }

    if (action === 'card-add') {
      block.cards = Array.isArray(block.cards) ? block.cards : [];
      if (block.cards.length >= 12) {
        toast('الحد الأقصى 12 بطاقة لكل بلوك.', 'error');
        return;
      }
      block.cards.push({ id: newId(), title: '', text: '', imageUrl: '' });
      renderSections();
      markDirty();
      return;
    }

    const cardEl = button.closest('[data-card]');
    if (!cardEl) return;
    const cards = block.cards || [];
    const cardIndex = cards.findIndex((entry) => entry.id === cardEl.dataset.card);
    if (cardIndex === -1) return;

    if (action === 'card-up' && cardIndex > 0) {
      cards[cardIndex - 1] = cards.splice(cardIndex, 1, cards[cardIndex - 1])[0];
    } else if (action === 'card-down' && cardIndex < cards.length - 1) {
      cards[cardIndex + 1] = cards.splice(cardIndex, 1, cards[cardIndex + 1])[0];
    } else if (action === 'card-delete') {
      const ok = await confirmDialog('حذف هذه البطاقة؟', 'حذف البطاقة');
      if (!ok) return;
      cards.splice(cardIndex, 1);
    } else {
      return;
    }
    renderSections();
    markDirty();
  });

  const addSection = $('add-custom-section');
  if (addSection) {
    addSection.addEventListener('click', () => {
      const items = state.draft.sections.items;
      const customCount = items.filter((item) => item.kind === 'custom').length;
      if (customCount >= 10) {
        toast('الحد الأقصى 10 صفحات مخصصة.', 'error');
        return;
      }
      const id = newId();
      items.push({
        id,
        kind: 'custom',
        label: 'قسم جديد',
        visible: true,
        title: 'قسم جديد',
        description: '',
        banner: normalizeBanner({ height: 'medium' }),
        blocks: [{ id: newId(), type: 'text', text: '' }],
      });
      state.expandedSection = id;
      renderSections();
      renderBanners();
      updatePreview();
      markDirty();
      const row = host.querySelector('[data-section-item="' + id + '"]');
      const input = row ? row.querySelector('[data-section-label]') : null;
      if (input) input.focus();
    });
  }
}

/* ---------- static bindings ---------- */

/* Same reveal + Caps Lock helpers as the public login, reused for every
   password input in the dashboard. */
const passwordRevealTimers = new WeakMap();

function setPasswordVisible(field, visible) {
  if (!field) return;
  const wrapper = field.closest('.password-field');
  const toggle = wrapper ? wrapper.querySelector('.pw-toggle') : null;
  field.type = visible ? 'text' : 'password';
  if (toggle) {
    toggle.setAttribute('aria-pressed', visible ? 'true' : 'false');
    const label = visible ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور';
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('title', label);
  }
}

function hidePasswordField(field) {
  if (!field) return;
  setPasswordVisible(field, false);
  const timer = passwordRevealTimers.get(field);
  if (timer) {
    clearTimeout(timer);
    passwordRevealTimers.delete(field);
  }
}

function bindPasswordInputs() {
  document.querySelectorAll('.password-field input[type="password"], .pw-toggle').forEach((node) => {
    const field = node.matches('input') ? node : document.getElementById(node.dataset.passwordToggle);
    if (!field || field.dataset.pwBound === '1') return;
    field.dataset.pwBound = '1';
    const wrapper = field.closest('.password-field');
    const toggle = wrapper ? wrapper.querySelector('.pw-toggle') : null;
    const capsHint = wrapper
      ? (wrapper.parentElement && wrapper.parentElement.querySelector('[data-caps-hint]'))
      : null;

    if (toggle) {
      toggle.addEventListener('click', () => {
        const visible = field.type !== 'text';
        setPasswordVisible(field, visible);
        field.focus({ preventScroll: true });
        const existing = passwordRevealTimers.get(field);
        if (existing) clearTimeout(existing);
        if (visible) passwordRevealTimers.set(field, setTimeout(() => hidePasswordField(field), 15000));
      });
    }

    const syncCaps = (event) => {
      if (!capsHint) return;
      let on = false;
      try {
        on = Boolean(event.getModifierState && event.getModifierState('CapsLock'));
      } catch {
        on = false;
      }
      capsHint.hidden = !on;
    };
    field.addEventListener('keydown', syncCaps);
    field.addEventListener('keyup', syncCaps);
    field.addEventListener('blur', () => {
      if (capsHint) capsHint.hidden = true;
    });
  });
}

function bindStatic() {
  bindPasswordInputs();
  document.querySelectorAll('.admin-tab').forEach((tab) => {
    tab.addEventListener('click', () => setTab(tab.dataset.tab));
  });

  const saveBtn = $('save-btn');
  if (saveBtn) saveBtn.addEventListener('click', save);

  const logoutBtn = $('logout-btn');
  if (logoutBtn) logoutBtn.addEventListener('click', logout);

  const loginForm = $('admin-login-form');
  if (loginForm) loginForm.addEventListener('submit', submitLogin);

  const resetPassword = $('admin-reset-password');
  if (resetPassword) resetPassword.addEventListener('click', requestPasswordReset);
  const recoveryForm = $('admin-recovery-form');
  if (recoveryForm) recoveryForm.addEventListener('submit', submitRecovery);

  const passwordForm = $('password-form');
  if (passwordForm) passwordForm.addEventListener('submit', changePassword);

  const confirmOk = $('confirm-ok');
  if (confirmOk) confirmOk.addEventListener('click', () => resolveConfirm(true));
  const confirmCancel = $('confirm-cancel');
  if (confirmCancel) confirmCancel.addEventListener('click', () => resolveConfirm(false));
  const confirmModal = $('confirm-modal');
  if (confirmModal) {
    confirmModal.addEventListener('click', (event) => {
      if (event.target === confirmModal) resolveConfirm(false);
    });
  }

  const restoreAccept = $('restore-accept');
  if (restoreAccept) {
    restoreAccept.addEventListener('click', () => {
      if (state.pendingDraft) {
        state.draft = clone(state.pendingDraft);
        normalizeDraft();
        renderAll();
        markDirty();
        toast('تمت استعادة المسودة غير المحفوظة.', 'success');
      }
      state.pendingDraft = null;
      $('restore-modal').hidden = true;
    });
  }
  const restoreDiscard = $('restore-discard');
  if (restoreDiscard) {
    restoreDiscard.addEventListener('click', () => {
      state.pendingDraft = null;
      clearDraft();
      $('restore-modal').hidden = true;
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const confirmModal = $('confirm-modal');
    if (confirmModal && !confirmModal.hidden) resolveConfirm(false);
  });

  document.addEventListener('input', (event) => {
    const field = event.target.closest('[data-field]');
    if (field) {
      setPath(state.draft, field.dataset.field, field.value);
      markDirty();
      if (field.dataset.field === 'general.siteName') {
        const brand = $('admin-site-name');
        if (brand) brand.textContent = field.value || 'The Realm Cfw';
      }
      if (field.dataset.field === 'general.description' || field.dataset.field === 'general.siteName') {
        updatePreview();
      }
      if (field.dataset.field === 'general.bannerUrl') {
        syncHomeBannerInDraft();
        const preview = $('general-banner-preview');
        if (preview) setPreviewImage(preview, field.value);
        renderBanners();
      }
      return;
    }

    const text = event.target.closest('[data-text]');
    if (text) {
      state.draft.customization.texts[text.dataset.text] = text.value;
      markDirty();
      updatePreview();
      return;
    }

    if (event.target.matches('[data-color]')) {
      const key = event.target.dataset.color;
      const value = event.target.value;
      if (!isValidHex(value)) return;
      state.draft.customization.colors[key] = value;
      const hex = document.querySelector('[data-hex="' + key + '"]');
      if (hex) hex.value = value;
      markDirty();
      updatePreview();
      return;
    }

    if (event.target.matches('[data-hex]')) {
      const key = event.target.dataset.hex;
      const value = event.target.value.trim();
      if (!isValidHex(value)) return;
      state.draft.customization.colors[key] = value.toLowerCase();
      const color = document.querySelector('[data-color="' + key + '"]');
      if (color) color.value = value.toLowerCase();
      markDirty();
      updatePreview();
    }
  });

  document.addEventListener('change', (event) => {
    if (event.target.matches('[data-fontsize]')) {
      state.draft.customization.fontSize = event.target.value;
      markDirty();
      updatePreview();
    }
  });

  const addCategory = $('add-rule-category');
  if (addCategory) {
    addCategory.addEventListener('click', () => {
      let group = activeRuleGroup();
      if (!group) {
        toast('أضف قائمة قوانين أولاً.', 'error');
        return;
      }
      group.categories.push({ id: newId(), title: '', laws: [] });
      renderRules();
      markDirty();
      focusLast($('rules-editor'), '[data-cat-title]');
    });
  }

  const addProduct = $('add-product');
  if (addProduct) {
    addProduct.addEventListener('click', () => {
      state.draft.store.push({ id: newId(), name: '', description: '', price: '', purchaseUrl: '', imageUrl: '' });
      renderStore();
      markDirty();
      focusLast($('store-editor'), '[data-item-field="name"]');
    });
  }

  const addServer = $('add-server');
  if (addServer) {
    addServer.addEventListener('click', () => {
      state.draft.servers.push({ id: newId(), name: '', description: '', ip: '', connectUrl: '', imageUrl: '' });
      renderServers();
      markDirty();
      focusLast($('servers-editor'), '[data-item-field="name"]');
    });
  }

  const addFounder = $('add-founder');
  if (addFounder) {
    addFounder.addEventListener('click', () => {
      state.draft.founders.push({ id: newId(), name: '', role: '', discordUsername: '', avatarUrl: '' });
      renderFounders();
      markDirty();
      focusLast($('founders-editor'), '[data-item-field="name"]');
    });
  }

  const addActivation = $('add-activation-button');
  if (addActivation) {
    addActivation.addEventListener('click', () => {
      state.draft.activation.buttons.push({ id: newId(), label: '', url: '' });
      renderActivation();
      markDirty();
      focusLast($('activation-buttons-editor'), '[data-act-field="label"]');
    });
  }

  const logoFile = $('general-logo-file');
  if (logoFile) {
    logoFile.addEventListener('change', () => {
      const file = logoFile.files && logoFile.files[0];
      if (file) uploadGeneral(file, 'general.logoUrl', 'general-logo-preview', 'general-logo-status', logoFile);
    });
  }

  const bannerFile = $('general-banner-file');
  if (bannerFile) {
    bannerFile.addEventListener('change', () => {
      const file = bannerFile.files && bannerFile.files[0];
      if (file) uploadGeneral(file, 'general.bannerUrl', 'general-banner-preview', 'general-banner-status', bannerFile);
    });
  }

  const logoRemove = $('general-logo-remove');
  if (logoRemove) {
    logoRemove.addEventListener('click', () => {
      setPath(state.draft, 'general.logoUrl', '');
      setPreviewImage($('general-logo-preview'), '');
      markDirty();
    });
  }

  const bannerRemove = $('general-banner-remove');
  if (bannerRemove) {
    bannerRemove.addEventListener('click', () => {
      setPath(state.draft, 'general.bannerUrl', '');
      setPreviewImage($('general-banner-preview'), '');
      syncHomeBannerInDraft();
      renderBanners();
      markDirty();
    });
  }

  window.addEventListener('beforeunload', (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });

  bindRulesEditor();
  bindRuleGroups();
  bindSectionsEditor();
  bindBannerEditor();
  bindTypographyEditor();
  bindItemsEditor('store-editor');
  bindItemsEditor('servers-editor');
  bindItemsEditor('founders-editor');
  bindActivationEditor();
  bindActivationFormEditor();
  bindIntegrationEditor();
  bindApplicationsPanel();
}
  bindAdminUsersPanel();

/* ---------- screens ---------- */

function showLogin() {
  const loading = $('admin-loading');
  if (loading) loading.hidden = true;
  const login = $('admin-login');
  if (login) login.hidden = false;
  const recovery = $('admin-recovery');
  if (recovery) recovery.hidden = true;
  const app = $('admin-app');
  if (app) app.hidden = true;
  const input = $('admin-login-email');
  if (input) {
    setTimeout(() => input.focus(), 40);
  }
}

function showRecovery() {
  const loading = $('admin-loading');
  if (loading) loading.hidden = true;
  const login = $('admin-login');
  if (login) login.hidden = true;
  const app = $('admin-app');
  if (app) app.hidden = true;
  const recovery = $('admin-recovery');
  if (recovery) recovery.hidden = false;
  const input = $('recovery-password');
  if (input) setTimeout(() => input.focus(), 40);
}

function setTab(name) {
  state.activeTab = name;
  if (name === 'applications') {
    loadIntegration();
    loadApplications();
  }
  if (name === 'users') loadAdminUsers();
  document.querySelectorAll('.admin-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.tab === name);
  });
  document.querySelectorAll('.admin-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.dataset.panel === name);
  });
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------- login and password ---------- */

async function submitLogin(event) {
  event.preventDefault();
  const emailInput = $('admin-login-email');
  const input = $('admin-login-password');
  const errorBox = $('admin-login-error');
  const button = $('admin-login-submit');
  const email = emailInput ? emailInput.value.trim() : '';
  const password = input ? input.value : '';
  const client = cloudClient();

  if (errorBox) errorBox.hidden = true;
  if (!client) {
    if (errorBox) { errorBox.textContent = 'إعداد Supabase غير متوفر في هذه النسخة.'; errorBox.hidden = false; }
    return;
  }
  if (!email || !password) {
    if (errorBox) { errorBox.textContent = 'أدخل البريد وكلمة المرور أولاً.'; errorBox.hidden = false; }
    return;
  }

  if (button) { button.disabled = true; button.textContent = 'جارٍ التحقق…'; }
  try {
    const { error } = await client.auth.signInWithPassword({ email, password });
    if (error) {
      if (errorBox) { errorBox.textContent = error.message || 'تعذر تسجيل الدخول.'; errorBox.hidden = false; }
      if (input) { input.value = ''; input.focus(); }
      return;
    }
    await enterApp();
  } catch {
    if (errorBox) { errorBox.textContent = 'تعذر الاتصال بـ Supabase. تحقق من اتصالك.'; errorBox.hidden = false; }
  } finally {
    if (button) { button.disabled = false; button.textContent = 'دخول'; }
  }
}

async function requestPasswordReset() {
  const emailInput = $('admin-login-email');
  const errorBox = $('admin-login-error');
  const email = emailInput ? emailInput.value.trim() : '';
  if (!email) {
    if (errorBox) { errorBox.textContent = 'أدخل بريد الإدارة أولاً.'; errorBox.hidden = false; }
    return;
  }
  const client = cloudClient();
  if (!client) return;
  const { error } = await client.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin + withBase('/admin.html'),
  });
  if (errorBox) {
    errorBox.textContent = error ? error.message : 'أُرسل رابط الاستعادة إلى البريد.';
    errorBox.hidden = false;
  }
}

async function submitRecovery(event) {
  event.preventDefault();
  const passwordInput = $('recovery-password');
  const confirmInput = $('recovery-confirm');
  const errorBox = $('admin-recovery-error');
  const button = $('admin-recovery-submit');
  const password = passwordInput ? passwordInput.value : '';
  const confirmation = confirmInput ? confirmInput.value : '';
  if (password.length < 8) {
    if (errorBox) { errorBox.textContent = 'كلمة المرور يجب ألا تقل عن 8 أحرف.'; errorBox.hidden = false; }
    return;
  }
  if (password !== confirmation) {
    if (errorBox) { errorBox.textContent = 'تأكيد كلمة المرور غير مطابق.'; errorBox.hidden = false; }
    return;
  }
  const client = cloudClient();
  if (!client) return;
  if (button) { button.disabled = true; button.textContent = 'جارٍ الحفظ…'; }
  const { error } = await client.auth.updateUser({ password });
  if (error) {
    if (errorBox) { errorBox.textContent = error.message || 'تعذر تحديث كلمة المرور.'; errorBox.hidden = false; }
  } else {
    await client.auth.signOut({ scope: 'global' }).catch(() => {});
    window.location.assign(withBase('/admin.html'));
  }
  if (button) { button.disabled = false; button.textContent = 'حفظ كلمة المرور'; }
}

async function enterApp() {
  const identity = await api('/api/admin/me');
  state.permissions = Array.isArray(identity.admin?.permissions) ? identity.admin.permissions : [];
  state.userEmail = identity.admin?.email || '';
  state.defaultPassword = false;

  let contentPayload = null;
  if (hasPermission('content.read')) contentPayload = await api('/api/admin/content');
  if (contentPayload) {
    state.saved = clone(contentPayload.content);
    state.draft = clone(contentPayload.content);
    state.revision = contentPayload.revision;
    state.dirty = false;
    normalizeDraft();
  } else {
    state.saved = {};
    state.draft = {};
    state.revision = 0;
    state.dirty = false;
  }

  const loading = $('admin-loading');
  if (loading) loading.hidden = true;
  const login = $('admin-login');
  if (login) login.hidden = true;
  const recovery = $('admin-recovery');
  if (recovery) recovery.hidden = true;
  const app = $('admin-app');
  if (app) app.hidden = false;

  applyPermissions();
  setTab(state.activeTab || (hasPermission('content.read') ? 'general' : hasPermission('applications.read') ? 'applications' : 'users'));
  if (contentPayload) {
    renderAll();
    updateSaveUi();
    offerDraftRestore();
  }
}

function hasPermission(permission) {
  return state.permissions.includes(permission);
}

function applyPermissions() {
  const contentPermission = hasPermission('content.read');
  const applicationsPermission = hasPermission('applications.read') || hasPermission('integrations.read');
  const usersPermission = hasPermission('admins.manage');
  document.querySelectorAll('.admin-tab').forEach((tab) => {
    if (['general', 'rules', 'store', 'servers', 'founders', 'activation', 'customization'].includes(tab.dataset.tab)) tab.hidden = !contentPermission;
    if (tab.dataset.tab === 'applications') tab.hidden = !applicationsPermission;
    if (tab.dataset.tab === 'users') tab.hidden = !usersPermission;
  });
  const save = $('save-btn');
  if (save) save.hidden = !hasPermission('content.write');
  const integrationSave = $('integration-save');
  if (integrationSave) integrationSave.disabled = !hasPermission('integrations.write');
  const integrationTest = $('integration-test-webhook');
  if (integrationTest) integrationTest.disabled = !hasPermission('integrations.write');
  const invite = $('admin-user-invite');
  if (invite) invite.disabled = !usersPermission;
  const passwordForm = $('password-form');
  if (passwordForm) passwordForm.hidden = false;
}

async function changePassword(event) {
  event.preventDefault();
  const current = $('current-password');
  const next = $('new-password');
  const confirmation = $('confirm-password');
  const button = $('password-submit');

  const currentValue = current ? current.value : '';
  const nextValue = next ? next.value : '';
  const confirmationValue = confirmation ? confirmation.value : '';

  if (nextValue.length < 8) {
    toast('كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف.', 'error');
    return;
  }
  if (nextValue !== confirmationValue) {
    toast('تأكيد كلمة المرور غير مطابق.', 'error');
    return;
  }

  if (button) {
    button.disabled = true;
    button.textContent = 'جارٍ التغيير…';
  }

  try {
    const client = cloudClient();
    if (!client || !state.userEmail) throw new Error('تعذر التحقق من جلسة الحساب.');
    const { error: authError } = await client.auth.signInWithPassword({ email: state.userEmail, password: currentValue });
    if (authError) throw new Error(authError.message || 'كلمة المرور الحالية غير صحيحة.');
    const { error: updateError } = await client.auth.updateUser({ password: nextValue });
    if (updateError) throw new Error(updateError.message || 'تعذر تحديث كلمة المرور.');
    await client.auth.signOut({ scope: 'global' }).catch(() => {});
    clearDraft();
    toast('تم تغيير كلمة المرور. سجّل الدخول من جديد.', 'success');
    setTimeout(() => window.location.assign(withBase('/admin.html')), 800);
  } catch (error) {
    toast(error.message || 'تعذر تغيير كلمة المرور.', 'error');
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = 'تغيير كلمة المرور';
    }
  }
}

async function logout() {
  if (state.dirty) {
    const ok = await confirmDialog('لديك تغييرات غير محفوظة. تسجيل الخروج سيتجاهلها. هل تريد المتابعة؟', 'تسجيل الخروج');
    if (!ok) return;
  }
  try {
    await cloudClient()?.auth.signOut({ scope: 'local' });
  } catch {
    /* logout is best-effort */
  }
  clearDraft();
  state.dirty = false;
  window.location.assign(withBase('/'));
}

/* ---------- boot ---------- */

async function start() {
  bindStatic();
  const client = cloudClient();
  if (!client) {
    showLogin();
    toast('إعداد Supabase غير متوفر في هذه النسخة.', 'error');
    return;
  }

  client.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') {
      state.recoveryMode = true;
      showRecovery();
      return;
    }
    if (event === 'TOKEN_REFRESHED' && !session) showLogin();
  });

  try {
    const { data } = await client.auth.getSession();
    if (!data.session) {
      showLogin();
      return;
    }
    await enterApp();
  } catch {
    showLogin();
    toast('تعذر الاتصال بـ Supabase. تحقق من اتصالك.', 'error');
  }
}

document.addEventListener('DOMContentLoaded', start);
