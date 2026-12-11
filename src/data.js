// بيانات «نبض الفلوجة»: الفصائل والمستشفيات ومستويات الخطورة

export const TYPES = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];

// من يستطيع أن يعطي من؟ (المتبرع ← الفصائل التي تقبل دمه)
const GIVES = {
  'O-': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'],
  'O+': ['O+', 'A+', 'B+', 'AB+'],
  'A-': ['A-', 'A+', 'AB-', 'AB+'],
  'A+': ['A+', 'AB+'],
  'B-': ['B-', 'B+', 'AB-', 'AB+'],
  'B+': ['B+', 'AB+'],
  'AB-': ['AB-', 'AB+'],
  'AB+': ['AB+'],
};
export const canGive = (donor, patient) => !!GIVES[donor]?.includes(patient);
export const donorsFor = (patient) => TYPES.filter((d) => canGive(d, patient));

export const HOSPITALS = [
  { id: 'general', name: 'مستشفى الفلوجة العام', short: 'الفلوجة العام', icon: '🏥' },
  { id: 'women', name: 'مستشفى النسائية والأطفال', short: 'النسائية والأطفال', icon: '👶' },
];
export const hospitalById = (id) => HOSPITALS.find((h) => h.id === id) || { id, name: id, short: id, icon: '🏥' };

// المحافظات العراقية
export const GOVS = ['بغداد', 'البصرة', 'نينوى', 'الأنبار', 'أربيل', 'السليمانية', 'دهوك', 'حلبجة', 'كركوك', 'صلاح الدين',
  'ديالى', 'بابل', 'كربلاء', 'النجف', 'واسط', 'القادسية', 'ميسان', 'ذي قار', 'المثنى'];

// اسم المستشفى ومكانه لأي طلب (مستشفيات الفلوجة الجاهزة أو مستشفى يكتبه صاحب الطلب)
export function hospitalOf(r) {
  if (r.hospital === 'other') {
    return { id: 'other', name: r.hospitalName || 'مستشفى', short: r.hospitalName || 'مستشفى', icon: '🏥', city: r.city || '', gov: r.gov || '', place: [r.city, r.gov].filter(Boolean).join('، ') };
  }
  return { ...hospitalById(r.hospital), city: 'الفلوجة', gov: 'الأنبار', place: 'الفلوجة، الأنبار' };
}

// مستويات الخطورة مرتبة من الأشد
export const URGENCY = [
  { id: 'now', name: 'فوري — حالة طارئة', short: 'فوري', color: 'u-now', rank: 0 },
  { id: 'hour', name: 'خلال ساعة', short: 'خلال ساعة', color: 'u-hour', rank: 1 },
  { id: 'hours', name: 'خلال ساعات', short: 'خلال ساعات', color: 'u-hours', rank: 2 },
  { id: 'day', name: 'خلال يوم', short: 'خلال يوم', color: 'u-day', rank: 3 },
  { id: 'days', name: 'خلال أيام', short: 'خلال أيام', color: 'u-days', rank: 4 },
];
export const urgencyById = (id) => URGENCY.find((u) => u.id === id) || URGENCY[3];

export const MAX_UNITS = 10;
export const EXPIRE_MS = 3 * 24 * 3600 * 1000; // يُخفى الطلب المفتوح بعد ثلاثة أيام

// رقم الموبايل العراقي
export const cleanPhone = (p) => String(p || '')
  .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
  .replace(/[^0-9+]/g, '')
  .replace(/^\+?964/, '0')
  .replace(/^00964/, '0');
export const validPhone = (p) => /^07[0-9]{9}$/.test(p);
export const intlPhone = (p) => `964${p.slice(1)}`;
