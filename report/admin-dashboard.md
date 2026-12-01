# تقرير: لوحة تحكم The Realm Cfw — 2026-11-30

| البند | القيمة |
|---|---|
| النطاق | `C:\Users\user\Documents\realm` — توسعة المشروع القائم، لا إعادة بناء |
| البيئة | Node.js 24.15.0 على Windows، `node:sqlite` المدمج |
| الاعتماديات الخارجية | **صفر** — لا `npm install` مطلوب |
| قاعدة البيانات | `app/data/realm.db` (SQLite) + `app/data/uploads/` |
| أدلة الواجهة | `checks/admin-2026-11-30/` — 22 لقطة |
| اختبارات الخادم | `app/test/api.test.mjs` — 20/20 ناجح |
| اختبار الواجهة E2E | 38/38 ناجح على Chrome 158 (CDP) |
| الحالة | مكتمل ومُختبَر؛ لم يُنشر على استضافة خارجية |

---

## 1. ما تم إنجازه

### 1.1 خادم حقيقي بدل الموقع الثابت

أُضيف خادم HTTP كامل داخل `app/server/` مبني على وحدات Node المدمجة فقط:

- `config.mjs` — قراءة `PORT`/`HOST`/`DATA_DIR`/`BASE_PATH`/`COOKIE_SECURE`/`TRUST_PROXY`/`ADMIN_PASSWORD`.
- `db.mjs` — فتح SQLite، إنشاء الجداول، بذر المحتوى من `src/seed.json` عند أول تشغيل، سجل إصدارات المحتوى.
- `auth.mjs` — scrypt لكلمة المرور، جلسات عشوائية 32 بايت مخزّنة كـ SHA-256، حد محاولات الدخول.
- `validate.mjs` — تحقق كامل من مخطط المحتوى مع رسالة خطأ تُسمّي الحقل.
- `uploads.mjs` — تحقق من بايتات الصورة الفعلية (PNG/JPEG/WebP/GIF)، حد 5MB، أسماء عشوائية.
- `http.mjs` — قراءة جسم محدودة، CSP بـ nonce، `nosniff`، منع التضمين، حماية من اجتياز المسار.
- `app.mjs` — المسارات: `/`, `/admin`, `/api/site`, `/api/admin/{session,login,logout,content,upload,password}`, `/uploads/*`, `/health`.
- `index.mjs` — نقطة التشغيل.

الصفحة العامة تُبنى من القالب ثم يُحقن المحتوى الحالي من قاعدة البيانات في `#site-data` عند كل طلب، فأي حفظ في اللوحة يظهر فوراً بلا إعادة بناء.

### 1.2 لوحة التحكم

`app/src/admin.html` + `admin.css` + `admin.js` (‏~46 KB منطق):

| التبويب | المحتوى |
|---|---|
| عام | اسم الموقع، الوصف، رابط الديسكورد، تغيير كلمة المرور، شعار دائري، بانر الهيرو |
| القوانين | 13 فئة و42 قانوناً، إضافة/تعديل/حذف/ترتيب، ترقيم تلقائي |
| المتجر | منتج: اسم، وصف، سعر، رابط شراء، صورة |
| السيرفرات | اسم، وصف، IP، رابط اتصال، صورة |
| المؤسسون | الاسم، الدور، اسم الديسكورد، الصورة الرمزية (3 الحقيقيون) |
| التفعيل | رابط افتراضي + أزرار إضافية مسمّاة |
| التخصيص | 6 ألوان بمُنتقي HEX، 3 أحجام خط، 10 نصوص أقسام، معاينة حيّة |

آلية العمل:

- **حفظ واحد صريح**: زر «حفظ التغييرات» فقط؛ لا كتابة تلقائية على الخادم.
- **مسودة لكل تبويب** في الذاكرة: التنقل بين التبويبات لا يفقد التعديلات.
- **استعادة المسودة** من `localStorage` مع سؤال عند إعادة فتح الصفحة، وتحذير `beforeunload` إن كانت هناك تعديلات.
- **تزامن تفاؤلي**: كل حفظ يحمل `baseRevision`، والتعارض يُرفض بـ 409 مع رسالة واضحة.
- **رفع فوري**: اختيار الصورة يرفعها ويظهر المعاينة قبل الحفظ، مع حالات تحميل.
- **تأكيد الحذف** في نافذة منبثقة، وتعطيل الزر أثناء الحفظ لمنع التكرار.
- **ألوان وخطوط حيّة**: تغيير اللون/الخط يعيد رسم صفحة المعاينة فوراً.

### 1.3 الموقع العام

- زر **«لوحة التحكم»** في الهيدر يفتح نافذة كلمة المرور ثم يحوّل إلى `/admin`.
- الشعار والعنوان والوصف والبانر من قاعدة البيانات.
- القوانين صارت أكورديون بفئات، والقوانين مرقّمة تلقائياً، **بنفس نص القوانين الأصلي حرفياً**.
- المتجر والسيرفرات والمؤسسون والتفعيل تُرسم من البيانات المحفوظة.
- الألوان وأحجام الخط ونصوص الأقسام تُطبَّق عبر متغيرات CSS.
- قسم الوظائف كما هو ويستخدم رابط ديسكورد الموقع؛ زر X بقي «قريباً»؛ مسار التفعيل لم يتغيّر سلوكياً.

---

## 2. الملفات

### جديدة

| الملف | الحجم | الوظيفة |
|---|---|---|
| `app/server/config.mjs` | 1.8 KB | الإعدادات |
| `app/server/db.mjs` | 7.2 KB | SQLite + البذر + الإصدارات |
| `app/server/auth.mjs` | 6.2 KB | scrypt + الجلسات + الحد |
| `app/server/validate.mjs` | 8.4 KB | تحقق المخطط |
| `app/server/uploads.mjs` | 2.8 KB | رفع الصور |
| `app/server/http.mjs` | 8.9 KB | أدوات HTTP + CSP |
| `app/server/app.mjs` | 15.5 KB | التوجيه والمصادقة |
| `app/server/index.mjs` | 1.7 KB | التشغيل |
| `app/src/seed.json` | 10.8 KB | 13 فئة / 42 قانوناً + المحتوى الحقيقي |
| `app/src/admin.html` | 22.0 KB | هيكل اللوحة |
| `app/src/admin.css` | 24.2 KB | تنسيق اللوحة |
| `app/src/admin.js` | 46.2 KB | منطق اللوحة |
| `app/test/api.test.mjs` | 10.3 KB | 20 اختباراً |
| `app/README.md` | 2.9 KB | التشغيل والنشر |

### معدّلة

| الملف | التغيير |
|---|---|
| `app/src/index.html` | قالب ديناميكي + زر اللوحة + نافذة الدخول |
| `app/src/main.js` | رسم الموقع من البيانات + الثيم + الدخول |
| `app/src/styles.css` | متغيرات الثيم + شبكات البطاقات + واجهة الجوال |
| `app/build.mjs` | بناء صفحتين + snapshot + نسخ الصور |
| `app/package.json` | `build`/`start`/`dev`/`serve`/`test`/`clean` |

### مولّدة (غير مرفوعة إلى git)

`app/dist/`، `app/data/`، و`checks/` — الأولى والثانية في `.gitignore` جزئياً بحسب الأصل؛ `app/dist` مرفوع لأنه ناتج النشر الحالي.

---

## 3. الأدلة

### 3.1 اختبارات الخادم — `npm test`

```
✔ seeds real site content and serves the public API
✔ serves the public page with injected data and a CSP nonce
✔ serves the admin page
✔ blocks admin content without a session
✔ rejects a wrong password and reports the anonymous session
✔ rejects a POST without the CSRF header
✔ logs in with the default password
✔ reads and saves content with optimistic revision control
✔ rejects invalid content with a field error
✔ mirrors saved content into the public page
✔ uploads a valid PNG and serves it back
✔ rejects uploads that are not real images
✔ rejects oversized uploads
✔ rejects uploads without a session
✔ blocks path traversal attempts
✔ changes the password, ends other sessions and rejects the old password
✔ keeps content across a server restart
✔ rejects a weak replacement password
✔ logs out and clears the session cookie
✔ rate limits repeated failed logins

ℹ tests 20  ℹ pass 20  ℹ fail 0
```

### 3.2 اختبار الواجهة E2E — Chrome 158 عبر CDP

```
PASS server started
PASS chrome devtools connected
PASS public title
PASS admin entry button present
PASS rules rendered
PASS laws numbered :: 42
PASS admin login screen shown
PASS logged in with default password
PASS default password warning shown
PASS save enabled after edit
PASS saved content from UI
PASS server persisted new name
PASS value survives reload
PASS logo uploaded and previewed
PASS saved uploaded logo
PASS logo url stored
PASS added law
PASS delete confirmation shown
PASS deleted law after confirm
PASS saved store product
PASS saved server
PASS founders seeded
PASS saved activation links
PASS live theme preview updates
PASS saved customization
PASS public site name
PASS public rules title
PASS public logo from upload
PASS public store card
PASS public servers + dropdown :: 1/1
PASS public founders
PASS public font size
PASS no horizontal overflow on mobile
PASS logout returns to public site
PASS header admin button opens password prompt
PASS modal login redirects to dashboard
PASS no console errors
PASS no page exceptions

ALL PASSED (38 checks)
```

يعمل الاختبار على قاعدة بيانات مؤقتة ومجلد رفع مؤقت، ثم يحذفهما — لذلك لا يمسّ بيانات التطوير.

### 3.3 السيناريوهات العشرة المطلوبة

| # | السيناريو | النتيجة | الدليل |
|---|---|---|---|
| 1 | الدخول بكلمة المرور الافتراضية | ✅ | `03-admin-login-1440.png` + E2E |
| 2 | تغيير كلمة المرور ورفض القديمة | ✅ | `api.test.mjs` (اختبار 16 و18) |
| 3 | إضافة/تعديل/حذف في كل الأقسام | ✅ | E2E: قانون، منتج، سيرفر، تفعيل، مؤسسون |
| 4 | رفع الصور والمعاينة | ✅ | `05-admin-general-uploaded-1440.png` |
| 5 | بقاء البيانات بعد إعادة التحميل وإعادة التشغيل | ✅ | E2E + اختبار «server restart» |
| 6 | انعكاس الحفظ على الموقع العام | ✅ | `13`–`16` |
| 7 | الروابط (ديسكورد، شراء، اتصال، تفعيل) | ✅ | `14`–`16`، وقيم `href` من API |
| 8 | الألوان والخطوط والنصوص | ✅ | `12-admin-customization-1440.png` |
| 9 | الجوال والتابلت | ✅ | `17`–`20` بأبعاد 390 و768 (والتحقق النهائي: 61 فحصاً) |
| 10 | عدم كسر الميزات القديمة | ✅ | قوانين 42، الوظائف، X «قريباً»، التفعيل |

### 3.4 اللقطات

`checks/admin-2026-11-30/` — 31 ملفاً: الصفحة العامة (سطح مكتب/تابلت/جوال)، شاشة الدخول، كل تبويب، نافذة تأكيد الحذف، نافذة الدخول من الهيدر، والموقع بعد التحديث، ولقطات مدير الأقسام وقوائم القوانين.

---

## 4. الأمان

- كلمة المرور: scrypt + salt عشوائي، لا تُخزَّن كنص ولا تُرسل إلى المتصفح.
- الجلسة: كوكي `HttpOnly` + `SameSite=Strict` + `Path=/`، 12 ساعة، مخزّنة كـ SHA-256، وتُلغى كل الجلسات عند تغيير كلمة المرور.
- كل طلب تعديل يتطلب جلسة + ترويسة `X-CSRF` + التحقق من المصدر.
- حد الدخول: 5 محاولات لكل IP / 15 دقيقة.
- الصور: فحص البايتات الفعلية لا `Content-Type`، حد 5MB، أسماء UUID، ومنع أي تنفيذ.
- CSP بـ nonce لكل تحميل، و`nosniff`، و`frame-ancestors 'none'`.
- لا أسرار ولا مفاتيح في الواجهة.

---

## 5. المطلوب خارجياً

1. **استضافة تدعم Node 22.13+ وقرصاً دائماً.** GitHub Pages الحالية لا تكفي (لا خادم ولا قاعدة بيانات).
2. نقل المشروع كاملاً مع `app/data/` عند الترحيل.
3. ضبط المتغيرات على السيرفر: `HOST=0.0.0.0`، `COOKIE_SECURE=1`، `TRUST_PROXY=1` خلف Nginx/CDN.
4. HTTPS إلزامي عند `COOKIE_SECURE=1`.
5. **تغيير كلمة المرور من `realm123` فور النشر.**
6. نسخ احتياطي دوري لـ `app/data/` (قاعدة + صور).

خطوات النشر الكاملة في `app/README.md`.

---

## 6. ملاحظات وحدود

- `app/dist/index.html` يحمل نسخة snapshot من البذر؛ الخادم يستبدلها بالمحتوى الحقيقي عند كل طلب، فالنشر الثابت يبقى صالحاً كنسخة قراءة فقط.
- Node أقل من 22.13 يفشل عند `node:sqlite`.
- اختبار الواجهة استخدم Chrome المثبّت مسبقاً عبر CDP، لا Playwright، لأن حزمة المتصفح الخاصة بـ Playwright MCP لم تكن مثبّتة وقت التشغيل (ثُبّتت لاحقاً: `chromium-1255`). السكربت القابل لإعادة التشغيل محفوظ في `checks/admin-2026-11-30/cdp-e2e.mjs`.
- بيانات التطوير الحالية: إصدار 1، بلا جلسات، بلا صور مرفوعة، وكلمة المرور الافتراضية سليمة.

---

## 7. النسخ الاحتياطي

- ما قبل التغيير: `realm-backups\realm-2026-11-30-pre-admin.zip` (26,764,227 بايت).
- بعد التغيير: `realm-backups\realm-2026-11-30-admin-dashboard.zip` (10,634,465 بايت — يضم `app` مع `data`، والفحوص، والسجلات، والتقرير).
- git: `5e48a1a` لقطة ما قبل التغيير، `a2af92e` تنفيذ اللوحة، `ca21f69` تنظيف لقطة مكررة، `3ccb747` مدير الأقسام وقوائم القوانين، `88b3e3f` البانرات والخطوط والخطوط الذاتية.

### 7.1 نسخة ما بعد التحديث الثاني

- `realm-backups\realm-2026-11-30-sections-rules-groups.zip` (~14.2 ميغابايت — يضم `app` مع `data`، و`checks`، والسجلات، والتقارير).
- أُنشئت بعد إيقاف الخادم لتحرير قفل قاعدة البيانات، ثم أُعيد تشغيله.

---

## 8. تحديث: مدير الأقسام وقوائم القوانين المتعددة (2026-11-30)

### 8.1 ما أُضيف

- **مدير أقسام** داخل تبويب «التخصيص»: ترتيب الأقسام السبعة (أعلى/أسفل)، إعادة تسمية الاسم الظاهر في شريط التنقل، وإظهار/إخفاء كل قسم، مع منع إخفاء «الرئيسية» في الواجهة والخادم معاً.
- **صفحات مخصصة** حتى 10 صفحات: لكل صفحة اسم في التنقل، عنوان، وصف اختياري، وبلوكات محتوى.
- **أنواع البلوكات الثلاثة**: نص، قائمة نقاط، وبطاقات (صورة + عنوان + نص)، حتى 20 بلوكاً لكل صفحة و12 بطاقة لكل بلوك، مع رفع صور البطاقات من نفس المحرر.
- **الإخفاء من التنقل فقط**: القسم المخفي يختفي من الشريط ويبقى موجوداً في الصفحة ويعمل عبر رابطه المباشر مثل `#store` — كما اختار المالك صراحةً.
- **قوائم قوانين متعددة**: شريط قوائم فوق محرر القوانين (اختيار/إضافة/إعادة تسمية/ترتيب/حذف)، وكل قائمة فئاتها وقوانينها المستقلة.
- **العرض العام**: كل القوائم تُعرض داخل قسم القوانين نفسه، لكل قائمة عنوان ووصف وترقيم فئات يبدأ من 1. عنوان القائمة يُخفى تلقائياً عند وجود قائمة واحدة فقط، فلا يتغير شكل الصفحة الحالية.
- **ترحيل تلقائي**: المحتوى القديم ذو المفتاح `rules` يُقرأ كقائمة واحدة (13 فئة / 42 قانوناً) دون كتابة قسرية في قاعدة البيانات.
- **معاينة الثيم** تعكس الآن أسماء الأقسام المرئية وترتيبها.

### 8.2 نموذج البيانات

```text
sections.items[] = { id, kind: 'builtin' | 'custom', label, visible,
                     title?, description?, blocks? }   // 7 أساسية + 10 مخصصة
block = { id, type: 'text', text }
      | { id, type: 'list', items[] }
      | { id, type: 'cards', cards[] = { id, title, text, imageUrl } }

rulesGroups[] = { id, title, description, categories[] }
category      = { id, title, laws[] = { id, text } }
```

الحدود المفروضة في الخادم (`app/server/validate.mjs`): 10 أقسام مخصصة، 20 بلوكاً، 12 بطاقة، 50 عنصر قائمة، 20 قائمة قوانين، 100 فئة لكل قائمة، 500 قانون لكل فئة. رفض أنواع البلوكات غير المعروفة، وتكرار المعرّفات، وإخفاء «الرئيسية»، وروابط الصور غير الآمنة.

### 8.3 التحقق

| # | السيناريو | النتيجة | الدليل |
|---|---|---|---|
| 1 | إضافة قائمة قوانين ثانية وفئة وقانون وحفظها | ✅ | E2E «second rules group added» + لقطة `22` |
| 2 | عرض القائمتين داخل قسم واحد وترقيم يبدأ من 1 لكل قائمة | ✅ | E2E «numbering restarts per group» `["1","1"]` + لقطتا `25` و`25b` |
| 3 | إنشاء صفحة مخصصة بالبلوكات الثلاثة | ✅ | E2E + لقطتا `23` و`26` |
| 4 | إخفاء قسم من التنقل مع بقاء الرابط المباشر | ✅ | E2E «hidden section reachable by direct link» + لقطة `24` |
| 5 | منع إخفاء «الرئيسية» | ✅ | E2E + اختبار API «keeps home visible» |
| 6 | إعادة التسمية والترتيب | ✅ | E2E «renamed section label» + لقطة `25` |
| 7 | ترحيل المحتوى القديم | ✅ | اختبار API «migrates legacy rules into a single rules group» |
| 8 | رفض الأنواع غير المعروفة وتكرار المعرّفات وحد الأقسام | ✅ | 3 اختبارات API سلبية |
| 9 | الجوال | ✅ | `27-public-custom-page-390.png` بلا تجاوز أفقي |

- `npm test`: **26/26** ناجح.
- E2E عبر CDP: **61/61** فحصاً ناجحاً، بلا أخطاء console أو استثناءات صفحة.
- السكربت القابل لإعادة التشغيل: `checks/admin-2026-11-30/cdp-e2e.mjs` (يشغّل خادماً مؤقتاً وChrome معزولاً).

### 8.4 اللقطات الجديدة

| الملف | المحتوى |
|---|---|
| `22-admin-rules-groups-1440.png` | شريط قوائم القوانين ومحرر القائمة النشطة |
| `23-admin-sections-1440.png` | مدير الأقسام: الترتيب، الأسماء، مفاتيح الظهور |
| `23b-admin-section-blocks-1440.png` | محرر بلوكات الصفحة المخصصة |
| `24-public-hidden-store-1440.png` | قسم مخفي من التنقل ويُفتح بالرابط المباشر |
| `25-public-rules-groups-1440.png` | القائمة الأولى بعنوانها |
| `25b-public-rules-group2-1440.png` | القائمة الثانية وترقيمها المستقل |
| `26-public-custom-page-1440.png` | صفحة مخصصة بالبلوكات الثلاثة |
| `27-public-custom-page-390.png` | الصفحة المخصصة على الجوال |

### 8.5 ملاحظات

- الحفظ ما زال صريحاً واحداً لكل التبويبات، والمسودة المحلية تُطبَّع عند التحميل فتحصل على `sections` و`rulesGroups` الافتراضيين.
- المحتوى المخزَّن يُطبَّع عند القراءة والبناء (`normalizeStoredContent`)، لذا لا يحتاج النشر الحالي إلى خطوة ترحيل يدوية.
- بطاقة بلا صورة تُعرض بتدرّج زخرفي بدل أيقونة صورة مكسورة.

---

## 9. تحديث: بانرات الصفحات، تخصيص الخط لكل عنصر، وخطوط ذاتية الاستضافة (2026-11-30)

### 9.1 ما أُضيف

- **بطاقة «بانرات الصفحات»** واحدة في تبويب «التخصيص»: صورة بانر لكل صفحة (الرئيسية + الأقسام الستة + الصفحات المخصصة) مع الارتفاع (قصير/متوسط/طويل)، الموضع (وسط/أعلى/أسفل)، التغطية 0–90، وخيار إظهار عنوان الصفحة داخل البانر.
- **ربط الرئيسية بالبانر العام**: أي تعديل على «صورة البانر الرئيسية» في تبويب عام يظهر في بطاقة البانرات وبالعكس، في المسودة وفي المحتوى المحفوظ.
- **صفحة بلا صورة = لا تغيير بصري**: لا يُبنى شريط بانر إطلاقاً، فتبقى الأقسام الحالية بمظهرها ومسافاتها.
- **بطاقة «الخطوط الافتراضية»**: 23 نوع عنصر، لكل نوع الخط والحجم والوزن الافتراضية، وزر «مسح» لإرجاع العنصر إلى تنسيقات القالب.
- **زر «Aa» لكل عنصر قابل للتعديل**: قسم (عنوان/وصف/بانر/رابط تنقل/زر)، قائمة قوانين (عنوان/وصف)، فئة، قانون، منتج (اسم/وصف)، سيرفر (اسم/وصف)، مؤسس (اسم/دور)، زر تفعيل، بلوك نصي/قائمة، بطاقة (عنوان/نص). يفتح نافذة معاينة حيّة ثم «تطبيق» أو «إعادة تعيين». الزر يظهر بلون مميّز عند وجود تخصيص فعّال.
- **ترتيب التطبيق**: تخصيص العنصر ← الافتراضي لنوعه ← تنسيقات القالب. أي حقل غير مخصَّص لا يُلمس.
- **عرض البانرات في الموقع**: شريط بانر للصفحة بصورته وتدرّج تغطيته وارتفاعه وموضعه، يحلّ محل عنوان الصفحة ووصفها عندما يكون العنوان داخل البانر مفعّلاً، مع الحفاظ على المسافة الصحيحة.
- **الخطوط الستة مستضافة ذاتياً**: Cairo، Tajawal، Almarai، Noto Kufi Arabic، Readex Pro، Changa — 26 ملف woff2 (614,740 بايت) في `app/src/fonts/`، و`@font-face` مع `unicode-range` و`display=swap` في `fonts.css` تُدمج في CSS الصفحتين، وتُنقل إلى `dist/fonts/`. أُزيل طلب Google Fonts نهائياً و`font-src 'self'` في CSP.
- **أداء وتخزين مؤقت**: ضغط br/gzip حسب `Accept-Encoding`، `ETag` + `Cache-Control: no-cache` + دعم 304 لكل HTML و`/api/site`، كاش داخلي للصفحات المبنيّة بمفتاح (ملف + إصدار المحتوى + basePath) يُصفَّر عند الحفظ، `immutable` للخطوط والصور المرفوعة، `Vary: Accept-Encoding`، وCSP ببصمات `sha256` بدل nonce ليبقى HTML ثابتاً.

### 9.2 نموذج البيانات

```text
section.banner      = { imageUrl, height: short|medium|tall, overlay: 0..90,
                        position: center|top|bottom, showTitle: bool }
section.typography  = { title, description, bannerTitle, bannerDescription, nav, button }
type.typography     = { family, size, weight }

product/servers/founders/laws/categories/groups/buttons/blocks/cards
  .typography        = { family, size, weight }
product|servers .descriptionTypography = { family, size, weight }
founders        .roleTypography        = { family, size, weight }
cards           .textTypography        = { family, size, weight }

customization.typography.globals[type] = { family, size, weight }  // 23 نوعاً
```

الحدود المفروضة في الخادم: `family` من القائمة المغلقة، `size` 10–96، `weight` 300–900 بمضاعفات 100، `height` و`position` من مجموعتين مغلقتين، `overlay` 0–90. أي قيمة خارجها تُرفض بـ 400 مع مسار الحقل.

### 9.3 التحقق

| # | السيناريو | النتيجة | الدليل |
|---|---|---|---|
| 1 | بطاقة البانرات تعرض كل صفحة (8 مع صفحة E2E المخصصة) | ✅ | E2E «banner card lists every page» |
| 2 | تغيير التغطية يعكس القيمة فورياً | ✅ | E2E «banner overlay control updates» |
| 3 | رفع صورة بانر من البطاقة | ✅ | E2E «page banner uploaded» |
| 4 | نافذة «Aa» تُفتح ببيانات العنصر الحالية والمعاينة الحيّة | ✅ | E2E + لقطة `28` |
| 5 | حفظ بانر قسم القوانين وخط عنوانه | ✅ | E2E «banner settings persisted» + «section typography persisted» |
| 6 | حفظ الخط الافتراضي للقوانين وتطبيقه في الموقع | ✅ | E2E «global typography persisted» + «public global law typography applied» |
| 7 | ظهور البانر بالارتفاع والموضع والخط على الصفحة العامة | ✅ | E2E + لقطة `30` |
| 8 | عدم تجاوز أفقي على الجوال | ✅ | E2E + لقطة `31` |
| 9 | الخطوط تُخدم من الموقع بـ `immutable` | ✅ | E2E «font served with immutable cache» |
| 10 | الضغط و304 وgzip للـ HTML | ✅ | E2E «html revalidates with 304» + «html served with gzip» |
| 11 | رفض خط/حجم/ارتفاع غير مدعوم | ✅ | اختبار API «rejects unsupported fonts, sizes and banner heights» |
| 12 | بقاء القوانين 42 والمعرّفات والتفعيل بلا تغيير | ✅ | E2E «laws numbered :: 42» |

- `npm test`: **30/30** ناجح (كان 26، وأُضيفت 4 اختبارات للبانرات/الخطوط/الضغط/الخطوط الذاتية).
- E2E عبر CDP: **78/78** فحصاً ناجحاً بلا أخطاء console ولا استثناءات صفحة.

### 9.4 اللقطات الجديدة

| الملف | المحتوى |
|---|---|
| `28-admin-typo-modal-1440.png` | نافذة تخصيص الخط مع المعاينة الحيّة |
| `29-admin-banners-1440.png` | بطاقة الخطوط الافتراضية وبطاقة البانرات |
| `30-public-rules-banner-1440.png` | بانر صفحة القوانين وخط Tajawal على العنوان |
| `31-public-rules-banner-390.png` | الصفحة نفسها على الجوال |
| `32-admin-banner-card-1440.png` | بطاقة «بانرات الصفحات» لكل الصفحات مع التغطية والارتفاع والموضع |

### 9.5 ملاحظات

- CSSOM فقط في تعديل الخطوط (`style.fontFamily/fontSize/fontWeight`)، لذا لم تُحتَج `style-src: unsafe-inline`.
- `#site-data` انتقل إلى `<template>` بدل `<script type="application/json">` لتجنّب أي التباس في سياسة CSP، ويُقرأ بـ `document.getElementById("site-data").content.textContent`.
- لا Service Worker؛ كل التخزين المؤقت عبر HTTP، ومفتاح الكاش الداخلي يتضمن إصدار المحتوى فلا تُخدم صفحة قديمة بعد الحفظ.
- زر «+ صفحة» في بطاقة البانرات ينقل إلى إنشاء صفحة مخصصة، والصفحة الجديدة تظهر في البطاقة مباشرة.

---

## 10. تصحيح: صورة البانر خلفية للصفحة لا شريط مؤطّر (2026-12-01)

### 10.1 المشكلة

- في اللقطة `30` الأولى ظهرت الصورة داخل مستطيل مؤطّر بعرض 1180px فوق المحتوى، والعنوان فوقه، ثم تبدأ الصفحة من جديد. هذا ليس ما طُلب: الصورة يجب أن تكون خلفية الصفحة الفعلية.

### 10.2 التغيير

- `main.js`: `applySectionBackdrop()` يضع الصورة على `<section>` نفسه مع تدرّج يدمجها في لون الصفحة، `clearSectionBackdrop()` يزيلها عند إعادة الرسم، و`attachBanner()` يحوّل `.container` إلى لوحة `.page-panel`. أُزيل عنصر `<img>` والشريط المؤطّر من `buildPageBanner()`.
- `styles.css`: `.page-banner` أصبح رأس صفحة شفافاً (بلا إطار ولا حدود ولا صورة داخلية)، والارتفاع يضبط مساحة العنوان فقط، واللوحة الزجاجية `section.has-page-image > .container.page-panel` تجعل النص مقروءاً فوق الصورة.
- صفحات بلا `.container` (تقديم وظائف) تأخذ لوحة `.coming-soon-card` المطابقة مع خلفية الصورة، ويُخفى عنوان البطاقة المكرر للبانر.
- «إظهار عنوان الصفحة» مفعّل: عنوان واحد في رأس البانر. مغلق: لا عنوان فوق الصورة ويبقى عنوان القسم في المحتوى (اللقطة `33` لا تُرسم فيها عنوان فوق الصورة، واللقطة المحلية للـ showTitle=false تُظهر العنوان داخل اللوحة).
- قسم القوانين: لا يكرر عنوان القائمة الأولى عنوان الصفحة المطابق له، وهو ما كان يظهر مرتين في اللقطة `30` السابقة.

### 10.3 التحقق

- `node build.mjs`: `dist/index.html` 122.7 KiB، `dist/admin.html` 170.3 KiB.
- `node --test`: **30/30** ناجح.
- E2E عبر CDP: **81/81** ناجح (زادت ثلاثة فحوص: «page image used as section backdrop»، «banner is not a framed strip»، «content panel over the backdrop»، ورابع «rules title not repeated»).
- لقطات جديدة: `33-public-rules-backdrop-1440.png`، `34-public-activation-backdrop-1440.png`، `35-public-jobs-backdrop-1440.png`، `36-public-rules-backdrop-390.png`، إضافة إلى إعادة توليد `30` و`31` بالتصميم الجديد.
- فحص الجوال: `scrollWidth` = 390 على عرض 390 و768، ولا تجاوز أفقي.
- فحص `showTitle=false` على نسخة معزولة من قاعدة البيانات: لا عنوان فوق الصورة، والعنوان داخل اللوحة مرة واحدة.

### 10.4 الالتزام والنسخة الاحتياطية

- الالتزام: `5ca295f` — «fix: page image is the section backdrop, not a framed strip».
- نسخة: `realm-backups\realm-2026-12-01-page-backdrop.zip` (~25.1 ميغابايت، 246 ملفاً) بُنيت من مجلد مرحلي بعد إيقاف الخادم و`PRAGMA wal_checkpoint(TRUNCATE)` (حجم `realm.db` 172,032 بايت).
- تحقق النسخة: استُخرجت كاملة → 246 ملفاً (25.57 ميغابايت)، 26 + 26 ملف خط، 40 لقطة (منها 4 جديدة `33`–`36`)، 14 صورة مرفوعة، و`realm.db` يُفتح ويُقرأ (الإصدار 13، 7 بانرات، قائمتان، 42 قانوناً).
- إصدار البيانات: 13 (حفظ E2E داخل نسخة معزولة ثم حفظ واحد على البيانات الحيّة أثناء اللقطة). الفرق عن 12: إزالة `typography: null` (بفضل الإصلاح) وتبديل صورة بانر «التفعيل» فقط — لا تغيير في العنوان أو القوانين أو القوائم.

### 9.6 الالتزام والنسخة الاحتياطية

- الالتزام: `88b3e3f` — «feat: page banners, per-element typography and self-hosted fonts» (53 ملفاً منها 52 ملف خط/سجل، والصفحات المبنية، واختبار E2E).
- نسخة ما بعد التحديث الثالث: `realm-backups\realm-2026-11-30-banners-typography-fonts.zip` (~19.6 ميغابايت، **240 مدخلاً**). بُنيت من مجلد مرحلي بعد إيقاف الخادم وبعد `PRAGMA wal_checkpoint(TRUNCATE)` (`realm.db-wal` = 0). المحتوى: `app` مع `data` و`src/fonts` و`dist/fonts` و12 صورة مرفوعة، و`checks` مع 36 لقطة و`cdp-e2e.mjs`، و3 ملفات قرارات و3 أخطاء وتقريران.
- **تحقق النسخة**: استُخرجت بالكامل إلى مجلد مؤقت → 240 ملفاً (20.22 ميغابايت)، 26 ملف خط في `src` و26 في `dist`، `realm.db` 159,744 بايت ويُفتح ويُقرأ (الإصدار 12، الاسم `The Realm Cfw`، 7 بانرات، 42 قانوناً). الضغط المباشر أثناء كتابة SQLite أنتج أرشيفاً غير مقروء أول مرة، لذا يُبنى دائماً من مجلد مرحلي بعد إيقاف الخادم.
- حالة البيانات الحيّة: إصدار قاعدة البيانات **12** (خُتم في 2026-11-30T20:57:44Z). فرق الإصدار 12 عن 11 **إضافي فقط**: `banner` لكل الأقسام السبعة مع 7 صور مرفوعة (كلها بالمحتوى نفسه)، وربط `general.bannerUrl` ببانر الرئيسية، و`customization.typography.globals = {}`، وحقل `typography: null` على الأقسام غير المخصَّصة. لا حذف ولا تغيير في القوانين (42) أو القوائم (2) أو المعرّفات.
- **الالتزامات اللاحقة**: `6bc7108` توثيق الالتزام والنسخة، و`42c1766` إصلاح `typography: null` + توثيق عزل الفحص وإعادة بناء النسخة.
- **تحقق من عزل الفحص**: `cdp-e2e.mjs` يمرّر `DATA_DIR` إلى الخادم الفرعي فعلاً؛ تشغيله الكامل بعد البناء ترك الإصدار كما هو (**12 → 12**) ولم يضف صفوفاً، فبيانات الفحص معزولة ولا تلمس `app/data`.
- **ملاحظة على `typography: null`**: في الإصدار 12 بقيت قيم `typography: null` على الأقسام غير المخصَّصة (مخزَّنة في `content` و`content_revisions`). أُصلح المُنتج في `typographyParts` (`app/server/validate.mjs`) لتُعيد `undefined` بدل `null`، فأي حفظ جديد يُنتج مخططاً نظيفاً بلا مفاتيح فارغة. المحتوى المحفوظ سابقاً لا يزال يحمل المفاتيح القديمة حتى الحفظ التالي من اللوحة؛ والتطبيع عند القراءة يحذفها في الذاكرة، فلا أثر لها على العرض أو الفحص.

---

## 11. تحديث: طلبات تفعيل حقيقية، تعديل الأسئلة، Webhook وبريد القبول، وقوائم القوانين بجانب بعضها (2026-12-01)

### 11.1 ما أُضيف

- **نموذج التفعيل بيانات لا HTML**: الأسئلة الـ13 الحالية نُقلت كما هي إلى `activation.form.parts` في `seed.json`، مع إضافة سؤال بريد إلكتروني إلزامي أولاً.
- **محرر أسئلة في اللوحة** (تبويب «التفعيل»): عنوان النموذج وملاحظته، إضافة/حذف أجزاء، إضافة/حذف/ترتيب أسئلة، نوع كل سؤال (نص قصير/نص طويل/بريد)، تلميح، ملاحظة تحت الحقل، وإلزامي نعم/لا. السؤال النصي كان يظهر بنجمة مزدوجة `**`، وأُصلح ذلك في التطبيع والواجهة والخادم.
- **إرسال فعلي**: `POST /api/activation` يتحقق من الأسئلة والحدود وينفذ CSRF وحدّ معدل (3 لكل IP في الساعة)، ويخزّن الطلب في جدول `applications` الجديد.
- **تبويب «طلبات التفعيل»** في اللوحة: عدّاد معلّق على التبويب، قائمة الطلبات، عرض كل الأجوبة بشبكة، «قبول» و«رفض» مع ملاحظة اختيارية تُرسل في البريد، وحذف الطلب.
- **Discord Webhook**: يُرسل الخادم مغناطيساً لكل طلب جديد (25 حقل كحد أقصى حسب حد Discord)، مع زر تجربة. الرابط يُخزَّن في `settings` ولا يدخل أبداً في `site-data`.
- **بريد القبول**: Resend أو Brevo عبر `fetch` المدمج (بلا حزم npm). القبول يُسجَّل دائماً، وتُحفظ حالة البريد والخطأ؛ لو لم يُهيّأ المزوّد يُكتب `not_configured` بدل فشل صامت.
- **القوائم بجانب بعضها**: `#rules-list.rules-columns` شبكة `auto-fit minmax(340px,1fr)` عند وجود أكثر من قائمة، وعمود واحد على ≤768px.

### 11.2 نموذج البيانات

```text
activation.form = {
  title, note,
  parts: [{ id, title, note, questions: [{ id, label, type, required, placeholder, help }] }]
}
application = { id, createdAt, status, email, answers[], originIp,
              decidedAt, decisionNote, mailStatus, mailError,
              webhookStatus, webhookError }
```

- أنواع السؤال: `text` · `textarea` · `email`. الحدود: 30 سؤالاً، 4 أجزاء، 300 حرفاً للعنوان، 4000 للجواب.
- إعدادات التكامل في جدول `settings`: `activation_webhook_url`, `activation_mail_provider`, `activation_mail_api_key`, `activation_mail_from`، وتُقرأ من متغيرات البيئة إن لم تُضبط من اللوحة.

### 11.3 التحقق

| # | السيناريو | النتيجة | الدليل |
|---|---|---|---|
| 1 | النموذج يُبنى من البيانات (13 حقلاً + حقل بريد) | ✅ | E2E «activation form renders from data» |
| 2 | إرسال النموذج يُخزَّن ويظهر في اللوحة | ✅ | E2E «application stored from the form» + «applications inbox lists the request» |
| 3 | محرر الأسئلة يعرض الأجزاء والأسئلة | ✅ | E2E «activation questions editor renders» |
| 4 | القوائم جنباً إلى جنب على 1440 وعمود واحد على 390 | ✅ | E2E «rules lists side by side» + «rules lists stack on mobile» |
| 5 | رفض أجوبة ناقصة أو بريد غير صالح | ✅ | اختبار API «rejects activation submissions…» |
| 6 | حفظ إعدادات التكامل ورفض webhook غير HTTPS | ✅ | اختبار API «saves integration settings…» |
| 7 | القبول يسجّل القرار ويرفض القرار الثاني | ✅ | اختبار API «decides an application» (409 عند التكرار) |
| 8 | حفظ تعديل الأسئلة ورفض نموذج بلا بريد | ✅ | اختبار API «saves an edited activation form…» |
| 9 | الرابط السري ومفتاح البريد لا يظهران في الموقع العام | ✅ | فحص `/api/site` مباشرة |

- `node --test`: **34/34** ناجح (كان 30، وأُضيفت أربعة اختبارات للتفعيل والتكامل والقرار والتحرير).
- E2E عبر CDP: **87/87** ناجح بلا أخطاء console.
- لقطات جديدة: `37-admin-applications-1440.png`، `38-admin-activation-questions-1440.png`، `39-public-rules-columns-1440.png`، `40-public-rules-columns-390.png`.

### 11.4 ملاحظات

- لوحة Discord تقبل 25 حقلاً في الـ embed؛ ما زاد يُقصّ تلقائياً. الطلب الكامل محفوظ في قاعدة البيانات واللوحة.
- حدّ المعدل لكل IP (3/ساعة) قابل للتغيير من `APPLICATION_RATE_LIMIT` في `server/config.mjs`.
- CSP لم تتغير: لوحة الطلبات تستخدم CSSOM فقط، وأي `style` سطري في HTML كان يُحجب فعلاً وأُزيل.

### 11.5 الالتزام والنسخة الاحتياطية

- الالتزام: `6e69970` — «feat: real activation requests, editable questions and side-by-side rules» (39 ملفاً: الخادم والواجهة والاختبارات واللقطات والتوثيق).
- نسخة: `realm-backups\realm-2026-12-01-activation-requests.zip` (~26.1 ميغابايت، 253 ملفاً) بعد إيقاف الخادم و`PRAGMA wal_checkpoint(TRUNCATE)` (حجم `realm.db` 204,800 بايت).
- تحقق النسخة: استُخرجت كاملة → 253 ملفاً (26.67 ميغابايت)، 26 ملف خط، 44 لقطة (منها `37`–`40`)، `app/server/mailer.mjs`، و`realm.db` يُفتح ويُقرأ: الإصدار **14**، النموذج موجود بـ13 سؤالاً، والجداول تشمل `applications` الجديد.
- حالة البيانات الحيّة: الإصدار 14، 7 بانرات، قائمتان، 42 قانوناً، `applications` = 0 (بعد حذف طلب الفحص الحيّ).
- **ملاحظة**: أثناء فحص شامل أُرسل طلب تجريبي واحد إلى Webhook الحقيقي المضبوط في الإعدادات (`webhook_status: sent`)، ثم حُذف من قاعدة البيانات. الرسالة نفسها في Discord لا يمكن سحبها آلياً — احذفها يدوياً إن ظهرت.

---

## 12. تحديث: الاسم الجديد The Realm Cfw والقرار من Discord (2026-12-01)

### 12.1 الاسم

- استُبدلت «Life City» في كل ملفات الكود والاختبارات والتوثيق: `index.html` (7)، `admin.html` (4)، `admin.js` (5)، `main.js` (2)، `seed.json` (4)، `logo.svg` (1)، `server/app.mjs` (6)، `server/index.mjs` (1)، `api.test.mjs` (6)، `README.md` (2)، `package.json` (1)، E2E/smoke (12)، ومستندات القرارات والأخطاء والتقارير (3).
- `package.json` صار `the-realm-cfw`، ومثال `BASE_PATH` صار `/realm`، ونطاق E2E صار `play.therealmcfw.gg`.
- بيانات التطوير الحيّة (`realm.db`) استُبدل فيها عنوان فئة القانون «قانون تقدير الحياة - Life City» أيضاً، وأُنشئ الإصدار 15 و`snapshot.json` جديد.
- **لم تُعدَّل** سجلات الجلسات التاريخية: `capture/`، `checks/round-0..8`، `investigation.cany/` — لأنها أدلة أرشيفية.
- تحقق: `/api/site` والصفحة العامة لا تحتويان «Life City» (`$s -match` = False).

### 12.2 القرار من Discord

- تُرسل رسالة الـ Webhook بزرّي **قبول** و**رفض** كرابطين موقّعين (`HMAC-SHA256`) يحملان رقم الطلب والقرار وتاريخاً (14 يوماً) — لا يكشفان أي سر.
- `GET /decide?t=…` يعرض **صفحة تأكيد** فقط (بلا تنفيذ)، مع كوكي CSRF ورمز مخفي، حتى لا تنفّذ معاينة الروابط في Discord قراراً بالخطأ.
- `POST /decide` يتحقق من التوقيع والكوكي والحالة، ثم يسجّل القرار ويرسل البريد ويعدّل نص الرسالة في القناة ويُعطّل الأزرار (`PATCH` على رسالة الـ Webhook).
- إزالة أزرار القبول/الرفض من اللوحة، وأُزيل مسار `POST /api/admin/applications/:id/decide` نهائياً؛ التبويب للعرض والحذف فقط.
- حقول جديدة في اللوحة: **رابط الموقع العام** و**المفتاح السري**. بلا أحدهما لا تُرفق الأزرار بالرسالة.
- ترحيل تلقائي: أعمدة `message_id` و`webhook_url` تُضاف لجدول `applications` عند التشغيل إن لم تكن موجودة.

### 12.3 التحقق

- `node --test`: **34/34** ناجح، منها اختبار مسار القرار كاملاً (صفحة → CSRF → POST → 200، ورابط معدّل → 400، وإعادة الفتح → 409).
- E2E عبر CDP: **87/87** ناجح مع الاسم الجديد.
- فحص حيّ: صفحة `/decide` تعرض «تأكيد قبول الطلب» (لقطة `41`).
- `node build.mjs`: `dist/index.html` 125.6 KiB، `dist/admin.html` 197.7 KiB.

### 12.4 الالتزام والنسخة الاحتياطية

- الالتزام: «feat: rename to The Realm Cfw and decide activation requests from Discord» — بعد بناء `dist` وتحديث البيانات الحيّة.
- نسخة: `realm-backups\realm-2026-12-01-realm-cfw-discord-decisions.zip` (~24.8 ميغابايت، 253 ملفاً) بعد إيقاف الخادم و`PRAGMA wal_checkpoint(TRUNCATE)` ثم إعادة التغليف بعد التأكد من `realm.db-wal` = 0. تحقق باستخراج كامل: 253 ملفاً، `decisions.mjs` موجود، 44 لقطة، و`realm.db` (217,088 بايت) يُفتح ويُقرأ (الإصدار 15، لا «Life City»، وأعمدة `message_id`/`webhook_url` موجودة).
- إصدار البيانات: **15** (استبدال عنوان فئة القانون)، والنموذج 13 سؤالاً، و`applications` = 0.
