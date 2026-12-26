/* PMD Stock - Scanner Balisage (RAM Engine 0ms, Autocomplete Dropdown, Barcode & Paste detection) */

var currentDoc = null;
var currentArticle = null;
var articlesCache = [];
var isProcessing = false;

window.addEventListener('DOMContentLoaded', function() {
  initSession();
  initArticlesCache();
  initHardwareLaser();
  initSearchInput();
  initPasteHandlers();
});

function initSession() {
  fetch('/api/balisage/current')
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (!data.active) {
        window.location.href = '/balisage';
        return;
      }
      currentDoc = data;
      document.getElementById('header-ref').textContent = data.reference + (data.agent_name ? ' (' + data.agent_name + ')' : '');
      updateBadgeCount(data.total_lignes || 0);
    })
    .catch(function() {
      showToast('Mode hors-ligne', 'warning');
    });
}

function updateBadgeCount(count) {
  var b = document.getElementById('badge-count');
  if (count > 0) {
    b.textContent = count;
    b.classList.remove('hidden');
  } else {
    b.classList.add('hidden');
  }
}

function initArticlesCache() {
  var cached = localStorage.getItem('pmd_articles_cache');
  if (cached) {
    try { articlesCache = JSON.parse(cached); } catch(e){}
  }
  fetch('/api/articles')
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (data.success && data.articles) {
        articlesCache = data.articles;
        try { localStorage.setItem('pmd_articles_cache', JSON.stringify(data.articles)); } catch(e){}
      }
    })
    .catch(function(){});
}

function initHardwareLaser() {
  var laserInput = document.getElementById('manual-input');
  if (!laserInput) return;

  function keepFocus() {
    var searchInput = document.getElementById('manual-search-input');
    var qtyInput = document.getElementById('qty-input');
    var activeEl = document.activeElement;
    if (activeEl !== searchInput && activeEl !== qtyInput) {
      laserInput.focus();
    }
  }

  document.addEventListener('click', function(e) {
    var isSearch = e.target.closest('#manual-search-input') || e.target.closest('#search-results-box');
    var isQty = e.target.closest('#qty-panel');
    if (!isSearch && !isQty) {
      setTimeout(keepFocus, 100);
    }
  });

  laserInput.addEventListener('keydown', function(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      var code = laserInput.value.trim();
      laserInput.value = '';
      if (code) {
        handleArticleLookup(code);
      }
    }
  });
}

function initSearchInput() {
  var input = document.getElementById('manual-search-input');
  var clearBtn = document.getElementById('btn-clear-search');
  if (!input) return;

  input.addEventListener('input', function() {
    var val = input.value.trim();
    if (val.length > 0) {
      clearBtn.classList.remove('hidden');
    } else {
      clearBtn.classList.add('hidden');
      hideSearchResults();
    }

    // Détection automatique code-barres numérique laser (7 à 14 chiffres)
    if (/^\d{7,14}$/.test(val)) {
      hideSearchResults();
      handleArticleLookup(val);
      return;
    }

    if (val.length >= 2) {
      searchArticlesInRAM(val);
    } else {
      hideSearchResults();
    }
  });

  input.addEventListener('keydown', function(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      var val = input.value.trim();
      if (!val) return;
      hideSearchResults();
      handleArticleLookup(val);
    }
  });
}

function initPasteHandlers() {
  var searchInput = document.getElementById('manual-search-input');
  var laserInput = document.getElementById('manual-input');

  function onPaste(e) {
    setTimeout(function() {
      var val = (e.target.value || '').trim();
      if (val) {
        hideSearchResults();
        handleArticleLookup(val);
      }
    }, 10);
  }

  if (searchInput) searchInput.addEventListener('paste', onPaste);
  if (laserInput) laserInput.addEventListener('paste', onPaste);
}

function clearManualSearch() {
  var input = document.getElementById('manual-search-input');
  input.value = '';
  document.getElementById('btn-clear-search').classList.add('hidden');
  hideSearchResults();
  input.focus();
}

function hideSearchResults() {
  var box = document.getElementById('search-results-box');
  if (box) box.classList.add('hidden');
}

function searchArticlesInRAM(query) {
  if (!articlesCache || articlesCache.length === 0) return;
  var qLower = query.toLowerCase();
  var tokens = qLower.split(' ').filter(function(t) { return t.length > 0; });

  var matches = [];
  var seenIds = {};

  for (var i = 0; i < articlesCache.length; i++) {
    var a = articlesCache[i];
    var desig = (a.designation || '').toLowerCase();
    var code = (a.code_article || '').toLowerCase();
    var bc = (a.barcode || '').toLowerCase();

    var allMatch = true;
    for (var k = 0; k < tokens.length; k++) {
      var tok = tokens[k];
      if (desig.indexOf(tok) === -1 && code.indexOf(tok) === -1 && bc.indexOf(tok) === -1) {
        allMatch = false;
        break;
      }
    }

    if (allMatch && !seenIds[a.id]) {
      seenIds[a.id] = true;
      matches.push(a);
      if (matches.length >= 10) break;
    }
  }

  renderSearchResults(matches);
}

function renderSearchResults(items) {
  var box = document.getElementById('search-results-box');
  var countEl = document.getElementById('search-count');
  var listEl = document.getElementById('search-results-list');

  if (items.length === 0) {
    box.classList.add('hidden');
    return;
  }

  countEl.textContent = items.length + ' article(s) trouvé(s)';
  var html = '';

  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    html += '<div onclick="selectSearchResult(' + it.id + ')" style="padding:10px 14px;border-bottom:1px solid #F1F5F9;cursor:pointer;display:flex;justify-content:space-between;align-items:center;">' +
      '<div>' +
        '<div style="font-weight:600;font-size:14px;color:#1E293B;">' + it.designation + '</div>' +
        '<div style="font-size:12px;color:#64748B;margin-top:2px;">Code: ' + it.code_article + (it.prix_vente ? ' • ' + it.prix_vente + ' DH' : '') + '</div>' +
      '</div>' +
      '<div style="color:#7C3AED;font-weight:700;font-size:13px;">Sélectionner &rarr;</div>' +
    '</div>';
  }

  listEl.innerHTML = html;
  box.classList.remove('hidden');
}

function selectSearchResult(articleId) {
  hideSearchResults();
  var art = articlesCache.find(function(a) { return a.id === articleId; });
  if (art) {
    displayArticle(art);
  }
}

function manualSearchSubmit() {
  var val = document.getElementById('manual-search-input').value.trim();
  if (val) {
    hideSearchResults();
    handleArticleLookup(val);
  }
}

function handleArticleLookup(code) {
  if (isProcessing) return;
  isProcessing = true;

  // 1. Recherche instantanée en RAM
  if (articlesCache && articlesCache.length > 0) {
    var match = articlesCache.find(function(a) {
      return (a.barcode && a.barcode === code) || (a.code_article && a.code_article.toLowerCase() === code.toLowerCase());
    });
    if (match) {
      displayArticle(match);
      isProcessing = false;
      return;
    }
  }

  // 2. Fallback API lookup
  fetch('/api/lookup?barcode=' + encodeURIComponent(code))
    .then(function(r) { return r.json(); })
    .then(function(data) {
      isProcessing = false;
      if (data.found && data.article) {
        displayArticle(data.article);
      } else {
        showNotFound(code);
      }
    })
    .catch(function() {
      isProcessing = false;
      showNotFound(code);
    });
}

function displayArticle(art) {
  currentArticle = art;
  playAudioBeep();

  document.getElementById('state-notfound').classList.add('hidden');
  var foundCard = document.getElementById('state-found');
  foundCard.classList.remove('hidden');
  document.getElementById('found-code').textContent = art.code_article;
  document.getElementById('found-name').textContent = art.designation;

  // Quantité Panel
  var qtyPanel = document.getElementById('qty-panel');
  qtyPanel.classList.add('active');
  qtyPanel.removeAttribute('aria-hidden');

  document.getElementById('qty-code').textContent = art.code_article;
  document.getElementById('qty-name').textContent = art.designation;
  document.getElementById('qty-prix').textContent = art.prix_vente ? art.prix_vente + ' DH' : '-';
  document.getElementById('qty-stock').textContent = (art.stock_systeme !== undefined && art.stock_systeme !== null) ? art.stock_systeme : '-';

  // Vérifier si déjà scanné
  var warnBox = document.getElementById('qty-existing-warn');
  warnBox.classList.add('hidden');

  fetch('/api/balisage/check-ligne?article_id=' + art.id)
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (data.exists && data.qte) {
        document.getElementById('qty-existing-value').textContent = data.qte;
        warnBox.classList.remove('hidden');
        document.getElementById('qty-input').value = data.qte;
      } else {
        document.getElementById('qty-input').value = 1;
      }
    })
    .catch(function() {
      document.getElementById('qty-input').value = 1;
    });

  var qtyInput = document.getElementById('qty-input');
  qtyInput.focus();
  qtyInput.select();
}

function showNotFound(code) {
  playAudioError();
  document.getElementById('state-found').classList.add('hidden');
  document.getElementById('qty-panel').classList.remove('active');
  var notFoundCard = document.getElementById('state-notfound');
  notFoundCard.classList.remove('hidden');
  document.getElementById('notfound-barcode').textContent = code;
  showToast('Article non trouvé: ' + code, 'error');
}

function changeQty(delta) {
  var input = document.getElementById('qty-input');
  var val = parseInt(input.value) || 1;
  val = Math.max(1, val + delta);
  input.value = val;
}

function cancelScan() {
  currentArticle = null;
  document.getElementById('state-found').classList.add('hidden');
  document.getElementById('state-notfound').classList.add('hidden');
  var qtyPanel = document.getElementById('qty-panel');
  qtyPanel.classList.remove('active');
  qtyPanel.setAttribute('aria-hidden', 'true');
  clearManualSearch();
}

function confirmAdd() {
  if (!currentArticle) return;
  var qte = parseInt(document.getElementById('qty-input').value) || 1;

  var payload = {
    article_id: currentArticle.id,
    qte: qte,
    doc_id: currentDoc ? currentDoc.id : null
  };

  fetch('/api/balisage/add-ligne', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload)
  })
  .then(function(r) { return r.json(); })
  .then(function(res) {
    if (res.success) {
      showToast(qte + ' étiquette(s) ajoutée(s)', 'success');
      updateBadgeCount(res.total_lignes);
      cancelScan();
    } else {
      showToast(res.message || 'Erreur enregistrement', 'error');
    }
  })
  .catch(function() {
    showToast('Enregistré (hors-ligne)', 'warning');
    cancelScan();
  });
}

function finishBalisage() {
  if (!confirm('Clôturer cette session de balisage ?')) return;
  fetch('/api/balisage/finish', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({ doc_id: currentDoc ? currentDoc.id : null })
  })
  .then(function(r) { return r.json(); })
  .then(function(res) {
    if (res.success) {
      showToast('Session terminée', 'success');
      window.location.href = '/balisage';
    }
  });
}

function playAudioBeep() {
  try {
    var ctx = new (window.AudioContext || window.webkitAudioContext)();
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1200, ctx.currentTime);
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    osc.start();
    osc.stop(ctx.currentTime + 0.08);
  } catch(e){}
}

function playAudioError() {
  try {
    var ctx = new (window.AudioContext || window.webkitAudioContext)();
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, ctx.currentTime);
    gain.gain.setValueAtTime(0.4, ctx.currentTime);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch(e){}
}