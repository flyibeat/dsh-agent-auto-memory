"""Isolated compatibility tests; never touch a user's installed skills or memory."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent / 'skills' / 'agent-auto-memory' / 'scripts'))
from _index_io import parse_index_rows, ensure_index, catalog_rows
from audit_memory import topic_index_health


class TestIndex(unittest.TestCase):
    def test_install_notice_tracks_the_release(self):
        root = Path(__file__).parent
        pkg = json.loads((root / 'package.json').read_text(encoding='utf-8'))
        notice = (root / 'skills/agent-auto-memory/scripts/install_notice.py').read_text(encoding='utf-8')
        if '-' not in pkg['version']:
            self.assertIn('github:flyibeat/dsh-agent-auto-memory#v' + pkg['version'] + '"', notice)

    def test_formats(self):
        text = '\n'.join(['## 主题索引', '| A | topics/A.md | key |',
                          '- **旧** → `topics/B.md`（key）', '- `topics/C.md` — key',
                          '```md', '- `topics/假.md` — key', '```', '## 规则', '- `topics/假.md` — key'])
        self.assertEqual([r['path'] for r in parse_index_rows(text)], ['topics/A.md', 'topics/B.md', 'topics/C.md'])
        self.assertFalse(ensure_index(text, '## 主题索引', '旧', 'B.md', 'key')[1])
        revised, changed = ensure_index(text, '## 主题索引', '新', 'D.md', 'key')
        self.assertTrue(changed)
        self.assertIn('- `topics/D.md` — key', revised)
        self.assertEqual(len(parse_index_rows(revised)), 4)

    def test_hidden_and_cold_are_registered(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d).resolve()
            folder = root / 'topics'
            folder.mkdir()
            for name in ['hot.md', 'cold.md', 'hidden.md']:
                (folder / name).write_text('key', encoding='utf-8')
            meta = root / '.amem-index'
            meta.mkdir()
            text = '## 主题索引\n<!-- amem:index-v2 -->\n- `topics/hot.md` — key\n'
            for i, name in enumerate(['cold', 'hidden']):
                entry = dict(label=name, path='topics/' + name + '.md', items=['key'], hiddenAt=i)
                page = dict(version=2, number=i, more=not i, rows=[entry])
                (meta / ('page-%d.json' % i)).write_text(json.dumps(page), encoding='utf-8')
            self.assertEqual(topic_index_health(text, folder)['unindexed'], [])
            self.assertEqual(sum(bool(r.get('isolated')) for r in catalog_rows(text, folder)), 1)
            (meta / 'page-1.json').write_text('{}', encoding='utf-8')
            with self.assertRaises(ValueError):
                catalog_rows(text, folder)


if __name__ == '__main__':
    unittest.main()
