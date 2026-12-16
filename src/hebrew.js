// Text normalization for search. Hebrew words carry one-letter prefixes
// (ו ה ש ב ל מ כ: "והמזרחים") and may contain niqqud or quote marks (דו"ח).
// Every message is indexed with each word in all its prefix-stripped forms,
// so a search for "מזרחים" or "דוח" finds "והמזרחים" and "הדו"ח".

const PREFIX = /^[והשבלמכ][א-ת]/;
const MAX_STRIPS = 3;

// Lowercase, drop niqqud/cantillation, drop quote marks inside words.
function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[֑-ׇֽֿׁׂׅׄ]/g, '')
    .replace(/["'`׳״‘’“”]/g, '');
}

function words(text) {
  return normalize(text).match(/[\p{L}\p{N}]+/gu) || [];
}

// "והמזרחים" -> ["והמזרחים", "המזרחים", "מזרחים", "זרחים"]. Never shorter than 3 letters.
function stripLevels(word) {
  const levels = [word];
  let w = word;
  for (let i = 0; i < MAX_STRIPS && w.length > 3 && PREFIX.test(w); i++) {
    w = w.slice(1);
    levels.push(w);
  }
  return levels;
}

// The text stored in the full-text index for one message.
function indexText(text) {
  const tokens = new Set();
  for (const word of words(text)) {
    if (word.length < 2) continue;
    for (const level of stripLevels(word)) tokens.add(level);
  }
  return [...tokens].join(' ');
}

// Common Hebrew endings (plural, feminine, construct): "דוחות" -> "דוח", "עירייה" -> "עירי".
const SUFFIX = /(ים|ות|ה|ת)$/;

// FTS5 query part for one search word: any of its forms, as a whole word or a
// word start ("דוח" also finds "דוחות"), plus the form without its ending
// ("דוחות" also finds "דוח"). Whole-word matches count more, so they rank higher.
function wordQuery(word) {
  const parts = [];
  for (const level of stripLevels(word)) {
    parts.push(`"${level}"`);
    if (level.length >= 3) parts.push(`"${level}"*`);

    const stem = level.replace(SUFFIX, '');
    if (stem !== level && stem.length >= 3) parts.push(`"${stem}"*`);
  }
  return '(' + [...new Set(parts)].join(' OR ') + ')';
}

// Words that carry no topic in a question ("מה דנה אמרה על מזרחים?" -> דנה, מזרחים).
const STOPWORDS = new Set((
  'מה מי איך למה מתי איפה כמה האם אם או אבל כי גם רק עוד כבר לא כן ' +
  'של על את עם אל מן מ ב ל ה ש ו זה זאת זו אלה אלו הזה הזאת הזו יש אין היה היתה היו יהיה ' +
  'אני אתה את הוא היא אנחנו אתם אתן הם הן לי לך לו לה לנו לכם להם שלי שלך שלו שלה שלנו שלהם ' +
  'אותו אותה אותם אותי אותך ממנו ממני כל כלום משהו מישהו פה שם כאן עכשיו אז ככה כזה כזאת ' +
  'אמר אמרה אמרו אומר אומרת אומרים כתב כתבה כתבו כותב שאמר שאמרה שאמרו שכתב שכתבה ' +
  'דעתך חושב חושבת חושבים זוכר זוכרת תזכיר תגיד תספר ספר תסכם סכם קרה שקרה ' +
  'היום אתמול מחר הבוקר בבוקר הערב בערב בלילה לפני אחרי פעם שבוע שבועות חודש חודשים שנה ' +
  'the a an and or of to in on at is are was were what who how why when did does do about said say'
).split(' '));

// Topic words of a free-text question, for the automatic history search.
function topicWords(text, ignore = []) {
  const skip = new Set(ignore.flatMap(word => words(word)));
  return [...new Set(words(text))]
    .filter(word => word.length >= 2 && !STOPWORDS.has(word) && !skip.has(word))
    .slice(0, 8);
}

module.exports = { normalize, words, stripLevels, indexText, wordQuery, topicWords };
