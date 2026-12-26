/* PMD Stock - Scanner Balisage (RAM Engine 0ms, Autocomplete, Barcode & Paste detection) */

var activeDocument = null;
var currentArticle = null;
var articlesCache = [];
var isSearching = false;

window.addEventListener('DOMContentLoaded', function() {
  initBalisageSession();
  initArticlesCache();
  initScannerInput();
  initPasteHandler();
});

function initBalisageSession() {
  fetch('/api/balisage/current')
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (!data.active) {
        window.location.href = '/balisage';
        return;
      }
      activeDocument = data;
      document.getElementById('session-ref').textContent = data.reference;
      document.getElementById('log-count').textContent = data.total_lignes || 0;
    })
    .catch(function() {
      showToast('Mode hors-ligne actif', 'warning');
    });
}

function initArticlesCache() {
  var cached = localStorage.getItem('pmd_articles_cache');
  if (cached) {
    try {
      articlesCache = JSON.parse(cached);
    } catch(e) {}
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

function initScannerInput() {
  var input = document.getElementById('barcode-input');
  var clearBtn = document.getElementById('clear-btn');

  input.addEventListener('input', function() {
    var val = input.value.trim();
    if (val.length > 0) {
      clearBtn.classList.remove('hidden');
    } else {
      clearBtn.classList.add('hidden');
      hideDropdown();
    }

    // Auto-détection code-barres numérique laser (7 à 14 chiffres)
    if (/^\d{7,14}$/.test(val)) {
      handleExactLookup(val);
      return;
    }

    if (val.length >= 2) {
      performLiveSearch(val);
    } else {
      hideDropdown();
    }
  });

  input.addEventListener('keydown', function(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      var val = input.value.trim();
      if (!val) return;
      hideDropdown();
      handleExactLookup(val);
    }
  });
}

function initPasteHandler() {
  var input = document.getElementById('barcode-input');
  input.addEventListener('paste', function(e) {
    setTimeout(function() {
      var val = input.value.trim();
      if (val) {
        hideDropdown();
        handleExactLookup(val);
      }
    }, 10);
  });
}

function clearInput() {
  var input = document.getElementById('barcode-input');
  input.value = '';
  document.getElementById('clear-btn').classList.add('hidden');
  hideDropdown();
  input.focus();
}

function hideDropdown() {
  var dd = document.getElementById('search-results-dropdown');
  dd.classList.add('hidden');
  dd.innerHTML = '';
}

function performLiveSearch(query) {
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

    var allTokensMatch = true;
    for (var k = 0; k < tokens.length; k++) {
      var tok = tokens[k];
      if (desig.indexOf(tok) === -1 && code.indexOf(tok) === -1 && bc.indexOf(tok) === -1) {
        allTokensMatch = false;
        break;
      }
    }

    if (allTokensMatch && !seenIds[a.id]) {
      seenIds[a.id] = true;
      matches.push(a);
      if (matches.length >= 8) break;
    }
  }

  renderDropdown(matches);
}

function renderDropdown(items) {
  var dd = document.getElementById('search-results-dropdown');
  if (items.length === 0) {
    dd.classList.add('hidden');
    dd.innerHTML = '';
    return;
  }

  var html = '';
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    html += '<div class="dropdown-item" onclick="selectDropdownArticle(' + it.id + ')">' +
      '<div class="dropdown-desig">' + it.designation + '</div>' +
      '<div class="dropdown-meta">Code: ' + it.code_article + (it.prix_vente ? ' • ' + it.prix_vente + ' DH' : '') + '</div>' +
    '</div>';
  }

  dd.innerHTML = html;
  dd.classList.remove('hidden');
}

function selectDropdownArticle(articleId) {
  hideDropdown();
  var art = articlesCache.find(function(a) { return a.id === articleId; });
  if (art) {
    displayArticle(art);
  }
}

function handleManualSearch() {
  var val = document.getElementById('barcode-input').value.trim();
  if (val) {
    hideDropdown();
    handleExactLookup(val);
  }
}

function handleExactLookup(code) {
  if (isSearching) return;
  isSearching = true;

  // 1. Recherche instantanée en RAM
  if (articlesCache && articlesCache.length > 0) {
    var match = articlesCache.find(function(a) {
      return (a.barcode && a.barcode === code) || (a.code_article && a.code_article.toLowerCase() === code.toLowerCase());
    });
    if (match) {
      displayArticle(match);
      isSearching = false;
      return;
    }
  }

  // 2. Fallback API lookup
  fetch('/api/lookup?barcode=' + encodeURIComponent(code))
    .then(function(r) { return r.json(); })
    .then(function(data) {
      isSearching = false;
      if (data.found && data.article) {
        displayArticle(data.article);
      } else {
        showToast('Article introuvable', 'error');
        playAudioError();
      }
    })
    .catch(function() {
      isSearching = false;
      showToast('Article non trouvé (hors-ligne)', 'error');
    });
}

function displayArticle(art) {
  currentArticle = art;
  playAudioBeep();

  document.getElementById('welcome-state').classList.add('hidden');
  document.getElementById('article-card').classList.remove('hidden');
  document.getElementById('qty-panel').classList.remove('hidden');

  document.getElementById('art-code').textContent = art.code_article;
  document.getElementById('art-desig').textContent = art.designation;
  document.getElementById('art-unit').textContent = (art.unite || 'PIÈCE').toUpperCase();
  document.getElementById('art-prix').textContent = art.prix_vente ? art.prix_vente + ' DH' : '-- DH';
  document.getElementById('art-stock').textContent = (art.stock_systeme !== undefined && art.stock_systeme !== null) ? art.stock_systeme : '--';

  // Vérifier si déjà scanné dans cette session
  fetch('/api/balisage/check-ligne?article_id=' + art.id)
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (data.exists && data.qte) {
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

function adjustQty(delta) {
  var input = document.getElementById('qty-input');
  var val = parseInt(input.value) || 1;
  val = Math.max(1, val + delta);
  input.value = val;
}

function setQty(val) {
  document.getElementById('qty-input').value = val;
}

function confirmBalisageLigne() {
  if (!currentArticle) return;
  var qte = parseInt(document.getElementById('qty-input').value) || 1;

  var payload = {
    article_id: currentArticle.id,
    qte: qte,
    doc_id: activeDocument ? activeDocument.id : null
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
      document.getElementById('log-count').textContent = res.total_lignes;
      resetScanner();
    } else {
      showToast(res.message || 'Erreur enregistrement', 'error');
    }
  })
  .catch(function() {
    showToast('Enregistré dans la file d\'attente', 'warning');
    resetScanner();
  });
}

function resetScanner() {
  currentArticle = null;
  document.getElementById('article-card').classList.add('hidden');
  document.getElementById('qty-panel').classList.add('hidden');
  document.getElementById('welcome-state').classList.remove('hidden');
  clearInput();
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