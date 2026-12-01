import { randomUUID } from 'node:crypto';

export class ValidationError extends Error {
  constructor(field, message) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
    this.statusCode = 400;
  }
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const HEX_PATTERN = /^#[0-9a-f]{6}$/i;
const SAFE_PATH_PATTERN = /^\/[A-Za-z0-9._~\-\/]+$/;
const CONTROL_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const BUILTIN_SECTIONS = [
  ['home', 'الرئيسية'],
  ['rules', 'القوانين'],
  ['store', 'المتجر'],
  ['jobs', 'تقديم وظائف'],
  ['servers', 'السيرفرات'],
  ['members', 'المؤسسين'],
  ['activation', 'التفعيل'],
];
const BUILTIN_LABELS = new Map(BUILTIN_SECTIONS);
const MAX_CUSTOM_SECTIONS = 10;
const BLOCK_TYPES = new Set(['text', 'list', 'cards']);
const QUESTION_TYPES = new Set(['text', 'textarea', 'email']);
const MAX_FORM_PARTS = 4;
const MAX_QUESTIONS = 30;
const FONT_FAMILIES = ['Cairo', 'Tajawal', 'Almarai', 'Noto Kufi Arabic', 'Readex Pro', 'Changa'];
const BANNER_HEIGHTS = new Set(['short', 'medium', 'tall']);
const BANNER_POSITIONS = new Set(['center', 'top', 'bottom']);
const TYPOGRAPHY_PARTS = ['title', 'description', 'bannerTitle', 'bannerDescription', 'nav', 'button'];
const GLOBAL_TYPOGRAPHY_KEYS = [
  'sectionTitle',
  'sectionDescription',
  'bannerTitle',
  'bannerDescription',
  'button',
  'navLabel',
  'ruleGroupTitle',
  'ruleGroupDescription',
  'categoryTitle',
  'law',
  'productName',
  'productDescription',
  'serverName',
  'serverDescription',
  'founderName',
  'founderRole',
  'customTitle',
  'customDescription',
  'customText',
  'customList',
  'customCardTitle',
  'customCardText',
  'activationButton',
];

/** Default activation form, used when stored content predates the form editor. */
const DEFAULT_ACTIVATION_FORM = {
  title: 'طلب التفعيل',
  note: '',
  parts: [
    {
      id: 'part-identity',
      title: 'الجزء الأول: معلومات الشخصية',
      note: '',
      questions: [
        {
          id: 'q-email',
          label: 'بريدك الإلكتروني؟ *',
          type: 'email',
          required: true,
          placeholder: 'name@example.com',
          help: 'نرسل عليه نتيجة طلبك، ولن يظهر لأحد.',
        },
        {
          id: 'q-discord',
          label: 'اكتب ايدي حسابك (ID) في ديسكورد؟ *',
          type: 'text',
          required: true,
          placeholder: 'مثال: 14243769353450333060',
          help: '',
        },
        {
          id: 'q-roblox',
          label: 'اكتب يوزرك في روبلوكس؟ *',
          type: 'text',
          required: true,
          placeholder: '',
          help: '',
        },
        {
          id: 'q-real',
          label: 'شرفنا باسمك وعمرك الحقيقيين؟ *',
          type: 'text',
          required: true,
          placeholder: '',
          help: '',
        },
        {
          id: 'q-char',
          label: 'اسم الشخصية الأول والأخير، تاريخ ميلادها، ولغتها؟ *',
          type: 'text',
          required: true,
          placeholder: '',
          help: '',
        },
        {
          id: 'q-story',
          label: 'ما قصة الشخصية؟ (من 5 إلى 10 أسطر) *',
          type: 'textarea',
          required: true,
          placeholder: '',
          help: 'يوجد تعريف بطريقة الكتابة في الديسكورد، راجعه قبل كتابة القصة.',
        },
        {
          id: 'q-pros',
          label: 'ما إيجابيات وسلبيات الشخصية من القصة؟ *',
          type: 'textarea',
          required: true,
          placeholder: '',
          help: '',
        },
        {
          id: 'q-exp',
          label: 'هل لديك خبرة سابقة في تقمص الشخصيات؟ اكتب عنها *',
          type: 'textarea',
          required: true,
          placeholder: '',
          help: '',
        },
        {
          id: 'q-reason',
          label: 'ما سبب رغبتك في دخول المدينة؟ *',
          type: 'textarea',
          required: true,
          placeholder: '',
          help: '',
        },
      ],
    },
    {
      id: 'part-scenarios',
      title: 'الجزء الثاني: كيف ستتصرف شخصيتك؟',
      note: 'اربط تصرفاتك بالمواقف التالية بشخصيتك. عدم تطابق التصرفات مع بيانات الجزء الأول يقلل فرص القبول.',
      questions: [
        {
          id: 'q-s1',
          label: 'خطفت شخصاً ذا سلطة إجرامية في المدينة أثناء سطو مسلح، ماذا تفعل؟ *',
          type: 'textarea',
          required: true,
          placeholder: '',
          help: '',
        },
        {
          id: 'q-s2',
          label: 'وجدت سيارة مركونة في زقاق وفيها شحنة مشبوهة، ماذا تفعل؟ *',
          type: 'textarea',
          required: true,
          placeholder: '',
          help: '',
        },
        {
          id: 'q-s3',
          label: 'شخص يسحب سلاحه خلفك أثناء إصلاح سيارتك ويطلب مفاتيحك، ماذا تقول وتفعل؟ *',
          type: 'textarea',
          required: true,
          placeholder: '',
          help: '',
        },
        {
          id: 'q-s4',
          label: 'سائق أجرة، وصلك طلبان: الأول لحي فاره بمبلغ 13$، والثاني إلى حي مشبوه جنوب المدينة. ماذا تختار ولماذا؟ *',
          type: 'textarea',
          required: true,
          placeholder: '',
          help: '',
        },
      ],
    },
  ],
};

function fail(field, message) {
  throw new ValidationError(field, message);
}

function asObject(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(field, 'بنية غير صالحة.');
  }
  return value;
}

function clean(value) {
  return String(value).replace(CONTROL_PATTERN, '').trim();
}

function str(value, field, { required = false, min = 0, max = 5000 } = {}) {
  if (value == null) value = '';
  if (typeof value !== 'string') fail(field, 'يجب أن تكون القيمة نصاً.');
  const cleaned = clean(value);
  if (required && cleaned.length < Math.max(1, min)) fail(field, 'هذا الحقل مطلوب.');
  if (cleaned.length > max) fail(field, 'النص أطول من الحد المسموح (' + max + ' حرف).');
  return cleaned;
}

function asArray(value, field, maxItems) {
  if (value == null) return [];
  if (!Array.isArray(value)) fail(field, 'يجب أن تكون القيمة قائمة.');
  if (value.length > maxItems) fail(field, 'عدد العناصر يتجاوز الحد المسموح (' + maxItems + ').');
  return value;
}

function asBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function asId(value) {
  if (typeof value === 'string' && ID_PATTERN.test(value)) return value;
  return randomUUID();
}

function asUrl(value, field, { required = false } = {}) {
  const cleaned = str(value, field, { required, max: 2000 });
  if (!cleaned) return '';
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    fail(field, 'الرابط غير صالح.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    fail(field, 'يُسمح بروابط http وhttps فقط.');
  }
  return cleaned;
}

function asImage(value, field) {
  const cleaned = str(value, field, { max: 2000 });
  if (!cleaned) return '';
  if (cleaned.startsWith('/')) {
    if (!SAFE_PATH_PATTERN.test(cleaned) || cleaned.includes('..') || cleaned.includes('//')) {
      fail(field, 'مسار الصورة غير صالح.');
    }
    return cleaned;
  }
  return asUrl(cleaned, field);
}

function asHex(value, field, fallback) {
  const cleaned = str(value, field, { max: 7 });
  if (!cleaned) return fallback;
  if (!HEX_PATTERN.test(cleaned)) fail(field, 'كود اللون يجب أن يكون بصيغة #RRGGBB.');
  return cleaned.toLowerCase();
}

function validateTypography(input, field) {
  if (input == null) return {};
  const item = asObject(input, field);
  const out = {};

  if (item.family != null && item.family !== '') {
    const family = str(item.family, field + '.family', { max: 60 });
    if (!FONT_FAMILIES.includes(family)) {
      fail(field + '.family', 'الخط غير مدعوم.');
    }
    out.family = family;
  }

  if (item.size != null && item.size !== '') {
    const size = Number(item.size);
    if (!Number.isFinite(size) || size < 10 || size > 96) {
      fail(field + '.size', 'حجم الخط يجب أن يكون بين 10 و96 بكسل.');
    }
    out.size = Math.round(size);
  }

  if (item.weight != null && item.weight !== '') {
    const weight = Number(item.weight);
    if (!Number.isFinite(weight) || weight < 300 || weight > 900 || Math.abs(weight % 100) > 0.001) {
      fail(field + '.weight', 'وزن الخط يجب أن يكون بين 300 و900 بمضاعفات 100.');
    }
    out.weight = Math.round(weight);
  }

  return out;
}

function typographyField(input, field) {
  const value = validateTypography(input, field);
  return Object.keys(value).length ? value : undefined;
}

function typographyParts(input, field) {
  if (input == null) return undefined;
  const source = asObject(input, field);
  const out = {};
  TYPOGRAPHY_PARTS.forEach((part) => {
    const value = typographyField(source[part], field + '.' + part);
    if (value) out[part] = value;
  });
  return Object.keys(out).length ? out : undefined;
}

function validateBanner(input, field) {
  const source = input == null ? {} : asObject(input, field);
  const height = String(source.height || 'medium');
  if (!BANNER_HEIGHTS.has(height)) fail(field + '.height', 'ارتفاع البانر غير مدعوم.');
  const position = String(source.position || 'center');
  if (!BANNER_POSITIONS.has(position)) fail(field + '.position', 'موضع البانر غير مدعوم.');
  const rawOverlay = source.overlay == null ? 45 : Number(source.overlay);
  if (!Number.isFinite(rawOverlay) || rawOverlay < 0 || rawOverlay > 90) {
    fail(field + '.overlay', 'شفافية التغطية يجب أن تكون بين 0 و90.');
  }
  return {
    imageUrl: asImage(source.imageUrl, field + '.imageUrl'),
    height,
    overlay: Math.round(rawOverlay),
    position,
    showTitle: asBoolean(source.showTitle, true),
  };
}

function validateGlobalTypography(input, field) {
  if (input == null) return {};
  const source = asObject(input, field);
  const out = {};
  GLOBAL_TYPOGRAPHY_KEYS.forEach((key) => {
    const value = typographyField(source[key], field + '.' + key);
    if (value) out[key] = value;
  });
  return out;
}

function validateQuestions(input, field) {
  return asArray(input, field, MAX_QUESTIONS).map((raw, index) => {
    const qField = field + '[' + index + ']';
    const item = asObject(raw, qField);
    const type = str(item.type, qField + '.type', { max: 20 }) || 'text';
    if (!QUESTION_TYPES.has(type)) fail(qField + '.type', 'نوع السؤال غير مدعوم.');
    const rawLabel = str(item.label, qField + '.label', { required: true, max: 300 });
    return {
      id: asId(item.id),
      /* Requirement is a flag, so the asterisk must not live in the label. */
      label: rawLabel.replace(/\s*\*\s*$/, '').trim() || rawLabel,
      type,
      required: asBoolean(item.required, true),
      placeholder: str(item.placeholder, qField + '.placeholder', { max: 200 }),
      help: str(item.help, qField + '.help', { max: 300 }),
    };
  });
}

function validateActivationForm(input, field) {
  const root = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const legacy = DEFAULT_ACTIVATION_FORM;

  const rawParts = Array.isArray(root.parts) && root.parts.length ? root.parts : legacy.parts;
  const parts = asArray(rawParts, field + '.parts', MAX_FORM_PARTS).map((raw, index) => {
    const partField = field + '.parts[' + index + ']';
    const item = asObject(raw, partField);
    const fallback = legacy.parts[index] || {};
    return {
      id: asId(item.id || fallback.id),
      title: str(item.title, partField + '.title', { max: 160 }) || str(fallback.title, 'fallback.title', { max: 160 }),
      note: str(item.note, partField + '.note', { max: 500 }),
      questions: validateQuestions(
        Array.isArray(item.questions) ? item.questions : fallback.questions,
        partField + '.questions'
      ),
    };
  });

  const seen = new Set();
  const uniqueParts = parts.filter((part) => {
    if (seen.has(part.id)) return false;
    seen.add(part.id);
    return true;
  });
  const seenQuestions = new Set();
  let questionCount = 0;
  uniqueParts.forEach((part) => {
    part.questions = part.questions.filter((question) => {
      if (seenQuestions.has(question.id)) return false;
      seenQuestions.add(question.id);
      questionCount += 1;
      return true;
    });
    if (part.questions.length === 0) {
      fail(field + '.parts', 'كل جزء يحتاج سؤالاً واحداً على الأقل.');
    }
  });
  if (!uniqueParts.length) fail(field + '.parts', 'النموذج يحتاج جزءاً واحداً على الأقل.');
  if (questionCount > MAX_QUESTIONS) fail(field + '.parts', 'عدد الأسئلة يتجاوز الحد (' + MAX_QUESTIONS + ').');

  const hasEmail = uniqueParts.some((part) => part.questions.some((question) => question.type === 'email'));
  if (!hasEmail) fail(field + '.parts', 'يجب أن يحتوي النموذج على سؤال بريد إلكتروني واحد على الأقل.');

  return {
    title: str(root.title, field + '.title', { max: 160 }) || legacy.title,
    note: str(root.note, field + '.note', { max: 500 }),
    parts: uniqueParts,
  };
}

function uniqueIds(items) {
  const seen = new Set();
  items.forEach((item) => {
    if (seen.has(item.id)) item.id = randomUUID();
    seen.add(item.id);
  });
  return items;
}

/* ---------- rules ---------- */

function validateCategories(input, field, maxCategories) {
  const categories = asArray(input, field, maxCategories).map((raw, index) => {
    const categoryField = field + '[' + index + ']';
    const item = asObject(raw, categoryField);
    const laws = asArray(item.laws, categoryField + '.laws', 500).map((law, lawIndex) => {
      const lawField = categoryField + '.laws[' + lawIndex + ']';
      const lawObject = asObject(law, lawField);
      return {
        id: asId(lawObject.id),
        text: str(lawObject.text, lawField + '.text', { required: true, max: 5000 }),
        typography: typographyField(lawObject.typography, lawField + '.typography'),
      };
    });
    return {
      id: asId(item.id),
      title: str(item.title, categoryField + '.title', { required: true, max: 200 }),
      typography: typographyField(item.typography, categoryField + '.typography'),
      laws,
    };
  });
  uniqueIds(categories);
  categories.forEach((category) => uniqueIds(category.laws));
  return categories;
}

function validateRulesGroups(input, legacyRules, legacyTitle) {
  const source = Array.isArray(input) && input.length
    ? input
    : Array.isArray(legacyRules) && legacyRules.length
      ? [{
          id: 'group-main',
          title: legacyTitle || 'قوانين السيرفر',
          description: '',
          categories: legacyRules,
        }]
      : Array.isArray(input)
        ? input
        : [];

  const groups = asArray(source, 'rulesGroups', 20).map((raw, index) => {
    const field = 'rulesGroups[' + index + ']';
    const item = asObject(raw, field);
    return {
      id: asId(item.id),
      title: str(item.title, field + '.title', { required: true, max: 200 }),
      description: str(item.description, field + '.description', { max: 2000 }),
      typography: typographyField(item.typography, field + '.typography'),
      descriptionTypography: typographyField(item.descriptionTypography, field + '.descriptionTypography'),
      categories: validateCategories(item.categories, field + '.categories', 100),
    };
  });
  uniqueIds(groups);
  return groups;
}

/* ---------- sections ---------- */

function validateBlocks(input, field) {
  return asArray(input, field, 20).map((raw, index) => {
    const blockField = field + '[' + index + ']';
    const item = asObject(raw, blockField);
    const type = str(item.type, blockField + '.type', { required: true, max: 20 });
    if (!BLOCK_TYPES.has(type)) fail(blockField + '.type', 'نوع البلوك غير مدعوم.');
    const id = asId(item.id);

    if (type === 'text') {
      return {
        id,
        type,
        text: str(item.text, blockField + '.text', { required: true, max: 5000 }),
        typography: typographyField(item.typography, blockField + '.typography'),
      };
    }

    if (type === 'list') {
      const items = asArray(item.items, blockField + '.items', 50)
        .map((entry, entryIndex) =>
          str(entry, blockField + '.items[' + entryIndex + ']', { required: true, max: 500 })
        )
        .filter(Boolean);
      return { id, type, items, typography: typographyField(item.typography, blockField + '.typography') };
    }

    const cards = asArray(item.cards, blockField + '.cards', 12).map((entry, entryIndex) => {
      const cardField = blockField + '.cards[' + entryIndex + ']';
      const card = asObject(entry, cardField);
      return {
        id: asId(card.id),
        title: str(card.title, cardField + '.title', { required: true, max: 120 }),
        text: str(card.text, cardField + '.text', { max: 1000 }),
        imageUrl: asImage(card.imageUrl, cardField + '.imageUrl'),
        typography: typographyField(card.typography, cardField + '.typography'),
        textTypography: typographyField(card.textTypography, cardField + '.textTypography'),
      };
    });
    uniqueIds(cards);
    return { id, type, cards };
  }).map((block) => block);
}

function validateSections(input, homeBannerUrl) {
  const root = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const rawItems = Array.isArray(root.items) ? root.items.slice(0, 40) : [];
  const seen = new Set();
  const items = [];
  let customCount = 0;

  rawItems.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const field = 'sections.items[' + index + ']';
    const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!rawId || !ID_PATTERN.test(rawId) || seen.has(rawId)) return;
    const builtin = BUILTIN_LABELS.has(rawId);

    if (builtin) {
      seen.add(rawId);
      const banner = validateBanner(raw.banner, field + '.banner');
      items.push({
        id: rawId,
        kind: 'builtin',
        label: str(raw.label, field + '.label', { max: 40 }) || BUILTIN_LABELS.get(rawId),
        visible: rawId === 'home' ? true : asBoolean(raw.visible, true),
        banner: rawId === 'home'
          ? {
              ...banner,
              imageUrl: homeBannerUrl || banner.imageUrl,
              height: raw.banner && BANNER_HEIGHTS.has(raw.banner.height) ? banner.height : 'tall',
            }
          : banner,
        typography: typographyParts(raw.typography, field + '.typography'),
      });
      return;
    }

    if (customCount >= MAX_CUSTOM_SECTIONS) {
      fail('sections.items', 'عدد الأقسام المخصصة يتجاوز الحد (' + MAX_CUSTOM_SECTIONS + ').');
    }
    customCount += 1;
    seen.add(rawId);
    const label = str(raw.label, field + '.label', { max: 40 });
    const title = str(raw.title, field + '.title', { max: 160 }) || label;
    items.push({
      id: rawId,
      kind: 'custom',
      label: label || title || 'قسم جديد',
      visible: asBoolean(raw.visible, true),
      title,
      description: str(raw.description, field + '.description', { max: 2000 }),
      banner: validateBanner(raw.banner, field + '.banner'),
      typography: typographyParts(raw.typography, field + '.typography'),
      blocks: validateBlocks(raw.blocks, field + '.blocks'),
    });
  });

  BUILTIN_SECTIONS.forEach(([id, label]) => {
    if (!seen.has(id)) {
      items.push({
        id,
        kind: 'builtin',
        label,
        visible: true,
        banner: {
          imageUrl: id === 'home' ? (homeBannerUrl || '') : '',
          height: id === 'home' ? 'tall' : 'medium',
          overlay: id === 'home' ? 58 : 45,
          position: 'center',
          showTitle: true,
        },
        typography: undefined,
      });
      seen.add(id);
    }
  });

  return { items };
}

/* ---------- content ---------- */

export function validateContent(input) {
  const root = asObject(input, 'content');

  const generalInput = asObject(root.general, 'general');
  const general = {
    siteName: str(generalInput.siteName, 'general.siteName', { required: true, max: 120 }),
    description: str(generalInput.description, 'general.description', { max: 4000 }),
    discordUrl: asUrl(generalInput.discordUrl, 'general.discordUrl'),
    logoUrl: asImage(generalInput.logoUrl, 'general.logoUrl') || '/logo.svg',
    bannerUrl: asImage(generalInput.bannerUrl, 'general.bannerUrl') || '/bg.svg',
  };

  const store = asArray(root.store, 'store', 200).map((product, index) => {
    const item = asObject(product, 'store[' + index + ']');
    return {
      id: asId(item.id),
      name: str(item.name, 'store[' + index + '].name', { required: true, max: 160 }),
      description: str(item.description, 'store[' + index + '].description', { max: 4000 }),
      price: str(item.price, 'store[' + index + '].price', { max: 80 }),
      purchaseUrl: asUrl(item.purchaseUrl, 'store[' + index + '].purchaseUrl'),
      imageUrl: asImage(item.imageUrl, 'store[' + index + '].imageUrl'),
      typography: typographyField(item.typography, 'store[' + index + '].typography'),
      descriptionTypography: typographyField(item.descriptionTypography, 'store[' + index + '].descriptionTypography'),
    };
  });
  uniqueIds(store);

  const servers = asArray(root.servers, 'servers', 100).map((server, index) => {
    const item = asObject(server, 'servers[' + index + ']');
    return {
      id: asId(item.id),
      name: str(item.name, 'servers[' + index + '].name', { required: true, max: 160 }),
      description: str(item.description, 'servers[' + index + '].description', { max: 4000 }),
      ip: str(item.ip, 'servers[' + index + '].ip', { max: 120 }),
      connectUrl: asUrl(item.connectUrl, 'servers[' + index + '].connectUrl'),
      imageUrl: asImage(item.imageUrl, 'servers[' + index + '].imageUrl'),
      typography: typographyField(item.typography, 'servers[' + index + '].typography'),
      descriptionTypography: typographyField(item.descriptionTypography, 'servers[' + index + '].descriptionTypography'),
    };
  });
  uniqueIds(servers);

  const founders = asArray(root.founders, 'founders', 100).map((founder, index) => {
    const item = asObject(founder, 'founders[' + index + ']');
    return {
      id: asId(item.id),
      name: str(item.name, 'founders[' + index + '].name', { required: true, max: 120 }),
      role: str(item.role, 'founders[' + index + '].role', { max: 240 }),
      discordUsername: str(item.discordUsername, 'founders[' + index + '].discordUsername', { max: 120 }),
      avatarUrl: asImage(item.avatarUrl, 'founders[' + index + '].avatarUrl'),
      typography: typographyField(item.typography, 'founders[' + index + '].typography'),
      roleTypography: typographyField(item.roleTypography, 'founders[' + index + '].roleTypography'),
    };
  });
  uniqueIds(founders);

  const activationInput = asObject(root.activation, 'activation');
  const activation = {
    defaultUrl: asUrl(activationInput.defaultUrl, 'activation.defaultUrl'),
    form: validateActivationForm(activationInput.form, 'activation.form'),
    buttons: asArray(activationInput.buttons, 'activation.buttons', 50).map((button, index) => {
      const item = asObject(button, 'activation.buttons[' + index + ']');
      return {
        id: asId(item.id),
        label: str(item.label, 'activation.buttons[' + index + '].label', { required: true, max: 80 }),
        url: asUrl(item.url, 'activation.buttons[' + index + '].url', { required: true }),
        typography: typographyField(item.typography, 'activation.buttons[' + index + '].typography'),
      };
    }),
  };
  uniqueIds(activation.buttons);

  const customizationInput = asObject(root.customization, 'customization');
  const colorsInput = asObject(customizationInput.colors, 'customization.colors');
  const colors = {
    primary: asHex(colorsInput.primary, 'customization.colors.primary', '#c1121f'),
    accent: asHex(colorsInput.accent, 'customization.colors.accent', '#f2b705'),
    background: asHex(colorsInput.background, 'customization.colors.background', '#0f172a'),
    card: asHex(colorsInput.card, 'customization.colors.card', '#1e0f26'),
    text: asHex(colorsInput.text, 'customization.colors.text', '#f8fafc'),
    border: asHex(colorsInput.border, 'customization.colors.border', '#c1121f'),
  };

  const fontSize = str(customizationInput.fontSize, 'customization.fontSize', { max: 20 });
  if (!['small', 'medium', 'large'].includes(fontSize)) {
    fail('customization.fontSize', 'حجم الخط يجب أن يكون small أو medium أو large.');
  }

  const textsInput = asObject(customizationInput.texts, 'customization.texts');
  const textKeys = [
    ['heroButton', 120],
    ['rulesTitle', 160],
    ['rulesDesc', 2000],
    ['storeTitle', 160],
    ['storeDesc', 2000],
    ['serversTitle', 160],
    ['serversDesc', 2000],
    ['foundersTitle', 160],
    ['foundersDesc', 2000],
    ['footerText', 4000],
  ];
  const texts = {};
  textKeys.forEach(([key, max]) => {
    texts[key] = str(textsInput[key], 'customization.texts.' + key, { max });
  });

  const typography = {
    globals: validateGlobalTypography(
      asObject(customizationInput.typography || {}, 'customization.typography').globals,
      'customization.typography.globals'
    ),
  };

  const rulesGroups = validateRulesGroups(
    root.rulesGroups,
    root.rules,
    texts.rulesTitle || 'قوانين السيرفر'
  );

  return {
    general,
    sections: validateSections(root.sections, general.bannerUrl),
    rulesGroups,
    store,
    servers,
    founders,
    activation,
    customization: { colors, fontSize, texts, typography },
  };
}

/** Normalizes content read from storage or a snapshot without throwing on legacy shapes. */
export function normalizeStoredContent(input) {
  try {
    return validateContent(input);
  } catch {
    return input;
  }
}

export { BUILTIN_SECTIONS, DEFAULT_ACTIVATION_FORM, MAX_QUESTIONS };
