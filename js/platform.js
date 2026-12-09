// 実行環境の判定。Android 版（APK）では android/src/app/moneypilot/MainActivity.java が
// window.MoneyPilotAndroid（ファイル保存の窓口）を提供する。ブラウザ・PWA では null。
export const androidBridge = typeof window !== 'undefined' && typeof window.MoneyPilotAndroid?.saveFile === 'function'
  ? window.MoneyPilotAndroid : null;
export const isAndroidApp = !!androidBridge;
