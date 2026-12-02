# The Realm Cfw — GitHub Pages + Supabase

الموقع العام ولوحة التحكم واجهة ثابتة على GitHub Pages، بينما تعمل قاعدة البيانات والمصادقة والصور والوظائف الحساسة على Supabase.

- الموقع: https://the-realm-cfw.github.io/
- لوحة التحكم: https://the-realm-cfw.github.io/admin.html
- صفحة قرارات التفعيل: https://the-realm-cfw.github.io/decision.html
- مشروع Supabase: `the-realm-cfw` (`ptpwevfeppuzkpmojjqd`، فرانكفورت)

## البنية

```text
app/
  src/                    واجهة الموقع ولوحة التحكم وصفحة القرار
  scripts/migrate-to-supabase.mjs
  scripts/publish-pages.mjs
  supabase/migrations/    مخطط PostgreSQL
  supabase/functions/     Edge Functions
  server/                 خادم Node/SQLite القديم — مرجع تاريخي غير مستخدم
  data/                   نسخة SQLite والصور الأصلية — احتياط فقط
```

## التشغيل والبناء

```powershell
cd app
npm ci
$env:SUPABASE_URL='https://ptpwevfeppuzkpmojjqd.supabase.co'
$env:SUPABASE_PUBLISHABLE_KEY='sb_publishable_GJlRDcNg2F_LzU8LJMWxOg_mS3mbMNj'
npm run build
npm start
```


`npm start` الآن يبني النسخة الثابتة ويشغّل خادمًا محليًا للعرض فقط؛ لا يحتوي خادمًا خلفيًا ولا جلسات إدارة محلية.

## النشر على الرابط الحالي

```powershell
cd app
$env:SUPABASE_URL='https://ptpwevfeppuzkpmojjqd.supabase.co'
$env:SUPABASE_PUBLISHABLE_KEY='sb_publishable_GJlRDcNg2F_LzU8LJMWxOg_mS3mbMNj'
npm run publish:pages
```

ينشر الأمر `dist` إلى مستودع `the-realm-cfw/the-realm-cfw.github.io` مع إبقاء الرابط كما هو.

## Supabase

### البيانات العامة

`public.site_content` هو الجدول الوحيد القابل للقراءة عبر Data API للزوار. بقية الجداول محمية بـRLS ولا تُمنح لـ`anon` أو `authenticated`.

### Edge Functions

- `realm-admin`: المحتوى، الصور، الإعدادات، الطلبات، القرارات والمستخدمون.
- `realm-activation`: استقبال طلبات التفعيل مع تحديد المعدل.
- `realm-decision`: معاينة روابط Discord الموقعة وتأكيدها.
- `realm-outbox`: إرسال Discord والبريد مع إعادة المحاولة.
- `realm-bootstrap`: أداة ترحيل محلية تُنشر مرة واحدة فقط، ثم يُحذف سرها من Vault وتُحذف الوظيفة من المشروع.

### المصادقة

يستخدم المشروع Supabase Auth بالبريد وكلمة المرور. الحسابان الإداريان الأوليان يُدعوان عبر البريد، والصلاحيات محفوظة في `public.admin_users` ويفحصها كل مسار إداري على الخادم.

تغيير كلمة المرور من اللوحة يحتاج فقط إلى جلسة إدارة صالحة؛ لا يُطلب إدخال كلمة المرور الحالية، وبعد الحفظ تُنهى كل الجلسات لتسجيل الدخول بكلمة المرور الجديدة.

الصلاحيات:

- `content.read`
- `content.write`
- `media.write`
- `applications.read`
- `applications.decide`
- `integrations.read`
- `integrations.write`
- `admins.manage`

### الأسرار

رابط Discord ومفتاح البريد ومفتاح توقيع القرار محفوظة في Supabase Vault. لا يُستخدم `service_role` في المتصفح، والمفتاح الوحيد المضمن في GitHub Pages هو المفتاح العام القابل للنشر.

## الترحيل الأولي

1. وفّر `SUPABASE_BOOTSTRAP_TOKEN` في البيئة.
2. تأكد من أن `app/data/realm.db` و`app/data/uploads/` تحتوي النسخة المطلوبة.
3. شغّل:

```powershell
npm run migrate:supabase
```

ينقل السكربت المحتوى والإصدارات والطلب والإعدادات والصور الـ14، ويحوّل مسارات `/uploads/` إلى Storage، ثم يدعو الحسابين الإداريين.

بعد نجاح الترحيل يجب حذف سر `realm_bootstrap_token` من Vault. لا تعدّل قاعدة SQLite بعد ذلك؛ مصدر الحقيقة أصبح Supabase.

## التكامل والبريد

- رابط Discord الحالي يُرحّل إلى Vault.
- البريد يبقى معطلاً حتى توفير `resend` أو `brevo` وبريد مرسل ومفتاح API من لوحة «طلبات التفعيل».
- يُرسل Discord payload `wait=true` لحفظ معرف الرسالة وتحديثها بعد القرار.
- تصبح أزرار Discord روابط إلى `decision.html` على GitHub Pages، والصفحة تستدعي `realm-decision` بشكل آمن.

## الاختبارات

```powershell
npm run functions:check
npm run security:check
npm test
```

اختبارات Node القديمة محفوظة للتحقق من منطق الخادم التاريخي، لكن مسار الإنتاج هو Supabase.

## الأمان

- RLS مفعّل على كل الجداول؛ لا كتابة مباشرة من المتصفح.
- الوظائف الإدارية تتحقق من JWT ومن صلاحية محددة قبل كل عملية.
- الصور تُفحص من البايتات الفعلية، بحد 5MB، وتُزال EXIF/XMP/GPS قبل الرفع إلى Storage.
- قرار التفعيل عملية ذرية تقبل فائزًا واحدًا فقط.
- outbox يستخدم مفاتيح idempotency وتراجعًا أسّيًا.
- لا تضع أي مفتاح `service_role` أو `secret` في `.env` المستخدم أثناء البناء أو في GitHub Pages.
