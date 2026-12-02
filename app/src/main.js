/* The Realm Cfw — public site renderer.
   Content is served by the admin backend (or embedded as a build snapshot). */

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

const FONT_STACKS = {
  Cairo: "'Cairo', sans-serif",
  Tajawal: "'Tajawal', 'Cairo', sans-serif",
  Almarai: "'Almarai', 'Cairo', sans-serif",
  'Noto Kufi Arabic': "'Noto Kufi Arabic', 'Cairo', sans-serif",
  'Readex Pro': "'Readex Pro', 'Cairo', sans-serif",
  Changa: "'Changa', 'Cairo', sans-serif",
};

const DEFAULT_LABELS = {
  home: 'الرئيسية',
  rules: 'القوانين',
  store: 'المتجر',
  jobs: 'تقديم وظائف',
  servers: 'السيرفرات',
  members: 'المؤسسين',
  activation: 'التفعيل',
};

let sectionIds = Object.keys(DEFAULT_LABELS);
let dropdownDocumentBound = false;

const state = {
  site: null,
  sessionChecked: false,
  authenticated: false,
  toastTimer: null,
};

/* ---------- small helpers ---------- */

function byId(id) {
  return document.getElementById(id);
}

function text(id, value) {
  const el = byId(id);
  if (el) el.textContent = value == null ? '' : String(value);
}

function setDescription(id, value) {
  const el = byId(id);
  if (!el) return;
  const hasValue = typeof value === 'string' && value.trim().length > 0;
  el.textContent = hasValue ? value : '';
  el.hidden = !hasValue;
}

function safeLink(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return '';
}

function assetUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^data:/i.test(trimmed)) return '';
  if (trimmed.startsWith('/')) return withBase(trimmed);
  return withBase('/' + trimmed.replace(/^\.?\//, ''));
}

function setImage(el, url, fallbackAlt) {
  if (!el) return;
  const safe = assetUrl(url);
  if (safe) {
    el.src = safe;
    el.alt = fallbackAlt || '';
    el.hidden = false;
  } else {
    el.removeAttribute('src');
    el.alt = '';
    el.hidden = true;
  }
}

function setLink(el, value) {
  if (!el) return;
  const safe = safeLink(value);
  if (safe) {
    el.href = safe;
    el.target = '_blank';
    el.rel = 'noopener noreferrer';
    el.removeAttribute('aria-disabled');
    delete el.dataset.unavailable;
  } else {
    el.removeAttribute('href');
    el.setAttribute('aria-disabled', 'true');
    el.dataset.unavailable = '1';
  }
}

function isValidHex(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function rgbToHex(r, g, b) {
  const clamp = (value) => Math.max(0, Math.min(255, Math.round(value)));
  return '#' + [clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

function mixHex(a, b, weight) {
  if (!isValidHex(a) || !isValidHex(b)) return a || b;
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const w = Math.max(0, Math.min(1, weight));
  return rgbToHex(
    ca.r + (cb.r - ca.r) * w,
    ca.g + (cb.g - ca.g) * w,
    ca.b + (cb.b - ca.b) * w
  );
}

function rgba(hex, alpha) {
  if (!isValidHex(hex)) return 'rgba(193, 18, 31, ' + alpha + ')';
  const { r, g, b } = hexToRgb(hex);
  return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
}

/* ---------- typography ---------- */

function familyStack(value) {
  return FONT_STACKS[value] || '';
}

function resolveTypography(site, override, globalKey) {
  const globals =
    site && site.customization && site.customization.typography && site.customization.typography.globals
      ? site.customization.typography.globals
      : {};
  const base = (globalKey && globals[globalKey]) || {};
  const local = override && typeof override === 'object' ? override : {};
  return {
    family: local.family || base.family || '',
    size: local.size || base.size || 0,
    weight: local.weight || base.weight || 0,
  };
}

function applyTypography(el, site, override, globalKey) {
  if (!el) return;
  const t = resolveTypography(site, override, globalKey);
  if (t.family) {
    const stack = familyStack(t.family);
    if (stack) el.style.fontFamily = stack;
  }
  if (t.size) {
    const size = Number(t.size);
    if (Number.isFinite(size)) el.style.fontSize = 'min(' + Math.round(size) + 'px, 9vw)';
  }
  if (t.weight) {
    const weight = Number(t.weight);
    if (Number.isFinite(weight)) el.style.fontWeight = String(Math.round(weight));
  }
}

/* ---------- theme ---------- */

function applyTheme(customization) {
  const customizationSafe = customization || {};
  const colors = customizationSafe.colors || {};
  const primary = isValidHex(colors.primary) ? colors.primary : '#c1121f';
  const accent = isValidHex(colors.accent) ? colors.accent : '#f2b705';
  const background = isValidHex(colors.background) ? colors.background : '#0f172a';
  const card = isValidHex(colors.card) ? colors.card : '#1e0f26';
  const textColor = isValidHex(colors.text) ? colors.text : '#f8fafc';
  const border = isValidHex(colors.border) ? colors.border : primary;

  const root = document.documentElement;
  root.style.setProperty('--primary', primary);
  root.style.setProperty('--primary-light', mixHex(primary, '#ffffff', 0.38));
  root.style.setProperty('--primary-dark', mixHex(primary, '#000000', 0.34));
  root.style.setProperty('--primary-deep', mixHex(primary, background, 0.78));
  root.style.setProperty('--primary-glow', rgba(primary, 0.45));
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--accent-soft', rgba(accent, 0.16));
  root.style.setProperty('--bg-night', background);
  root.style.setProperty('--bg-dark', mixHex(background, '#000000', 0.18));
  root.style.setProperty('--bg-plum', card);
  root.style.setProperty('--bg-glow', mixHex(primary, background, 0.72));
  root.style.setProperty('--text-light', textColor);
  root.style.setProperty('--text-muted', mixHex(textColor, background, 0.38));
  root.style.setProperty('--border-color', border);
  root.style.setProperty('--border-soft', rgba(border, 0.32));
  root.style.setProperty('--glass-red', rgba(primary, 0.12));

  const fontSizes = { small: '14px', medium: '16px', large: '18px' };
  root.style.fontSize = fontSizes[customizationSafe.fontSize] || '16px';
  root.style.setProperty('--font-scale', customizationSafe.fontSize || 'medium');

  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute('content', background);
}

/* ---------- section navigation ---------- */

function closeMobileMenu() {
  const nav = byId('main-nav');
  const btn = document.querySelector('.mobile-menu-btn');
  if (!nav || !btn) return;
  nav.classList.remove('mobile-active');
  btn.classList.remove('active');
  btn.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('menu-open');
}

function setActiveSection(id) {
  const target = sectionIds.includes(id) ? id : 'home';
  document.querySelectorAll('main section').forEach((section) => {
    section.classList.toggle('active', section.id === target);
  });
  document.querySelectorAll('[data-section]').forEach((link) => {
    link.classList.toggle('active', link.dataset.section === target && link.classList.contains('nav-link'));
  });
  closeMobileMenu();
  const nav = byId('main-nav');
  if (nav) nav.classList.remove('mobile-active');
}

function showSection(id, options = {}) {
  const target = sectionIds.includes(id) ? id : 'home';
  if (!options.keepHash && history.replaceState) {
    history.replaceState(null, '', '#' + target);
  }
  setActiveSection(target);
  if (!options.noScroll) window.scrollTo({ top: 0, behavior: 'smooth' });
}

function toggleMobileMenu() {
  const nav = byId('main-nav');
  const btn = document.querySelector('.mobile-menu-btn');
  if (!nav || !btn) return;
  const open = !nav.classList.contains('mobile-active');
  nav.classList.toggle('mobile-active', open);
  btn.classList.toggle('active', open);
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  document.body.classList.toggle('menu-open', open);
}

/* ---------- toast ---------- */

function showToast(message) {
  const toast = byId('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('visible'), 2800);
}

/* ---------- rendering ---------- */

function renderRuleCategory(list, category, index, groupId, site) {
  const card = document.createElement('article');
  card.className = 'rule-card';

  const header = document.createElement('button');
  header.type = 'button';
  header.className = 'rule-header';
  header.setAttribute('aria-expanded', 'false');
  const bodyId = 'rule-body-' + groupId + '-' + index;
  header.setAttribute('aria-controls', bodyId);

  const badge = document.createElement('span');
  badge.className = 'rule-icon';
  badge.textContent = String(index + 1);

  const title = document.createElement('span');
  title.className = 'rule-title';
  title.textContent = category.title || 'فئة بدون عنوان';
  title.dataset.typo = 'categoryTitle';
  applyTypography(title, site, category.typography, 'categoryTitle');

  const laws = Array.isArray(category.laws) ? category.laws : [];
  const count = document.createElement('span');
  count.className = 'rule-count';
  count.textContent = laws.length + ' قانون';

  const chevron = document.createElement('span');
  chevron.className = 'rule-chevron';
  chevron.setAttribute('aria-hidden', 'true');

  header.append(badge, title, count, chevron);

  const body = document.createElement('div');
  body.className = 'rule-body';
  body.id = bodyId;

  if (laws.length) {
    const ol = document.createElement('ol');
    ol.className = 'laws-list';
    laws.forEach((law) => {
      const li = document.createElement('li');
      const span = document.createElement('span');
      span.className = 'law-text';
      span.textContent = law.text || '';
      span.dataset.typo = 'law';
      applyTypography(span, site, law.typography, 'law');
      li.appendChild(span);
      ol.appendChild(li);
    });
    body.appendChild(ol);
  } else {
    body.appendChild(emptyState('لا توجد قوانين في هذه الفئة', 'أضف قوانين من لوحة التحكم.'));
  }

  header.addEventListener('click', () => {
    const open = !card.classList.contains('active');
    card.classList.toggle('active', open);
    header.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  card.append(header, body);
  list.appendChild(card);
}

function renderRules(groups, site, options) {
  const container = byId('rules-list');
  if (!container) return;
  container.textContent = '';

  const list = Array.isArray(groups) ? groups.filter((group) => group && typeof group === 'object') : [];
  if (!list.length) {
    container.appendChild(emptyState('لا توجد قوانين منشورة', 'يمكن للإدارة إضافة قوائم وقوانين من لوحة التحكم.'));
    return;
  }

  /* The page states the section title once, in the banner or the heading,
     so the first rule group must not repeat it word for word. */
  const pageTitle = options && typeof options.pageTitle === 'string' ? options.pageTitle.trim() : '';
  const showGroupHead = list.length > 1;
  container.classList.toggle('rules-columns', list.length > 1);
  list.forEach((group, groupIndex) => {
    const block = document.createElement('div');
    block.className = 'rules-group';

    const groupTitle = typeof group.title === 'string' ? group.title.trim() : '';
    const groupDescription = typeof group.description === 'string' ? group.description.trim() : '';
    const repeatsHead = groupIndex === 0 && pageTitle && groupTitle === pageTitle && !groupDescription;
    if ((showGroupHead || groupDescription) && !repeatsHead) {
      const head = document.createElement('div');
      head.className = 'rules-group-head';
      if (groupTitle) {
        const heading = document.createElement('h3');
        heading.className = 'rules-group-title';
        heading.textContent = groupTitle;
        heading.dataset.typo = 'ruleGroupTitle';
        applyTypography(heading, site, group.typography, 'ruleGroupTitle');
        head.appendChild(heading);
      }
      if (groupDescription) {
        const paragraph = document.createElement('p');
        paragraph.className = 'rules-group-desc';
        paragraph.textContent = groupDescription;
        paragraph.dataset.typo = 'ruleGroupDescription';
        applyTypography(paragraph, site, group.descriptionTypography, 'ruleGroupDescription');
        head.appendChild(paragraph);
      }
      block.appendChild(head);
    }

    const categories = Array.isArray(group.categories) ? group.categories : [];
    if (!categories.length) {
      block.appendChild(emptyState('لا توجد فئات في هذه القائمة', 'أضف فئات وقوانين من لوحة التحكم.'));
    } else {
      const listEl = document.createElement('div');
      listEl.className = 'rules-list';
      categories.forEach((category, index) => {
        renderRuleCategory(listEl, category, index, 'g' + groupIndex, site);
      });
      block.appendChild(listEl);
    }

    container.appendChild(block);
  });
}

function emptyState(title, description) {
  const box = document.createElement('div');
  box.className = 'empty-state';
  const strong = document.createElement('strong');
  strong.textContent = title;
  const p = document.createElement('span');
  p.textContent = description || '';
  box.append(strong, p);
  return box;
}

function cardMedia(url, alt, placeholderText) {
  const media = document.createElement('div');
  media.className = 'product-media';
  const safe = assetUrl(url);
  if (safe) {
    const img = document.createElement('img');
    img.src = safe;
    img.alt = alt;
    img.loading = 'lazy';
    media.appendChild(img);
  } else {
    const placeholder = document.createElement('div');
    placeholder.className = 'media-placeholder';
    placeholder.textContent = (placeholderText || '?').trim().charAt(0) || '★';
    media.appendChild(placeholder);
  }
  return media;
}

function renderStore(items, site) {
  const container = byId('store-grid');
  if (!container) return;
  container.textContent = '';
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    container.appendChild(emptyState('المتجر قيد التجهيز', 'ستظهر المنتجات هنا بعد إضافتها من لوحة التحكم.'));
    return;
  }

  list.forEach((item) => {
    const card = document.createElement('article');
    card.className = 'product-card';

    const media = cardMedia(item.imageUrl, item.name || 'منتج', item.name);
    media.className = 'product-media';

    const body = document.createElement('div');
    body.className = 'product-body';

    const name = document.createElement('h3');
    name.className = 'product-name';
    name.textContent = item.name || 'منتج';
    name.dataset.typo = 'productName';
    applyTypography(name, site, item.typography, 'productName');

    const description = document.createElement('p');
    description.className = 'product-description';
    description.textContent = item.description || '';
    description.dataset.typo = 'productDescription';
    applyTypography(description, site, item.descriptionTypography, 'productDescription');

    body.append(name, description);

    if (item.price) {
      const price = document.createElement('div');
      price.className = 'product-price';
      price.textContent = item.price;
      body.appendChild(price);
    }

    const actions = document.createElement('div');
    actions.className = 'product-actions';
    const buy = document.createElement('a');
    buy.className = 'btn-buy';
    buy.textContent = 'شراء الآن';
    const purchase = safeLink(item.purchaseUrl);
    if (purchase) {
      buy.href = purchase;
      buy.target = '_blank';
      buy.rel = 'noopener noreferrer';
    } else {
      buy.setAttribute('aria-disabled', 'true');
      buy.dataset.unavailable = '1';
      buy.textContent = 'رابط الشراء غير متوفر';
    }
    actions.appendChild(buy);
    body.appendChild(actions);

    card.append(media, body);
    container.appendChild(card);
  });
}

function renderServers(items, site) {
  const container = byId('servers-grid');
  if (!container) return;
  container.textContent = '';
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    container.appendChild(emptyState('لا توجد سيرفرات مضافة', 'ستظهر السيرفرات هنا بعد إضافتها من لوحة التحكم.'));
    return;
  }

  list.forEach((item) => {
    const card = document.createElement('article');
    card.className = 'server-card';

    const media = cardMedia(item.imageUrl, item.name || 'سيرفر', item.name);
    media.className = 'server-media';

    const body = document.createElement('div');
    body.className = 'server-body';

    const name = document.createElement('h3');
    name.className = 'server-name';
    name.textContent = item.name || 'سيرفر';
    name.dataset.typo = 'serverName';
    applyTypography(name, site, item.typography, 'serverName');

    const description = document.createElement('p');
    description.className = 'server-description';
    description.textContent = item.description || '';
    description.dataset.typo = 'serverDescription';
    applyTypography(description, site, item.descriptionTypography, 'serverDescription');

    body.append(name, description);

    if (item.ip) {
      const ipRow = document.createElement('div');
      ipRow.className = 'server-ip';
      const code = document.createElement('code');
      code.textContent = item.ip;
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'btn-copy';
      copy.textContent = 'نسخ';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(item.ip);
          showToast('تم نسخ عنوان السيرفر.');
        } catch {
          showToast('تعذر النسخ تلقائياً: ' + item.ip);
        }
      });
      ipRow.append(code, copy);
      body.appendChild(ipRow);
    }

    const actions = document.createElement('div');
    actions.className = 'server-actions';
    const connect = document.createElement('a');
    connect.className = 'btn-buy';
    connect.textContent = 'اتصال بالسيرفر';
    const link = safeLink(item.connectUrl);
    if (link) {
      connect.href = link;
      connect.target = '_blank';
      connect.rel = 'noopener noreferrer';
    } else {
      connect.setAttribute('aria-disabled', 'true');
      connect.dataset.unavailable = '1';
      connect.textContent = 'رابط الاتصال غير متوفر';
    }
    actions.appendChild(connect);
    body.appendChild(actions);

    card.append(media, body);
    container.appendChild(card);
  });
}

function renderFounders(items, site) {
  const container = byId('founders-grid');
  if (!container) return;
  container.textContent = '';
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    container.appendChild(emptyState('لا يوجد مؤسسون مضافون', 'ستظهر بيانات المؤسسين هنا بعد إضافتها من لوحة التحكم.'));
    return;
  }

  list.forEach((item) => {
    const card = document.createElement('article');
    card.className = 'member-card';

    const wrapper = document.createElement('div');
    wrapper.className = 'avatar-wrapper';
    const avatar = document.createElement('img');
    avatar.className = 'member-avatar';
    avatar.loading = 'lazy';
    const avatarUrl = assetUrl(item.avatarUrl) || withBase('/avatar.svg');
    avatar.src = avatarUrl;
    avatar.alt = item.name || 'مؤسس';
    wrapper.appendChild(avatar);

    const name = document.createElement('h3');
    name.textContent = item.name || 'مؤسس';
    name.dataset.typo = 'founderName';
    applyTypography(name, site, item.typography, 'founderName');

    const role = document.createElement('p');
    role.textContent = item.role || '';
    role.dataset.typo = 'founderRole';
    applyTypography(role, site, item.roleTypography, 'founderRole');

    card.append(wrapper, name, role);

    const username = (item.discordUsername || '').trim().replace(/^@+/, '');
    if (username) {
      const profile = /^\d{15,25}$/.test(username)
        ? 'https://discord.com/users/' + username
        : '';
      const discord = profile ? document.createElement('a') : document.createElement('span');
      discord.className = 'member-discord';
      discord.textContent = 'Discord: @' + username;
      if (profile) {
        discord.href = profile;
        discord.target = '_blank';
        discord.rel = 'noopener noreferrer';
      }
      card.appendChild(discord);
    }

    container.appendChild(card);
  });
}

function renderActivation(activation, site) {
  const container = byId('activation-links');
  const grid = byId('activation-links-grid');
  if (!container || !grid) return;
  grid.textContent = '';

  const links = [];
  if (activation && safeLink(activation.defaultUrl)) {
    links.push({ label: 'ابدأ التفعيل', url: activation.defaultUrl, primary: true });
  }
  if (activation && Array.isArray(activation.buttons)) {
    activation.buttons.forEach((button) => {
      if (button && safeLink(button.url) && button.label) {
        links.push({
          label: button.label,
          url: button.url,
          primary: false,
          typography: button.typography,
        });
      }
    });
  }

  if (!links.length) {
    container.hidden = true;
    return;
  }

  links.forEach((item) => {
    const a = document.createElement('a');
    a.className = 'activation-link-btn' + (item.primary ? ' primary' : '');
    a.textContent = item.label;
    a.href = item.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.dataset.typo = 'activationButton';
    applyTypography(a, site, item.typography, 'activationButton');
    grid.appendChild(a);
  });
  container.hidden = false;
}

/* ---------- activation form (data-driven) ---------- */

function buildActivationForm(form, site) {
  const host = byId('activation-form');
  if (!host) return;
  host.textContent = '';

  const data = form && Array.isArray(form.parts) ? form : null;
  if (!data || !data.parts.length) {
    host.textContent = '';
    return;
  }

  const title = byId('activation-form-title');
  if (title) {
    title.textContent = data.title || 'طلب التفعيل';
    title.dataset.typo = 'bannerTitle';
    applyTypography(title, site, null, 'bannerTitle');
  }
  const note = byId('activation-form-note');
  if (note) {
    note.textContent = data.note || '';
    note.hidden = !data.note;
  }

  data.parts.forEach((part) => {
    const section = document.createElement('div');
    section.className = 'form-part';
    const heading = document.createElement('h3');
    heading.textContent = part.title || '';
    section.appendChild(heading);
    if (part.note) {
      const p = document.createElement('p');
      p.className = 'form-note';
      p.textContent = part.note;
      section.appendChild(p);
    }

    part.questions.forEach((question) => {
      const group = document.createElement('div');
      group.className = 'form-group';

      const label = document.createElement('label');
      label.setAttribute('for', 'f-' + question.id);
      /* Stored labels may already end with a marker; never double it. */
      const labelText = String(question.label || '').replace(/\s*\*\s*$/, '').trim();
      label.textContent = labelText + (question.required ? ' *' : '');
      group.appendChild(label);

      let input;
      if (question.type === 'textarea') {
        input = document.createElement('textarea');
        input.rows = 4;
      } else {
        input = document.createElement('input');
        input.type = question.type === 'email' ? 'email' : 'text';
        if (question.type === 'email') {
          input.autocomplete = 'email';
          input.dir = 'ltr';
        }
      }
      input.id = 'f-' + question.id;
      input.name = question.id;
      input.dataset.questionId = question.id;
      if (question.required) input.required = true;
      if (question.placeholder) input.placeholder = question.placeholder;
      group.appendChild(input);

      if (question.help) {
        const help = document.createElement('small');
        help.textContent = question.help;
        group.appendChild(help);
      }
      section.appendChild(group);
    });

    host.appendChild(section);
  });

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'submit-btn';
  submit.textContent = 'تم الانتهاء';
  host.appendChild(submit);
}

function renderServersDropdown(servers) {
  const dropdown = byId('servers-dropdown-content');
  const trigger = byId('servers-nav-link');
  if (!dropdown) return;
  dropdown.textContent = '';
  const list = Array.isArray(servers) ? servers : [];
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'dropdown-empty';
    empty.textContent = 'لا توجد سيرفرات بعد';
    dropdown.appendChild(empty);
    if (trigger) trigger.removeAttribute('aria-haspopup');
    return;
  }
  if (trigger) trigger.setAttribute('aria-haspopup', 'true');
  list.forEach((server) => {
    const link = document.createElement('a');
    link.className = 'dropdown-item';
    link.href = '#servers';
    link.dataset.section = 'servers';
    link.textContent = server.name || 'سيرفر';
    link.addEventListener('click', (event) => {
      event.preventDefault();
      showSection('servers');
    });
    dropdown.appendChild(link);
  });
}

function applyBanner(url, options) {
  const home = byId('home');
  if (!home) return;
  const o = options || {};
  const overlay = Number.isFinite(Number(o.overlay)) ? Math.max(0, Math.min(90, Number(o.overlay))) : 58;
  const position = o.position === 'top' ? 'center top' : o.position === 'bottom' ? 'center bottom' : 'center';
  const dark = overlay / 100;
  const safe = assetUrl(url);
  home.style.backgroundPosition = position;
  if (!safe) {
    home.style.backgroundImage = '';
    return;
  }
  home.style.backgroundImage =
    'linear-gradient(rgba(6, 8, 18, ' + (dark * 0.7).toFixed(3) + '), rgba(6, 8, 18, ' + dark.toFixed(3) + ')), url("' +
    safe.replace(/"/g, '%22') +
    '")';
  home.style.backgroundSize = 'cover';
  home.style.backgroundRepeat = 'no-repeat';
}

/* The page image is the section's real backdrop: it spans the whole section
   behind the content, fading into the page colour at the bottom. */
function applySectionBackdrop(section, banner, image) {
  const overlay = Number.isFinite(Number(banner.overlay)) ? Math.max(0, Math.min(90, Number(banner.overlay))) / 100 : 0.45;
  const position = banner.position === 'top' ? 'center top' : banner.position === 'bottom' ? 'center bottom' : 'center';
  const top = Math.max(0, overlay * 0.35);
  const mid = Math.min(1, 0.28 + overlay);
  section.style.backgroundPosition = position;
  section.style.backgroundImage =
    'linear-gradient(rgba(6, 8, 18, ' + top.toFixed(3) + '), rgba(15, 23, 42, ' + mid.toFixed(3) + ') 62%, rgba(15, 23, 42, 1)), url("' +
    image.replace(/"/g, '%22') +
    '")';
  section.style.backgroundSize = 'cover';
  section.style.backgroundRepeat = 'no-repeat';
  section.style.backgroundAttachment = 'scroll';
  section.classList.add('has-page-image');
}

function clearSectionBackdrop(section) {
  if (!section || !section.classList.contains('has-page-image')) return;
  section.classList.remove('has-page-image');
  ['backgroundImage', 'backgroundSize', 'backgroundRepeat', 'backgroundPosition', 'backgroundAttachment'].forEach((key) => {
    section.style[key] = '';
  });
}

function buildPageBanner(item, site, title, description) {
  const banner = item && item.banner ? item.banner : {};
  const image = assetUrl(banner.imageUrl);
  if (!image) return null;
  if (banner.showTitle === false) {
    title = '';
    description = '';
  }

  const wrap = document.createElement('div');
  wrap.className = 'page-banner';
  wrap.classList.add('height-' + (banner.height || 'medium'));
  wrap.classList.add('position-' + (banner.position || 'center'));
  wrap.dataset.banner = item.id || '';

  if (!title && !description) {
    /* No copy in the banner: the image backdrop needs only the top spacing,
       so collapse the block instead of reserving an empty stripe. */
    wrap.classList.add('page-banner-spacer');
  }

  if (title || description) {
    const content = document.createElement('div');
    content.className = 'page-banner-content';
    if (title) {
      const heading = document.createElement('h2');
      heading.className = 'page-banner-title';
      heading.textContent = title;
      heading.dataset.typo = 'bannerTitle';
      applyTypography(heading, site, item.typography && (item.typography.bannerTitle || item.typography.title), 'bannerTitle');
      content.appendChild(heading);
    }
    if (description) {
      const paragraph = document.createElement('p');
      paragraph.className = 'page-banner-description';
      paragraph.textContent = description;
      paragraph.dataset.typo = 'bannerDescription';
      applyTypography(paragraph, site, item.typography && item.typography.bannerDescription, 'bannerDescription');
      content.appendChild(paragraph);
    }
    wrap.appendChild(content);
  }

  return wrap;
}

function sectionCopy(item, site) {
  if (item.kind === 'custom') {
    return { title: item.title || item.label || '', description: item.description || '' };
  }
  const ids = { rules: 'rules', store: 'store', servers: 'servers', members: 'founders' };
  if (ids[item.id]) {
    const heading = byId(ids[item.id] + '-title');
    const desc = byId(ids[item.id] + '-description');
    return {
      title: heading ? heading.textContent : '',
      description: desc && !desc.hidden ? desc.textContent : '',
    };
  }
  return item.id === 'jobs'
    ? { title: 'تقديم وظائف', description: '' }
    : item.id === 'activation'
      ? { title: 'التفعيل', description: '' }
      : { title: '', description: '' };
}

function attachBanner(section, item, site) {
  if (!section || !item) return;
  const copy = sectionCopy(item, site);
  const banner = buildPageBanner(item, site, copy.title, copy.description);
  const image = item.banner ? assetUrl(item.banner.imageUrl) : '';
  if (!image) clearSectionBackdrop(section);
  if (!banner) return;
  banner.dataset.showTitle = item.banner && item.banner.showTitle === false ? '0' : '1';

  /* The page image is the section's own backdrop: the banner block only holds
     the title and fades into the image instead of framing a cropped strip. */
  const host = section.querySelector(':scope > .container');
  if (image) applySectionBackdrop(section, item.banner, image);
  if (image && host) host.classList.add('page-panel');

  section.insertBefore(banner, host || section.firstChild);

  if (item.banner && item.banner.showTitle !== false) {
    section.querySelectorAll(':scope > .container > .section-title, :scope > .container > .section-desc').forEach((node) => {
      node.hidden = true;
    });
    /* Pages without a .container (jobs) keep their heading inside the card,
       which would repeat the banner title. */
    const cardHeading = section.querySelector(':scope > .coming-soon-card > h2');
    if (cardHeading && copy.title && cardHeading.textContent.trim() === copy.title.trim()) cardHeading.hidden = true;
    section.classList.add('banner-heading-hidden');
  } else {
    const cardHeading = section.querySelector(':scope > .coming-soon-card > h2');
    if (cardHeading) cardHeading.hidden = false;
  }

  if (copy.title) {
    const heading = banner.querySelector('.page-banner-title');
    if (heading && item.typography && item.typography.title) {
      applyTypography(heading, site, item.typography.title, 'bannerTitle');
    }
  }


}

/* ---------- sections & navigation ---------- */

function sectionItems(site) {
  const items = site && site.sections && Array.isArray(site.sections.items) ? site.sections.items : [];
  const cleaned = items.filter((item) => item && typeof item.id === 'string' && item.id);
  if (cleaned.length) return cleaned;
  return Object.keys(DEFAULT_LABELS).map((id) => ({
    id,
    kind: 'builtin',
    label: DEFAULT_LABELS[id],
    visible: true,
  }));
}

function navLink(item, site) {
  const link = document.createElement('a');
  link.href = '#' + item.id;
  link.dataset.section = item.id;
  link.className = 'nav-link';
  link.textContent = item.label || DEFAULT_LABELS[item.id] || 'قسم';
  link.dataset.typo = 'navLabel';
  applyTypography(link, site, item.typography && item.typography.nav, 'navLabel');
  return link;
}

function buildNavigation(items, site) {
  const nav = byId('main-nav');
  if (!nav) return;
  nav.textContent = '';

  items
    .filter((item) => item.visible !== false)
    .forEach((item) => {
      if (item.id !== 'servers') {
        nav.appendChild(navLink(item, site));
        return;
      }

      const wrap = document.createElement('div');
      wrap.className = 'dropdown';
      wrap.id = 'servers-dropdown';

      const trigger = navLink(item, site);
      trigger.id = 'servers-nav-link';
      trigger.setAttribute('aria-haspopup', 'true');
      trigger.setAttribute('aria-expanded', 'false');

      const content = document.createElement('div');
      content.className = 'dropdown-content';
      content.id = 'servers-dropdown-content';

      wrap.append(trigger, content);
      nav.appendChild(wrap);
    });

  setupDropdown();
}

function renderBlocks(host, blocks, site) {
  blocks.forEach((block) => {
    if (!block || typeof block !== 'object') return;

    if (block.type === 'text') {
      const paragraph = document.createElement('p');
      paragraph.className = 'page-text';
      paragraph.textContent = block.text || '';
      if (block.text) {
        paragraph.dataset.typo = 'customText';
        applyTypography(paragraph, site, block.typography, 'customText');
        host.appendChild(paragraph);
      }
      return;
    }

    if (block.type === 'list') {
      const items = Array.isArray(block.items) ? block.items : [];
      if (!items.length) return;
      const list = document.createElement('ul');
      list.className = 'page-list';
      items.forEach((entry) => {
        const li = document.createElement('li');
        li.textContent = entry;
        list.appendChild(li);
      });
      list.dataset.typo = 'customList';
      applyTypography(list, site, block.typography, 'customList');
      host.appendChild(list);
      return;
    }

    if (block.type === 'cards') {
      const cards = Array.isArray(block.cards) ? block.cards : [];
      if (!cards.length) return;
      const grid = document.createElement('div');
      grid.className = 'info-grid';
      cards.forEach((card) => {
        const article = document.createElement('article');
        article.className = 'info-card';

        const media = cardMedia(card.imageUrl, card.title || 'بطاقة', card.title);
        media.className = 'info-media';
        if (!media.querySelector('img')) media.textContent = '';

        const body = document.createElement('div');
        body.className = 'info-body';

        const title = document.createElement('h3');
        title.className = 'info-title';
        title.textContent = card.title || '';
        title.dataset.typo = 'customCardTitle';
        applyTypography(title, site, card.typography, 'customCardTitle');

        body.appendChild(title);
        if (card.text) {
          const paragraph = document.createElement('p');
          paragraph.className = 'info-text';
          paragraph.textContent = card.text;
          paragraph.dataset.typo = 'customCardText';
          applyTypography(paragraph, site, card.textTypography, 'customCardText');
          body.appendChild(paragraph);
        }

        article.append(media, body);
        grid.appendChild(article);
      });
      host.appendChild(grid);
    }
  });
}

function buildCustomSection(page, site) {
  const section = document.createElement('section');
  section.id = page.id;
  section.dataset.customSection = '1';

  const container = document.createElement('div');
  container.className = 'container';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'section-title';
  const heading = document.createElement('h2');
  heading.textContent = page.title || page.label || 'قسم جديد';
  heading.dataset.typo = 'customTitle';
  applyTypography(heading, site, page.typography && page.typography.title, 'customTitle');
  const line = document.createElement('div');
  line.className = 'title-line';
  titleWrap.append(heading, line);
  container.appendChild(titleWrap);

  const description = typeof page.description === 'string' ? page.description.trim() : '';
  if (description) {
    const paragraph = document.createElement('p');
    paragraph.className = 'section-desc';
    paragraph.textContent = description;
    paragraph.dataset.typo = 'customDescription';
    applyTypography(paragraph, site, page.typography && page.typography.description, 'customDescription');
    container.appendChild(paragraph);
  }

  const blocksHost = document.createElement('div');
  blocksHost.className = 'page-blocks';
  renderBlocks(blocksHost, Array.isArray(page.blocks) ? page.blocks : [], site);
  if (blocksHost.childNodes.length) container.appendChild(blocksHost);

  section.appendChild(container);
  return section;
}

function buildSections(items, site) {
  const main = byId('main-content');
  if (!main) return;

  main.querySelectorAll('section[data-custom-section]').forEach((section) => section.remove());
  main.querySelectorAll('.page-banner').forEach((banner) => banner.remove());
  /* Every render starts from a clean section: no leftover image backdrop and
     no leftover hidden headings from a previous pass. Descriptions stay under
     setDescription's control because they are empty by design sometimes. */
  main.querySelectorAll('section').forEach((section) => {
    clearSectionBackdrop(section);
    section.classList.remove('banner-heading-hidden');
    section.querySelectorAll(':scope > .container.page-panel').forEach((panel) => panel.classList.remove('page-panel'));
    section.querySelectorAll(':scope > .container > .section-title').forEach((node) => {
      node.hidden = false;
    });
    const cardHeading = section.querySelector(':scope > .coming-soon-card > h2');
    if (cardHeading) cardHeading.hidden = false;
  });
  items
    .filter((item) => item.kind === 'custom')
    .forEach((page) => main.appendChild(buildCustomSection(page, site)));

  const nodes = new Map();
  main.querySelectorAll(':scope > section').forEach((section) => {
    if (section.id) nodes.set(section.id, section);
  });
  items.forEach((item) => {
    const node = nodes.get(item.id);
    if (node) main.appendChild(node);
  });

  sectionIds = items.map((item) => item.id);
}

function applyHash() {
  const hash = location.hash.replace('#', '').trim();
  showSection(sectionIds.includes(hash) ? hash : 'home', { keepHash: true, noScroll: true });
}

function renderSite(site) {
  if (!site || typeof site !== 'object') return;
  state.site = site;

  const general = site.general || {};
  const customization = site.customization || {};
  const texts = customization.texts || {};

  applyTheme(customization);

  const applySectionHeading = (id, item, part) => {
    const heading = byId(id);
    if (heading) {
      heading.dataset.typo = 'sectionTitle';
      applyTypography(heading, site, item && item.typography && item.typography.title, 'sectionTitle');
    }
    const description = byId(id.replace('-title', '-description'));
    if (description) {
      description.dataset.typo = 'sectionDescription';
      applyTypography(description, site, item && item.typography && item.typography.description, 'sectionDescription');
    }
  };

  const siteName = general.siteName || 'The Realm Cfw';
  document.title = siteName;
  const metaDescription = document.querySelector('meta[name="description"]');
  if (metaDescription) metaDescription.setAttribute('content', general.description || '');

  /* Share cards (WhatsApp, Discord, Telegram) read the Open Graph tags, so
     they must follow the edited site name and description too. */
  const socialTitle = general.siteName || 'The Realm Cfw';
  const socialDescription = (general.description || '').slice(0, 200);
  const footerYear = byId('footer-year');
  if (footerYear) footerYear.textContent = String(new Date().getFullYear());
  const copyName = byId('footer-copy-name');
  if (copyName) copyName.textContent = socialTitle;

  const setMeta = (key, value) => {
    const node = document.querySelector(key.startsWith('og:') ? 'meta[property="' + key + '"]' : 'meta[name="' + key + '"]');
    if (node && value) node.setAttribute('content', value);
  };
  setMeta('og:site_name', socialTitle);
  setMeta('og:title', socialTitle);
  setMeta('twitter:title', socialTitle);
  if (socialDescription) {
    setMeta('og:description', socialDescription);
    setMeta('twitter:description', socialDescription);
  }

  text('site-brand', siteName);
  text('hero-title', siteName);
  text('hero-description', general.description || '');
  text('hero-discord-label', texts.heroButton || 'سيرفر الديسكورد');
  text('footer-site-name', siteName);
  /* Keep the brand capitalised consistently: content edited before the rename
     still carries "The Realm cfw" with a lowercase tail. */
  const footerCopy = (texts.footerText || 'جميع الحقوق محفوظة لمجتمع ' + siteName + '.')
    .replace(/The Realm cfw/i, 'The Realm Cfw');
  text('footer-text', footerCopy);
  text('rules-title', texts.rulesTitle || 'قوانين السيرفر');
  text('store-title', texts.storeTitle || 'المتجر');
  text('servers-title', texts.serversTitle || 'السيرفرات');
  text('founders-title', texts.foundersTitle || 'المؤسسين');

  setDescription('rules-description', texts.rulesDesc);
  setDescription('store-description', texts.storeDesc);
  setDescription('servers-description', texts.serversDesc);
  setDescription('founders-description', texts.foundersDesc);

  ['site-logo', 'hero-logo', 'footer-logo'].forEach((id) => {
    setImage(byId(id), general.logoUrl || '/logo.svg', siteName);
  });
  const heroLogo = byId('hero-logo');
  if (heroLogo) heroLogo.alt = siteName + ' Logo';

  const items = sectionItems(site);
  const homeItem = items.find((item) => item.id === 'home');
  const homeBanner = (homeItem && homeItem.banner) || {};
  applyBanner(homeBanner.imageUrl || general.bannerUrl || '/bg.svg', {
    overlay: homeBanner.overlay == null ? 58 : homeBanner.overlay,
    position: homeBanner.position || 'center',
  });


  buildNavigation(items, site);
  buildSections(items, site);

  items.forEach((item) => {
    if (item.id === 'home') {
      const section = byId('home');
      if (section) {
        const banner = section.querySelector('.banner-section');
        if (banner) {
          const hidden = homeBanner.showTitle === false;
          banner.querySelectorAll(':scope > .banner-content > h1, :scope > .banner-content > p').forEach((node) => {
            node.hidden = hidden;
          });
        }
      }
      return;
    }
    const section = byId(item.id);
    if (section) attachBanner(section, item, site);
    if (item.id === 'rules') applySectionHeading('rules-title', item);
    else if (item.id === 'store') applySectionHeading('store-title', item);
    else if (item.id === 'servers') applySectionHeading('servers-title', item);
    else if (item.id === 'members') applySectionHeading('founders-title', item);
  });

  const heroTitle = byId('hero-title');
  if (heroTitle) {
    heroTitle.dataset.typo = 'bannerTitle';
    applyTypography(heroTitle, site, homeItem && homeItem.typography && homeItem.typography.title, 'bannerTitle');
  }
  const heroDescription = byId('hero-description');
  if (heroDescription) {
    heroDescription.dataset.typo = 'bannerDescription';
    applyTypography(heroDescription, site, homeItem && homeItem.typography && homeItem.typography.description, 'bannerDescription');
  }
  const heroButton = byId('hero-discord');
  if (heroButton) {
    heroButton.dataset.typo = 'button';
    applyTypography(heroButton, site, homeItem && homeItem.typography && homeItem.typography.button, 'button');
  }
  const ruleGroups =
    Array.isArray(site.rulesGroups) && site.rulesGroups.length
      ? site.rulesGroups
      : Array.isArray(site.rules) && site.rules.length
        ? [{ id: 'legacy', title: texts.rulesTitle || 'قوانين السيرفر', description: '', categories: site.rules }]
        : site.rulesGroups;
  /* The rules page states its title once, either in the banner or in the
     section heading; the first rule group must not repeat it. */
  const rulesHeading = byId('rules-title');
  renderRules(ruleGroups, site, {
    pageTitle: rulesHeading ? rulesHeading.textContent : '',
  });
  renderStore(site.store, site);
  renderServers(site.servers, site);
  renderFounders(site.founders, site);
  renderActivation(site.activation, site);
  buildActivationForm(site.activation && site.activation.form, site);
  renderServersDropdown(site.servers);

  /* Discord destinations */
  const discord = safeLink(general.discordUrl);
  const heroDiscord = byId('hero-discord');
  setLink(heroDiscord, discord);
  const footerDiscord = byId('footer-discord');
  setLink(footerDiscord, discord);

  document.querySelectorAll('[data-job]').forEach((job) => {
    setLink(job, discord);
  });

  if (discord) {
    document.querySelectorAll('[data-job]').forEach((job) => {
      job.dataset.soon = '';
      job.removeAttribute('data-soon');
    });
  }
}

/* ---------- login ---------- */

/* ---------- password field helpers ---------- */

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

function hidePassword(field) {
  if (!field) return;
  setPasswordVisible(field, false);
  const timer = passwordRevealTimers.get(field);
  if (timer) {
    clearTimeout(timer);
    passwordRevealTimers.delete(field);
  }
}

function bindPasswordField(field) {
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
      /* Never leave a secret on screen for long: it re-hides itself. */
      const existing = passwordRevealTimers.get(field);
      if (existing) clearTimeout(existing);
      if (visible) {
        passwordRevealTimers.set(field, setTimeout(() => hidePassword(field), 15000));
      }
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
}

function bindPasswordFields() {
  document.querySelectorAll('input[type="password"], .pw-toggle').forEach((node) => {
    const field = node.matches('input') ? node : document.getElementById(node.dataset.passwordToggle);
    bindPasswordField(field);
  });
}

function openLoginModal() {
  const modal = byId('admin-login-modal');
  if (!modal) return;
  modal.hidden = false;
  document.body.classList.add('modal-open');
  const input = byId('admin-email');
  const error = byId('admin-login-error');
  if (error) error.hidden = true;
  hidePassword(input);
  if (input) {
    input.value = '';
    setTimeout(() => input.focus(), 30);
  }
}

function closeLoginModal() {
  const modal = byId('admin-login-modal');
  if (!modal) return;
  modal.hidden = true;
  document.body.classList.remove('modal-open');
  hidePassword(byId('admin-password'));
}

async function checkSession() {
  try {
    const client = cloudClient();
    if (!client) {
      state.authenticated = false;
      return;
    }
    const { data } = await client.auth.getSession();
    state.authenticated = Boolean(data.session);
  } catch {
    state.authenticated = false;
  } finally {
    state.sessionChecked = true;
  }
}

function setupAdminEntry() {
  bindPasswordFields();
  const button = byId('admin-entry');
  if (!button) return;
  button.addEventListener('click', async () => {
    if (state.authenticated) {
      window.location.assign(withBase('/admin'));
      return;
    }
    if (!state.sessionChecked) await checkSession();
    if (state.authenticated) {
      window.location.assign(withBase('/admin'));
      return;
    }
    openLoginModal();
  });

  const form = byId('admin-login-form');
  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const emailInput = byId('admin-email');
      const passwordInput = byId('admin-password');
      const error = byId('admin-login-error');
      const submit = byId('admin-login-submit');
      const email = emailInput ? emailInput.value.trim() : '';
      const password = passwordInput ? passwordInput.value : '';
      const client = cloudClient();
      if (!client) {
        if (error) {
          error.textContent = 'إعداد Supabase غير متوفر في هذه النسخة. أعد بناء الموقع بالإعدادات المطلوبة.';
          error.hidden = false;
        }
        return;
      }
      if (!email || !password) {
        if (error) {
          error.textContent = 'أدخل البريد وكلمة المرور أولاً.';
          error.hidden = false;
        }
        return;
      }

      if (error) error.hidden = true;
      if (submit) {
        submit.disabled = true;
        submit.textContent = 'جارٍ التحقق…';
      }

      try {
        const { error: authError } = await client.auth.signInWithPassword({ email, password });
        if (!authError) {
          state.authenticated = true;
          window.location.assign(withBase('/admin'));
          return;
        }
        if (error) {
          error.textContent = authError.message || 'تعذر تسجيل الدخول. تحقق من البريد وكلمة المرور.';
          error.hidden = false;
        }
        if (passwordInput) {
          passwordInput.value = '';
          passwordInput.focus();
        }
      } catch {
        if (error) {
          error.textContent = 'تعذر الاتصال بـ Supabase. تحقق من اتصالك ثم حاول مجدداً.';
          error.hidden = false;
        }
      } finally {
        if (submit) {
          submit.disabled = false;
          submit.textContent = 'دخول';
        }
      }
    });
  }

  const reset = byId('admin-password-reset');
  if (reset) {
    reset.addEventListener('click', async () => {
      const emailInput = byId('admin-email');
      const error = byId('admin-login-error');
      const email = emailInput ? emailInput.value.trim() : '';
      if (!email) {
        if (error) {
          error.textContent = 'أدخل بريد الإدارة أولاً لإرسال رابط الاستعادة.';
          error.hidden = false;
        }
        return;
      }
      const client = cloudClient();
      if (!client) return;
      const { error: resetError } = await client.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + withBase('/admin.html'),
      });
      if (error) {
        error.textContent = resetError ? resetError.message : 'أُرسل رابط الاستعادة إلى البريد.';
        error.hidden = false;
      }
    });
  }
  const close = byId('admin-login-close');
  if (close) close.addEventListener('click', closeLoginModal);

  const modal = byId('admin-login-modal');
  if (modal) {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeLoginModal();
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && modal && !modal.hidden) closeLoginModal();
  });
}

/* ---------- activation form ---------- */

function acceptTerms() {
  const terms = byId('terms-container');
  const formContainer = byId('activation-form-container');
  if (terms) terms.hidden = true;
  if (formContainer) formContainer.hidden = false;
  const firstInput = formContainer ? formContainer.querySelector('#activation-form input, #activation-form textarea') : null;
  if (firstInput) firstInput.focus({ preventScroll: true });
}

function declineTerms() {
  showSection('home');
}

function setSubmitLoading(button, busy) {
  if (!button) return;
  button.disabled = busy;
  button.textContent = busy ? 'جارٍ الإرسال…' : 'تم الانتهاء';
}

async function submitActivation(event) {
  if (event) event.preventDefault();
  const form = byId('activation-form');
  if (!form) return;

  const inputs = Array.from(form.querySelectorAll('input, textarea'));
  const button = form.querySelector('button[type="submit"]');
  let firstInvalid = null;

  inputs.forEach((field) => {
    const value = String(field.value || '').trim();
    let valid = true;
    if (field.required) valid = value.length > 0;
    if (valid && field.type === 'email' && value) {
      valid = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
    }
    field.classList.toggle('invalid', !valid);
    if (!valid && !firstInvalid) firstInvalid = field;
  });

 if (firstInvalid) {
    firstInvalid.focus({ preventScroll: false });
    showToast('يرجى إكمال جميع الحقول المطلوبة قبل الإرسال.');
    return;
  }

  const answers = inputs.map((field) => ({ id: field.dataset.questionId || field.name, value: field.value }));
  setSubmitLoading(button, true);

  try {
    const response = await fetch(cloudFunction('realm-activation'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        apikey: SUPABASE_KEY,
        Authorization: 'Bearer ' + SUPABASE_KEY,
      },
      body: JSON.stringify({ answers }),
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      showToast((data && data.message) || 'تعذر إرسال الطلب. حاول لاحقاً.');
      if (data && Array.isArray(data.fields) && data.fields.length) {
        inputs.forEach((field) => {
          const label = field.previousElementSibling;
          if (label && data.fields.includes(label.textContent.replace(/\s*\*$/, ''))) field.classList.add('invalid');
        });
      }
      return;
    }

    form.reset();
    const formContainer = byId('activation-form-container');
    const terms = byId('terms-container');
    if (formContainer) formContainer.hidden = true;
    if (terms) terms.hidden = false;
    showSection('home');
    showToast('تم إرسال طلب التفعيل، سيتم مراجعته من الإدارة وسيصلك بريد بالنتيجة.');
  } catch {
    showToast('تعذر الاتصال بخدمة التفعيل. تأكد من اتصالك ثم أعد المحاولة.');
  } finally {
    setSubmitLoading(button, false);
  }
}

/* ---------- wiring ---------- */

function setupDropdown() {
  const dropdown = byId('servers-dropdown');
  const trigger = byId('servers-nav-link');
  if (!dropdown || !trigger) return;

  trigger.addEventListener('focus', () => {
    dropdown.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
  });

  dropdown.addEventListener('mouseenter', () => {
    dropdown.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
  });

  dropdown.addEventListener('mouseleave', () => {
    dropdown.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
  });

  if (dropdownDocumentBound) return;
  dropdownDocumentBound = true;

  document.addEventListener('click', (event) => {
    if (event.target.closest('#servers-dropdown')) return;
    document.querySelectorAll('#servers-dropdown.open').forEach((node) => {
      node.classList.remove('open');
      const nodeTrigger = node.querySelector('#servers-nav-link');
      if (nodeTrigger) nodeTrigger.setAttribute('aria-expanded', 'false');
    });
  });
}

function setupNavigation() {
  const nav = byId('main-nav');
  if (nav) {
    nav.addEventListener('click', (event) => {
      const link = event.target.closest('[data-section]');
      if (!link || !nav.contains(link) || link.closest('.dropdown-content')) return;
      event.preventDefault();
      showSection(link.dataset.section);
    });
  }

  const mobileBtn = document.querySelector('.mobile-menu-btn');
  if (mobileBtn) mobileBtn.addEventListener('click', toggleMobileMenu);

  const agree = byId('agree-option');
  if (agree) agree.addEventListener('click', acceptTerms);
  const disagree = byId('disagree-option');
  if (disagree) disagree.addEventListener('click', declineTerms);
  const form = byId('activation-form');
  if (form) form.addEventListener('submit', submitActivation);

  document.querySelectorAll('[data-soon]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      showToast((link.dataset.soon || 'هذا الرابط') + ' — سيُضاف الرابط قريباً.');
    });
  });

  document.querySelectorAll('[data-job]').forEach((job) => {
    job.addEventListener('click', (event) => {
      if (!safeLink(job.getAttribute('href'))) {
        event.preventDefault();
        showToast('لم يُضف رابط Discord في إعدادات الموقع بعد.');
      }
    });
  });

  window.addEventListener('popstate', applyHash);
  window.addEventListener('hashchange', applyHash);
}

async function loadSite() {
  let embedded = null;
  const dataEl = byId('site-data');
  if (dataEl) {
    try {
      const raw = dataEl.content ? dataEl.content.textContent : dataEl.textContent;
      const parsed = JSON.parse(raw || 'null');
      embedded = parsed && parsed.content ? parsed.content : parsed;
      if (embedded && embedded.general) renderSite(embedded);
    } catch {
      embedded = null;
    }
  }

  const client = cloudClient();
  if (!client) {
    if (!embedded) showToast('تعذر تحميل بيانات الموقع. لم تُضبط إعدادات Supabase.');
    return;
  }

  try {
    const { data, error } = await client
      .from('site_content')
      .select('content,revision,updated_at')
      .eq('id', 1)
      .single();
    if (error) throw error;
    if (data && data.content) renderSite(data.content);
  } catch {
    if (!embedded) showToast('تعذر تحميل بيانات الموقع من Supabase. حاول لاحقاً.');
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  setupNavigation();
  setupAdminEntry();
  await loadSite();
  applyHash();
  checkSession();
});
