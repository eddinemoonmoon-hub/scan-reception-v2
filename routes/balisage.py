from flask import Blueprint, render_template, send_file, abort
from io import BytesIO
import openpyxl
from extensions import db
from models.balisage import BalisageDocument

balisage = Blueprint('balisage', __name__)

@balisage.route('/balisage')
def index():
    recent_docs = BalisageDocument.query.order_by(BalisageDocument.created_at.desc()).limit(15).all()
    return render_template('balisage/index.html', recent_docs=recent_docs)

@balisage.route('/balisage/scan')
def scan():
    return render_template('balisage/scan.html')

@balisage.route('/balisage/log')
def log():
    return render_template('balisage/log.html')

@balisage.route('/balisage/export/<int:doc_id>')
def export_excel(doc_id):
    doc = db.session.get(BalisageDocument, doc_id)
    if not doc:
        abort(404)
    
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Balisage"
    
    # En-tête unique requis pour le logiciel d'étiquetage
    ws.append(["code_article"])
    
    # Écriture des codes articles (répétés autant de fois que la quantité demandée)
    for ligne in doc.lignes:
        if ligne.article and ligne.article.code_article:
            code = str(ligne.article.code_article).strip()
            nb_copies = max(1, int(round(ligne.qte)))
            for _ in range(nb_copies):
                ws.append([code])
    
    output = BytesIO()
    wb.save(output)
    output.seek(0)
    
    filename = f"balisage_{doc.reference}.xlsx"
    return send_file(
        output,
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        as_attachment=True,
        download_name=filename
    )