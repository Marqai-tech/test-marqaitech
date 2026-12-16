#!/usr/bin/env python3
"""
Standardize heading typography across all Leave Management pages.

Standard:
  H1 (page title):     text-2xl font-semibold    (24px / 600)
  H2 (section heading): text-xl font-semibold     (20px / 600)
  H3 (subsection):      text-base font-medium     (16px / 500)

The script processes each .tsx file in the leave module, finds lines
containing <h1>, <h2>, or <h3> tags, and replaces the font size + weight
classes with the standard.
"""
import os, re

LEAVE_DIR = "/home/z/my-project/test-marqaitech/src/app/(dashboard)/leave"

FILES = []
for root, dirs, files in os.walk(LEAVE_DIR):
    for f in files:
        if f.endswith('.tsx'):
            FILES.append(os.path.join(root, f))

# H1 replacements: standardize to text-2xl font-semibold
H1_PATTERNS = [
    (r'text-\[27px\] font-extrabold', 'text-2xl font-semibold'),
    (r'text-2xl font-extrabold', 'text-2xl font-semibold'),
    (r'text-2xl font-bold', 'text-2xl font-semibold'),
    (r'text-xl font-bold', 'text-2xl font-semibold'),
    (r'text-lg font-bold', 'text-2xl font-semibold'),
]

# H2 replacements: standardize to text-xl font-semibold
H2_PATTERNS = [
    (r'text-lg font-semibold', 'text-xl font-semibold'),
    (r'text-\[15px\] font-extrabold', 'text-xl font-semibold'),
    (r'text-lg font-bold', 'text-xl font-semibold'),
    (r'text-\[15px\] font-bold', 'text-xl font-semibold'),
]

# H3 replacements: standardize to text-base font-medium
H3_PATTERNS = [
    (r'text-\[15px\] font-bold', 'text-base font-medium'),
    (r'text-sm font-bold', 'text-base font-medium'),
    (r'text-base font-extrabold', 'text-base font-medium'),
    (r'text-xs font-bold tracking-wide', 'text-base font-medium'),
    (r'text-sm font-semibold', 'text-base font-medium'),
    (r'text-\[14\.5px\] font-extrabold', 'text-base font-medium'),
    (r'text-base font-bold', 'text-base font-medium'),
    (r'text-sm font-bold', 'text-base font-medium'),
]

total_changes = 0
for filepath in FILES:
    with open(filepath, 'r') as f:
        lines = f.readlines()

    changed_lines = 0
    new_lines = []
    for line in lines:
        original_line = line
        # Check if this line contains a heading tag
        if '<h1' in line:
            for pattern, replacement in H1_PATTERNS:
                line = re.sub(pattern, replacement, line)
        elif '<h2' in line:
            for pattern, replacement in H2_PATTERNS:
                line = re.sub(pattern, replacement, line)
        elif '<h3' in line:
            for pattern, replacement in H3_PATTERNS:
                line = re.sub(pattern, replacement, line)
        if line != original_line:
            changed_lines += 1
        new_lines.append(line)

    if changed_lines > 0:
        with open(filepath, 'w') as f:
            f.writelines(new_lines)
        total_changes += changed_lines
        print(f"  Fixed: {os.path.basename(filepath)} ({changed_lines} headings)")

print(f"\nTotal: {total_changes} headings standardized")
