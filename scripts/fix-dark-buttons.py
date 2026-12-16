#!/usr/bin/env python3
"""
Fix all dark/black buttons in the Leave module to blue.
Replaces bg-slate-800/900 with bg-blue-600/700 for buttons and badges.
Keeps bg-slate-900/50 for modal overlays (those are semi-transparent backgrounds).
"""
import os, re

LEAVE_DIR = "/home/z/my-project/test-marqaitech/src/app/(dashboard)/leave"

FILES = []
for root, dirs, files in os.walk(LEAVE_DIR):
    for f in files:
        if f.endswith('.tsx'):
            FILES.append(os.path.join(root, f))

# Replacements — only for solid button/badge backgrounds, NOT overlays
REPLACEMENTS = [
    # Button backgrounds: bg-slate-800 → bg-blue-600
    (r'bg-slate-800\b(?!/)', 'bg-blue-600'),  # solid bg-slate-800 (not /50 overlay)
    (r'bg-slate-900\b(?!/)', 'bg-blue-600'),  # solid bg-slate-900 (not /50 overlay)
    # Hover: hover:bg-slate-900 → hover:bg-blue-700
    (r'hover:bg-slate-900\b(?!/)', 'hover:bg-blue-700'),
    (r'hover:bg-slate-800\b(?!/)', 'hover:bg-blue-700'),
    # Active filter tabs: bg-slate-800 text-white → bg-blue-600 text-white
    # (already covered by bg-slate-800 → bg-blue-600 above)
    # Text hover: hover:text-slate-800 → keep as is (that's text, not button bg)
]

total_changes = 0
for filepath in FILES:
    with open(filepath, 'r') as f:
        content = f.read()
    original = content
    for pattern, replacement in REPLACEMENTS:
        content = re.sub(pattern, replacement, content)
    if content != original:
        with open(filepath, 'w') as f:
            f.write(content)
        changes = sum(1 for a, b in zip(original.split('\n'), content.split('\n')) if a != b)
        total_changes += changes
        print(f"  Fixed: {os.path.basename(filepath)} ({changes} lines)")

print(f"\nTotal: {total_changes} lines changed")
