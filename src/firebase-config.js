// إعدادات مشروع Firebase الخاص بـ«نبض الفلوجة»
// هذه المفاتيح عامة بطبيعتها؛ الحماية الفعلية في قواعد Firestore
export const firebaseConfig = {
  apiKey: 'AIzaSyC47yIigR02jxob84RdE27Apm512045iZo',
  authDomain: 'nabdh-fallujah.firebaseapp.com',
  projectId: 'nabdh-fallujah',
  storageBucket: 'nabdh-fallujah.firebasestorage.app',
  messagingSenderId: '426398275778',
  appId: '1:426398275778:web:c62a72aeff353f66d6435b',
};

export const isConfigured = !firebaseConfig.apiKey.startsWith('PUT_');

// خادم الإشعارات المجاني على Cloudflare Workers (مجلد worker/)
export const notifyUrl = 'https://nabdh-notify.imad982.workers.dev';

// حساب المشرف الوحيد الذي يستطيع حذف الطلبات (يُتحقق منه أيضًا في firestore.rules)
export const adminEmail = 'imad982@gmail.com';
