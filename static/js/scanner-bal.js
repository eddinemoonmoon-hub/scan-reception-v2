/* PMD Balisage — Scanner JS (Honeywell EDA51/EDA52 with 0ms Offline, Live RAM Search & Auto-Paste Detection) */

var currentArticle = null;
var isPaused = false;
var scanCooldown = false;
var scanTimer = null;
var isOffline = false;
var sessionScannedArticles = {};
var searchDebounceTimer = null;

window.addEventListener("DOMContentLoaded", function() {
  var saved = localStorage.getItem("pmd_bal_scanned");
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
// OFFLINE DETECTION
// ─────────────────────────────────────────
function setupOfflineDetection() {
  isOffline = !navigator.onLine;
  window.addEventListener('online', function() {
    isOffline = false;
    showToast('Connexion rétablie', 'success');
  });
  window.addEventListener('offline', function() {
    isOffline = true;
    showToast('Hors ligne - scans balisage sauvegardés localement', 'warning');
  });
}

// ─────────────────────────────────────────
// SESSION
// ─────────────────────────────────────────
function loadSessionInfo() {
  fetch("/api/balisage/current")
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (!data.active) {
        var localRef = localStorage.getItem('pmd_balisage_ref');
        if (localRef) {
          applySessionHeader(localRef, "");
          return;
        }
        window.location.href = "/balisage";
        return;
      }
      localStorage.setItem('pmd_balisage_id', data.id);
      localStorage.setItem('pmd_balisage_ref', data.reference);
      applySessionHeader(data.reference, data.agent_name);
      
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
        localStorage.setItem("pmd_bal_scanned", JSON.stringify(sessionScannedArticles));
      }
    })
    .catch(function() {
      var localRef = localStorage.getItem('pmd_balisage_ref') || "Mode Hors-ligne";
      applySessionHeader(localRef, "");
    });
}

function applySessionHeader(reference, agent) {
  var refEl = document.getElementById("header-ref");
  if (refEl) refEl.textContent = reference + (agent ? (" (" + agent + ")") : "");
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

function handlePastedOrAutoCode(text) {
  var clean = (text || '').trim();
  if (clean.length < 2) return;
  if (typeof localLookup === 'function') {
    localLookup(clean).then(function(res) {
      if (res && res.found && res.article) {
        clearManualSearch();
        showQtyPanel(res.article);
      } else {
        if (/^\d{6,16}$/.test(clean)) {
          processBarcode(clean);
        } else {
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
// LIVE SEARCH ENGINE (0 ms RAM Lookup)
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
    var prixStr = art.prix_vente ? art.prix_vente + ' DH' : '-';
    html += '<div class="search-result-item" data-index="' + idx + '" style="padding:10px 14px;border-bottom:1px solid #F1F5F9;cursor:pointer;display:flex;flex-direction:column;gap:3px;-webkit-tap-highlight-color:rgba(124,58,237,0.1);">';
    html += '  <div style="font-weight:600;font-size:14px;color:#0F172A;line-height:1.3;">' + escapeHtml(art.designation || '') + '</div>';
    html += '  <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#64748B;">';
    html += '    <span>Code: <strong style="color:#0F172A;">' + escapeHtml(art.code_article || '') + '</strong>' + (art.barcode ? (' | BC: ' + escapeHtml(art.barcode)) : '') + '</span>';
    html += '    <span style="background:#F3E8FF;color:#7C3AED;padding:2px 6px;border-radius:4px;font-weight:600;">Prix: ' + prixStr + '</span>';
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
        clearManualSearch();
        showQtyPanel(selected);
      }
    });
  });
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
              clearManualSearch();
              showQtyPanel(results[0]);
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
// BARCODE PROCESSING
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
// QUANTITY PANEL (WITH SLIDE-UP DISPLAY)
// ─────────────────────────────────────────
function showQtyPanel(article) {
  currentArticle = article;
  
  // Afficher le code article et le code-barres s'il existe
  var codeDisplay = article.code_article;
  if (article.barcode) {
    codeDisplay += ' | BC: ' + article.barcode;
  }
  document.getElementById("qty-code").textContent = codeDisplay;
  document.getElementById("qty-name").textContent = article.designation;
  
  // Prix Vente & Stock
  var prixEl = document.getElementById("qty-prix");
  if (prixEl) {
    prixEl.textContent = (article.prix_vente !== null && article.prix_vente !== undefined) ? article.prix_vente + " DH" : "-";
  }
  var stockEl = document.getElementById("qty-stock");
  if (stockEl) {
    var sVal = article.stock_systeme !== undefined ? article.stock_systeme : 0;
    stockEl.textContent = (sVal % 1 === 0 ? sVal : sVal.toFixed(2)) + " " + (article.unite || "");
  }

  var input = document.getElementById("qty-input");
  var warnBox = document.getElementById("qty-existing-warn");

  // Détection article déjà scanné
  var alreadyQty = null;
  if (sessionScannedArticles[article.id] !== undefined) {
    alreadyQty = sessionScannedArticles[article.id];
  } else if (sessionScannedArticles[article.code_article] !== undefined) {
    alreadyQty = sessionScannedArticles[article.code_article];
  }

  if (alreadyQty !== null) {
    input.value = alreadyQty;
    if (warnBox) {
      document.getElementById("qty-existing-value").textContent = alreadyQty + " étiquette(s)";
      warnBox.classList.remove("hidden");
    }
  } else {
    input.value = 1;
    if (warnBox) warnBox.classList.add("hidden");
  }

  // OUVRE LE PANNEAU AVEC LA BONNE CLASSE CSS .visible
  var panel = document.getElementById("qty-panel");
  panel.classList.add("visible");
  panel.setAttribute("aria-hidden", "false");

  input.focus();
  input.select();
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
  var val = parseInt(input.value) || 1;
  val = Math.max(1, val + delta);
  input.value = val;
}

// ─────────────────────────────────────────
// CONFIRM ADD
// ─────────────────────────────────────────
function confirmAdd() {
  if (!currentArticle) return;
  var qteRaw = document.getElementById("qty-input").value;
  var qte = parseInt(qteRaw) || 1;
  if (qte <= 0) qte = 1;

  var confirmBtn = document.getElementById("confirm-add-btn");
  if (confirmBtn) confirmBtn.disabled = true;

  var article = currentArticle;
  var docId = localStorage.getItem("pmd_balisage_id");

  sessionScannedArticles[article.id] = qte;
  sessionScannedArticles[article.code_article] = qte;
  localStorage.setItem("pmd_bal_scanned", JSON.stringify(sessionScannedArticles));

  fetch("/api/balisage/add-ligne", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      article_id: article.id,
      qte: qte,
      doc_id: docId ? parseInt(docId) : null
    })
  })
  .then(function(r) { return r.json(); })
  .then(function(data) {
    if (data.success) {
      showToast(qte + " étiquette(s) ajoutée(s) (" + article.designation + ")", "success");
      var badge = document.getElementById("badge-count");
      if (badge && data.total_lignes !== undefined) {
        badge.textContent = data.total_lignes;
        badge.classList.remove("hidden");
      }
      if (confirmBtn) confirmBtn.disabled = false;
      hideQtyPanel();
      resumeScanning();
    } else {
      showToast(data.message || "Erreur enregistrement", "error");
      if (confirmBtn) confirmBtn.disabled = false;
    }
  })
  .catch(function() {
    showToast(qte + " étiquette(s) ajoutée(s) (hors-ligne)", "warning");
    if (confirmBtn) confirmBtn.disabled = false;
    hideQtyPanel();
    resumeScanning();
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

function finishBalisage() {
  var docId = localStorage.getItem("pmd_balisage_id");
  if (!confirm("Clôturer cette session de balisage ?")) return;

  fetch("/api/balisage/finish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ doc_id: docId ? parseInt(docId) : null })
  })
  .then(function(r) { return r.json(); })
  .then(function(data) {
    if (data.success) {
      localStorage.removeItem("pmd_balisage_ref");
      localStorage.removeItem("pmd_balisage_id");
      localStorage.removeItem("pmd_bal_scanned");
      sessionScannedArticles = {};
      showToast("Session clôturée avec succès", "success");
      setTimeout(function() { window.location.href = "/balisage"; }, 800);
    } else {
      showToast(data.message || "Erreur clôture", "error");
    }
  })
  .catch(function() {
    window.location.href = "/balisage";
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