// The words a post may not carry.
//
// This is a filter, not a reader: it folds the text the way people actually
// type it (hamza, ta marbuta, diacritics, repeated letters) and looks for the
// stems below. It catches the plain cases and misses a clever one, and it can
// flag an innocent word that contains a stem. The list lives here on its own so
// it can be extended without touching anything else.
//
// Nothing is refused for pictures or videos: there is no model here, and this
// file must not pretend there is.

export const BLOCKED = [
  // Arabic: the plain words for sex and the body, and the insults that follow
  // them. Stems only, because the endings vary.
  'شرموط', 'شرموطة', 'قحبة', 'قحب', 'عاهرة', 'زانية', 'زاني', 'نيك', 'منيك',
  'كس ', 'طيز', 'زب ', 'عرص', 'خول', 'لوطي', 'شاذ جنس', 'جنس فموي', 'سحاق',
  'xnxx', 'porn', 'sex ', 'nude', 'nudes', 'onlyfans',
  // Insults and abuse
  'كلب', 'كلبة', 'حمار', 'خنزير', 'حقير', 'تافه', 'غبي', 'خرفان', 'وسخ',
  'fuck', 'shit', 'bitch', 'whore', 'slut', 'bastard', 'asshole', 'retard',
  // Religion: mockery and takfir
  'يلعن دين', 'يلعن ربنا', 'يلعن الإسلام', 'الرسول بتاعكم', 'النبي بتاعكم',
  'كفر ', 'كافر', 'تكفير', 'مرتد', 'زنديق', 'ملحد', 'قذر الدين',
  'الله يلعن', 'دين وسخ', 'دينكم وسخ',
  // Sectarian
  'رافضة', 'روافض', 'نواصب', 'خوارج', 'مجوس', 'صفوي', 'وهابي', 'قبوري',
  'شيعة كفار', 'سنة كفار',
  // Violence and hate
  'اقتل', 'اذبح', 'تفجير', 'ارهاب', 'إرهاب', 'انتحاري', 'kill yourself',
  'kys', 'jihad against', 'gas the',
  // Spam: phone numbers and invite links are refused outright
  'wa.me', 't.me', 'telegram.me', 'whatsapp.com', 'chat.whatsapp',
];

/// The text as it is compared: no diacritics, one alef, one ya, one ta, no
/// tatweel, single spaces, lower case for the Latin part.
export function fold(s) {
  let t = String(s || '');
  t = t.replace(/[\u064B-\u065F\u0670\u0640]/g, '');   // harakat and tatweel
  t = t.replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  t = t.replace(/[ؤئ]/g, 'ء');
  t = t.replace(/[^\p{L}\p{N} ]+/gu, ' ');
  t = t.replace(/\s+/g, ' ').trim().toLowerCase();
  return ' ' + t + ' ';
}

/// The first stem this text carries, or '' when it is clean.
export function findBlocked(text) {
  const t = fold(text);
  for (const w of BLOCKED) {
    const f = fold(w);
    if (f.trim() && t.includes(f)) return w.trim();
  }
  return '';
}
