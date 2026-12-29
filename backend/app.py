from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore
from urllib.parse import quote

from flask import Flask, Response, jsonify, request
from redis import Redis, RedisError

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 512
ORIGIN = os.getenv("PAGE_ORIGIN", "https://vincere-mori.github.io")
DAILY = 100_000_000
FORMATS = {"mp4": ("1080", "720", "480", "360"), "mp3": ("128", "192", "256")}
worker = BoundedSemaphore(1)
db = Redis.from_url(os.environ["REDIS_URL"], socket_connect_timeout=3, socket_timeout=3)

RESERVE = """
local used = tonumber(redis.call('get',KEYS[1]) or 0)
if used + tonumber(ARGV[1]) > tonumber(ARGV[2]) then return -1 end
redis.call('incrby',KEYS[1],ARGV[1])
redis.call('expire',KEYS[1],172800)
return used + tonumber(ARGV[1])
"""


def reserve(name, size, limit):
    day = datetime.now(timezone.utc).strftime("%Y%m%d")
    return db.eval(RESERVE, 1, f"kasseta:{name}:{day}", size, limit) >= 0


@app.after_request
def cors(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Access-Control-Allow-Origin"] = ORIGIN
    response.headers["Access-Control-Expose-Headers"] = "X-Filename"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type"
    response.headers["Access-Control-Allow-Methods"] = "POST"
    return response


@app.get("/health")
def health():
    return "ok"


@app.errorhandler(RedisError)
def unavailable(_):
    return jsonify(error="Счётчик загрузок недоступен. Попробуйте позже."), 503


@app.post("/file")
def download():
    if request.headers.get("Origin") != ORIGIN:
        return "", 403
    data = request.get_json(force=True, silent=True)
    if not isinstance(data, dict):
        return "", 400
    vid, mode, quality = (data.get(k) for k in ("id", "mode", "quality"))
    if not isinstance(vid, str) or not re.fullmatch("[0-9a-f]{32}", vid):
        return jsonify(error="Нужна ссылка на ролик RUTUBE."), 400
    if not isinstance(mode, str) or quality not in FORMATS.get(mode, ()):
        return jsonify(error="Проверьте формат и качество."), 400
    if not worker.acquire(blocking=False):
        return jsonify(error="Сервер занят другим роликом. Попробуйте через минуту."), 429
    try:
        if not reserve("requests", 1, 150) or not reserve("bytes", 10000, DAILY):
            return jsonify(error="Лимит на сегодня исчерпан. Попробуйте после 03:00 мск."), 429
        with TemporaryDirectory() as temp:
            program = Path(__file__).with_name("convert.py").resolve()
            command = [sys.executable, str(program), vid, mode, quality]
            try:
                job = subprocess.run(command, cwd=temp, capture_output=True, timeout=170, check=True)
                meta = json.loads(job.stdout)
            except (subprocess.CalledProcessError, ValueError) as error:
                app.logger.warning("Converter failed: %s", type(error).__name__)
                return jsonify(error="Ошибка сборки файла. Попробуйте другой ролик."), 502
            except subprocess.TimeoutExpired:
                return jsonify(error="Не удалось обработать ролик за отведённое время."), 502
            if "error" in meta:
                details = job.stderr.decode("utf-8", "replace")
                codes = re.findall(r"HTTP Error [0-9]{3}|timed out|fragment [0-9]+|formats ready|No video formats|options JSON|video JSON|SSL|Unable to download|not available|Requested format|Connection reset|Name or service|Temporary failure|certificate verify|connection refused|403 Forbidden|HTTP 429", details, re.I)
                app.logger.warning("Upstream diagnostics: %s", codes[-12:])
                return jsonify(error=meta["error"]), 422
            path = Path(temp) / ("result." + mode)
            if not reserve("bytes", path.stat().st_size, DAILY):
                return jsonify(error="Не хватает дневного лимита. Выберите качество пониже или повторите завтра."), 429
            title = re.sub(r'[^\w .()\-]', '', meta["title"])[:96].strip(". ") or "Кассета"
            name = quote(title + "." + mode)
            mime = "video/mp4" if mode == "mp4" else "audio/mpeg"
            response = Response(path.read_bytes(), mimetype=mime)
            response.headers["Content-Disposition"] = "attachment; filename*=UTF-8''" + name
            response.headers["X-Filename"] = name
            return response
    finally:
        worker.release()
