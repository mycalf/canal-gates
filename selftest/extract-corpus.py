#!/usr/bin/env python3
"""从 DSH 会话日志提取真实的工具调用（回放语料）。只读；输出 JSONL 到 /tmp。"""
import json, subprocess, sys, glob, os

ROOT = os.path.expanduser('~/.dsh/sessions/--Users-code-Desktop-Project-canal--')
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/canal-gates-corpus.jsonl'
KEEP = {'write', 'edit', 'apply_patch', 'bash', 'read', 'skill', 'str_replace_editor', 'create', 'multiedit'}
sample_shown = False
n_sessions = n_calls = 0
with open(OUT, 'w', encoding='utf-8') as out:
    for path in sorted(glob.glob(os.path.join(ROOT, '*', 'session.v4.jsonl.zstd')), key=os.path.getmtime):
        sid = os.path.basename(os.path.dirname(path))[:16]
        p = subprocess.Popen(['zstd', '-dc', path], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        cwd, created = None, None
        for raw in p.stdout:
            try:
                o = json.loads(raw)
            except Exception:
                continue
            t = o.get('type')
            if t == 'session':
                cwd, created = o.get('cwd'), o.get('createdAt')
            elif t == 'tool/call':
                d = o.get('data') or {}
                if not sample_shown:
                    print('SAMPLE tool/call keys:', sorted(d.keys()), file=sys.stderr)
                    print('SAMPLE:', json.dumps(d, ensure_ascii=False)[:600], file=sys.stderr)
                    sample_shown = True
                name = d.get('name') or d.get('tool') or ''
                if name not in KEEP:
                    continue
                args = d.get('args') if 'args' in d else (d.get('arguments') if 'arguments' in d else d.get('input') or d.get('params') or {})
                if isinstance(args, str):
                    try:
                        args = json.loads(args)
                    except Exception:
                        args = {'_raw': args[:6000]}
                rec = {'s': sid, 't': o.get('time'), 'cwd': cwd, 'created': created, 'n': name, 'a': json.dumps(args, ensure_ascii=False)[:6000]}
                out.write(json.dumps(rec, ensure_ascii=False) + '\n')
                n_calls += 1
        p.wait()
        if cwd is not None:
            n_sessions += 1
print(f'sessions={n_sessions} calls={n_calls} -> {OUT}', file=sys.stderr)
