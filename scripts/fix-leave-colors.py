#!/usr/bin/env python3
"""
Fix color inconsistencies in the Leave module.
The app's primary color is blue-600. Replace teal -> blue everywhere,
and replace emerald-600/700 (primary CTAs) -> blue-600/700.
Keep emerald-50/100/600(text)/700(text) for semantic status badges (approved/active).
"""
import os, re

LEAVE_DIR = "/home/z/my-project/test-marqaitech/src/app/(dashboard)/leave"

FILES = []
for root, dirs, files in os.walk(LEAVE_DIR):
    for f in files:
        if f.endswith('.tsx'):
            FILES.append(os.path.join(root, f))

TEAL_REPLACEMENTS = [
    (r'bg-teal-50/(\d+)', r'bg-blue-50/\1'),
    (r'bg-teal-50\b', 'bg-blue-50'),
    (r'bg-teal-100\b', 'bg-blue-100'),
    (r'bg-teal-400\b', 'bg-blue-400'),
    (r'bg-teal-500\b', 'bg-blue-500'),
    (r'bg-teal-600\b', 'bg-blue-600'),
    (r'bg-teal-700\b', 'bg-blue-700'),
    (r'hover:bg-teal-50/(\d+)', r'hover:bg-blue-50/\1'),
    (r'hover:bg-teal-50\b', 'hover:bg-blue-50'),
    (r'hover:bg-teal-100\b', 'hover:bg-blue-100'),
    (r'hover:bg-teal-600\b', 'hover:bg-blue-600'),
    (r'hover:bg-teal-700\b', 'hover:bg-blue-700'),
    (r'text-teal-400\b', 'text-blue-400'),
    (r'text-teal-500\b', 'text-blue-500'),
    (r'text-teal-600\b', 'text-blue-600'),
    (r'text-teal-700\b', 'text-blue-700'),
    (r'text-teal-800\b', 'text-blue-800'),
    (r'border-teal-100\b', 'border-blue-100'),
    (r'border-teal-200\b', 'border-blue-200'),
    (r'border-teal-300\b', 'border-blue-300'),
    (r'border-teal-400\b', 'border-blue-400'),
    (r'border-teal-500\b', 'border-blue-500'),
    (r'border-l-teal-500\b', 'border-l-blue-500'),
    (r'hover:border-teal-300\b', 'hover:border-blue-300'),
    (r'hover:border-teal-400\b', 'hover:border-blue-400'),
    (r'focus:ring-teal-500/(\d+)', r'focus:ring-blue-500/\1'),
    (r'focus:ring-teal-500\b', 'focus:ring-blue-500'),
    (r'focus:border-teal-400\b', 'focus:border-blue-400'),
    (r'ring-teal-500/(\d+)', r'ring-blue-500/\1'),
    (r'ring-teal-500\b', 'ring-blue-500'),
]

EMERALD_PRIMARY_REPLACEMENTS = [
    (r'bg-emerald-600\b', 'bg-blue-600'),
    (r'hover:bg-emerald-700\b', 'hover:bg-blue-700'),
    (r'hover:bg-emerald-600\b', 'hover:bg-blue-600'),
    (r'border-emerald-500\b', 'border-blue-500'),
    (r'border-emerald-600\b', 'border-blue-600'),
    (r'ring-emerald-500/(\d+)', r'ring-blue-500/\1'),
    (r'ring-emerald-500\b', 'ring-blue-500'),
    (r'focus:ring-emerald-500/(\d+)', r'focus:ring-blue-500/\1'),
    (r'focus:ring-emerald-500\b', 'focus:ring-blue-500'),
    (r'focus:border-emerald-400\b', 'focus:border-blue-400'),
    (r'hover:border-emerald-300\b', 'hover:border-blue-300'),
    (r'hover:border-emerald-400\b', 'hover:border-blue-400'),
]

EMERALD_INDICATOR_REPLACEMENTS = [
    (r'bg-emerald-500\b', 'bg-blue-500'),
]

total_changes = 0
for filepath in FILES:
    with open(filepath, 'r') as f:
        content = f.read()
    original = content
    for pattern, replacement in TEAL_REPLACEMENTS:
        content = re.sub(pattern, replacement, content)
    for pattern, replacement in EMERALD_PRIMARY_REPLACEMENTS:
        content = re.sub(pattern, replacement, content)
    for pattern, replacement in EMERALD_INDICATOR_REPLACEMENTS:
        content = re.sub(pattern, replacement, content)
    if content != original:
        with open(filepath, 'w') as f:
            f.write(content)
        changes = sum(1 for a, b in zip(original.split('\n'), content.split('\n')) if a != b)
        total_changes += changes
        print(f"  Fixed: {os.path.basename(filepath)} ({changes} lines changed)")

print(f"\nTotal: {total_changes} lines changed across {len(FILES)} files")
