import json
import shutil
import sys
from pathlib import Path
from zipfile import ZipFile

VERSION = '1.2.26'
ADDON = 'kasseta@vincere-mori.github.io'
UNSIGNED = Path('docs/kasseta-firefox.zip')
INSTALLED = Path('docs/kasseta-firefox.xpi')


def version(archive):
    manifest = json.loads(archive.read('manifest.json'))
    if manifest['browser_specific_settings']['gecko']['id'] != ADDON:
        raise ValueError('Unexpected Firefox extension ID')
    return manifest['version']


def verify(original, candidate, signed):
    with ZipFile(original) as expected, ZipFile(candidate) as actual:
        if version(expected) != VERSION or version(actual) != VERSION:
            raise ValueError('Unexpected Firefox version')
        files = [entry.filename for entry in actual.infolist() if not entry.is_dir()]
        if len(set(files)) != len(files):
            raise ValueError('Duplicate archive entry')
        if signed:
            for name in ['META-INF/mozilla.rsa', 'META-INF/mozilla.sf', 'META-INF/manifest.mf']:
                if not actual.read(name):
                    raise ValueError('Missing signature file')
            files = [name for name in files if not name.startswith('META-INF/')]
        if set(files) != set(expected.namelist()):
            raise ValueError('Unexpected package contents')
        for name in files:
            a, b = expected.read(name), actual.read(name)
            if name == 'manifest.json':
                a, b = json.loads(a), json.loads(b)
            if a != b:
                raise ValueError('Package mismatch in ' + name)


def updated(path, old, new):
    text = path.read_text(encoding='utf-8')
    if new in text and old not in text:
        return text
    if text.count(old) != 1:
        raise ValueError('Review ' + str(path))
    return text.replace(old, new)


def pages():
    changes = {}
    for en in [False, True]:
        readme = Path('README.en.md' if en else 'README.md')
        text = updated(readme, '[**Firefox 1.2.19**]', '[**Firefox 1.2.26**]')
        temporary = '**Turbo** is available in [' if en else '**Турбо** доступен в ['
        changes[readme] = '\n\n'.join(p for p in text.split('\n\n') if not p.startswith(temporary))

        page = Path('docs/en/index.html' if en else 'docs/index.html')
        text = updated(page, '1.2.19', VERSION)
        if '<details id="turbo">' in text:
            start = text.index('          <details id="turbo">')
            end = text.index('          </details>\n', start) + len('          </details>\n')
            text = text[:start] + text[end:]
        if en:
            line = 'For YouTube in Firefox, leave "Fast" selected. If a muted tab opens, leave it open. Kasseta skips ahead and closes the tab when done.'
            help_text = 'On YouTube in Firefox, choose "Fast" or click "Turbo" above the cassette. For videos of 5 minutes or longer, Turbo can download two sections at once. It uses more power. Leave the muted tabs open. Kasseta closes them automatically.'
        else:
            line = 'Для YouTube в Firefox оставьте «Быстро». Если откроется вкладка без звука, не закрывайте её. Кассета сама перемотает видео и закроет вкладку.'
            help_text = 'Для YouTube в Firefox оставьте «Быстро» или нажмите «Турбо» над кассетой. Для роликов от 5 минут «Турбо» может скачивать две части одновременно. Так расходуется больше энергии. Вкладки без звука Кассета закроет сама.'
        changes[page] = text.replace(line, help_text)
        if help_text not in changes[page]:
            raise ValueError('Missing Turbo instructions')
    css = Path('docs/site.css')
    changes[css] = ''.join(line for line in css.read_text().splitlines(keepends=True)
                           if not line.startswith('#turbo'))
    for path, text in changes.items():
        if '1.2.19' in text or 'about:debugging' in text or 'kasseta-firefox.zip' in text:
            raise ValueError('Old instructions in ' + str(path))
        path.write_text(text, encoding='utf-8')


def publish(source):
    verify(UNSIGNED, source, signed=True)
    with ZipFile(INSTALLED) as old:
        if version(old) not in ['1.2.19', VERSION]:
            raise ValueError('A different Firefox version has been published')
    pages()
    shutil.copyfile(source, INSTALLED)


if __name__ == '__main__':
    if sys.argv[1] == 'check':
        verify(sys.argv[2], UNSIGNED, signed=False)
        pages()
    elif sys.argv[1] == 'publish':
        publish(Path(sys.argv[2]))
    else:
        raise SystemExit('Expected check or publish')
