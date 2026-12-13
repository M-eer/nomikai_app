"""アイコン（PNG）を作るスクリプト。Python 標準ライブラリだけで動く。

使い方：プロジェクトのフォルダで  python3 tools/make_icons.py
図柄：暗い背景に、水色のジョッキ（本体・取っ手・泡）。
"""
import struct
import zlib
from pathlib import Path

BG = (0x12, 0x12, 0x12)
BODY = (0x4F, 0xC3, 0xF7)   # 水色（アプリのアクセント色）
FOAM = (0xF2, 0xF2, 0xF2)   # 泡


def color_at(x, y):
    """0〜1 の座標で色を返す。iPhone は角を丸めるので、図柄は中央に寄せる"""
    x += 0.07  # 取っ手の分だけ全体を左へずらして、見た目の中央にする
    # 泡（上の丸3つ）
    for cx in (0.36, 0.50, 0.64):
        if (x - cx) ** 2 + (y - 0.30) ** 2 < 0.085 ** 2:
            return FOAM
    # 本体
    if 0.28 <= x <= 0.72 and 0.30 <= y <= 0.78:
        return BODY
    # 取っ手（輪）
    d = ((x - 0.72) ** 2 + (y - 0.54) ** 2) ** 0.5
    if 0.08 <= d <= 0.14 and x > 0.72:
        return BODY
    return BG


def png(size):
    rows = []
    for py in range(size):
        row = bytearray([0])  # フィルタなし
        for px in range(size):
            row += bytes(color_at((px + 0.5) / size, (py + 0.5) / size))
        rows.append(bytes(row))
    raw = zlib.compress(b''.join(rows), 9)

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))

    ihdr = struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0)  # 8bit RGB
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', raw) + chunk(b'IEND', b'')


if __name__ == '__main__':
    out = Path(__file__).resolve().parent.parent / 'icons'
    out.mkdir(exist_ok=True)
    for size in (180, 192, 512):
        (out / f'icon-{size}.png').write_bytes(png(size))
        print(f'icons/icon-{size}.png')
