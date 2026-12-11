// إعدادات مشروع Firebase الخاص بـ«نبض الفلوجة»
// هذه المفاتيح عامة بطبيعتها؛ الحماية الفعلية في قواعد Firestore
export const firebaseConfig = {
  apiKey: 'PUT_API_KEY',
  authDomain: 'nabdh-fallujah.firebaseapp.com',
  projectId: 'nabdh-fallujah',
  storageBucket: 'nabdh-fallujah.firebasestorage.app',
  messagingSenderId: 'PUT_SENDER_ID',
  appId: 'PUT_APP_ID',
};

export const isConfigured = !firebaseConfig.apiKey.startsWith('PUT_');

// خادم الإشعارات المجاني على Cloudflare Workers (مجلد worker/)
export const notifyUrl = 'https://nabdh-notify.imad982.workers.dev';
