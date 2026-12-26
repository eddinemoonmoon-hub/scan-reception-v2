from extensions import db
from datetime import datetime

class BalisageDocument(db.Model):
    __tablename__ = 'balisage_documents'
    id            = db.Column(db.Integer, primary_key=True)
    reference     = db.Column(db.String(50), unique=True, nullable=False)
    agent_name    = db.Column(db.String(100), nullable=True)
    notes         = db.Column(db.Text, nullable=True)
    date_document = db.Column(db.Date, default=datetime.utcnow)
    statut        = db.Column(db.String(20), default='en_cours')  # 'en_cours', 'terminee'
    created_at    = db.Column(db.DateTime, default=datetime.utcnow)
    lignes        = db.relationship('BalisageLigne', backref='document', lazy=True, cascade='all, delete-orphan')

    @property
    def total_lignes(self):
        return len(self.lignes)

    @property
    def total_etiquettes(self):
        return int(sum(l.qte for l in self.lignes))

    @staticmethod
    def generate_reference():
        import random
        now = datetime.utcnow()
        while True:
            ref = f"BAL-{now.year}{now.month:02d}-{random.randint(1000, 9999)}"
            if not BalisageDocument.query.filter_by(reference=ref).first():
                return ref

class BalisageLigne(db.Model):
    __tablename__ = 'balisage_lignes'
    id          = db.Column(db.Integer, primary_key=True)
    document_id = db.Column(db.Integer, db.ForeignKey('balisage_documents.id'), nullable=False)
    article_id  = db.Column(db.Integer, db.ForeignKey('articles.id'), nullable=False)
    qte         = db.Column(db.Float, nullable=False, default=1)  # Nombre d'étiquettes demandées
    scanned_at  = db.Column(db.DateTime, default=datetime.utcnow)
    article     = db.relationship('Article', lazy=True)