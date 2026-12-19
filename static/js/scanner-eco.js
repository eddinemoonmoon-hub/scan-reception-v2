// PMD Économat — Scanner JS (Honeywell EDA51/EDA52 with 0ms Offline & Auto-Scan Support)
var currentArticle = null;
var currentStockEconomat = 0;
var currentDocType = 'entree';
var isPaused = false;
var scanCooldown = false;
var scanTimer = null;
var isOffline = false;
var sessionScannedArticles = {};

window.addEventListener("DOMContentLoaded", function() {
  var saved = localStorage.getItem("pmd_eco_scanned");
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
    showToast('Hors ligne - scans économat sauvegardés localement', 'warning');
  });

  if (typeof getPendingCount === 'function') {
    getPendingCount().then(function(count) {
      if (count > 0 && navigator.onLine && typeof drainQueue === 'function') {
        showToast(count + ' scan(s) économat en attente de sync', 'warning');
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
  fetch("/api/economat/current")
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (!data.active) {
        var localRef = localStorage.getItem('pmd_economat_ref');
        if (localRef) {
          currentDocType = localStorage.getItem('pmd_economat_type') || 'entree';
          applySessionHeader(localRef, currentDocType, "");
          return;
        }
        window.location.href = "/economat";
        return;
      }
      currentDocType = data.type;
      localStorage.setItem('pmd_economat_id', data.id);
      localStorage.setItem('pmd_economat_ref', data.reference);
      localStorage.setItem('pmd_economat_type', data.type);

      applySessionHeader(data.reference, data.type, data.agent_name);

      var badge = document.getElementById("badge-count");
      if (badge && data.total_lignes > 0) {
        badge.textContent = data.total_lignes;
        badge.classList.remove("hidden");
      }

      if (data.lignes && data.lignes.length > 0) {
        data.lignes.forEach(function(l) {
          if (l.code_article) sessionScannedArticles[l.code_article] = l.qte;
          if (l.article_id) sessionScannedArticles[l.article_id] = l.qte;
        });
        localStorage.setItem("pmd_eco_scanned", JSON.stringify(sessionScannedArticles));
      }
    })
    .catch(function() {
      var localRef = localStorage.getItem('pmd_economat_ref') || "Mode Hors-ligne";
      currentDocType = localStorage.getItem('pmd_economat_type') || 'entree';
      applySessionHeader(localRef, currentDocType, "");
    });
}

function applySessionHeader(reference, type, agent) {
  var title = type === 'entree' ? 'Économat - Entrée' : 'Économat - Sortie';
  var titleEl = document.getElementById("header-title");
  if (titleEl) titleEl.textContent = title;

  var refEl = document.getElementById("header-ref");
  if (refEl) refEl.textContent = reference + (agent ? (" (" + agent + ")") : "");

  var typeBadge = document.getElementById("header-type-badge");
  if (typeBadge) {
    typeBadge.textContent = type.toUpperCase();
    typeBadge.style.background = type === 'entree' ? '#E7F8F1' : '#FEECEC';
    typeBadge.style.color = type === 'entree' ? '#059669' : '#DC2626';
  }
}

// ─────────────────────────────────────────
// SCANNER SETUP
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
  }

  if (manualSearchInput) {
    manualSearchInput.addEventListener("input", function() {
      var val = manualSearchInput.value;
      if (val.indexOf("\n") !== -1 || val.indexOf("\r") !== -1) {
        var barcode = val.replace(/[\r\n]/g, "").trim();
        manualSearchInput.value = "";
        if (barcode.length >= 2) processBarcode(barcode);
        return;
      }
      clearTimeout(scanTimer);
      scanTimer = setTimeout(function() {
        var barcode = manualSearchInput.value.trim();
        if (barcode.length >= 2) {
          manualSearchInput.value = "";
          processBarcode(barcode);
        }
      }, 100);
    });

    manualSearchInput.addEventListener("keydown", function(e) {
      if (e.key === "Enter" || e.keyCode === 13) {
        e.preventDefault();
        clearTimeout(scanTimer);
        var barcode = manualSearchInput.value.trim();
        manualSearchInput.value = "";
        if (barcode.length >= 2) processBarcode(barcode);
      }
    });
  }
}

// ─────────────────────────────────────────
// BARCODE PROCESSING (Instant 0ms Local First)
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
// QUANTITY PANEL
// ─────────────────────────────────────────
function showQtyPanel(article) {
  currentArticle = article;
  currentStockEconomat = article.stock_economat || 0;

  document.getElementById("qty-code").textContent = article.code_article;
  document.getElementById("qty-name").textContent = article.designation;
  
  var ecoStockEl = document.getElementById("qty-stock-eco");
  if (ecoStockEl) {
    ecoStockEl.textContent = (currentStockEconomat % 1 === 0 ? currentStockEconomat : currentStockEconomat.toFixed(2)) + " " + (article.unite || "");
  }

  var input = document.getElementById("qty-input");
  var warnBox = document.getElementById("qty-existing-warn");

  // Rescan detection (Session memory, Pending Queue)
  var alreadyQty = null;
  if (sessionScannedArticles[article.id] !== undefined) {
    alreadyQty = sessionScannedArticles[article.id];
  } else if (sessionScannedArticles[article.code_article] !== undefined) {
    alreadyQty = sessionScannedArticles[article.code_article];
  }

  if (alreadyQty !== null) {
    input.value = alreadyQty % 1 === 0 ? alreadyQty : alreadyQty.toFixed(2);
    if (warnBox) {
      document.getElementById("qty-existing-value").textContent = alreadyQty + " " + (article.unite || "");
      warnBox.classList.remove("hidden");
    }
  } else {
    input.value = "";
    if (warnBox) warnBox.classList.add("hidden");
  }

  var btnText = document.getElementById("confirm-btn-text");
  if (btnText) {
    btnText.textContent = currentDocType === 'entree' ? 'Ajouter au stock' : 'Retirer du stock';
  }

  var panel = document.getElementById("qty-panel");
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
  currentStockEconomat = 0;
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
  if (isNaN(qte) || qte <= 0) {
    showToast("Quantité invalide", "warning");
    return;
  }

  var confirmBtn = document.getElementById("confirm-add-btn");
  if (confirmBtn) confirmBtn.disabled = true;

  var article = currentArticle;
  var docId = localStorage.getItem("pmd_economat_id");

  sessionScannedArticles[article.id] = qte;
  sessionScannedArticles[article.code_article] = qte;
  localStorage.setItem("pmd_eco_scanned", JSON.stringify(sessionScannedArticles));

  function saveLocallyAndClose() {
    if (typeof queueEconomatScan === 'function') {
      queueEconomatScan(article.id, qte, article, docId ? parseInt(docId) : null)
        .then(function() {
          var prefix = currentDocType === 'entree' ? '+ ' : '- ';
          showToast(prefix + qte + " " + (article.unite || "piece") + " (" + article.designation + ") (hors-ligne)", "warning");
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

  if (!navigator.onLine || docId === 'offline') {
    saveLocallyAndClose();
    return;
  }

  var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  var timeoutId = controller ? setTimeout(function() { controller.abort(); }, 1200) : null;

  fetch("/api/economat/add-ligne", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: controller ? controller.signal : undefined,
    body: JSON.stringify({
      article_id: article.id,
      qte: qte,
      doc_id: (docId && docId !== 'offline') ? parseInt(docId) : null
    })
  })
  .then(function(r) {
    if (timeoutId) clearTimeout(timeoutId);
    return r.json();
  })
  .then(function(data) {
    if (data.success) {
      var prefix = currentDocType === 'entree' ? '+ ' : '- ';
      var msg = prefix + qte + " " + (article.unite || "piece") + " (" + article.designation + ")";
      showToast(msg, "success");

      var badge = document.getElementById("badge-count");
      if (badge && data.total_lignes !== undefined) {
        badge.textContent = data.total_lignes;
        badge.classList.remove("hidden");
      }
      if (confirmBtn) confirmBtn.disabled = false;
      hideQtyPanel();
      resumeScanning();
    } else {
      if (data.message && data.message.indexOf("insuffisant") !== -1) {
        showToast(data.message, "error");
        if (confirmBtn) confirmBtn.disabled = false;
        document.getElementById("qty-input").focus();
      } else {
        saveLocallyAndClose();
      }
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

function manualSearch() {
  var input = document.getElementById("manual-search-input");
  var barcode = input.value.trim();
  if (!barcode) { showToast("Entrez un code-barres", "warning"); return; }
  input.value = "";
  processBarcode(barcode);
}

function finishDocument() {
  var docId = localStorage.getItem("pmd_economat_id");
  if (!navigator.onLine) {
    if (typeof queueEconomatFinish === 'function') {
      queueEconomatFinish(docId ? parseInt(docId) : null).then(function() {
        localStorage.setItem("pmd_eco_pending_finish", "1");
        showToast("Document sauvegardé - sync quand connexion rétablie", "warning");
        setTimeout(function() { window.location.href = "/economat"; }, 1200);
      }).catch(function() {
        showToast("Erreur sauvegarde locale", "error");
      });
    } else {
      window.location.href = "/economat";
    }
    return;
  }

  fetch("/api/economat/finish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ doc_id: docId ? parseInt(docId) : null })
  })
  .then(function(r) { return r.json(); })
  .then(function(data) {
    if (data.success) {
      localStorage.removeItem("pmd_economat_ref");
      localStorage.removeItem("pmd_economat_id");
      localStorage.removeItem("pmd_economat_type");
      localStorage.removeItem("pmd_eco_pending_finish");
      localStorage.removeItem("pmd_eco_scanned");
      sessionScannedArticles = {};
      showToast("Document validé avec succès", "success");
      setTimeout(function() { window.location.href = "/economat"; }, 1000);
    } else {
      showToast(data.message || "Erreur de clôture", "error");
    }
  })
  .catch(function() {
    if (typeof queueEconomatFinish === 'function') {
      queueEconomatFinish(docId ? parseInt(docId) : null).then(function() {
        localStorage.setItem("pmd_eco_pending_finish", "1");
        showToast("Document sauvegardé - sync quand connexion rétablie", "warning");
        setTimeout(function() { window.location.href = "/economat"; }, 1200);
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