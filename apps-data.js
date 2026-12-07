/* بيانات المتجر — كل تطبيق هنا بيطلع لوحده في الصفحة الرئيسية وفي صفحته الخاصة.
   لإضافة تطبيق جديد: ضيف كائن جديد في آخر المصفوفة. مفيش أي حاجة تانية تتغير.
   لتغيير لينك التحميل: عدّل apk بتاع التطبيق. */

const STORE = {
  name: "تطبيقات غنيم",
  tagline: "كل التطبيقات في مكان واحد"
};

const APPS = [
  {
    slug: "quran-rooms",
    name: "غرف التلاوة",
    tagline: "غرف صوتية للقرآن الكريم — تلاوة وابتهالات وأذان",
    icon: "icon.svg",
    category: "ديني · صوت",
    version: "1",
    packageId: "com.quranrooms.app",
    fileName: "quran-rooms.apk",
    updated: "ديسمبر 2026",
    minAndroid: "أندرويد 6 وأحدث",
    // اللينك الثابت اللي بيوصّل دايمًا لآخر إصدار:
    // https://github.com/ahmedghonim0007/quran-rooms-app/releases/latest/download/quran-rooms-arm64.apk
    apk: "https://github.com/ahmedghonim0007/quran-rooms-app/releases/latest/download/quran-rooms-arm64.apk",
    description:
      "تطبيق غرف التلاوة بيجمعك بأصحابك في غرفة صوتية واحدة تسمعوا فيها القرآن الكريم. تعمل غرفة، تشارك اللينك، وكل واحد يدخل بمقعده من غير أي إعداد. جوه التطبيق مكتبة قراء ومبتهلين وأذان، وكل حاجة من غير موسيقى.",
    features: [
      "غرف صوتية للقرآن بس، من غير أي محتوى موسيقي",
      "الغرفة 10 مقاعد، والمشاركة بلينك واحد",
      "دخول بحساب جوجل أو فيسبوك والجلسة بتفضل محفوظة",
      "مكتبة قراء ومبتهلين، وقسم للأذان",
      "واجهة عربية بالكامل من اليمين للشمال"
    ],
    screenshots: [
      { src: "shots/1-home.png", alt: "الشاشة الرئيسية: ابدأ غرفة تلاوة وأنواع الغرف" },
      { src: "shots/2-rooms.png", alt: "قائمة الغرف والبحث فيها" },
      { src: "shots/3-quran.png", alt: "المكتبة: قسم القرآن والقراء" },
      { src: "shots/4-ibtihalat.png", alt: "المكتبة: قسم الابتهالات" },
      { src: "shots/5-reels.png", alt: "الريلز" }
    ]
  }
];
