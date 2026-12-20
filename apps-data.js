/* بيانات المتجر — كل تطبيق هنا بيطلع لوحده في الصفحة الرئيسية وفي صفحته الخاصة.
   لإضافة تطبيق جديد: ضيف كائن جديد في آخر المصفوفة. مفيش أي حاجة تانية تتغير.
   لتغيير لينك التحميل: عدّل apk بتاع التطبيق. */

const STORE = {
  name: "تطبيقات غنيم",
  tagline: "كل التطبيقات في مكان واحد"
};

const APPS = [
  {
    slug: "warattel",
    ratingId: "warattel",
    // ريبو جيت هاب اللي الصفحة بتقرا منه آخر إصدار وحجمه ولينك تحميله
    repo: "warattel-app",
    webApp: "https://warattel.ahmedghonim0007.workers.dev",
    name: "ورتّل",
    tagline: "مواهب صوتية: تلاوة وابتهال وأذان",
    icon: "warattel-icon.svg",
    category: "ديني · صوت",
    packageId: "com.ahmedghonim.warattel",
    fileName: "warattel-arm64.apk",
    updated: "ديسمبر ٢٠٢٦",
    minAndroid: "أندرويد ٧ وأحدث",
    apk: "https://github.com/ahmedghonim0007/warattel-app/releases/download/v1.10.2/warattel-1.10.2-arm64.apk",
    description:
      "تطبيق ورتّل — منصة للمواهب الصوتية الدينية: تلاوة قرآن، ابتهال، وأذان. سجّل مقطعك من الكاميرا أو ارفعه من المعرض، والتطبيق بيفحص الصوت والكلام والمشهد قبل النشر. ريلز عمودية بإعجاب وتعليق وحفظ ومشاركة، وبروفايل لكل موهبة بعدد مقاطعه وإعجاباته ومتابعينه. عربي بالكامل من اليمين للشمال، من غير أي موسيقى، والتطبيق بيفتح فاضي لحد ما أول موهبة تنزل مقطعها.",
    features: [
      "ريلز تلاوة وابتهال وأذان",
      "رفع مقطع من الكاميرا (٥ دقائق كحد أقصى) أو من المعرض",
      "فحص تلقائي للصوت والكلام والمشهد قبل النشر",
      "إعجاب وتعليق وحفظ ومشاركة",
      "بروفايل موهبة بعدد المقاطع والإعجابات والمتابعين",
      "واجهة عربية بالكامل من اليمين للشمال",
      "من غير موسيقى — محتوى ديني فقط"
    ],
    screenshots: [
      { src: "shots/warattel-1-reels.png", caption: "الريلز — تبويبات لك · أتابعه · المجتمع", alt: "شاشة الريلز" },
      { src: "shots/warattel-6-landscape.png", caption: "فيديو عريض كامل مع زر شاشة كاملة", alt: "فيديو عريض" },
      { src: "shots/warattel-7-comments.png", caption: "التعليقات — شيت من تحت", alt: "شاشة التعليقات" },
      { src: "shots/warattel-2-profile.png", caption: "صفحة الموهبة — الغلاف والأرقام والتابات", alt: "صفحة الموهبة" },
      { src: "shots/warattel-8-fullscreen.png", caption: "شاشة كاملة — الفيديو من غير شريط سفلي", alt: "شاشة كاملة" },
      { src: "shots/warattel-9-edit.png", caption: "تعديل البروفايل — أنواع الموهبة المتعددة", alt: "تعديل البروفايل" },
      { src: "shots/warattel-10-cover.png", caption: "الغلاف بعد ما اتغير", alt: "غلاف الصفحة" },
      { src: "shots/warattel-13-store.png", caption: "المتجر — الثيمات بمعاينة حقيقية", alt: "المتجر" },
      { src: "shots/warattel-14-store-frames.png", caption: "المتجر — الإطارات", alt: "إطارات" },
      { src: "shots/warattel-11-inbox.png", caption: "الرسائل الواردة في الإشعارات + البادج", alt: "الرسائل الواردة" },
      { src: "shots/warattel-3-notifications.png", caption: "الإشعارات", alt: "شاشة الإشعارات" },
      { src: "shots/warattel-4-upload.png", caption: "رفع مقطع جديد", alt: "شاشة الرفع" },
      { src: "shots/warattel-5-talents.png", caption: "المواهب", alt: "شاشة المواهب" }
    ],
    whatsNew: [
      "خلفية الثيم بقت تبان فعلاً من ورا الشاشات كلها — كان في طبقة بتغطيها",
      "ثيم جديد «نيون سماوي»: الصورة زي ما هي، والأكسنت من الصورة نفسها",
      "الاسم وشارة التوثيق بقوا بلون الثيم بدل الذهبي الثابت",
      "المتجر بقى فيه 101 ثيم"
    ],  }
];
