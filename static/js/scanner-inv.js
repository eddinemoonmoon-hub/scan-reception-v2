// PMD Inventaire — Scanner JS (Honeywell EDA51/EDA52 with 0ms Offline & Auto-Scan Support)
var currentArticle = null;
var currentQteSysteme = 0;
var isPaused = false;
var scanCooldown = false;
var scanTimer = null;
var isOffline = false;
var sessionScannedArticles = {};

window.addEventListener("DOMContentLoaded", function() {
  var saved = localStorage.getItem("pmd_inv_scanned");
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
    showToast('Hors ligne - scans inventaire sauvegardés localement', 'warning');
  });

  if (typeof getPendingCount === 'function') {
    getPendingCount().then(function(count) {
      if (count > 0 && navigator.onLine && typeof drainQueue === 'function') {
        showToast(count + ' scan(s) inventaire en attente de sync', 'warning');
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
  fetch("/api/current-inventaire")
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (!data.active) {
        var localId = localStorage.getItem("pmd_inventaire_id");
        if (!localId && !navigator.onLine) {
          window.location.href = "/verify";
          return;
        }
      } else {
        var activeId = data.id || data.inventaire_id;
        localStorage.setItem("pmd_inventaire_id", activeId);
        localStorage.setItem("pmd_inventaire_ref", data.reference);
        document.getElementById("header-ref").textContent = data.reference;
        var badge = document.getElementById("badge-count");
        if (data.total_lignes > 0) {
          badge.textContent = data.total_lignes;
          badge.classList.remove("hidden");
        }
        if (data.lignes && data.lignes.length > 0) {
          data.lignes.forEach(function(l) {
            var qteVal = l.qte_physique !== undefined ? l.qte_physique : l.qte_comptee;
            if (l.article_id) sessionScannedArticles[l.article_id] = qteVal;
            if (l.code_article) sessionScannedArticles[l.code_article] = qteVal;
          });
          localStorage.setItem("pmd_inv_scanned", JSON.stringify(sessionScannedArticles));
        }
      }
    })
    .catch(function() {
      var localRef = localStorage.getItem("pmd_inventaire_ref");
      if (localRef) {
        document.getElementById("header-ref").textContent = localRef + " (Hors-ligne)";
      } else {
        document.getElementById("header-ref").textContent = "Mode Hors-ligne";
      }
    });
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
  }

  // Manual search input handlers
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
// BARCODE PROCESSING (Ultra-Fast 0ms Local First)
// ─────────────────────────────────────────
function processBarcode(barcode) {
  if (isPaused || scanCooldown) return;
  isPaused = true;
  scanCooldown = true;

  // 1. Try Instant Local IndexedDB lookup (0 ms offline)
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
  var invId = localStorage.getItem("pmd_inventaire_id") || "";
  fetch("/api/lookup?barcode=" + encodeURIComponent(barcode) + "&inventaire_id=" + encodeURIComponent(invId))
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
  currentQteSysteme = article.stock_systeme !== undefined ? article.stock_systeme : 0;
  document.getElementById("qty-code").textContent = article.code_article;
  document.getElementById("qty-name").textContent = article.designation;

  // Stock Système
  var sysQty = currentQteSysteme;
  var sysEl = document.getElementById("qty-systeme");
  if (sysEl) {
    sysEl.textContent = (sysQty % 1 === 0 ? sysQty : sysQty.toFixed(2)) + " " + (article.unite || "");
  }

  // Stock Économat
  var ecoEl = document.getElementById("qty-economat");
  if (ecoEl) {
    var ecoQty = article.stock_economat || 0;
    ecoEl.textContent = (ecoQty % 1 === 0 ? ecoQty : ecoQty.toFixed(2)) + " " + (article.unite || "");
  }

  // Prix Vente
  var prixEl = document.getElementById("qty-prix");
  if (prixEl) {
    if (article.prix_vente !== null && article.prix_vente !== undefined) {
      prixEl.textContent = parseFloat(article.prix_vente).toFixed(2) + " MAD";
      prixEl.style.color = "#10B981";
      prixEl.style.fontSize = "18px";
    } else {
      prixEl.textContent = "Non mentionné";
      prixEl.style.color = "#8B8B8B";
      prixEl.style.fontSize = "12px";
    }
  }

  // Dernier Inventaire Info
  var lastInvBox = document.getElementById("qty-last-inv");
  var lastInv = article.dernier_inventaire;
  if (lastInvBox) {
    if (lastInv && lastInv.date) {
      var dEl = document.getElementById("last-inv-date");
      if (dEl) dEl.textContent = lastInv.date;
      var qEl = document.getElementById("last-inv-qte");
      if (qEl) qEl.textContent = lastInv.qte_physique + " " + (article.unite || "");
      var ec = lastInv.ecart;
      var ecEl = document.getElementById("last-inv-ecart");
      if (ecEl) {
        if (ec > 0) {
          ecEl.textContent = "+" + ec;
          ecEl.style.color = "#2563EB";
        } else if (ec < 0) {
          ecEl.textContent = ec;
          ecEl.style.color = "#DC2626";
        } else {
          ecEl.textContent = "0 (Juste)";
          ecEl.style.color = "#059669";
        }
      }
      lastInvBox.classList.remove("hidden");
    } else {
      lastInvBox.classList.add("hidden");
    }
  }

  var input = document.getElementById("qty-input");
  var warnBox = document.getElementById("qty-existing-warn");

  // Check if article was already scanned in current session
  var alreadyQty = null;
  if (sessionScannedArticles[article.id] !== undefined) {
    alreadyQty = sessionScannedArticles[article.id];
  } else if (sessionScannedArticles[article.code_article] !== undefined) {
    alreadyQty = sessionScannedArticles[article.code_article];
  }

  if (alreadyQty === null && typeof getPendingQueue === 'function') {
    var pending = getPendingQueue();
    for (var i = pending.length - 1; i >= 0; i--) {
      if ((pending[i].type === 'inv_scan' || pending[i].type === 'inventaire_scan') && 
          (pending[i].article_id === article.id || pending[i].article_code === article.code_article)) {
        alreadyQty = pending[i].qte || pending[i].qte_physique;
        break;
      }
    }
  }

  if (alreadyQty === null && article.already_scanned && article.already_scanned.exists) {
    alreadyQty = article.already_scanned.qte_physique;
  }

  if (alreadyQty !== null) {
    input.value = alreadyQty % 1 === 0 ? alreadyQty : alreadyQty.toFixed(2);
    if (warnBox) {
      document.getElementById("qty-existing-value").textContent = alreadyQty + " " + (article.unite || "");
      warnBox.classList.remove("hidden");
    }
    updateEcartPreview();
  } else {
    input.value = "";
    if (warnBox) warnBox.classList.add("hidden");
    var preview = document.getElementById("qty-ecart-preview");
    if (preview) preview.classList.add("hidden");
  }

  var panel = document.getElementById("qty-panel");
  panel.classList.add("visible");
  panel.setAttribute("aria-hidden", "false");

  // Instant Focus on quantity input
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
  currentQteSysteme = 0;
  var manualInput = document.getElementById("manual-input");
  if (manualInput) manualInput.focus();
}

function changeQty(delta) {
  var input = document.getElementById("qty-input");
  var val = parseFloat(input.value) || 0;
  val = Math.max(0, val + delta);
  input.value = val % 1 === 0 ? val : val.toFixed(2);
  updateEcartPreview();
}

function updateEcartPreview() {
  var input = document.getElementById("qty-input");
  var preview = document.getElementById("qty-ecart-preview");
  if (!preview) return;

  var val = parseFloat(input.value);
  if (isNaN(val) || input.value === "") {
    preview.classList.add("hidden");
    return;
  }
  var ecart = val - currentQteSysteme;
  preview.classList.remove("hidden");
  if (ecart === 0) {
    preview.style.background = "#E7F8F1";
    preview.style.color = "#059669";
    preview.style.border = "1px solid rgba(16,185,129,0.3)";
    preview.textContent = "Écart: 0 (stock correct)";
  } else if (ecart > 0) {
    preview.style.background = "#FEF9E7";
    preview.style.color = "#B45309";
    preview.style.border = "1px solid rgba(234,179,8,0.3)";
    preview.textContent = "Écart: +" + (ecart % 1 === 0 ? ecart : ecart.toFixed(2)) + " (surplus)";
  } else {
    preview.style.background = "#FEECEC";
    preview.style.color = "#DC2626";
    preview.style.border = "1px solid rgba(239,68,68,0.3)";
    preview.textContent = "Écart: " + (ecart % 1 === 0 ? ecart : ecart.toFixed(2)) + " (manquant)";
  }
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
  var invId = localStorage.getItem("pmd_inventaire_id");

  // Suivi instantané en mémoire de session
  sessionScannedArticles[article.id] = qte;
  sessionScannedArticles[article.code_article] = qte;
  localStorage.setItem("pmd_inv_scanned", JSON.stringify(sessionScannedArticles));

  function saveLocallyAndClose() {
    if (typeof queueInventaireScan === 'function') {
      queueInventaireScan(article.id, qte, article, invId ? parseInt(invId) : null, "")
        .then(function() {
          var ecart = qte - currentQteSysteme;
          var ecartStr = ecart > 0 ? (" (+" + ecart + ")") : (ecart < 0 ? (" (" + ecart + ")") : " (Juste)");
          showToast(article.designation + " - " + qte + " " + (article.unite || "piece") + ecartStr + " (hors-ligne)", "warning");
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

  // Si explicitement hors-ligne ou session locale -> sauvegarde directe (0 ms)
  if (!navigator.onLine || invId === 'offline') {
    saveLocallyAndClose();
    return;
  }

  // En ligne : Envoi avec timeout court de 1200ms
  var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  var timeoutId = controller ? setTimeout(function() { controller.abort(); }, 1200) : null;

  fetch("/api/add-inventaire-ligne", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: controller ? controller.signal : undefined,
    body: JSON.stringify({
      article_id: article.id,
      qte: qte,
      qte_physique: qte,
      inventaire_id: (invId && invId !== 'offline') ? parseInt(invId) : null
    })
  })
  .then(function(r) {
    if (timeoutId) clearTimeout(timeoutId);
    return r.json();
  })
  .then(function(data) {
    if (data.success) {
      var msg;
      if (data.was_existing) {
        msg = "Qte remplacée: " + data.old_qte_physique + " → " + qte + " - Écart: " + (data.ecart > 0 ? "+" : "") + data.ecart;
      } else {
        msg = article.designation + " - Écart: " + (data.ecart > 0 ? "+" : "") + data.ecart;
      }
      var type = data.ecart === 0 ? "success" : "warning";
      showToast(msg, type);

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

function manualSearch() {
  var input = document.getElementById("manual-search-input");
  var barcode = input.value.trim();
  if (!barcode) { showToast("Entrez un code-barres", "warning"); return; }
  input.value = "";
  processBarcode(barcode);
}

function finishInventaire() {
  var invId = localStorage.getItem("pmd_inventaire_id");
  if (!navigator.onLine) {
    if (typeof queueInventaireFinish === 'function') {
      queueInventaireFinish(invId ? parseInt(invId) : null).then(function() {
        localStorage.setItem("pmd_inv_pending_finish", "1");
        showToast("Inventaire sauvegardé - sync quand connexion rétablie", "warning");
        setTimeout(function() { window.location.href = "/verify"; }, 1200);
      }).catch(function() {
        showToast("Erreur sauvegarde locale", "error");
      });
    } else {
      window.location.href = "/verify";
    }
    return;
  }

  fetch("/api/finish-inventaire", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ inventaire_id: invId ? parseInt(invId) : null })
  })
  .then(function(r) { return r.json(); })
  .then(function(data) {
    if (data.success) {
      localStorage.removeItem("pmd_inventaire_ref");
      localStorage.removeItem("pmd_inventaire_id");
      localStorage.removeItem("pmd_inv_pending_finish");
      localStorage.removeItem("pmd_inv_scanned");
      sessionScannedArticles = {};
      showToast("Inventaire clôturé avec succès", "success");
      setTimeout(function() { window.location.href = "/verify"; }, 1000);
    } else {
      showToast(data.message || "Erreur de clôture", "error");
    }
  })
  .catch(function() {
    if (typeof queueInventaireFinish === 'function') {
      queueInventaireFinish(invId ? parseInt(invId) : null).then(function() {
        localStorage.setItem("pmd_inv_pending_finish", "1");
        showToast("Inventaire sauvegardé - sync quand connexion rétablie", "warning");
        setTimeout(function() { window.location.href = "/verify"; }, 1200);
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