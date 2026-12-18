// Google Firebase Realtime Database Configuration
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyCKBFzCRoqyskF-OWlCK1y5RtsvDubrgvY",
  authDomain: "class-morning-helper.firebaseapp.com",
  databaseURL: "https://class-morning-helper-default-rtdb.firebaseio.com",
  projectId: "class-morning-helper",
  storageBucket: "class-morning-helper.firebasestorage.app",
  messagingSenderId: "788760426554",
  appId: "1:788760426554:web:62fc6aef6dc7de9d1b5d03"
};

// ============================================================
// Firebase Sync Safety Guard & Auto-Recovery Patch
// 1. 防止切換班級或新裝置首次載入時，在雲端資料抵達前誤把空白資料覆蓋寫回雲端
// 2. 若本機 localStorage 仍有完整打卡／聯絡簿紀錄而雲端為空，自動保護並還原回雲端
// ============================================================
(function installFirebaseSyncGuard() {
  if (typeof firebase === 'undefined' || typeof firebase.database !== 'function') return;
  if (firebase.database.__syncGuardInstalled) return;

  const loadedPaths = new Set();
  const hasMeaningfulRemote = new Set();

  function hasMeaningfulDayData(dayObj) {
    if (!dayObj || typeof dayObj !== 'object') return false;
    const hasCheckins = dayObj.checkins && typeof dayObj.checkins === 'object' && Object.keys(dayObj.checkins).length > 0;
    const hasHomework = dayObj.homework && typeof dayObj.homework.text === 'string' && dayObj.homework.text.trim().length > 0;
    const hasAssignments = Array.isArray(dayObj.assignments) && dayObj.assignments.some(function (a) {
      return a && !String(a.id || '').startsWith('hw-default');
    });
    return Boolean(hasCheckins || hasHomework || hasAssignments);
  }

  function hasAnyMeaningfulDaily(dailyObj) {
    if (!dailyObj || typeof dailyObj !== 'object') return false;
    return Object.keys(dailyObj).some(function (k) {
      return hasMeaningfulDayData(dailyObj[k]);
    });
  }

  function readLocalClassData(path) {
    try {
      const m = String(path).match(/^morning_helper\/classes\/class_([^_]+)_/);
      if (!m) return null;
      const raw = localStorage.getItem('morning_helper_data_' + m[1]);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function cloneJson(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  const origDatabase = firebase.database;
  const wrappedDatabase = function () {
    const db = origDatabase.apply(this, arguments);
    if (!db || db.__refGuardInstalled) return db;

    const origRef = db.ref.bind(db);
    db.ref = function (path) {
      const refObj = origRef.apply(this, arguments);
      if (typeof path !== 'string' || !path.startsWith('morning_helper/classes/')) {
        return refObj;
      }

      const origOn = refObj.on.bind(refObj);
      const origSet = refObj.set.bind(refObj);

      refObj.on = function (eventType, callback, cancelCallback, context) {
        if (eventType !== 'value' || typeof callback !== 'function') {
          return origOn.apply(this, arguments);
        }

        const safeCallback = function (snapshot) {
          loadedPaths.add(path);
          let finalVal = snapshot ? snapshot.val() : null;
          let rescued = false;

          if (finalVal && typeof finalVal === 'object') {
            const localData = readLocalClassData(path);
            if (localData && typeof localData === 'object' && localData.daily && typeof localData.daily === 'object') {
              const mergedVal = cloneJson(finalVal);
              if (!mergedVal.daily || typeof mergedVal.daily !== 'object') {
                mergedVal.daily = {};
              }
              Object.keys(localData.daily).forEach(function (dateKey) {
                if (hasMeaningfulDayData(localData.daily[dateKey]) && !hasMeaningfulDayData(mergedVal.daily[dateKey])) {
                  mergedVal.daily[dateKey] = cloneJson(localData.daily[dateKey]);
                  rescued = true;
                }
              });

              if (rescued) {
                if ((!Array.isArray(mergedVal.activeAssignments) || mergedVal.activeAssignments.length === 0) &&
                    Array.isArray(localData.activeAssignments) && localData.activeAssignments.length > 0) {
                  mergedVal.activeAssignments = cloneJson(localData.activeAssignments);
                }
                if (mergedVal.settings && localData.settings &&
                    localData.settings.password && localData.settings.password !== '1234' &&
                    (!mergedVal.settings.password || mergedVal.settings.password === '1234')) {
                  mergedVal.settings.password = localData.settings.password;
                }
                mergedVal.lastUpdated = Date.now();
                finalVal = mergedVal;

                origSet(mergedVal).then(function () {
                  console.info('[SyncGuard] Rescued local class data and restored to Firebase:', path);
                  if (typeof window.showToast === 'function') {
                    window.showToast('已偵測到本機完整紀錄，自動還原並同步回雲端！', '🛡️');
                  }
                }).catch(function (err) {
                  console.warn('[SyncGuard] Failed to push rescued data:', err);
                });
              }
            }
          }

          if (finalVal && hasAnyMeaningfulDaily(finalVal.daily)) {
            hasMeaningfulRemote.add(path);
          }

          const wrappedSnap = rescued
            ? Object.assign(Object.create(Object.getPrototypeOf(snapshot)), snapshot, {
                val: function () { return finalVal; }
              })
            : snapshot;

          return callback.call(this, wrappedSnap);
        };

        return origOn(eventType, safeCallback, cancelCallback, context);
      };

      refObj.set = function (value, onComplete) {
        if (!loadedPaths.has(path)) {
          console.warn('[SyncGuard] Blocked premature .set() before remote snapshot loaded:', path);
          if (typeof onComplete === 'function') onComplete(null);
          return Promise.resolve();
        }
        if (hasMeaningfulRemote.has(path) && value && !hasAnyMeaningfulDaily(value.daily)) {
          console.warn('[SyncGuard] Blocked blank overwrite of existing cloud data:', path);
          if (typeof onComplete === 'function') onComplete(null);
          return Promise.resolve();
        }
        return origSet.apply(this, arguments);
      };

      return refObj;
    };

    db.__refGuardInstalled = true;
    return db;
  };

  Object.keys(origDatabase).forEach(function (k) {
    wrappedDatabase[k] = origDatabase[k];
  });
  wrappedDatabase.__syncGuardInstalled = true;
  firebase.database = wrappedDatabase;
})();
