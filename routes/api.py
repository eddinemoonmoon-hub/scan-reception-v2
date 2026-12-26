from flask import Blueprint, request, jsonify, session
from models.article import Article
from models.article_barcode import ArticleBarcode
from models.reception import Reception, ReceptionLigne
from models.fournisseur import Fournisseur
from extensions import db
from datetime import datetime

api = Blueprint('api', __name__, url_prefix='/api')


@api.route('/articles', methods=['GET'])
def get_articles():
    """Return all active articles with stocks and prices for local cache on PDA - FAST version"""
    from models.stock_level import StockLevel
    from models.economat import EconomatStock
    from models.inventaire import Inventaire, InventaireLigne

    articles = Article.query.filter_by(is_active=True).all()
    all_extras = ArticleBarcode.query.all()

    # Pre-fetch StockLevel (warehouse 20) and EconomatStock in 2 bulk queries
    stocks_wh20 = {sl.article_code: sl for sl in StockLevel.query.filter_by(warehouse_code='20').all()}
    economat_stocks = {es.article_id: es.quantity for es in EconomatStock.query.all()}

    # Pre-fetch last completed inventory for each article
    last_inv_by_article = {}
    past_lines = db.session.query(
        InventaireLigne.article_id,
        InventaireLigne.qte_physique,
        InventaireLigne.ecart,
        Inventaire.date_inventaire
    ).join(Inventaire).filter(
        Inventaire.statut == 'terminee'
    ).order_by(Inventaire.date_inventaire.asc(), InventaireLigne.id.asc()).all()

    for row in past_lines:
        last_inv_by_article[row.article_id] = {
            'date': row.date_inventaire.strftime('%d/%m/%Y') if row.date_inventaire else '',
            'qte_physique': row.qte_physique,
            'ecart': row.ecart
        }

    extras_by_article = {}
    for eb in all_extras:
        if eb.article_id not in extras_by_article:
            extras_by_article[eb.article_id] = []
        extras_by_article[eb.article_id].append(eb.barcode)

    result = []
    for a in articles:
        sl = stocks_wh20.get(a.code_article)
        sys_qty = sl.quantity if sl and sl.quantity is not None else 0
        p_vente = sl.price if sl and sl.price is not None else None
        eco_qty = economat_stocks.get(a.id, 0)
        last_inv = last_inv_by_article.get(a.id)

        all_barcodes = []
        if a.barcode:
            all_barcodes.append(a.barcode)
        for extra_bc in extras_by_article.get(a.id, []):
            if extra_bc not in all_barcodes:
                all_barcodes.append(extra_bc)

        base_data = {
            'id': a.id,
            'code_article': a.code_article,
            'designation': a.designation,
            'unite': a.unite or 'piece',
            'stock_systeme': sys_qty,
            'prix_vente': p_vente,
            'stock_economat': eco_qty,
            'dernier_inventaire': last_inv,
            'last_po_num': a.last_po_num,
            'last_po_date': a.last_po_date,
            'last_po_qty': a.last_po_qty,
            'last_po_supplier': a.last_po_supplier
        }

        if all_barcodes:
            for barcode in all_barcodes:
                item = base_data.copy()
                item['barcode'] = barcode
                result.append(item)
        else:
            item = base_data.copy()
            item['barcode'] = None
            result.append(item)

    return jsonify({
        'success': True,
        'count': len(result),
        'articles': result
    })


@api.route('/lookup', methods=['GET'])
def lookup():
    """Lookup article by barcode - returns article, stock systeme, prix, economat and scan status in ONE fast trip"""
    from models.stock_level import StockLevel
    from models.economat import EconomatStock
    from models.inventaire import Inventaire, InventaireLigne

    barcode = request.args.get('barcode', '').strip()
    if not barcode:
        return jsonify({'found': False, 'message': 'Code-barres vide'})

    candidates = [barcode]
    if len(barcode) == 13 and barcode.startswith('0'):
        candidates.append(barcode[1:])
    elif len(barcode) == 12:
        candidates.append('0' + barcode)

    article = None
    for cand in candidates:
        article = Article.query.filter(Article.barcode == cand, Article.is_active == True).first()
        if article:
            break
        extra = ArticleBarcode.query.filter(ArticleBarcode.barcode == cand).first()
        if extra:
            art = db.session.get(Article, extra.article_id)
            if art and art.is_active:
                article = art
                break
        article = Article.query.filter(db.func.lower(Article.code_article) == cand.lower(), Article.is_active == True).first()
        if article:
            break

    if not article:
        return jsonify({'found': False, 'message': 'Article non trouve'})

    sl = StockLevel.query.filter_by(article_code=article.code_article, warehouse_code='20').first()
    stock_systeme = sl.quantity if sl and sl.quantity is not None else 0
    prix_vente = sl.price if sl and sl.price is not None else None

    es = EconomatStock.query.filter_by(article_id=article.id).first()
    stock_economat = es.quantity if es and es.quantity is not None else 0

    already_scanned = {'exists': False, 'qte_physique': 0}
    inv_id = session.get('inventaire_id') or request.args.get('inventaire_id', type=int)
    if inv_id:
        ligne = InventaireLigne.query.filter_by(inventaire_id=inv_id, article_id=article.id).first()
        if ligne:
            already_scanned = {
                'exists': True,
                'qte_physique': ligne.qte_physique,
                'qte_systeme': ligne.qte_systeme,
                'ecart': ligne.ecart
            }

    last_ligne = InventaireLigne.query.join(Inventaire).filter(
        InventaireLigne.article_id == article.id,
        Inventaire.statut == 'terminee'
    ).order_by(Inventaire.date_inventaire.desc(), InventaireLigne.id.desc()).first()

    dernier_inventaire = None
    if last_ligne and last_ligne.inventaire:
        dernier_inventaire = {
            'date': last_ligne.inventaire.date_inventaire.strftime('%d/%m/%Y') if last_ligne.inventaire.date_inventaire else '',
            'qte_physique': last_ligne.qte_physique,
            'ecart': last_ligne.ecart
        }

    return jsonify({
        'found': True,
        'article': {
            'id': article.id,
            'code_article': article.code_article,
            'designation': article.designation,
            'unite': article.unite or 'piece',
            'barcode': barcode,
            'stock_systeme': stock_systeme,
            'prix_vente': prix_vente,
            'stock_economat': stock_economat,
            'already_scanned': already_scanned,
            'dernier_inventaire': dernier_inventaire,
            'last_po_num': article.last_po_num,
            'last_po_date': article.last_po_date,
            'last_po_qty': article.last_po_qty,
            'last_po_supplier': article.last_po_supplier
        }
    })


@api.route('/add-ligne', methods=['POST'])
def add_ligne():
    """Add scanned article to current session - with offline fallback support"""
    data = request.get_json() or {}
    article_id = data.get('article_id')
    raw_qte = data.get('qte') if data.get('qte') is not None else data.get('qte_recue', 1)
    try:
        qte = float(raw_qte)
    except (TypeError, ValueError):
        qte = 1.0

    rec_id = session.get('reception_id') or data.get('reception_id')
    if not rec_id:
        return jsonify({'success': False, 'message': 'Aucune reception active'})
    reception = db.session.get(Reception, rec_id)
    if not reception:
        return jsonify({'success': False, 'message': 'Reception introuvable'})

    session['reception_id'] = reception.id
    session['reception_ref'] = reception.reference

    existing = ReceptionLigne.query.filter_by(
        reception_id=rec_id,
        article_id=article_id
    ).first()
    was_existing = existing is not None
    old_qte = existing.qte_recue if existing else 0

    if existing:
        existing.qte_recue = qte
    else:
        ligne = ReceptionLigne(
            reception_id=rec_id,
            article_id=article_id,
            qte_recue=qte
        )
        db.session.add(ligne)

    db.session.commit()

    lignes = []
    for l in reception.lignes:
        lignes.append({
            'id': l.id,
            'code_article': l.article.code_article,
            'designation': l.article.designation,
            'unite': l.article.unite,
            'qte_recue': l.qte_recue
        })

    return jsonify({
        'success': True,
        'total_lignes': len(lignes),
        'lignes': lignes,
        'was_existing': was_existing,
        'old_qte': old_qte
    })


@api.route('/check-ligne', methods=['GET'])
def check_ligne():
    article_id = request.args.get('article_id', type=int)
    rec_id = session.get('reception_id') or request.args.get('reception_id', type=int)
    if not rec_id or not article_id:
        return jsonify({'exists': False})
    ligne = ReceptionLigne.query.filter_by(
        reception_id=rec_id,
        article_id=article_id
    ).first()
    if ligne:
        return jsonify({
            'exists': True,
            'qte': ligne.qte_recue
        })
    return jsonify({'exists': False})


@api.route('/start-reception', methods=['POST'])
def start_reception():
    data = request.get_json() or {}
    fournisseur_id = data.get('fournisseur_id')
    notes = data.get('notes', '')
    reference = Reception.generate_reference()
    reception = Reception(
        reference=reference,
        fournisseur_id=fournisseur_id if fournisseur_id else None,
        notes=notes,
        date_reception=datetime.utcnow().date(),
        statut='en_cours'
    )
    db.session.add(reception)
    db.session.commit()
    session['reception_id'] = reception.id
    session['reception_ref'] = reference
    return jsonify({
        'success': True,
        'reception_id': reception.id,
        'reference': reference
    })


@api.route('/finish-reception', methods=['POST'])
def finish_reception():
    data = request.get_json(silent=True) or {}
    rec_id = session.get('reception_id') or data.get('reception_id')
    if not rec_id:
        return jsonify({'success': False, 'message': 'Aucune reception active'})
    reception = db.session.get(Reception, rec_id)
    if reception:
        reception.statut = 'terminee'
        db.session.commit()
    session.pop('reception_id', None)
    session.pop('reception_ref', None)
    return jsonify({
        'success': True,
        'reference': reception.reference if reception else ''
    })


@api.route('/current-reception')
def current_reception():
    rec_id = session.get('reception_id')
    if not rec_id:
        return jsonify({'active': False})
    reception = db.session.get(Reception, rec_id)
    if not reception:
        session.pop('reception_id', None)
        return jsonify({'active': False})
    lignes = []
    for l in reception.lignes:
        lignes.append({
            'id': l.id,
            'code_article': l.article.code_article,
            'designation': l.article.designation,
            'unite': l.article.unite,
            'qte_recue': l.qte_recue
        })
    return jsonify({
        'active': True,
        'reception_id': reception.id,
        'reference': reception.reference,
        'fournisseur': reception.fournisseur.nom if reception.fournisseur else None,
        'total_lignes': len(lignes),
        'lignes': lignes
    })


@api.route('/remove-ligne/<int:ligne_id>', methods=['DELETE'])
def remove_ligne(ligne_id):
    rec_id = session.get('reception_id')
    ligne = db.session.get(ReceptionLigne, ligne_id)
    if not ligne or ligne.reception_id != rec_id:
        return jsonify({'success': False, 'message': 'Ligne introuvable'})
    db.session.delete(ligne)
    db.session.commit()
    return jsonify({'success': True})


# ─── STOCK LEVELS (from local TCPOS bridge) ─────────────
@api.route('/stock-sync', methods=['POST'])
def stock_sync():
    import os
    from models.stock_level import StockLevel
    sync_key = request.headers.get('X-Sync-Key', '')
    expected_key = os.environ.get('SYNC_API_KEY', 'pmd-sync-2026-v2-staging')
    if sync_key != expected_key:
        return jsonify({'success': False, 'message': 'Unauthorized'}), 401
    data = request.get_json() or {}
    warehouse = data.get('warehouse', '20')
    stock_items = data.get('stock', [])
    if not stock_items:
        return jsonify({'success': False, 'message': 'No stock data'})

    existing = {sl.article_code: sl for sl in StockLevel.query.filter_by(warehouse_code=warehouse).all()}
    incoming = {}
    for item in stock_items:
        code = str(item.get('code', '')).strip()
        if not code:
            continue
        try:
            qty = float(item.get('qty', 0))
        except (TypeError, ValueError):
            continue
        price = item.get('price')
        try:
            price = float(price) if price is not None else None
        except (TypeError, ValueError):
            price = None
        incoming[code] = {'qty': qty, 'price': price}

    updated = 0
    new_items = []
    now = datetime.utcnow()
    for code, item_data in incoming.items():
        qty = item_data['qty']
        price = item_data['price']
        if code in existing:
            existing[code].quantity = qty
            if price is not None:
                existing[code].price = price
            existing[code].updated_at = now
        else:
            new_items.append(StockLevel(
                article_code=code,
                warehouse_code=warehouse,
                quantity=qty,
                price=price
            ))
        updated += 1

    if new_items:
        db.session.bulk_save_objects(new_items)
    db.session.commit()
    return jsonify({'success': True, 'updated': updated, 'unique_codes': len(incoming)})


@api.route('/stock-level', methods=['GET'])
def stock_level():
    from models.stock_level import StockLevel
    article_code = request.args.get('article_code', '').strip()
    warehouse = request.args.get('warehouse', '20')
    if not article_code:
        return jsonify({'found': False})
    sl = StockLevel.query.filter_by(
        article_code=article_code,
        warehouse_code=warehouse
    ).first()
    if sl:
        return jsonify({
            'found': True,
            'quantity': sl.quantity,
            'price': sl.price,
            'updated_at': sl.updated_at.strftime('%d/%m/%Y %H:%M') if sl.updated_at else None
        })
    return jsonify({'found': False, 'quantity': 0, 'price': None})


# ─── INVENTAIRE / VERIFY ────────────────────────────────
@api.route('/start-inventaire', methods=['POST'])
def start_inventaire():
    from models.inventaire import Inventaire
    data = request.get_json() or {}
    agent_name = (data.get('agent_name', '') or '').strip()
    notes = data.get('notes', '')
    reference = Inventaire.generate_reference()
    inv = Inventaire(
        reference=reference,
        warehouse_code='20',
        agent_name=agent_name if agent_name else None,
        notes=notes,
        date_inventaire=datetime.utcnow().date(),
        statut='en_cours'
    )
    db.session.add(inv)
    db.session.commit()
    session['inventaire_id'] = inv.id
    session['inventaire_ref'] = reference
    return jsonify({
        'success': True,
        'inventaire_id': inv.id,
        'reference': reference
    })


@api.route('/current-inventaire')
def current_inventaire():
    from models.inventaire import Inventaire
    inv_id = session.get('inventaire_id')
    if not inv_id:
        return jsonify({'active': False})
    inv = db.session.get(Inventaire, inv_id)
    if not inv:
        session.pop('inventaire_id', None)
        return jsonify({'active': False})
    lignes = []
    for l in inv.lignes:
        lignes.append({
            'id': l.id,
            'article_id': l.article_id,
            'code_article': l.article.code_article,
            'designation': l.article.designation,
            'qte_systeme': l.qte_systeme,
            'qte_physique': l.qte_physique,
            'ecart': l.ecart,
            'scanned_at': l.scanned_at.strftime('%H:%M') if l.scanned_at else None
        })
    return jsonify({
        'active': True,
        'id': inv.id,
        'inventaire_id': inv.id,
        'reference': inv.reference,
        'agent_name': inv.agent_name,
        'total_lignes': len(lignes),
        'total_ecarts': inv.total_ecarts,
        'lignes': lignes
    })


@api.route('/add-inventaire-ligne', methods=['POST'])
def add_inventaire_ligne():
    """Add or REPLACE a comparison line in current inventaire - SECURED OFFLINE + ONLINE"""
    from models.inventaire import Inventaire, InventaireLigne
    from models.stock_level import StockLevel

    data = request.get_json() or {}
    article_id = data.get('article_id')

    # Lit indifféremment 'qte_physique', 'qte' ou 'qte_comptee' pour éliminer tout risque de 0 par défaut
    raw_qte = data.get('qte_physique')
    if raw_qte is None:
        raw_qte = data.get('qte')
    if raw_qte is None:
        raw_qte = data.get('qte_comptee')

    if raw_qte is None:
        return jsonify({'success': False, 'message': 'Quantité manquante'})

    try:
        qte_physique = float(raw_qte)
    except (TypeError, ValueError):
        return jsonify({'success': False, 'message': 'Quantite invalide'})

    # Check session first, fallback to inventaire_id in payload (for offline queue sync)
    inv_id = session.get('inventaire_id') or data.get('inventaire_id')
    if not inv_id:
        return jsonify({'success': False, 'message': 'Aucun inventaire actif'})
    inv = db.session.get(Inventaire, inv_id)
    if not inv:
        return jsonify({'success': False, 'message': 'Inventaire introuvable'})

    session['inventaire_id'] = inv.id
    session['inventaire_ref'] = inv.reference

    article = db.session.get(Article, article_id)
    if not article:
        return jsonify({'success': False, 'message': 'Article introuvable'})

    sl = StockLevel.query.filter_by(
        article_code=article.code_article,
        warehouse_code='20'
    ).first()
    qte_systeme = sl.quantity if sl else 0
    ecart = qte_physique - qte_systeme

    existing = InventaireLigne.query.filter_by(
        inventaire_id=inv_id,
        article_id=article_id
    ).first()
    was_existing = existing is not None
    old_qte_physique = existing.qte_physique if existing else 0

    if existing:
        existing.qte_systeme = qte_systeme
        existing.qte_physique = qte_physique
        existing.ecart = ecart
    else:
        ligne = InventaireLigne(
            inventaire_id=inv_id,
            article_id=article_id,
            qte_systeme=qte_systeme,
            qte_physique=qte_physique,
            ecart=ecart
        )
        db.session.add(ligne)

    db.session.commit()

    return jsonify({
        'success': True,
        'total_lignes': inv.total_lignes,
        'total_ecarts': inv.total_ecarts,
        'qte_systeme': qte_systeme,
        'ecart': ecart,
        'was_existing': was_existing,
        'old_qte_physique': old_qte_physique
    })


@api.route('/check-inventaire-ligne', methods=['GET'])
def check_inventaire_ligne():
    from models.inventaire import InventaireLigne
    article_id = request.args.get('article_id', type=int)
    inv_id = session.get('inventaire_id')
    if not inv_id or not article_id:
        return jsonify({'exists': False})
    ligne = InventaireLigne.query.filter_by(
        inventaire_id=inv_id,
        article_id=article_id
    ).first()
    if ligne:
        return jsonify({
            'exists': True,
            'qte_physique': ligne.qte_physique,
            'qte_systeme': ligne.qte_systeme,
            'ecart': ligne.ecart
        })
    return jsonify({'exists': False})


@api.route('/finish-inventaire', methods=['POST'])
def finish_inventaire():
    from models.inventaire import Inventaire
    data = request.get_json(silent=True) or {}
    inv_id = session.get('inventaire_id') or data.get('inventaire_id')
    if not inv_id:
        return jsonify({'success': False, 'message': 'Aucun inventaire actif'})
    inv = db.session.get(Inventaire, inv_id)
    if inv:
        inv.statut = 'terminee'
        db.session.commit()
    session.pop('inventaire_id', None)
    session.pop('inventaire_ref', None)
    return jsonify({
        'success': True,
        'reference': inv.reference if inv else ''
    })


# ─── ARTICLES SYNC FROM TCPOS ───────────────────────────
@api.route('/articles-sync', methods=['POST'])
def articles_sync():
    import os
    from models.article_barcode import ArticleBarcode
    sync_key = request.headers.get('X-Sync-Key', '')
    expected_key = os.environ.get('SYNC_API_KEY', 'pmd-sync-2026-v2-staging')
    if sync_key != expected_key:
        return jsonify({'success': False, 'message': 'Unauthorized'}), 401

    data = request.get_json() or {}
    articles_data = data.get('articles', [])
    if not articles_data:
        return jsonify({'success': False, 'message': 'No articles data'})

    existing_codes = {a.code_article: a for a in Article.query.all()}
    existing_primary_barcodes = {a.barcode for a in Article.query.filter(Article.barcode != None).all()}
    existing_extra_barcodes = {b.barcode for b in ArticleBarcode.query.all()}

    created = 0
    updated = 0
    new_barcodes = 0
    errors = []
    new_articles_batch = []
    new_extras_for_existing = []
    pending_extras_for_new = []

    for item in articles_data:
        code = str(item.get("code_article") or item.get("code") or "").strip()
        desig = str(item.get("designation", "") or "").strip()
        cat = str(item.get("categorie", "") or "Non classé").strip() or "Non classé"
        last_po_num = str(item.get("last_po_num", "") or "").strip() or None
        last_po_date = str(item.get("last_po_date", "") or "").strip() or None
        last_po_qty = item.get("last_po_qty")
        try:
            last_po_qty = float(last_po_qty) if last_po_qty is not None else None
        except (TypeError, ValueError):
            last_po_qty = None
        last_po_supplier = str(item.get("last_po_supplier", "") or "").strip() or None
        barcodes_list = item.get("barcodes", [])

        if not code or not desig:
            continue

        if code in existing_codes:
            art = existing_codes[code]
            if art.id is None:
                for bc in barcodes_list:
                    bc = str(bc).strip()
                    if not bc or bc in existing_primary_barcodes or bc in existing_extra_barcodes:
                        continue
                    pending_extras_for_new.append((code, bc))
                    existing_extra_barcodes.add(bc)
                    new_barcodes += 1
            else:
                changed = False
                if art.designation != desig:
                    art.designation = desig
                    changed = True
                if art.categorie != cat:
                    art.categorie = cat
                    changed = True
                if art.last_po_num != last_po_num:
                    art.last_po_num = last_po_num
                    changed = True
                if art.last_po_date != last_po_date:
                    art.last_po_date = last_po_date
                    changed = True
                if art.last_po_qty != last_po_qty:
                    art.last_po_qty = last_po_qty
                    changed = True
                if art.last_po_supplier != last_po_supplier:
                    art.last_po_supplier = last_po_supplier
                    changed = True

                art_current_barcodes = set()
                if art.barcode:
                    art_current_barcodes.add(art.barcode)
                for eb in art.barcodes:
                    art_current_barcodes.add(eb.barcode)

                for bc in barcodes_list:
                    bc = str(bc).strip()
                    if not bc or bc in art_current_barcodes or bc in existing_primary_barcodes or bc in existing_extra_barcodes:
                        continue
                    if not art.barcode:
                        art.barcode = bc
                        art_current_barcodes.add(bc)
                        existing_primary_barcodes.add(bc)
                        changed = True
                    else:
                        new_extras_for_existing.append(ArticleBarcode(article_id=art.id, barcode=bc))
                        existing_extra_barcodes.add(bc)
                    new_barcodes += 1
                if changed:
                    updated += 1
        else:
            primary_barcode = None
            other_barcodes = []
            for bc in barcodes_list:
                bc = str(bc).strip()
                if not bc or bc in existing_primary_barcodes or bc in existing_extra_barcodes:
                    continue
                if primary_barcode is None:
                    primary_barcode = bc
                    existing_primary_barcodes.add(bc)
                else:
                    other_barcodes.append(bc)
                    existing_extra_barcodes.add(bc)

            new_art = Article(
                code_article=code,
                designation=desig,
                barcode=primary_barcode,
                unite='piece',
                categorie=cat,
                last_po_num=last_po_num,
                last_po_date=last_po_date,
                last_po_qty=last_po_qty,
                last_po_supplier=last_po_supplier,
                is_active=True
            )
            new_articles_batch.append(new_art)
            existing_codes[code] = new_art
            for bc in other_barcodes:
                pending_extras_for_new.append((code, bc))
                new_barcodes += 1
            created += 1

    db.session.commit()
    if new_articles_batch:
        for a in new_articles_batch:
            db.session.add(a)
        db.session.flush()
    if new_extras_for_existing:
        for eb in new_extras_for_existing:
            db.session.add(eb)
    if pending_extras_for_new:
        saved_new = {a.code_article: a for a in new_articles_batch}
        for code, bc in pending_extras_for_new:
            art = saved_new.get(code)
            if art and art.id:
                eb = ArticleBarcode(article_id=art.id, barcode=bc)
                db.session.add(eb)
    db.session.commit()

    return jsonify({
        'success': True,
        'created': created,
        'updated': updated,
        'new_barcodes': new_barcodes,
        'errors': len(errors)
    })


# ─── ECONOMAT API ──────────────────────────────────────────
@api.route('/economat/start', methods=['POST'])
def economat_start():
    from models.economat import EconomatDocument
    data = request.get_json() or {}
    agent_name = (data.get('agent_name', '') or '').strip()
    doc_type = data.get('doc_type', '')
    if not agent_name or doc_type not in ['entree', 'sortie']:
        return jsonify({'success': False, 'message': 'Parametres invalides'})

    reference = EconomatDocument.generate_reference(doc_type)
    doc = EconomatDocument(
        reference=reference,
        doc_type=doc_type,
        agent_name=agent_name,
        date_document=datetime.utcnow().date(),
        statut='en_cours'
    )
    db.session.add(doc)
    db.session.commit()
    session['economat_id'] = doc.id
    session['economat_ref'] = reference
    session['economat_type'] = doc_type
    return jsonify({
        'success': True,
        'id': doc.id,
        'reference': reference,
        'type': doc_type
    })


@api.route('/economat/current')
def economat_current():
    from models.economat import EconomatDocument
    doc_id = session.get('economat_id')
    if not doc_id:
        return jsonify({'active': False})
    doc = db.session.get(EconomatDocument, doc_id)
    if not doc:
        session.pop('economat_id', None)
        session.pop('economat_ref', None)
        session.pop('economat_type', None)
        return jsonify({'active': False})
    lignes = []
    for l in doc.lignes:
        lignes.append({
            'id': l.id,
            'code_article': l.article.code_article,
            'designation': l.article.designation,
            'qte': l.qte,
            'scanned_at': l.scanned_at.strftime('%H:%M') if l.scanned_at else None
        })
    return jsonify({
        'active': True,
        'id': doc.id,
        'reference': doc.reference,
        'type': doc.doc_type,
        'agent_name': doc.agent_name,
        'total_lignes': len(lignes),
        'lignes': lignes
    })


@api.route('/economat/stock')
def economat_stock():
    from models.economat import EconomatStock
    article_id = request.args.get('article_id', type=int)
    if not article_id:
        return jsonify({'found': False})
    es = EconomatStock.query.filter_by(article_id=article_id).first()
    return jsonify({
        'found': True,
        'qte': es.quantity if es else 0
    })


@api.route('/economat/check-ligne')
def economat_check_ligne():
    from models.economat import EconomatLigne
    article_id = request.args.get('article_id', type=int)
    doc_id = session.get('economat_id')
    if not doc_id or not article_id:
        return jsonify({'exists': False})
    ligne = EconomatLigne.query.filter_by(document_id=doc_id, article_id=article_id).first()
    if ligne:
        return jsonify({'exists': True, 'qte': ligne.qte})
    return jsonify({'exists': False})


@api.route('/economat/add-ligne', methods=['POST'])
def economat_add_ligne():
    from models.economat import EconomatDocument, EconomatLigne, EconomatStock
    data = request.get_json() or {}
    article_id = data.get('article_id')
    try:
        qte = float(data.get('qte', 0))
    except (TypeError, ValueError):
        return jsonify({'success': False, 'message': 'Quantite invalide'})

    doc_id = session.get('economat_id') or data.get('doc_id') or data.get('document_id')
    if not doc_id:
        return jsonify({'success': False, 'message': 'Aucun document actif'})
    doc = db.session.get(EconomatDocument, doc_id)
    if not doc:
        return jsonify({'success': False, 'message': 'Document introuvable'})

    session['economat_id'] = doc.id
    session['economat_ref'] = doc.reference
    session['economat_type'] = doc.doc_type

    article = db.session.get(Article, article_id)
    if not article:
        return jsonify({'success': False, 'message': 'Article introuvable'})

    es = EconomatStock.query.filter_by(article_id=article_id).first()
    stock_actuel = es.quantity if es else 0

    existing = EconomatLigne.query.filter_by(document_id=doc_id, article_id=article_id).first()
    was_existing = existing is not None
    old_qte = existing.qte if existing else 0

    if was_existing:
        qte_diff = qte - old_qte
    else:
        qte_diff = qte

    if doc.doc_type == 'sortie':
        if stock_actuel < qte_diff:
            return jsonify({
                'success': False,
                'message': f'Stock insuffisant ({stock_actuel} disponibles)'
            })

    if existing:
        existing.qte = qte
    else:
        ligne = EconomatLigne(document_id=doc_id, article_id=article_id, qte=qte)
        db.session.add(ligne)

    db.session.commit()
    return jsonify({
        'success': True,
        'total_lignes': doc.total_lignes,
        'was_existing': was_existing,
        'old_qte': old_qte
    })


@api.route('/economat/finish', methods=['POST'])
def economat_finish():
    from models.economat import EconomatDocument, EconomatStock
    data = request.get_json(silent=True) or {}
    doc_id = session.get('economat_id') or data.get('doc_id') or data.get('document_id')
    if not doc_id:
        return jsonify({'success': False, 'message': 'Aucun document actif'})
    doc = db.session.get(EconomatDocument, doc_id)
    if not doc:
        return jsonify({'success': False, 'message': 'Document introuvable'})
    if doc.statut == 'terminee':
        return jsonify({'success': False, 'message': 'Deja termine'})

    for ligne in doc.lignes:
        es = EconomatStock.query.filter_by(article_id=ligne.article_id).first()
        if not es:
            es = EconomatStock(article_id=ligne.article_id, quantity=0)
            db.session.add(es)
        if doc.doc_type == 'entree':
            es.quantity += ligne.qte
        elif doc.doc_type == 'sortie':
            es.quantity -= ligne.qte
        es.updated_at = datetime.utcnow()

    doc.statut = 'terminee'
    db.session.commit()
    session.pop('economat_id', None)
    session.pop('economat_ref', None)
    session.pop('economat_type', None)
    return jsonify({
        'success': True,
        'reference': doc.reference
    })


@api.route('/economat/remove-ligne/<int:ligne_id>', methods=['DELETE'])
def economat_remove_ligne(ligne_id):
    from models.economat import EconomatDocument, EconomatLigne
    doc_id = session.get('economat_id')
    ligne = db.session.get(EconomatLigne, ligne_id)
    if not ligne or ligne.document_id != doc_id:
        return jsonify({'success': False, 'message': 'Ligne introuvable'})
    db.session.delete(ligne)
    db.session.commit()
    return jsonify({'success': True})

# ─── BALISAGE API ──────────────────────────────────────────
@api.route('/balisage/start', methods=['POST'])
def balisage_start():
    from models.balisage import BalisageDocument
    data = request.get_json() or {}
    agent_name = (data.get('agent_name', '') or '').strip()
    notes = (data.get('notes', '') or '').strip()
    
    reference = BalisageDocument.generate_reference()
    doc = BalisageDocument(
        reference=reference,
        agent_name=agent_name if agent_name else None,
        notes=notes if notes else None,
        date_document=datetime.utcnow().date(),
        statut='en_cours'
    )
    db.session.add(doc)
    db.session.commit()
    session['balisage_id'] = doc.id
    session['balisage_ref'] = reference
    return jsonify({
        'success': True,
        'id': doc.id,
        'reference': reference
    })

@api.route('/balisage/current')
def balisage_current():
    from models.balisage import BalisageDocument
    doc_id = session.get('balisage_id')
    if not doc_id:
        return jsonify({'active': False})
    doc = db.session.get(BalisageDocument, doc_id)
    if not doc or doc.statut == 'terminee':
        session.pop('balisage_id', None)
        session.pop('balisage_ref', None)
        return jsonify({'active': False})
    
    lignes = []
    for l in doc.lignes:
        lignes.append({
            'id': l.id,
            'article_id': l.article_id,
            'code_article': l.article.code_article,
            'designation': l.article.designation,
            'qte': l.qte,
            'scanned_at': l.scanned_at.strftime('%H:%M') if l.scanned_at else None
        })
    return jsonify({
        'active': True,
        'id': doc.id,
        'balisage_id': doc.id,
        'reference': doc.reference,
        'agent_name': doc.agent_name,
        'total_lignes': len(lignes),
        'total_etiquettes': doc.total_etiquettes,
        'lignes': lignes
    })

@api.route('/balisage/check-ligne')
def balisage_check_ligne():
    from models.balisage import BalisageLigne
    article_id = request.args.get('article_id', type=int)
    doc_id = session.get('balisage_id')
    if not doc_id or not article_id:
        return jsonify({'exists': False})
    ligne = BalisageLigne.query.filter_by(document_id=doc_id, article_id=article_id).first()
    if ligne:
        return jsonify({'exists': True, 'qte': ligne.qte})
    return jsonify({'exists': False})

@api.route('/balisage/add-ligne', methods=['POST'])
def balisage_add_ligne():
    from models.balisage import BalisageDocument, BalisageLigne
    data = request.get_json() or {}
    article_id = data.get('article_id')
    raw_qte = data.get('qte', 1)
    try:
        qte = max(1.0, float(raw_qte))
    except (TypeError, ValueError):
        qte = 1.0
    
    doc_id = session.get('balisage_id') or data.get('doc_id') or data.get('balisage_id')
    if not doc_id:
        return jsonify({'success': False, 'message': 'Aucun document actif'})
    
    doc = db.session.get(BalisageDocument, doc_id)
    if not doc:
        return jsonify({'success': False, 'message': 'Document introuvable'})
    
    session['balisage_id'] = doc.id
    session['balisage_ref'] = doc.reference
    
    article = db.session.get(Article, article_id)
    if not article:
        return jsonify({'success': False, 'message': 'Article introuvable'})
    
    existing = BalisageLigne.query.filter_by(document_id=doc_id, article_id=article_id).first()
    was_existing = existing is not None
    old_qte = existing.qte if existing else 0
    
    if existing:
        existing.qte = qte
    else:
        ligne = BalisageLigne(document_id=doc_id, article_id=article_id, qte=qte)
        db.session.add(ligne)
    
    db.session.commit()
    return jsonify({
        'success': True,
        'total_lignes': doc.total_lignes,
        'total_etiquettes': doc.total_etiquettes,
        'was_existing': was_existing,
        'old_qte': old_qte
    })

@api.route('/balisage/finish', methods=['POST'])
def balisage_finish():
    from models.balisage import BalisageDocument
    data = request.get_json(silent=True) or {}
    doc_id = session.get('balisage_id') or data.get('doc_id') or data.get('balisage_id')
    if not doc_id:
        return jsonify({'success': False, 'message': 'Aucun document actif'})
    doc = db.session.get(BalisageDocument, doc_id)
    if doc:
        doc.statut = 'terminee'
        db.session.commit()
    session.pop('balisage_id', None)
    session.pop('balisage_ref', None)
    return jsonify({
        'success': True,
        'reference': doc.reference if doc else '',
        'id': doc.id if doc else None
    })

@api.route('/balisage/remove-ligne/<int:ligne_id>', methods=['DELETE'])
def balisage_remove_ligne(ligne_id):
    from models.balisage import BalisageLigne
    doc_id = session.get('balisage_id')
    ligne = db.session.get(BalisageLigne, ligne_id)
    if not ligne or (doc_id and ligne.document_id != doc_id):
        return jsonify({'success': False, 'message': 'Ligne introuvable'})
    db.session.delete(ligne)
    db.session.commit()
    return jsonify({'success': True})