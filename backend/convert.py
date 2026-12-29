from contextlib import redirect_stdout
import json
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlsplit

from imageio_ffmpeg import get_ffmpeg_exe
from yt_dlp import YoutubeDL
from yt_dlp.utils import DownloadError

MAX_SOURCE = 240_000_000
MAX_FILE = 80_000_000


def check_record(info, *, incomplete=False):
    if info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming"):
        raise ValueError("Эфир ещё идёт. Пришлите ссылку на запись после завершения.")
    if (info.get("duration") or 0) > 900:
        raise ValueError("Для сайта выберите ролик до 15 минут.")
    if info.get("has_drm") or info.get("availability") in ("private", "premium_only", "subscriber_only", "needs_auth"):
        raise ValueError("Доступ к записи ограничен.")


def check_size(event):
    if event.get("downloaded_bytes", 0) > MAX_SOURCE:
        raise ValueError("Исходник больше 240 МБ. Выберите качество пониже.")


def convert(source, target, mode, quality):
    command = [get_ffmpeg_exe(), "-v", "error", "-nostdin", "-protocol_whitelist", "file", "-i", str(source)]
    if mode == "mp3":
        command += ["-map", "0:a:0", "-c:a", "libmp3lame", "-b:a", quality + "k", "-ac", "2"]
    else:
        command += ["-map", "0:v:0", "-map", "0:a:0", "-c", "copy", "-movflags", "+faststart"]
    command += ["-map_metadata", "-1", str(target)]
    subprocess.run(command, check=True, timeout=90, stderr=subprocess.DEVNULL)
    if target.stat().st_size > MAX_FILE:
        raise ValueError("Файл больше 80 МБ. Выберите качество пониже или ролик покороче.")


def prepare(vid, mode, quality):
    ceiling = 360 if mode == "mp3" else int(quality)
    choice = f"b[height<=?{ceiling}]"
    if mode == "mp3":
        choice = "ba/" + choice + "/worst"
    options = {
        "outtmpl": "source.%(ext)s",
        "format": choice,
        "match_filter": check_record,
        "progress_hooks": [check_size],
        "max_filesize": MAX_SOURCE,
        "ffmpeg_location": get_ffmpeg_exe(),
        "quiet": True, "noprogress": True, "no_warnings": True, "fixup": "never",
        "noplaylist": True, "skip_unavailable_fragments": False,
        "socket_timeout": 10, "retries": 1, "fragment_retries": 1, "extractor_retries": 1,
        "concurrent_fragment_downloads": 2,
    }
    with redirect_stdout(sys.stderr), YoutubeDL(options) as ydl:
        info = ydl.extract_info(f"https://rutube.ru/video/{vid}/", ie_key="Rutube", download=False)
        print("formats ready", file=sys.stderr)
        primary = info["format_id"]
        variants = [item for item in info["formats"] if item.get("format_id") == primary]
        variants += [item for item in info["formats"] if item.get("height") == info.get("height")
                    and item.get("vcodec") == info.get("vcodec") and item.get("acodec") == info.get("acodec")]
        servers = {}
        for item in variants:
            host = urlsplit(item["url"]).hostname
            servers.setdefault(host, item)
        order = sorted(servers, key=lambda host: not host.endswith(".rtbcdn.ru"))
        for index, host in enumerate(order):
            variant = servers[host]
            ydl.params["outtmpl"]["default"] = f"source{index}.%(ext)s"
            try:
                item = dict(info, **variant, formats=[variant])
                result = ydl.process_ie_result(item, download=True)
                source = Path(result["requested_downloads"][0]["filepath"])
                break
            except DownloadError as exc:
                if index == len(order) - 1 or not any(s in str(exc).lower() for s in
                        ("timed out", "connection reset", "connection refused", "temporary failure")):
                    raise
    if not source.is_file() or source.stat().st_size > MAX_SOURCE:
        raise ValueError("Запись слишком большая. Выберите качество пониже.")
    convert(source, Path("result." + mode), mode, quality)
    return info.get("title") or "Кассета"


if __name__ == "__main__":
    try:
        result = {"title": prepare(*sys.argv[1:])}
    except ValueError as error:
        result = {"error": str(error) if str(error).startswith(("Эфир", "Для сайта", "Доступ", "Исходник", "Запись", "Файл")) else "Не удалось прочитать запись."}
    except DownloadError as error:
        if "timed out" in str(error).lower():
            result = {"error": "RUTUBE не ответил серверу вовремя. Повторите попытку позже."}
        elif "Requested format" in str(error):
            result = {"error": "Такого качества нет. Выберите более высокую границу."}
        else:
            result = {"error": "RUTUBE не отдал запись. Проверьте доступ без входа или попробуйте другой ролик."}
    except (subprocess.SubprocessError, OSError, KeyError, IndexError):
        result = {"error": "Не удалось собрать файл. Убедитесь, что у видео есть звук."}
    print(json.dumps(result))
