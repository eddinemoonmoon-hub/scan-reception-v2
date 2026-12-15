from flask import Blueprint, render_template, session, redirect, url_for


scan = Blueprint('scan', __name__)


@scan.route('/scan')
def index():
    return render_template('reception/scan.html')


@scan.route('/log')
def log():
    return render_template('reception/log.html')