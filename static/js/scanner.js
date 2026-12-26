// PMD Reception — Scanner JS (Honeywell EDA51/EDA52 with 0ms Offline, Live RAM Search & Auto-Paste Detection)
var currentArticle = null;
var isPaused = false;
var scanCooldown = false;
var scanTimer = null;
var isOffline = false;
var sessionScannedArticles = {};
var searchDebounceTimer = null;

window.addEventListener("DOMContentLoaded", function() {
  var saved = localStorage.getItem("pmd_rec_scanned");
  if (saved) {
    try { sessionScannedArticles = JSON.parse(saved); } catch(e) {}
  }
  loadSessionInfo();
  setupScanner();
  setupOfflineDetection();
  if (typeof syncArticles === 'function') {
    syncArticles();
  }
  if (typeof drainQueue === 'function') {
    drainQueue();
  }
});

// ─────────────────────────────────────────
// OFFLINE DETECTION & AUTO DRAIN
// ─────────────────────────────────────────
function setupOfflineDetection() {
  isOffline = !navigator.onLine;
  updateOfflineBanner(isOffline);
  window.addEventListener('online', function() {
    isOffline = false;
    updateOfflineBanner(false);
    showToast('Connexion rétablie', 'success');
    if (typeof drainQueue === 'function') drainQueue();
  });
  window.addEventListener('offline', function() {
    isOffline = true;
    updateOfflineBanner(true);
    showToast('Hors ligne - scans sauvegardés localement', 'warning');
  });
  if (typeof getPendingCount === 'function') {
    getPendingCount().then(function(count) {
      if (count > 0 && navigator.onLine && typeof drainQueue === 'function') {
        showToast(count + ' scan(s) en attente de sync', 'warning');
        drainQueue();
      }
    });
    setInterval(function() {
      if (navigator.onLine && typeof drainQueue === 'function') {
        getPendingCount().then(function(count) {
          if (count > 0) drainQueue();
        });
      }
    }, 15000);
  }
}

function updateOfflineBanner(offline) {
  var banner = document.getElementById('offline-banner');
  if (!banner) return;
  if (offline) {
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

// ─────────────────────────────────────────
// SESSION
// ─────────────────────────────────────────
function loadSessionInfo() {
  fetch("/api/current-reception")
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (!data.active) {
        var ref = localStorage.getItem('pmd_reception_ref');
        if (ref) {
          document.getElementById("header-ref").textContent = ref;
          return;
        }
        window.location.href = "/";
        return;
      }
      localStorage.setItem('pmd_reception_ref', data.reference);
      localStorage.setItem('pmd_reception_id', data.reception_id);
      document.getElementById("header-ref").textContent = data.reference;
      var badge = document.getElementById("badge-count");
      if (data.total_lignes > 0) {
        badge.textContent = data.total_lignes;
        badge.classList.remove("hidden");
      }
      if (data.lignes && data.lignes.length > 0) {
        data.lignes.forEach(function(l) {
          if (l.code_article) sessionScannedArticles[l.code_article] = l.qte_recue;
          if (l.article_id) sessionScannedArticles[l.article_id] = l.qte_recue;
        });
        localStorage.setItem("pmd_rec_scanned", JSON.stringify(sessionScannedArticles));
      }
    })
    .catch(function() {
      var ref = localStorage.getItem('pmd_reception_ref');
      document.getElementById("header-ref").textContent = ref || "Mode Hors-ligne";
    });
}

// ─────────────────────────────────────────
// SCANNER & AUTO-PASTE SETUP
// ─────────────────────────────────────────
function setupScanner() {
  var manualInput = document.getElementById("manual-input");
  var manualSearchInput = document.getElementById("manual-search-input");
  
  setTimeout(function() { if (manualInput) manualInput.focus(); }, 200);
  
  setInterval(function() {
    var qtyPanel = document.getElementById("qty-panel");
    var searchActive = document.activeElement === manualSearchInput;
    if (!isPaused && (!qtyPanel || !qtyPanel.classList.contains("visible")) && !searchActive) {
      if (manualInput) manualInput.focus();
    }
  }, 1000);

  // Hidden input handlers (Laser scanner wedge)
  if (manualInput) {
    manualInput.addEventListener("input", function() {
      var val = manualInput.value;
      if (val.indexOf("\n") !== -1 || val.indexOf("\r") !== -1) {
        var barcode = val.replace(/[\r\n]/g, "").trim();
        manualInput.value = "";
        if (barcode.length >= 2) processBarcode(barcode);
        return;
      }
      clearTimeout(scanTimer);
      scanTimer = setTimeout(function() {
        var barcode = manualInput.value.trim();
        if (barcode.length >= 2) {
          manualInput.value = "";
          processBarcode(barcode);
        }
      }, 80);
    });

    manualInput.addEventListener("keydown", function(e) {
      if (e.key === "Enter" || e.keyCode === 13) {
        e.preventDefault();
        clearTimeout(scanTimer);
        var barcode = manualInput.value.trim();
        manualInput.value = "";
        if (barcode.length >= 2) processBarcode(barcode);
      }
    });

    manualInput.addEventListener("paste", function(e) {
      setTimeout(function() {
        var barcode = manualInput.value.trim();
        manualInput.value = "";
        if (barcode.length >= 2) handlePastedOrAutoCode(barcode);
      }, 30);
    });
  }

  // Live Manual Text / Barcode Search with Autocomplete Dropdown & Auto-Detect
  if (manualSearchInput) {
    manualSearchInput.addEventListener("input", function() {
      var val = manualSearchInput.value;
      if (val.indexOf("\n") !== -1 || val.indexOf("\r") !== -1) {
        var barcode = val.replace(/[\r\n]/g, "").trim();
        clearManualSearch();
        if (barcode.length >= 2) processBarcode(barcode);
        return;
      }

      var cleanVal = val.trim();

      // AUTO-DETECT: Si c'est un code-barres numérique complet (7 à 14 chiffres)
      if (/^\d{7,14}$/.test(cleanVal)) {
        if (typeof localLookup === 'function') {
          localLookup(cleanVal).then(function(res) {
            if (res && res.found && res.article) {
              clearManualSearch();
              showQtyPanel(res.article);
              return;
            }
            runLiveSearch(cleanVal);
          });
          return;
        }
      }

      runLiveSearch(val);
    });

    manualSearchInput.addEventListener("keydown", function(e) {
      if (e.key === "Enter" || e.keyCode === 13) {
        e.preventDefault();
        manualSearchSubmit();
      } else if (e.key === "Escape" || e.keyCode === 27) {
        clearManualSearch();
      }
    });

    manualSearchInput.addEventListener("paste", function(e) {
      var pastedText = "";
      if (e.clipboardData && e.clipboardData.getData) {
        pastedText = e.clipboardData.getData('text');
      }
      if (pastedText && pastedText.trim().length >= 2) {
        e.preventDefault();
        handlePastedOrAutoCode(pastedText.trim());
      }
    });
  }

  // Global Paste Anywhere on Page (except inside Qty input)
  window.addEventListener("paste", function(e) {
    var qtyPanel = document.getElementById("qty-panel");
    if (qtyPanel && qtyPanel.classList.contains("visible")) return;

    var pastedText = "";
    if (e.clipboardData && e.clipboardData.getData) {
      pastedText = e.clipboardData.getData('text');
    } else if (window.clipboardData && window.clipboardData.getData) {
      pastedText = window.clipboardData.getData('Text');
    }

    pastedText = (pastedText || "").trim();
    if (pastedText.length >= 2) {
      e.preventDefault();
      handlePastedOrAutoCode(pastedText);
    }
  });

  // Click outside search box closes dropdown
  document.addEventListener("click", function(e) {
    var manualWrap = document.querySelector(".pda-manual-wrap");
    var box = document.getElementById("search-results-box");
    if (box && !box.classList.contains("hidden")) {
      if (manualWrap && !manualWrap.contains(e.target)) {
        box.classList.add("hidden");
      }
    }
  });
}

// ─────────────────────────────────────────
// AUTO-DETECT BARCODE / CODE ARTICLE HANDLER
// ─────────────────────────────────────────
function handlePastedOrAutoCode(text) {
  var clean = (text || '').trim();
  if (clean.length < 2) return;

  // 1. Essai de correspondance exacte immédiate en RAM (0 ms)
  if (typeof localLookup === 'function') {
    localLookup(clean).then(function(res) {
      if (res && res.found && res.article) {
        clearManualSearch();
        showQtyPanel(res.article);
      } else {
        // 2. Si c'est un format de code-barres (chiffres), lancer le process normal
        if (/^\d{6,16}$/.test(clean)) {
          processBarcode(clean);
        } else {
          // 3. Sinon, c'est du texte de recherche (ex: nom d'article)
          var searchInput = document.getElementById("manual-search-input");
          if (searchInput) {
            searchInput.value = clean;
            runLiveSearch(clean);
          }
        }
      }
    });
  } else {
    processBarcode(clean);
  }
}

// ─────────────────────────────────────────
// LIVE SEARCH ENGINE (0 ms RAM Lookup & Render)
// ─────────────────────────────────────────
function runLiveSearch(query) {
  clearTimeout(searchDebounceTimer);
  var clearBtn = document.getElementById("btn-clear-search");
  var box = document.getElementById("search-results-box");

  var q = (query || "").trim();
  if (!q || q.length < 2) {
    if (box) box.classList.add("hidden");
    if (clearBtn) clearBtn.classList.add("hidden");
    return;
  }

  if (clearBtn) clearBtn.classList.remove("hidden");

  searchDebounceTimer = setTimeout(function() {
    if (typeof searchArticles === 'function') {
      searchArticles(q, 20).then(function(results) {
        renderSearchResults(results);
      });
    }
  }, 100);
}

function renderSearchResults(articles) {
  var box = document.getElementById("search-results-box");
  var list = document.getElementById("search-results-list");
  var countEl = document.getElementById("search-count");
  if (!box || !list) return;

  if (!articles || articles.length === 0) {
    list.innerHTML = '<div style="padding:16px;text-align:center;color:#94A3B8;font-size:13px;">Aucun article trouvé</div>';
    if (countEl) countEl.textContent = '0 article trouvé';
    box.classList.remove("hidden");
    return;
  }

  if (countEl) countEl.textContent = articles.length + ' article(s) trouvé(s)';

  var html = '';
  articles.forEach(function(art, idx) {
    var poInfo = '';
    if (art.last_po_num || (art.last_po_qty !== null && art.last_po_qty !== undefined && art.last_po_qty !== '')) {
      var poQtyStr = art.last_po_qty ? (art.last_po_qty % 1 === 0 ? art.last_po_qty : parseFloat(art.last_po_qty).toFixed(2)) : '--';
      poInfo = '<span style="background:#EFF6FF;color:#1D4ED8;padding:2px 6px;border-radius:4px;font-weight:600;">Dernier BC: ' + poQtyStr + ' ' + escapeHtml(art.unite || 'piece') + '</span>';
    } else {
      poInfo = '<span style="background:#F1F5F9;color:#64748B;padding:2px 6px;border-radius:4px;font-weight:500;">' + escapeHtml(art.unite || 'piece') + '</span>';
    }

    html += '<div class="search-result-item" data-index="' + idx + '" style="padding:10px 14px;border-bottom:1px solid #F1F5F9;cursor:pointer;display:flex;flex-direction:column;gap:3px;-webkit-tap-highlight-color:rgba(0,122,255,0.1);">';
    html += '  <div style="font-weight:600;font-size:14px;color:#0F172A;line-height:1.3;">' + escapeHtml(art.designation || '') + '</div>';
    html += '  <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#64748B;">';
    html += '    <span>Code: <strong style="color:#0F172A;">' + escapeHtml(art.code_article || '') + '</strong>' + (art.barcode ? (' | BC: ' + escapeHtml(art.barcode)) : '') + '</span>';
    html += '    ' + poInfo;
    html += '  </div>';
    html += '</div>';
  });

  list.innerHTML = html;
  box.classList.remove("hidden");

  var items = list.querySelectorAll(".search-result-item");
  items.forEach(function(el) {
    el.addEventListener("click", function() {
      var idx = parseInt(el.getAttribute("data-index"));
      var selected = articles[idx];
      if (selected) {
        selectArticleFromSearch(selected);
      }
    });
  });
}

function selectArticleFromSearch(article) {
  clearManualSearch();
  showQtyPanel(article);
}

function clearManualSearch() {
  var input = document.getElementById("manual-search-input");
  var box = document.getElementById("search-results-box");
  var clearBtn = document.getElementById("btn-clear-search");
  if (input) input.value = "";
  if (box) box.classList.add("hidden");
  if (clearBtn) clearBtn.classList.add("hidden");
  var manualInput = document.getElementById("manual-input");
  if (manualInput && (!document.getElementById("qty-panel") || !document.getElementById("qty-panel").classList.contains("visible"))) {
    manualInput.focus();
  }
}

function manualSearchSubmit() {
  var input = document.getElementById("manual-search-input");
  var val = input ? input.value.trim() : "";
  if (!val) { showToast("Entrez un nom, code ou code-barres", "warning"); return; }
  
  if (typeof localLookup === 'function') {
    localLookup(val).then(function(res) {
      if (res && res.found && res.article) {
        clearManualSearch();
        showQtyPanel(res.article);
      } else {
        if (typeof searchArticles === 'function') {
          searchArticles(val, 20).then(function(results) {
            if (results && results.length === 1) {
              selectArticleFromSearch(results[0]);
            } else {
              renderSearchResults(results);
            }
          });
        }
      }
    });
  } else {
    processBarcode(val);
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─────────────────────────────────────────
// BARCODE PROCESSING (Ultra-Fast 0ms Local First)
// ─────────────────────────────────────────
function processBarcode(barcode) {
  if (isPaused || scanCooldown) return;
  isPaused = true;
  scanCooldown = true;

  if (typeof localLookup === 'function') {
    localLookup(barcode).then(function(result) {
      if (result && result.found && result.article) {
        showQtyPanel(result.article);
        return;
      }
      fallbackNetworkLookup(barcode);
    }).catch(function() {
      fallbackNetworkLookup(barcode);
    });
  } else {
    fallbackNetworkLookup(barcode);
  }
}

function fallbackNetworkLookup(barcode) {
  fetch("/api/lookup?barcode=" + encodeURIComponent(barcode))
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (data.found && data.article) {
        showQtyPanel(data.article);
      } else {
        showNotFound(barcode);
      }
    })
    .catch(function() {
      showNotFound(barcode);
    });
}

function showNotFound(barcode) {
  document.getElementById("notfound-barcode").textContent = barcode;
  document.getElementById("state-notfound").classList.remove("hidden");
  document.getElementById("state-found").classList.add("hidden");
  setTimeout(function() {
    document.getElementById("state-notfound").classList.add("hidden");
    resumeScanning();
  }, 1200);
}

// ─────────────────────────────────────────
// QUANTITY PANEL (Direct Instant Opening)
// ─────────────────────────────────────────
function showQtyPanel(article) {
  currentArticle = article;
  document.getElementById("qty-code").textContent = article.code_article;
  document.getElementById("qty-name").textContent = article.designation;
  document.getElementById("qty-unite").textContent = "Unité: " + (article.unite || "");
  var panel = document.getElementById("qty-panel");
  var warnBox = document.getElementById("qty-existing-warn");
  var input = document.getElementById("qty-input");
  
  if (warnBox) warnBox.classList.add("hidden");
  input.value = "";

  // Preview instantané 0 ms du Dernier Bon de Commande
  var poBox = document.getElementById("qty-last-po");
  if (poBox) {
    if (article.last_po_num || (article.last_po_qty !== null && article.last_po_qty !== undefined && article.last_po_qty !== '')) {
      var poNumEl = document.getElementById("last-po-num");
      if (poNumEl) poNumEl.textContent = article.last_po_num ? "BC #" + article.last_po_num : "";
      var qVal = article.last_po_qty;
      var qText = (qVal !== null && qVal !== undefined && qVal !== '') ? ((qVal % 1 === 0 ? qVal : parseFloat(qVal).toFixed(2)) + " " + (article.unite || "")) : "--";
      var poQtyEl = document.getElementById("last-po-qty");
      if (poQtyEl) poQtyEl.textContent = qText;
      var poDateEl = document.getElementById("last-po-date");
      if (poDateEl) poDateEl.textContent = article.last_po_date || "--";
      poBox.classList.remove("hidden");
    } else {
      poBox.classList.add("hidden");
    }
  }

  // Rescan detection (Session memory, Pending Queue, or Server)
  var alreadyQty = null;
  if (sessionScannedArticles[article.id] !== undefined) {
    alreadyQty = sessionScannedArticles[article.id];
  } else if (sessionScannedArticles[article.code_article] !== undefined) {
    alreadyQty = sessionScannedArticles[article.code_article];
  }

  if (alreadyQty === null && typeof getPendingQueue === 'function') {
    var pending = getPendingQueue();
    for (var i = pending.length - 1; i >= 0; i--) {
      if (pending[i].type === 'scan' && (pending[i].article_id === article.id || pending[i].article_code === article.code_article)) {
        alreadyQty = pending[i].qte;
        break;
      }
    }
  }

  if (alreadyQty !== null) {
    input.value = alreadyQty % 1 === 0 ? alreadyQty : alreadyQty.toFixed(2);
    if (warnBox) {
      document.getElementById("qty-existing-value").textContent = alreadyQty + " " + (article.unite || "");
      warnBox.classList.remove("hidden");
    }
  } else {
    var recId = localStorage.getItem('pmd_reception_id');
    if (navigator.onLine && recId && recId !== 'offline') {
      fetch("/api/check-ligne?article_id=" + article.id + "&reception_id=" + recId)
        .then(function(r) { return r.json(); })
        .then(function(data) {
          if (data.exists) {
            input.value = data.qte % 1 === 0 ? data.qte : data.qte.toFixed(2);
            if (warnBox) {
              document.getElementById("qty-existing-value").textContent = data.qte + " " + (article.unite || "");
              warnBox.classList.remove("hidden");
            }
            input.select();
          }
        })
        .catch(function() {});
    }
  }

  panel.classList.add("visible");
  panel.setAttribute("aria-hidden", "false");
  input.focus();
  if (alreadyQty !== null) {
    input.select();
  }
}

function hideQtyPanel() {
  var panel = document.getElementById("qty-panel");
  panel.classList.remove("visible");
  panel.setAttribute("aria-hidden", "true");
  currentArticle = null;
  var manualInput = document.getElementById("manual-input");
  if (manualInput) manualInput.focus();
}

function changeQty(delta) {
  var input = document.getElementById("qty-input");
  var val = parseFloat(input.value) || 0;
  val = Math.max(0, val + delta);
  input.value = val % 1 === 0 ? val : val.toFixed(2);
}

// ─────────────────────────────────────────
// CONFIRM ADD (Fast 1.2s Timeout + Instant Offline Fallback)
// ─────────────────────────────────────────
function confirmAdd() {
  if (!currentArticle) return;
  var qteRaw = document.getElementById("qty-input").value;
  if (qteRaw === "" || qteRaw === null) {
    showToast("Entrez une quantité", "warning");
    return;
  }
  var qte = parseFloat(qteRaw);
  if (isNaN(qte) || qte < 0) {
    showToast("Quantité invalide", "warning");
    return;
  }

  var confirmBtn = document.getElementById("confirm-add-btn");
  if (confirmBtn) confirmBtn.disabled = true;

  var article = currentArticle;
  var recId = localStorage.getItem('pmd_reception_id');

  sessionScannedArticles[article.id] = qte;
  sessionScannedArticles[article.code_article] = qte;
  localStorage.setItem("pmd_rec_scanned", JSON.stringify(sessionScannedArticles));

  function saveLocallyAndClose() {
    if (typeof queueScan === 'function') {
      queueScan(article.id, qte, article)
        .then(function() {
          showToast(article.designation + " - " + qte + " " + (article.unite || "piece") + " (hors-ligne)", "warning");
          if (confirmBtn) confirmBtn.disabled = false;
          hideQtyPanel();
          resumeScanning();
        })
        .catch(function() {
          showToast("Sauvegardé en mémoire locale", "warning");
          if (confirmBtn) confirmBtn.disabled = false;
          hideQtyPanel();
          resumeScanning();
        });
    } else {
      showToast(article.designation + " - " + qte + " (local)", "warning");
      if (confirmBtn) confirmBtn.disabled = false;
      hideQtyPanel();
      resumeScanning();
    }
  }

  if (!navigator.onLine || recId === 'offline') {
    saveLocallyAndClose();
    return;
  }

  var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  var timeoutId = controller ? setTimeout(function() { controller.abort(); }, 1200) : null;

  fetch("/api/add-ligne", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: controller ? controller.signal : undefined,
    body: JSON.stringify({
      article_id: article.id,
      qte: qte,
      reception_id: (recId && recId !== 'offline') ? parseInt(recId) : null
    })
  })
  .then(function(r) {
    if (timeoutId) clearTimeout(timeoutId);
    return r.json();
  })
  .then(function(data) {
    if (data.success) {
      if (data.was_existing) {
        showToast("Qte remplacée: " + data.old_qte + " → " + qte + " " + (article.unite || "piece"), "success");
      } else {
        showToast(article.designation + " - " + qte + " " + (article.unite || "piece"), "success");
      }
      var badge = document.getElementById("badge-count");
      if (badge && data.total_lignes !== undefined) {
        badge.textContent = data.total_lignes;
        badge.classList.remove("hidden");
      }
      if (confirmBtn) confirmBtn.disabled = false;
      hideQtyPanel();
      resumeScanning();
    } else {
      saveLocallyAndClose();
    }
  })
  .catch(function() {
    if (timeoutId) clearTimeout(timeoutId);
    saveLocallyAndClose();
  });
}

function cancelScan() {
  hideQtyPanel();
  resumeScanning();
}

function resumeScanning() {
  isPaused = false;
  scanCooldown = false;
  var manualInput = document.getElementById("manual-input");
  if (manualInput) manualInput.focus();
}

function finishReception() {
  var recId = localStorage.getItem('pmd_reception_id');
  if (!navigator.onLine) {
    if (typeof queueFinish === 'function') {
      queueFinish()
        .then(function() {
          localStorage.setItem('pmd_pending_finish', '1');
          showToast('Réception sauvegardée - sync quand connexion rétablie', 'warning');
          setTimeout(function() { window.location.href = '/'; }, 1200);
        })
        .catch(function() {
          showToast('Erreur sauvegarde locale', 'error');
        });
    } else {
      window.location.href = '/';
    }
    return;
  }

  fetch("/api/finish-reception", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reception_id: recId ? parseInt(recId) : null })
  })
  .then(function(r) { return r.json(); })
  .then(function(data) {
    if (data.success) {
      localStorage.removeItem('pmd_reception_ref');
      localStorage.removeItem('pmd_reception_id');
      localStorage.removeItem('pmd_pending_finish');
      localStorage.removeItem('pmd_rec_scanned');
      sessionScannedArticles = {};
      showToast("Réception sauvegardée", "success");
      setTimeout(function() { window.location.href = "/"; }, 1000);
    } else {
      showToast(data.message || "Erreur de clôture", "error");
    }
  })
  .catch(function() {
    if (typeof queueFinish === 'function') {
      queueFinish()
        .then(function() {
          localStorage.setItem('pmd_pending_finish', '1');
          showToast('Réception sauvegardée - sync quand connexion rétablie', 'warning');
          setTimeout(function() { window.location.href = '/'; }, 1200);
        });
    }
  });
}

document.addEventListener("keydown", function(e) {
  if (e.key === "Enter" || e.keyCode === 13) {
    var qtyPanel = document.getElementById("qty-panel");
    if (qtyPanel && qtyPanel.classList.contains("visible")) {
      confirmAdd();
    }
  }
});