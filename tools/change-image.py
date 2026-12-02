"""Draws one approval's change as a single tall PNG: the meta block, the counts, then every file's diff with added and
removed lines coloured. Pillow does the drawing, so this needs no browser and no headless screenshot, which cannot run
from the elevated session the service starts in.

Usage: python change-image.py <detail.json> <out.png>
The JSON is the approval detail: ticket, id, subject, state, expiresAt, detail, evidence, paths, diff.
"""
import json
import sys

from PIL import Image, ImageDraw, ImageFont

SCALE = 2
WIDTH = 760
PAD_X = 32
PAD_TOP = 28
PAD_BOTTOM = 32
CONTENT = WIDTH - PAD_X * 2
MAX_HEIGHT = 9000
MAX_DIFF_LINES = 260

FONT_DIR = 'C:\\Windows\\Fonts\\'
COLOR_TEXT = '#1b1b1b'
COLOR_MUTED = '#6b7280'
COLOR_FILE = '#374151'


def font(name, size, scale=SCALE):
    try:
        return ImageFont.truetype(FONT_DIR + name, max(8, int(round(size * scale)))
                                  , layout_engine=ImageFont.Layout.BASIC)
    except OSError:
        return ImageFont.truetype(FONT_DIR + 'msyh.ttc', max(8, int(round(size * scale))),
                                  layout_engine=ImageFont.Layout.BASIC)


FONTS = {
    'title': font('msyhbd.ttc', 28),
    'sub': font('msyh.ttc', 14),
    'meta': font('msyh.ttc', 15),
    'body': font('msyh.ttc', 14),
    'head': font('msyhbd.ttc', 15),
    'file': font('consolab.ttf', 13),
    'mono': font('consola.ttf', 13),
    'foot': font('msyh.ttc', 12.5),
}

STYLE = {
    'title': dict(size=28, lh=44, font='title', color=COLOR_TEXT, bg=None, pad_x=0),
    'sub': dict(size=14, lh=26, font='sub', color=COLOR_MUTED, bg=None, pad_x=0),
    'meta': dict(size=26, lh=26, font='meta', color=COLOR_TEXT, bg=None, pad_x=0),
    'body': dict(size=24, lh=24, font='body', color=COLOR_TEXT, bg=None, pad_x=0),
    'head': dict(size=26, lh=26, font='head', color=COLOR_TEXT, bg=None, pad_x=0),
    'file': dict(size=28, lh=28, font='file', color=COLOR_FILE, bg='#f3f4f6', pad_x=10, bar='#9ca3af'),
    'hunk': dict(size=20, lh=20, font='mono', color='#1d4ed8', bg='#eaf2ff', pad_x=10),
    'add': dict(size=20, lh=20, font='mono', color='#0a6b2d', bg='#e8f8ec', pad_x=10),
    'del': dict(size=20, lh=20, font='mono', color='#a4161a', bg='#fdecec', pad_x=10),
    'ctx': dict(size=20, lh=20, font='mono', color=COLOR_FILE, bg=None, pad_x=10),
    'blank': dict(size=12, lh=12, font='body', color=COLOR_TEXT, bg=None, pad_x=0),
    'note': dict(size=24, lh=24, font='body', color=COLOR_MUTED, bg=None, pad_x=0),
}


def clip(text, limit):
    text = '' if text is None else str(text)
    return text if len(text) <= limit else text[:limit] + '…'


def split_diff(diff):
    """One file's own hunks, so the page groups `git diff` or bare hunks the same way."""
    files = []
    current = None
    for line in (diff or '').split('\n'):
        if line.startswith('diff --git'):
            parts = line.split(' b/')
            path = parts[1] if len(parts) > 1 else line.replace('diff --git ', '')
            current = dict(path=path, added=0, removed=0, hunks=[])
            files.append(current)
            continue
        if line.startswith('--- ') or line.startswith('+++ '):
            continue
        if line.startswith('@@'):
            if current is None:
                current = dict(path='本次改动', added=0, removed=0, hunks=[])
                files.append(current)
            current['hunks'].append([line])
            continue
        if current is None:
            current = dict(path='本次改动', added=0, removed=0, hunks=[])
            files.append(current)
        if not current['hunks']:
            current['hunks'].append([])
        current['hunks'][-1].append(line)
        if line.startswith('+'):
            current['added'] += 1
        elif line.startswith('-'):
            current['removed'] += 1
    return [item for item in files if item['hunks']]


def build_rows(detail):
    rows = []

    def add(kind, text=''):
        rows.append((kind, text))

    add('title', '改动详情')
    add('sub', '%s · %s' % (detail.get('ticket') or '-', detail.get('id') or '-'))
    add('blank')
    state = {'pending': '待审批', 'approved': '已批准', 'denied': '已拒绝', 'rejected': '已拒绝'}.get(
        detail.get('state') or '', detail.get('state') or '待审批')
    expires = detail.get('expiresAt')
    add('meta', '审批单：%s' % (detail.get('id') or '-'))
    add('meta', '工单：%s' % (detail.get('ticket') or '-'))
    add('meta', '类型：%s' % (detail.get('subject') or '-'))
    add('meta', '状态：%s%s' % (state, ' · 截止 %s' % expires if expires else ' · 没有截止时间'))
    if detail.get('detail'):
        add('blank')
        for line in str(detail['detail']).split('\n'):
            add('body', line)
    if detail.get('evidence'):
        add('blank')
        add('head', '证据：')
        for line in str(detail['evidence']).split('\n')[:8]:
            add('body', line)

    files = split_diff(clip(detail.get('diff'), 40000))
    added = sum(item['added'] for item in files)
    removed = sum(item['removed'] for item in files)
    paths = detail.get('paths') or []
    count = len(paths) or len(files)
    if count:
        add('blank')
        add('head', '本次改动：%d 个文件，+%d −%d' % (count, added, removed))
    for path in paths[:12]:
        add('body', '- %s' % path)

    drawn = 0
    for item in files:
        if drawn >= MAX_DIFF_LINES:
            break
        add('blank')
        add('file', '====== %s (+%d −%d) ======' % (item['path'], item['added'], item['removed']))
        for hunk in item['hunks']:
            for line in hunk:
                if drawn >= MAX_DIFF_LINES:
                    break
                kind = 'hunk' if line.startswith('@@') else 'add' if line.startswith('+') \
                    else 'del' if line.startswith('-') else 'ctx'
                add(kind, line if line.strip() else ' ')
                drawn += 1
            add('blank')
            if drawn >= MAX_DIFF_LINES:
                break
    if drawn >= MAX_DIFF_LINES:
        add('note', '…… 改动太长，只画了前 %d 行。' % MAX_DIFF_LINES)
    return rows


def wrap(text, style, limit):
    """Character wrapping measured with the real font, so nothing runs past the page edge."""
    font_obj = FONTS[style['font']]
    if not text:
        return ['']
    lines = []
    for raw in str(text).split('\n'):
        if not raw:
            lines.append('')
            continue
        current = ''
        for char in raw:
            candidate = current + char
            if font_obj.getlength(candidate) / SCALE > limit:
                if current:
                    lines.append(current)
                current = char
            else:
                current = candidate
        lines.append(current)
    return lines


def draw_page(detail, out_path):
    rows = build_rows(detail)
    limit = CONTENT
    laid = []
    height = PAD_TOP
    for kind, text in rows:
        style = STYLE[kind]
        pad_x = PAD_X + style['pad_x']
        for index, line in enumerate(wrap(text, style, limit - style['pad_x'])):
            laid.append((kind, line, index == 0, height, pad_x))
            height += style['lh']
    truncated = height > MAX_HEIGHT
    total = min(MAX_HEIGHT, height + 60)
    image = Image.new('RGB', (WIDTH * SCALE, total * SCALE), 'white')
    draw = ImageDraw.Draw(image)

    for kind, line, first, top, left in laid:
        if top >= total - 40:
            break
        style = STYLE[kind]
        size = style['lh'] * SCALE
        if style['bg']:
            draw.rectangle([0, top * SCALE, WIDTH * SCALE, (top * SCALE) + size], fill=style['bg'])
        if style.get('bar'):
            draw.rectangle([PAD_X * SCALE - 10, top * SCALE, PAD_X * SCALE - 4, (top * SCALE) + size], fill=style['bar'])
        if line:
            draw.text((left * SCALE, top * SCALE + (2 if kind != 'file' else 4)),
                      line, font=FONTS[style['font']], fill=style['color'])

    foot_top = total - 44
    draw.line([PAD_X * SCALE, foot_top * SCALE, (WIDTH - PAD_X) * SCALE, foot_top * SCALE], fill='#e5e7eb')
    foot = ('这一版只画了前段；' if truncated else '') + '由审批库里的同一份 diff 生成，完整改动见面板里的审批页。'
    draw.text((PAD_X * SCALE, (foot_top + 10) * SCALE), foot, font=FONTS['foot'], fill=COLOR_MUTED)
    image.save(out_path, 'PNG')


if __name__ == '__main__':
    if len(sys.argv) < 3:
        print('usage: change-image.py <detail.json> <out.png>')
        sys.exit(2)
    with open(sys.argv[1], 'r', encoding='utf-8') as handle:
        payload = json.load(handle)
    draw_page(payload, sys.argv[2])
    print(sys.argv[2])
