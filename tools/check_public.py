"""公開前の確認：push するコミットの全履歴に、公開してはいけないものが無いかを調べる。

使い方（プロジェクトのフォルダで）：
  python3 tools/check_public.py --date <月>-<日> --word <語> [--word <語> ...] [--ref <範囲>]

- 非公開の日付や語は引数で渡す。このファイルや CLAUDE.md には書かない（書くと、それ自体が公開されるため）
- 調べる範囲：--ref（初期値 --all：全ブランチ・タグ）から辿れる全コミットの、全ファイルの全版・ファイル名・
  コミットメッセージ・作者とコミッター
- 文字は NFKC で正規化し（全角→半角）、漢数字は算用数字に直したものも調べる
- 日付と語は、行ごとに加えて「改行と空白を取り除いた全文」にも当てる（行をまたいだ書き方を見逃さないため）
- 見つかったら一覧を出して終了コード 1。何も無ければ 0
- 検索条件が壊れていないか、毎回最初に見本の文字列で自己確認する（「なし」が「探せていない」ではないことの確認）
- このファイル自身も調べる。自分の検索条件に当たらないよう、条件の文字列は途中で分けて書いてある
"""
import argparse
import re
import subprocess
import sys
import unicodedata

MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
KANJI = {'〇': 0, '零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}


def kanji_to_digits(text):
    """漢数字（一〜九十九の範囲）を算用数字に直す。例：三月七日 → 3月7日、二十五 → 25"""
    def conv(m):
        s = m.group(0)
        if '十' not in s:
            return ''.join(str(KANJI[c]) for c in s)
        a, b = s.split('十', 1)
        tens = KANJI.get(a, 1) if a else 1
        ones = KANJI.get(b, 0) if b else 0
        return str(tens * 10 + ones)
    return re.sub(r'[〇零一二三四五六七八九]?十[一二三四五六七八九]?|[〇零一二三四五六七八九]+', conv, text)


def date_patterns(m, d):
    """月 m・日 d の書き方の揺れを、正規表現の一覧にする"""
    mon = MONTHS[m - 1]
    sep = r'[\s/\-._]+'
    return {
        '月/日（区切りあり）': rf'(?<!\d)0?{m}{sep}0?{d}(?!\d)',
        '日/月（区切りあり）': rf'(?<!\d)0?{d}{sep}0?{m}(?!\d)',
        '数字の連続':          rf'(?<!\d)(\d{{4}})?(0?{m}){d:02d}(?!\d)',
        '日本語':              rf'(?<!\d)0?{m}\s*月\s*0?{d}(?!\d)',
        '英語':                rf'\b{mon}[a-z]*\.?\s*0?{d}(st|nd|rd|th)?\b|\b0?{d}(st|nd|rd|th)?\s*(of\s*)?{mon}',
        'JSの月0始まり':       rf'(?<!\d){m - 1}\s*,\s*0?{d}(?!\d)',
    }


def date_samples(m, d, year=2026):
    """自己確認用の見本。どれも、上のどれかの条件で見つからなければならない"""
    full = lambda s: s.translate(str.maketrans('0123456789/', '０１２３４５６７８９／'))
    kan = lambda n: ('' if n < 20 else '一二三四五六七八九'[n // 10 - 1]) + ('十' if n >= 10 else '') + ('一二三四五六七八九'[n % 10 - 1] if n % 10 else '')
    mon = MONTHS[m - 1]
    return [
        f'{m}/{d}', f'{m:02d}-{d:02d}', f'{m}.{d}', f'{m}_{d}', f'{m} {d}', full(f'{m}/{d}'),
        f'{d}/{m}', f'{d}.{m}', f'{d:02d}-{m:02d}-{year}', f'{d} {m}',
        f'{m:02d}{d:02d}', f'{year}{m:02d}{d:02d}',
        f'{m}月{d}日', full(f'{m}月{d}日'), f'{kan(m)}月{kan(d)}日', f'{m}月\n{d}日',
        f'{mon.title()} {d}', f'{mon.title()}. {d}th', f'{d} {mon.title()}', f'{mon.title()}\n{d}',
        f'{year}-{m:02d}-{d:02d}', f'{year}年{m}月{d}日',
        f'Date.UTC({year}, {m - 1}, {d}, 10, 0)', f'new Date({year},{m - 1},{d})',
    ]


# 決まった条件。このファイル自身に当たらないよう、文字列を途中で分けて書いている
FIXED = {
    '認証情報らしき文字列': (r'api[_-]?key|sec' r'ret|pass' r'w(or)?d|to' r'ken|gh' r'p_|gh' r'o_|github' r'_pat_|'
                             r'sk-[a-z0-9]{8}|BEGIN [A-Z ]*PRIVATE|xox[bp]-|AKIA[0-9A-Z]{16}'),
    'Mac のパス・ホスト名': r'/Us' r'ers/|\.lo' r'cal\b|Mac' r'Book',
    '実名らしき名前（「さん」付け、A〜Z 以外）': r'[^\sA-Za-z・「（(\'"]{1,4}' 'さ' 'ん',
}
EMAIL = re.compile(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}')
ALLOWED_EMAIL = re.compile(r'(@users\.noreply\.github\.com|^noreply@anthropic\.com|@example\.invalid)$', re.I)


def git(*a):
    return subprocess.run(['git', '-c', 'core.quotePath=false', *a], capture_output=True, check=True).stdout


def parse_date(md):
    m = re.fullmatch(r'(\d{1,2})-(\d{1,2})', md)
    if not m or not (1 <= int(m.group(1)) <= 12 and 1 <= int(m.group(2)) <= 31):
        sys.exit(f'--date は「月-日」の形で渡してください（例：1-5）。受け取った値：{md}')
    return int(m.group(1)), int(m.group(2))


def main():
    ap = argparse.ArgumentParser(description='公開前の確認')
    ap.add_argument('--ref', default='--all', help='調べる範囲（初期値 --all：全ブランチ・タグ）')
    ap.add_argument('--date', action='append', default=[], help='非公開の日付。月-日（例：1-5）。複数可')
    ap.add_argument('--word', action='append', default=[], help='非公開の語。複数可')
    args = ap.parse_args()

    checks = {k: re.compile(v, re.I) for k, v in FIXED.items()}
    private = {}  # 日付と語（全文にも当てる）
    for i, md in enumerate(args.date, 1):
        m, d = parse_date(md)
        pats = {k: re.compile(p, re.I) for k, p in date_patterns(m, d).items()}
        prep = lambda s: kanji_to_digits(unicodedata.normalize('NFKC', s))
        missed = [s for s in date_samples(m, d)
                  if not any(r.search(prep(s)) or r.search(re.sub(r'\s+', '', prep(s))) for r in pats.values())]
        if missed:
            sys.exit(f'検索条件の自己確認に失敗しました（見つけられない書き方：{missed}）')
        for k, r in pats.items():
            private[f'非公開の日付{i}：{k}'] = r
    for i, w in enumerate(args.word, 1):
        private[f'非公開の語{i}'] = re.compile(re.escape(re.sub(r'\s+', '', unicodedata.normalize('NFKC', w))), re.I)
    checks.update(private)

    hits = {k: set() for k in checks}
    hits['許可していないメールアドレス'] = set()
    skipped = set()
    commits = git('rev-list', args.ref).decode().split()
    seen = set()

    def scan(text, where):
        norm = unicodedata.normalize('NFKC', text)
        for variant in {norm, kanji_to_digits(norm)}:
            for n, line in enumerate(variant.splitlines(), 1):
                for k, r in checks.items():
                    if r.search(line):
                        hits[k].add(f'{where}:{n}: {line.strip()[:100]}')
                for e in EMAIL.findall(line):
                    if not ALLOWED_EMAIL.search(e):
                        hits['許可していないメールアドレス'].add(f'{where}:{n}: {e}')
            # 改行と空白を取り除いた全文：行をまたいだ日付・語
            joined = re.sub(r'\s+', '', variant)
            for k, r in private.items():
                if r.search(joined) and not any(h.startswith(f'{where}:') for h in hits[k]):
                    hits[k].add(f'{where}:（改行・空白をまたいで見つかった）')

    for c in commits:
        scan(git('show', '-s', '--format=%an <%ae>%n%cn <%ce>%n%B', c).decode('utf-8', 'replace'), f'[コミット {c[:7]}]')
        out = git('ls-tree', '-r', '-z', c).decode('utf-8', 'replace')
        for row in filter(None, out.split('\0')):
            info, path = row.split('\t', 1)
            scan(path, '[ファイル名]')
            blob = info.split()[2]
            if (blob, path) in seen:
                continue
            seen.add((blob, path))
            data = git('cat-file', '-p', blob)
            if b'\0' in data[:8000]:
                skipped.add(path)  # 画像などのバイナリは調べない（一覧に出して目で確認する）
                continue
            scan(data.decode('utf-8', 'replace'), path)

    total = sum(len(v) for v in hits.values())
    selfcheck = f'日付の自己確認 OK（{len(args.date)} 件）' if args.date else '日付の自己確認：未実施（--date なし）'
    print(f'対象：{args.ref} から辿れるコミット {len(commits)} 件、ファイルの版 {len(seen)} 件'
          f'（非公開の語 {len(args.word)} 件、{selfcheck}）')
    for k, v in hits.items():
        print(f'■ {k}：' + ('なし' if not v else f'{len(v)} 件'))
        for h in sorted(v):
            print('    ', h)
    if skipped:
        print(f'□ 調べていないバイナリ（目で確認）：{", ".join(sorted(skipped))}')
    sys.exit(1 if total else 0)


if __name__ == '__main__':
    main()
