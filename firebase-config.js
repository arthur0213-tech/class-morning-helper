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
// Firebase Sync Safety Guard, Auto-Recovery & Daily Cloud Backup
// 1. 防止切換班級或新裝置首次載入時，在雲端資料抵達前誤把空白資料覆蓋寫回雲端
// 2. 若本機 localStorage 仍有完整打卡／聯絡簿紀錄而雲端為空，自動保護並還原回雲端
// 3. 每次同步到有效資料時，自動在 morning_helper/backups/<班級>/<YYYY-MM-DD> 留存快照（保留 30 天）
// ============================================================
(function installFirebaseSyncGuard() {
  if (typeof firebase === 'undefined' || typeof firebase.database !== 'function') return;
  if (firebase.database.__syncGuardInstalled) return;

  const loadedPaths = new Set();
  const hasMeaningfulRemote = new Set();
  const lastBackupTimeByKey = {};
  const prunedKeys = new Set();
  const BACKUP_THROTTLE_MS = 10 * 60 * 1000; // 每班每 10 分鐘最多更新一次當日快照
  const BACKUP_KEEP_DAYS = 30;

  function getTaiwanDateKey() {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Taipei',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date());
    } catch (e) {
      return new Date().toISOString().slice(0, 10);
    }
  }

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

  function saveDailyBackupSnapshot(origRef, classPath, payload) {
    if (!payload || typeof payload !== 'object' || !hasAnyMeaningfulDaily(payload.daily)) return;
    const classKey = classPath.replace(/^morning_helper\/classes\//, '');
    if (!classKey) return;

    const todayKey = getTaiwanDateKey();
    const throttleKey = classKey + '__' + todayKey;
    const now = Date.now();
    if (lastBackupTimeByKey[throttleKey] && (now - lastBackupTimeByKey[throttleKey]) < BACKUP_THROTTLE_MS) {
      return;
    }
    lastBackupTimeByKey[throttleKey] = now;

    const backupPayload = {
      settings: payload.settings || {},
      daily: payload.daily || {},
      activeAssignments: Array.isArray(payload.activeAssignments) ? payload.activeAssignments : [],
      backedUpAt: now
    };

    try {
      origRef('morning_helper/backups/' + classKey + '/' + todayKey).set(backupPayload).catch(function (err) {
        console.warn('[SyncGuard] Daily backup write failed:', err);
      });

      if (!prunedKeys.has(classKey)) {
        prunedKeys.add(classKey);
        origRef('morning_helper/backups/' + classKey).once('value').then(function (snap) {
          const all = snap.val();
          if (!all || typeof all !== 'object') return;
          const cutoffDate = new Date(Date.now() - BACKUP_KEEP_DAYS * 86400000).toISOString().slice(0, 10);
          Object.keys(all).forEach(function (dateKey) {
            if (/^\d{4}-\d{2}-\d{2}$/.test(dateKey) && dateKey < cutoffDate) {
              origRef('morning_helper/backups/' + classKey + '/' + dateKey).remove().catch(function () {});
            }
          });
        }).catch(function () {});
      }
    } catch (e) {
      console.warn('[SyncGuard] Daily backup error:', e);
    }
  }

  const origDatabase = firebase.database;
  const wrappedDatabase = function () {
    const db = origDatabase.apply(this, arguments);
    if (!db || db.__refGuardInstalled) return db;

    const origRef = db.ref.bind(db);

    // 緊急還原工具：於瀏覽器 Console 執行 restoreMorningHelperBackup('class_103_103', '2026-12-20') 即可還原指定日期快照
    window.restoreMorningHelperBackup = function (classKey, dateKey) {
      if (!classKey || !dateKey) {
        console.warn('用法：restoreMorningHelperBackup("class_103_103", "YYYY-MM-DD")');
        return Promise.resolve(false);
      }
      return origRef('morning_helper/backups/' + classKey + '/' + dateKey).once('value').then(function (snap) {
        const val = snap.val();
        if (!val) {
          console.warn('找不到指定日期的備份快照：', classKey, dateKey);
          return false;
        }
        return origRef('morning_helper/classes/' + classKey).set({
          settings: val.settings || {},
          daily: val.daily || {},
          activeAssignments: Array.isArray(val.activeAssignments) ? val.activeAssignments : [],
          activeAssignmentsMigrated: true,
          lastUpdated: Date.now()
        }).then(function () {
          console.info('已成功從快照還原至雲端：', classKey, dateKey);
          return true;
        });
      });
    };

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
                  saveDailyBackupSnapshot(origRef, path, mergedVal);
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
            saveDailyBackupSnapshot(origRef, path, finalVal);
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
        if (value && hasAnyMeaningfulDaily(value.daily)) {
          hasMeaningfulRemote.add(path);
          saveDailyBackupSnapshot(origRef, path, value);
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
