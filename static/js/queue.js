// PMD Reception & Inventaire & Économat — Offline Queue & Article Cache v16
var DB_NAME = 'pmd-reception-db';
var DB_VERSION = 2;
var db = null;

// Open IndexedDB
function openDB() {
  return new Promise(function(resolve, reject) {
    if (db) { resolve(db); return; }
    var request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = function(e) {
      var database = e.target.result;
      if (database.objectStoreNames.contains('articles')) {
        database.deleteObjectStore('articles');
      }
      var articleStore = database.createObjectStore('articles', { keyPath: 'cache_key' });
      articleStore.createIndex('barcode', 'barcode', { unique: false });
      articleStore.createIndex('code_article', 'code_article', { unique: false });

      if (!database.objectStoreNames.contains('pending_scans')) {
        database.createObjectStore('pending_scans', {
          keyPath: 'id',
          autoIncrement: true
        });
      }
      if (!database.objectStoreNames.contains('meta')) {
        database.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    request.onsuccess = function(e) {
      db = e.target.result;
      resolve(db);
    };
    request.onerror = function(e) {
      reject(e.target.error);
    };
  });
}

// ─────────────────────────────────────────
// ARTICLE CACHE
// ─────────────────────────────────────────
function syncArticles() {
  if (!navigator.onLine) {
    console.log('[Queue] Offline - using existing article cache');
    return Promise.resolve();
  }
  return openDB().then(function() {
    console.log('[Queue] Syncing articles from server...');
    return fetch('/api/articles')
      .then(function(r) { return r.json(); })
      .then(function(data) {
        if (!data.success || !data.articles) {
          console.log('[Queue] Article sync failed - invalid server response');
          return;
        }
        return clearArticlesCache()
          .then(function() {
            return storeArticles(data.articles);
          })
          .then(function() {
            return setMetaValue('last_article_sync', Date.now());
          })
          .then(function() {
            console.log('[Queue] Synced ' + data.count + ' articles into local cache');
            if (typeof showToast === 'function' && !window._articleSyncNotified) {
              window._articleSyncNotified = true;
              showToast(data.count + ' articles synchronisés (Hors-ligne prêt)', 'success');
            }
          });
      })
      .catch(function() {
        console.log('[Queue] Article sync failed, using existing cache');
      });
  });
}

function clearArticlesCache() {
  return openDB().then(function(database) {
    return new Promise(function(resolve, reject) {
      var tx = database.transaction('articles', 'readwrite');
      var store = tx.objectStore('articles');
      var request = store.clear();
      request.onsuccess = function() { resolve(); };
      request.onerror = function(e) { reject(e.target.error); };
    });
  });
}

function storeArticles(articles) {
  return openDB().then(function(database) {
    return new Promise(function(resolve, reject) {
      var tx = database.transaction('articles', 'readwrite');
      var store = tx.objectStore('articles');
      
      _articlesRamCache.clear();
      _articlesUniqueList = [];
      var seenIds = new Set();

      articles.forEach(function(a) {
        var key = (a.barcode ? String(a.barcode) : ('code_' + String(a.code_article))) + '_' + a.id;
        a.cache_key = key;
        store.put(a);

        if (a.barcode) _articlesRamCache.set(String(a.barcode).trim(), a);
        if (a.code_article) _articlesRamCache.set(String(a.code_article).trim().toLowerCase(), a);
        if (a.id && !seenIds.has(a.id)) {
          seenIds.add(a.id);
          _articlesUniqueList.push(a);
        }

        if (Array.isArray(a.barcodes)) {
          a.barcodes.forEach(function(extraBc) {
            if (extraBc && String(extraBc) !== String(a.barcode)) {
              var extraA = Object.assign({}, a);
              extraA.barcode = String(extraBc);
              extraA.cache_key = String(extraBc) + '_' + a.id;
              store.put(extraA);
              _articlesRamCache.set(String(extraBc).trim(), extraA);
            }
          });
        }
      });
      _ramCacheLoaded = true;
      tx.oncomplete = function() { resolve(); };
      tx.onerror = function(e) { reject(e.target.error); };
    });
  });
}

// ─────────────────────────────────────────
// IN-MEMORY RAM CACHE & FAST SEARCH (0.01 ms)
// ─────────────────────────────────────────
var _articlesRamCache = new Map();
var _articlesUniqueList = [];
var _ramCacheLoaded = false;

function loadRamCacheFromDB() {
  if (_ramCacheLoaded && _articlesUniqueList.length > 0) return Promise.resolve();
  return openDB().then(function(database) {
    return new Promise(function(resolve) {
      var tx = database.transaction('articles', 'readonly');
      var store = tx.objectStore('articles');
      var request = store.getAll();
      request.onsuccess = function(e) {
        var list = e.target.result || [];
        _articlesRamCache.clear();
        _articlesUniqueList = [];
        var seenIds = new Set();
        for (var i = 0; i < list.length; i++) {
          var a = list[i];
          if (a.barcode) _articlesRamCache.set(String(a.barcode).trim(), a);
          if (a.code_article) _articlesRamCache.set(String(a.code_article).trim().toLowerCase(), a);
          if (a.id && !seenIds.has(a.id)) {
            seenIds.add(a.id);
            _articlesUniqueList.push(a);
          }
        }
        _ramCacheLoaded = true;
        resolve();
      };
      request.onerror = function() { resolve(); };
    });
  });
}

if (typeof window !== 'undefined') {
  setTimeout(loadRamCacheFromDB, 50);
}

function localLookup(query) {
  var clean = (query || '').toString().trim();
  if (!clean) return Promise.resolve({ found: false });
  
  // 1. FAST PATH: RAM Map Cache (0.01 ms)
  if (_ramCacheLoaded && _articlesRamCache.size > 0) {
    var inRam = _articlesRamCache.get(clean);
    if (inRam) return Promise.resolve({ found: true, article: inRam });
    var alt = null;
    if (clean.length === 13 && clean.charAt(0) === '0') alt = clean.substring(1);
    else if (clean.length === 12) alt = '0' + clean;
    if (alt) {
      inRam = _articlesRamCache.get(alt);
      if (inRam) return Promise.resolve({ found: true, article: inRam });
    }
    inRam = _articlesRamCache.get(clean.toLowerCase());
    if (inRam) return Promise.resolve({ found: true, article: inRam });
  }
  
  // 2. DISK FALLBACK: IndexedDB
  return openDB().then(function(database) {
    return new Promise(function(resolve) {
      var tx = database.transaction('articles', 'readonly');
      var store = tx.objectStore('articles');
      var bcIndex = store.index('barcode');
      var req = bcIndex.get(clean);
      req.onsuccess = function(e) {
        var res = e.target.result;
        if (res) {
          if (_ramCacheLoaded) _articlesRamCache.set(clean, res);
          resolve({ found: true, article: res });
          return;
        }
        var altBarcode = null;
        if (clean.length === 13 && clean.charAt(0) === '0') {
          altBarcode = clean.substring(1);
        } else if (clean.length === 12) {
          altBarcode = '0' + clean;
        }
        if (altBarcode) {
          var altReq = bcIndex.get(altBarcode);
          altReq.onsuccess = function(eAlt) {
            var resAlt = eAlt.target.result;
            if (resAlt) {
              if (_ramCacheLoaded) _articlesRamCache.set(altBarcode, resAlt);
              resolve({ found: true, article: resAlt });
              return;
            }
            tryCodeArticle();
          };
          altReq.onerror = tryCodeArticle;
        } else {
          tryCodeArticle();
        }
        function tryCodeArticle() {
          var codeIndex = store.index('code_article');
          var codeReq = codeIndex.get(clean);
          codeReq.onsuccess = function(e2) {
            var res2 = e2.target.result;
            if (res2) {
              if (_ramCacheLoaded) _articlesRamCache.set(clean.toLowerCase(), res2);
              resolve({ found: true, article: res2 });
            } else {
              resolve({ found: false });
            }
          };
          codeReq.onerror = function() {
            resolve({ found: false });
          };
        }
      };
      req.onerror = function() {
        resolve({ found: false });
      };
    });
  });
}

function searchArticles(query, limit) {
  limit = limit || 20;
  var q = (query || '').toString().trim().toLowerCase();
  if (!q || q.length < 2) return Promise.resolve([]);
  var qParts = q.split(/\s+/).filter(function(p) { return p.length > 0; });
  if (qParts.length === 0) return Promise.resolve([]);

  // RAM Search (Instant 0.01 ms)
  if (_ramCacheLoaded && _articlesUniqueList.length > 0) {
    var matches = [];
    for (var i = 0; i < _articlesUniqueList.length; i++) {
      var art = _articlesUniqueList[i];
      var desig = (art.designation || '').toLowerCase();
      var code = (art.code_article || '').toLowerCase();
      var bc = (art.barcode || '');
      var matchAll = true;
      for (var j = 0; j < qParts.length; j++) {
        var part = qParts[j];
        if (desig.indexOf(part) === -1 && code.indexOf(part) === -1 && bc.indexOf(part) === -1) {
          matchAll = false;
          break;
        }
      }
      if (matchAll) {
        matches.push(art);
        if (matches.length >= limit) break;
      }
    }
    return Promise.resolve(matches);
  }

  // Disk fallback if RAM not loaded
  return openDB().then(function(database) {
    return new Promise(function(resolve) {
      var tx = database.transaction('articles', 'readonly');
      var store = tx.objectStore('articles');
      var request = store.getAll();
      request.onsuccess = function(e) {
        var list = e.target.result || [];
        var matches = [];
        var seenIds = new Set();
        for (var i = 0; i < list.length; i++) {
          var art = list[i];
          if (seenIds.has(art.id)) continue;
          seenIds.add(art.id);
          var desig = (art.designation || '').toLowerCase();
          var code = (art.code_article || '').toLowerCase();
          var bc = (art.barcode || '');
          var matchAll = true;
          for (var j = 0; j < qParts.length; j++) {
            var part = qParts[j];
            if (desig.indexOf(part) === -1 && code.indexOf(part) === -1 && bc.indexOf(part) === -1) {
              matchAll = false;
              break;
            }
          }
          if (matchAll) {
            matches.push(art);
            if (matches.length >= limit) break;
          }
        }
        resolve(matches);
      };
      request.onerror = function() { resolve([]); };
    });
  });
}

function getArticleCacheCount() {
  return openDB().then(function(database) {
    return new Promise(function(resolve) {
      var tx = database.transaction('articles', 'readonly');
      var store = tx.objectStore('articles');
      var request = store.count();
      request.onsuccess = function(e) { resolve(e.target.result); };
      request.onerror = function() { resolve(0); };
    });
  });
}

// ─────────────────────────────────────────
// PENDING SCAN QUEUE (Réception, Inventaire, Économat)
// ─────────────────────────────────────────
function queueScan(article_id, qte, article, reception_id) {
  var recId = reception_id || localStorage.getItem('pmd_reception_id');
  return openDB().then(function(database) {
    return new Promise(function(resolve, reject) {
      var tx = database.transaction('pending_scans', 'readwrite');
      var store = tx.objectStore('pending_scans');
      var scan = {
        type: 'scan',
        article_id: article_id,
        qte: qte,
        reception_id: recId ? parseInt(recId) : null,
        article_designation: article ? article.designation : '',
        article_code: article ? article.code_article : '',
        article_unite: article ? article.unite : 'piece',
        timestamp: Date.now()
      };
      var request = store.add(scan);
      request.onsuccess = function() { resolve(); };
      request.onerror = function(e) { reject(e.target.error); };
    });
  });
}

function queueFinish(reception_id) {
  var recId = reception_id || localStorage.getItem('pmd_reception_id');
  return openDB().then(function(database) {
    return new Promise(function(resolve, reject) {
      var tx = database.transaction('pending_scans', 'readwrite');
      var store = tx.objectStore('pending_scans');
      var item = {
        type: 'finish',
        reception_id: recId ? parseInt(recId) : null,
        timestamp: Date.now()
      };
      var request = store.add(item);
      request.onsuccess = function() { resolve(); };
      request.onerror = function(e) { reject(e.target.error); };
    });
  });
}

function queueInventaireScan(article_id, qte, article, inventaire_id, emplacement) {
  var invId = inventaire_id || localStorage.getItem('pmd_inventaire_id');
  return openDB().then(function(database) {
    return new Promise(function(resolve, reject) {
      var tx = database.transaction('pending_scans', 'readwrite');
      var store = tx.objectStore('pending_scans');
      var scan = {
        type: 'inv_scan',
        article_id: article_id,
        qte: qte,
        qte_physique: qte,
        inventaire_id: invId ? parseInt(invId) : null,
        emplacement: emplacement || '',
        article_designation: article ? article.designation : '',
        article_code: article ? article.code_article : '',
        article_unite: article ? article.unite : 'piece',
        timestamp: Date.now()
      };
      var request = store.add(scan);
      request.onsuccess = function() { resolve(); };
      request.onerror = function(e) { reject(e.target.error); };
    });
  });
}

function queueInventaireFinish(inventaire_id) {
  var invId = inventaire_id || localStorage.getItem('pmd_inventaire_id');
  return openDB().then(function(database) {
    return new Promise(function(resolve, reject) {
      var tx = database.transaction('pending_scans', 'readwrite');
      var store = tx.objectStore('pending_scans');
      var item = {
        type: 'inv_finish',
        inventaire_id: invId ? parseInt(invId) : null,
        timestamp: Date.now()
      };
      var request = store.add(item);
      request.onsuccess = function() { resolve(); };
      request.onerror = function(e) { reject(e.target.error); };
    });
  });
}

function queueEconomatScan(article_id, qte, article, document_id) {
  var docId = document_id || localStorage.getItem('pmd_economat_id');
  return openDB().then(function(database) {
    return new Promise(function(resolve, reject) {
      var tx = database.transaction('pending_scans', 'readwrite');
      var store = tx.objectStore('pending_scans');
      var scan = {
        type: 'eco_scan',
        article_id: article_id,
        qte: qte,
        document_id: docId ? parseInt(docId) : null,
        article_designation: article ? article.designation : '',
        article_code: article ? article.code_article : '',
        article_unite: article ? article.unite : 'piece',
        timestamp: Date.now()
      };
      var request = store.add(scan);
      request.onsuccess = function() { resolve(); };
      request.onerror = function(e) { reject(e.target.error); };
    });
  });
}

function queueEconomatFinish(document_id) {
  var docId = document_id || localStorage.getItem('pmd_economat_id');
  return openDB().then(function(database) {
    return new Promise(function(resolve, reject) {
      var tx = database.transaction('pending_scans', 'readwrite');
      var store = tx.objectStore('pending_scans');
      var item = {
        type: 'eco_finish',
        document_id: docId ? parseInt(docId) : null,
        timestamp: Date.now()
      };
      var request = store.add(item);
      request.onsuccess = function() { resolve(); };
      request.onerror = function(e) { reject(e.target.error); };
    });
  });
}

function getPendingScans() {
  return openDB().then(function(database) {
    return new Promise(function(resolve, reject) {
      var tx = database.transaction('pending_scans', 'readonly');
      var store = tx.objectStore('pending_scans');
      var request = store.getAll();
      request.onsuccess = function(e) { resolve(e.target.result); };
      request.onerror = function(e) { reject(e.target.error); };
    });
  });
}

function removePendingScan(id) {
  return openDB().then(function(database) {
    return new Promise(function(resolve, reject) {
      var tx = database.transaction('pending_scans', 'readwrite');
      var store = tx.objectStore('pending_scans');
      var request = store.delete(id);
      request.onsuccess = function() { resolve(); };
      request.onerror = function(e) { reject(e.target.error); };
    });
  });
}

function getPendingCount() {
  return openDB().then(function(database) {
    return new Promise(function(resolve) {
      var tx = database.transaction('pending_scans', 'readonly');
      var store = tx.objectStore('pending_scans');
      var request = store.count();
      request.onsuccess = function(e) { resolve(e.target.result); };
      request.onerror = function() { resolve(0); };
    });
  });
}

var isDraining = false;
function drainQueue() {
  if (isDraining) return Promise.resolve();
  return getPendingScans().then(function(items) {
    if (!items || items.length === 0) return;
    isDraining = true;
    console.log('[Queue] Draining ' + items.length + ' pending items...');
    var chain = Promise.resolve();
    var synced = 0;
    var failed = 0;
    var finishedReception = false;
    var finishedInventaire = false;
    var finishedEconomat = false;

    items.forEach(function(item) {
      chain = chain.then(function() {
        if (item.type === 'finish') {
          return fetch('/api/finish-reception', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reception_id: item.reception_id })
          })
            .then(function(r) { return r.json(); })
            .then(function(data) {
              if (data.success) {
                finishedReception = true;
                localStorage.removeItem('pmd_reception_ref');
                localStorage.removeItem('pmd_reception_id');
                localStorage.removeItem('pmd_pending_finish');
                return removePendingScan(item.id);
              } else {
                failed++;
              }
            })
            .catch(function() { failed++; });
        }
        if (item.type === 'inv_finish') {
          return fetch('/api/finish-inventaire', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ inventaire_id: item.inventaire_id })
          })
            .then(function(r) { return r.json(); })
            .then(function(data) {
              if (data.success) {
                finishedInventaire = true;
                localStorage.removeItem('pmd_inventaire_ref');
                localStorage.removeItem('pmd_inventaire_id');
                localStorage.removeItem('pmd_inv_pending_finish');
                return removePendingScan(item.id);
              } else {
                failed++;
              }
            })
            .catch(function() { failed++; });
        }
        if (item.type === 'eco_finish') {
          return fetch('/api/economat/finish', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ doc_id: item.document_id })
          })
            .then(function(r) { return r.json(); })
            .then(function(data) {
              if (data.success) {
                finishedEconomat = true;
                localStorage.removeItem('pmd_economat_ref');
                localStorage.removeItem('pmd_economat_id');
                localStorage.removeItem('pmd_economat_type');
                localStorage.removeItem('pmd_eco_pending_finish');
                return removePendingScan(item.id);
              } else {
                failed++;
              }
            })
            .catch(function() { failed++; });
        }
        if (item.type === 'inv_scan') {
          return fetch('/api/add-inventaire-ligne', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              article_id: item.article_id,
              qte: item.qte,
              qte_physique: item.qte,
              inventaire_id: item.inventaire_id,
              emplacement: item.emplacement || ''
            })
          })
            .then(function(r) { return r.json(); })
            .then(function(data) {
              if (data.success) {
                synced++;
                return removePendingScan(item.id).then(function() {
                  var badge = document.getElementById('badge-count');
                  if (badge && data.total_lignes !== undefined && data.total_lignes > 0) {
                    badge.textContent = data.total_lignes;
                    badge.classList.remove('hidden');
                  }
                });
              } else {
                failed++;
              }
            })
            .catch(function() { failed++; });
        }
        if (item.type === 'eco_scan') {
          return fetch('/api/economat/add-ligne', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              article_id: item.article_id,
              qte: item.qte,
              doc_id: item.document_id
            })
          })
            .then(function(r) { return r.json(); })
            .then(function(data) {
              if (data.success) {
                synced++;
                return removePendingScan(item.id).then(function() {
                  var badge = document.getElementById('badge-count');
                  if (badge && data.total_lignes !== undefined && data.total_lignes > 0) {
                    badge.textContent = data.total_lignes;
                    badge.classList.remove('hidden');
                  }
                });
              } else {
                failed++;
              }
            })
            .catch(function() { failed++; });
        }
        return fetch('/api/add-ligne', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            article_id: item.article_id,
            qte: item.qte,
            reception_id: item.reception_id
          })
        })
          .then(function(r) { return r.json(); })
          .then(function(data) {
            if (data.success) {
              synced++;
              return removePendingScan(item.id).then(function() {
                var badge = document.getElementById('badge-count');
                if (badge && data.total_lignes > 0) {
                  badge.textContent = data.total_lignes;
                  badge.classList.remove('hidden');
                }
              });
            } else {
              failed++;
            }
          })
          .catch(function() { failed++; });
      });
    });

    return chain.then(function() {
      isDraining = false;
      if (synced > 0 && typeof showToast === 'function') {
        showToast(synced + ' scan(s) synchronisé(s)', 'success');
      }
      if (failed > 0 && typeof showToast === 'function') {
        showToast(failed + ' élément(s) en attente', 'warning');
      }
      if (finishedReception) {
        if (typeof showToast === 'function') showToast('Réception terminée et synchronisée', 'success');
        setTimeout(function() { window.location.href = '/'; }, 1200);
      }
      if (finishedInventaire) {
        if (typeof showToast === 'function') showToast('Inventaire terminé et synchronisé', 'success');
        setTimeout(function() { window.location.href = '/verify'; }, 1200);
      }
      if (finishedEconomat) {
        if (typeof showToast === 'function') showToast('Économat terminé et synchronisé', 'success');
        setTimeout(function() { window.location.href = '/economat'; }, 1200);
      }
    }).catch(function() {
      isDraining = false;
    });
  });
}

// Auto-drain and sync whenever device comes back online
window.addEventListener('online', function() {
  console.log('[Queue] Network online - syncing articles and draining queue...');
  syncArticles();
  drainQueue();
});

// ─────────────────────────────────────────
// META STORE HELPERS
// ─────────────────────────────────────────
function getMetaValue(key) {
  return openDB().then(function(database) {
    return new Promise(function(resolve) {
      var tx = database.transaction('meta', 'readonly');
      var store = tx.objectStore('meta');
      var request = store.get(key);
      request.onsuccess = function(e) {
        resolve(e.target.result ? e.target.result.value : null);
      };
      request.onerror = function() { resolve(null); };
    });
  });
}

function setMetaValue(key, value) {
  return openDB().then(function(database) {
    return new Promise(function(resolve, reject) {
      var tx = database.transaction('meta', 'readwrite');
      var store = tx.objectStore('meta');
      var request = store.put({ key: key, value: value });
      request.onsuccess = function() { resolve(); };
      request.onerror = function(e) { reject(e.target.error); };
    });
  });
}