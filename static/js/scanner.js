// PMD Reception — Scanner JS (Honeywell EDA51/EDA52 with Offline Support)


var currentArticle = null;
var isPaused = false;
var scanCooldown = false;
var scanTimer = null;
var isOffline = false;
var sessionScannedArticles = {};


window.addEventListener("DOMContentLoaded", function() {
  var saved = localStorage.getItem("pmd_rec_scanned");
  if (saved) {
    try { sessionScannedArticles = JSON.parse(saved); } catch(e) {}
  }

  if (typeof syncArticles === 'function') {
    syncArticles();
  }

  loadSessionInfo();
  setupScanner();
  setupOfflineDetection();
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
    showToast('Connexion retablie', 'success');
    drainQueue();
  });

  window.addEventListener('offline', function() {
    isOffline = true;
    updateOfflineBanner(true);
    showToast('Hors ligne - scans sauvegardes localement', 'warning');
  });

  // Check pending queue on load
  getPendingCount().then(function(count) {
    if (count > 0 && navigator.onLine) {
      showToast(count + ' scan(s) en attente de sync', 'warning');
      drainQueue();
    }
  });

  // Background heartbeat every 15s to auto-drain when Wi-Fi quietly reconnects
  setInterval(function() {
    if (navigator.onLine) {
      getPendingCount().then(function(count) {
        if (count > 0) {
          drainQueue();
        }
      });
    }
  }, 15000);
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
        // Do not kick out if offline or network failed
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
        });
        localStorage.setItem("pmd_rec_scanned", JSON.stringify(sessionScannedArticles));
      }
    })
    .catch(function() {
      var ref = localStorage.getItem('pmd_reception_ref');
      document.getElementById("header-ref").textContent = ref || "Hors ligne";
    });
}

// ─────────────────────────────────────────
// SCANNER SETUP
// ─────────────────────────────────────────
function setupScanner() {
  var manualInput = document.getElementById("manual-input");
  var manualSearchInput = document.getElementById("manual-search-input");

  function focusScanInput() {
    var qtyPanel = document.getElementById("qty-panel");
    if (!isPaused && (!qtyPanel || !qtyPanel.classList.contains("visible")) && document.activeElement !== manualSearchInput) {
      if (manualInput) manualInput.focus();
    }
  }

  focusScanInput();
  setTimeout(focusScanInput, 200);
  setTimeout(focusScanInput, 500);

  // Keep focus on scan input whenever user taps screen outside search or qty panel
  document.addEventListener("click", function(e) {
    var qtyPanel = document.getElementById("qty-panel");
    if (e.target === manualSearchInput || (qtyPanel && qtyPanel.classList.contains("visible"))) return;
    setTimeout(focusScanInput, 80);
  });

  setInterval(focusScanInput, 1000);

  // Method 1: detect \n or \r (Honeywell suffix) on hidden input
  manualInput.addEventListener("input", function() {
    var val = manualInput.value;
    if (val.indexOf("\n") !== -1 || val.indexOf("\r") !== -1) {
      var barcode = val.replace(/[\r\n]/g, "").trim();
      manualInput.value = "";
      if (barcode.length >= 3) processBarcode(barcode);
      return;
    }
    clearTimeout(scanTimer);
    scanTimer = setTimeout(function() {
      var barcode = manualInput.value.trim();
      if (barcode.length >= 3) {
        manualInput.value = "";
        processBarcode(barcode);
      }
    }, 150);
  });

  // Method 2: Enter key fallback on hidden input
  manualInput.addEventListener("keydown", function(e) {
    if (e.key === "Enter" || e.keyCode === 13) {
      e.preventDefault();
      clearTimeout(scanTimer);
      var barcode = manualInput.value.trim();
      manualInput.value = "";
      if (barcode.length >= 3) processBarcode(barcode);
    }
  });

  // Method 3: Auto-submit on manual search input if scanned there
  if (manualSearchInput) {
    manualSearchInput.addEventListener("keydown", function(e) {
      if (e.key === "Enter" || e.keyCode === 13) {
        e.preventDefault();
        manualSearch();
      }
    });
    manualSearchInput.addEventListener("input", function() {
      var val = manualSearchInput.value;
      if (val.indexOf("\n") !== -1 || val.indexOf("\r") !== -1) {
        manualSearchInput.value = val.replace(/[\r\n]/g, "").trim();
        manualSearch();
      }
    });
  }

  // Method 4: Global hardware wedge listener (catches scan if focus is on body)
  var globalBuffer = "";
  var globalTimer = null;
  window.addEventListener("keydown", function(e) {
    var qtyPanel = document.getElementById("qty-panel");
    if (qtyPanel && qtyPanel.classList.contains("visible")) return;
    if (document.activeElement === manualInput || document.activeElement === manualSearchInput) return;

    if (e.key === "Enter" || e.keyCode === 13) {
      if (globalBuffer.trim().length >= 3) {
        var code = globalBuffer.trim();
        globalBuffer = "";
        processBarcode(code);
      }
      globalBuffer = "";
      return;
    }

    if (e.key && e.key.length === 1) {
      globalBuffer += e.key;
      clearTimeout(globalTimer);
      globalTimer = setTimeout(function() {
        globalBuffer = "";
      }, 200);
    }
  });
}

// ─────────────────────────────────────────
// BARCODE PROCESSING (Local First)
// ─────────────────────────────────────────

function processBarcode(barcode) {
  if (isPaused || scanCooldown) return;
  isPaused = true;
  scanCooldown = true;

  // 1. Instant local IndexedDB lookup (0 ms)
  localLookup(barcode)
    .then(function(data) {
      if (data.found) {
        showFound(data.article);
      } else {
        // 2. If not found locally and online, try server
        if (navigator.onLine) {
          return fetch("/api/lookup?barcode=" + encodeURIComponent(barcode))
            .then(function(r) { return r.json(); })
            .then(function(serverData) {
              if (serverData.found) {
                showFound(serverData.article);
              } else {
                showNotFound(barcode);
              }
            })
            .catch(function() {
              showNotFound(barcode);
            });
        } else {
          showNotFound(barcode);
        }
      }
    })
    .catch(function() {
      if (navigator.onLine) {
        fetch("/api/lookup?barcode=" + encodeURIComponent(barcode))
          .then(function(r) { return r.json(); })
          .then(function(data) {
            if (data.found) {
              showFound(data.article);
            } else {
              showNotFound(barcode);
            }
          })
          .catch(function() {
            showToast("Erreur reseau", "error");
            resumeScanning();
          });
      } else {
        showToast("Hors ligne - article introuvable", "error");
        resumeScanning();
      }
    });
}

// ─────────────────────────────────────────
// UI STATES
// ─────────────────────────────────────────

function showFound(article) {
  currentArticle = article;
  document.getElementById("found-code").textContent = article.code_article;
  document.getElementById("found-name").textContent = article.designation;
  document.getElementById("state-found").classList.remove("hidden");
  document.getElementById("state-notfound").classList.add("hidden");
  setTimeout(function() {
    document.getElementById("state-found").classList.add("hidden");
    showQtyPanel(article);
  }, 600);
}

function showNotFound(barcode) {
  document.getElementById("notfound-barcode").textContent = barcode;
  document.getElementById("state-notfound").classList.remove("hidden");
  document.getElementById("state-found").classList.add("hidden");
  setTimeout(function() {
    document.getElementById("state-notfound").classList.add("hidden");
    resumeScanning();
  }, 2000);
}

function showQtyPanel(article) {
  document.getElementById("qty-code").textContent = article.code_article;
  document.getElementById("qty-name").textContent = article.designation;
  document.getElementById("qty-unite").textContent = "Unite: " + article.unite;

  var panel = document.getElementById("qty-panel");
  var warnBox = document.getElementById("qty-existing-warn");
  var input = document.getElementById("qty-input");

  warnBox.classList.add("hidden");
  input.value = "";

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
    document.getElementById("qty-existing-value").textContent = alreadyQty + " " + article.unite;
    warnBox.classList.remove("hidden");
    input.focus();
    input.select();
  } else {
    var recId = localStorage.getItem('pmd_reception_id');
    if (navigator.onLine && recId && recId !== 'offline') {
      fetch("/api/check-ligne?article_id=" + article.id + "&reception_id=" + recId)
        .then(function(r) { return r.json(); })
        .then(function(data) {
          if (data.exists) {
            input.value = data.qte % 1 === 0 ? data.qte : data.qte.toFixed(2);
            document.getElementById("qty-existing-value").textContent = data.qte + " " + article.unite;
            warnBox.classList.remove("hidden");
            input.focus();
            input.select();
          } else {
            input.focus();
          }
        })
        .catch(function() {
          input.focus();
        });
    } else {
      input.focus();
    }
  }

  panel.classList.add("visible");
  panel.setAttribute("aria-hidden", "false");
}

function hideQtyPanel() {
  var panel = document.getElementById("qty-panel");
  panel.classList.remove("visible");
  panel.setAttribute("aria-hidden", "true");
  currentArticle = null;
  setTimeout(function() {
    document.getElementById("manual-input").focus();
  }, 400);
}

function changeQty(delta) {
  var input = document.getElementById("qty-input");
  var val = parseFloat(input.value) || 0;
  val = Math.max(0, val + delta);
  input.value = val % 1 === 0 ? val : val.toFixed(2);
}

// ─────────────────────────────────────────
// CONFIRM ADD - WITH OFFLINE SUPPORT
// ─────────────────────────────────────────

function confirmAdd() {
  if (!currentArticle) return;
  var qteRaw = document.getElementById("qty-input").value;
  if (qteRaw === "" || qteRaw === null) {
    showToast("Entrez une quantite", "warning");
    return;
  }
  var qte = parseFloat(qteRaw);
  if (isNaN(qte) || qte < 0) {
    showToast("Quantite invalide", "warning");
    return;
  }
  var confirmBtn = document.getElementById("confirm-add-btn");
  if (confirmBtn) confirmBtn.disabled = true;
  var article = currentArticle;
  var recId = localStorage.getItem('pmd_reception_id');

  // Immediately track in session memory for instant rescan alerts
  sessionScannedArticles[article.id] = qte;
  sessionScannedArticles[article.code_article] = qte;
  localStorage.setItem("pmd_rec_scanned", JSON.stringify(sessionScannedArticles));

  // Offline branch
  if (!navigator.onLine || recId === 'offline') {
    queueScan(article.id, qte, article)
      .then(function() {
        showToast(article.designation + " - " + qte + " " + article.unite + " (hors ligne)", "warning");
        hideQtyPanel();
        resumeScanning();
      })
      .catch(function() {
        showToast("Erreur sauvegarde locale", "error");
        resumeScanning();
      });
    if (confirmBtn) confirmBtn.disabled = false;
    return;
  }

  // Online branch with catch fallback
  fetch("/api/add-ligne", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      article_id: article.id,
      qte: qte,
      reception_id: recId ? parseInt(recId) : null
    })
  })
  .then(function(r) { return r.json(); })
  .then(function(data) {
    if (data.success) {
      if (data.was_existing) {
        showToast("Qte remplacee: " + data.old_qte + " → " + qte + " " + article.unite, "success");
      } else {
        showToast(article.designation + " - " + qte + " " + article.unite, "success");
      }
      var badge = document.getElementById("badge-count");
      badge.textContent = data.total_lignes;
      badge.classList.remove("hidden");
      hideQtyPanel();
      resumeScanning();
    } else {
      showToast(data.message || "Erreur", "error");
      resumeScanning();
    }
    if (confirmBtn) confirmBtn.disabled = false;
  })
  .catch(function() {
    queueScan(article.id, qte, article)
      .then(function() {
        showToast(article.designation + " sauvegarde hors ligne", "warning");
        hideQtyPanel();
        resumeScanning();
      })
      .catch(function() {
        showToast("Erreur sauvegarde", "error");
        resumeScanning();
      });
    if (confirmBtn) confirmBtn.disabled = false;
  });
}

// ─────────────────────────────────────────
// OTHER ACTIONS
// ─────────────────────────────────────────

function cancelScan() { hideQtyPanel(); resumeScanning(); }

function resumeScanning() {
  isPaused = false;
  setTimeout(function() {
    scanCooldown = false;
    document.getElementById("manual-input").focus();
  }, 500);
}

function manualSearch() {
  var input = document.getElementById("manual-search-input");
  var barcode = input.value.trim();
  if (!barcode) { showToast("Entrez un code-barres", "warning"); return; }
  input.value = "";
  processBarcode(barcode);
}

function manualLookup() {
  var input = document.getElementById("manual-input");
  var barcode = input.value.trim();
  if (!barcode) { showToast("Entrez un code-barres", "warning"); return; }
  input.value = "";
  processBarcode(barcode);
}

function finishReception() {
  var recId = localStorage.getItem('pmd_reception_id');

  if (!navigator.onLine) {
    queueFinish()
      .then(function() {
        localStorage.setItem('pmd_pending_finish', '1');
        showToast('Reception sauvegardee - sync quand connexion retablie', 'warning');
        setTimeout(function() { window.location.href = '/'; }, 1500);
      })
      .catch(function() {
        showToast('Erreur sauvegarde locale', 'error');
      });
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
      showToast("Reception sauvegardee", "success");
      setTimeout(function() { window.location.href = "/"; }, 1200);
    }
  })
  .catch(function() {
    queueFinish()
      .then(function() {
        localStorage.setItem('pmd_pending_finish', '1');
        showToast('Reception sauvegardee - sync quand connexion retablie', 'warning');
        setTimeout(function() { window.location.href = '/'; }, 1500);
      })
      .catch(function() {
        showToast('Erreur sauvegarde', 'error');
      });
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