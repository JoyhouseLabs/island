"""Check a built public tree: secret patterns, broken relative links, dangling script paths.

Usage: python3 -I check-public-tree.py <tree>
"""
import json
import re
import sys
from pathlib import Path

tree = Path(sys.argv[1])
SECRET = {
    "private key": re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    "api key": re.compile(r"\b(sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|LTAI[0-9A-Za-z]{12,}|AIza[0-9A-Za-z_-]{35})"),
    "github token": re.compile(r"\b(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})"),
    "jwt": re.compile(r"\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}\b"),
    "url with password": re.compile(r"[a-z][a-z0-9+.-]*://[^\s/:@\"'<>]+:[^\s/@\"'<>]{3,}@[A-Za-z0-9.\-]+"),
    "assigned secret": re.compile(r"(?i)(password|passwd|secret|client_?secret|api_?key|access_?key|secret_?key|auth_?token|token)\s*[\"']?\s*[:=]\s*[\"'][^\"'\s]{12,}[\"']"),
    "env assignment": re.compile(r"(?im)^\s*(?:export\s+)?[A-Z][A-Z0-9_]*(PASSWORD|PASSWD|SECRET|TOKEN|_KEY|KEY_|CREDENTIAL)[A-Z0-9_]*\s*[=:]\s*[^\s\"'`$<{(]{6,}\s*$"),
    "connection string": re.compile(r"(?i)\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis|amqp|smtp)s?://[^\s\"'`]+"),
}
files = [p for p in tree.rglob("*") if p.is_file()]
hits, n = [], 0
for p in files:
    try:
        text = p.read_text()
    except (UnicodeDecodeError, OSError):
        continue
    n += 1
    for label, rx in SECRET.items():
        for m in rx.finditer(text):
            line = text.count("\n", 0, m.start()) + 1
            hits.append(f"{label}: {p.relative_to(tree)}:{line}: {text[max(0, m.start()-25):m.end()+15].strip()[:150]!r}")
print(f"text files read: {n}")
print("== secret-pattern hits")
for h in hits:
    print("  ", h)

print("== relative links whose target is missing")
missing = 0
for p in files:
    if p.suffix not in {".md", ".json", ".yml", ".yaml", ".mjs", ".ts", ".tsx", ".toml", ".rs"}:
        continue
    try:
        text = p.read_text()
    except (UnicodeDecodeError, OSError):
        continue
    if p.suffix == ".md":
        for m in re.finditer(r"\]\(([^)#\s]+)(?:#[^)]*)?\)", text):
            target = m.group(1)
            if re.match(r"^[a-z]+:", target) or target.startswith("/"):
                continue
            if not (p.parent / target).exists():
                missing += 1
                line = text.count("\n", 0, m.start()) + 1
                print("  ", f"{p.relative_to(tree)}:{line}: {target}")
print("   missing links:", missing)

print("== package.json scripts that name a file not in the tree")
manifest = json.loads((tree / "package.json").read_text())
gone = 0
for name, script in manifest.get("scripts", {}).items():
    for ref in re.findall(r"(?:node|python3?|cargo|bash|sh)\s+(?:--\S+\s+)*([^\s&|;]+\.(?:mjs|js|py|sh|json|toml))", script):
        if not (tree / ref).exists():
            gone += 1
            print("  ", name, "->", ref)
print("   scripts naming a missing file:", gone)
